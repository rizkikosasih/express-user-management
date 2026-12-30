# Kontrak API Autentikasi dan Sesi

Dokumen ini mendefinisikan kontrak endpoint autentikasi di bawah `/api/v1/auth` yang mengelola penerbitan access token JWT, rotasi refresh token pada Redis, deteksi pemakaian ulang token (reuse detection), dan pencabutan sesi. Ketentuan umum amplop, header, dan proteksi transport mengacu pada [STANDARDIZATION.md](../STANDARDIZATION.md).

## Ringkasan Endpoint

| Metode | Jalur | Autentikasi | Ringkasan | Status Sukses |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/auth/login` | Publik | Memverifikasi kredensial, menerbitkan access token (60 menit), dan memasang cookie `refresh_token` (7 hari) | `200 OK` |
| `POST` | `/api/v1/auth/refresh` | Cookie `refresh_token` atau `body.refreshToken` | Merotasi refresh token secara atomik di Redis dan menerbitkan access token baru | `200 OK` |
| `POST` | `/api/v1/auth/logout` | Cookie `refresh_token` atau `body.refreshToken` | Mencabut sesi di Redis secara idempoten dan membersihkan cookie `refresh_token` | `204 No Content` |

## Alur Rotasi Sesi dan Deteksi Pemakaian Ulang

```mermaid
sequenceDiagram
  Klien->>AuthAPI: "POST /api/v1/auth/login"
  AuthAPI->>MySQL: "Cari pengguna aktif (deleted_at IS NULL)"
  MySQL-->>AuthAPI: "Data pengguna dan password_hash"
  AuthAPI->>Redis: "MULTI/EXEC: simpan token, keluarga sesi, dan indeks pengguna (TTL 7 hari)"
  AuthAPI-->>Klien: "200 OK { data: { token, user, expiredAt } } + Set-Cookie refresh_token"

  Klien->>AuthAPI: "POST /api/v1/auth/refresh (Cookie refresh_token jti1)"
  AuthAPI->>MySQL: "Verifikasi pengguna masih aktif"
  AuthAPI->>Redis: "Lua: cocokkan jti1 dengan sesi aktif, lalu ganti dengan jti2"
  AuthAPI-->>Klien: "200 OK { data: { token baru, user, expiredAt } } + Set-Cookie jti2"

  Klien->>AuthAPI: "POST /api/v1/auth/refresh (Token lama jti1 dipakai ulang)"
  AuthAPI->>Redis: "Lua: jti1 tidak cocok, cabut keluarga sesi beserta jti2"
  AuthAPI-->>Klien: "401 Unauthorized { message: Unauthorized }"
```

Redis menyimpan data token per `auth:refresh:<jti>`, `jti` aktif per `auth:family:<familyId>`, dan indeks keluarga per pengguna di `auth:user:<id>:families`. Access token memuat `familyId` yang diperiksa di Redis setiap kali dipakai pada endpoint terautentikasi.

## 1. Login (`POST /api/v1/auth/login`)

Memverifikasi `username` dan `password` terhadap akun aktif di MySQL (`deleted_at IS NULL`), menghasilkan access token berumur 60 menit (ditandatangani `JWT_SECRET`), dan menyimpan sesi refresh token berumur 7 hari (ditandatangani `JWT_REFRESH_SECRET`) di Redis.

### Validasi Request Body

| Field | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `username` | `string` | Ya | Spasi tepi dipangkas (`trim`), panjang 4 sampai 100 karakter |
| `password` | `string` | Ya | Panjang 8 sampai 100 karakter |

Contoh request:

```json
{
  "username": "admin",
  "password": "AdminPassword123!"
}
```

### Respons Sukses (`200 OK`)

Header cookie yang dikirim server:

```http
Set-Cookie: refresh_token=<jwt-refresh-token>; Max-Age=604800; Path=/api/v1/auth; HttpOnly; SameSite=Lax
```

Pada lingkungan produksi (`NODE_ENV=production`), cookie otomatis menambahkan atribut `Secure`. Nilai `refreshToken` dan `password_hash` tidak disertakan di dalam body JSON.

Contoh body respons:

```json
{
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiredAt": "2026-12-10T01:00:00.000Z",
    "user": {
      "id": 1,
      "username": "admin",
      "name": "Super Admin",
      "role": "admin",
      "created_by": null,
      "updated_by": null,
      "created_at": "2026-12-10T00:00:00.000Z",
      "updated_at": "2026-12-10T00:00:00.000Z",
      "deleted_at": null
    }
  }
}
```

### Kondisi Galat

- `400 Bad Request`: validasi field gagal (`{ "message": "Invalid Input", "validations": { ... } }`) atau sintaks JSON rusak (`{ "message": "Bad Request" }`).
- `401 Unauthorized`: `{ "message": "username atau password salah" }` dikembalikan seragam untuk akun tidak ditemukan, akun yang sudah dihapus lunak, maupun kata sandi tidak cocok.
- `429 Too Many Requests`: `{ "message": "Terlalu banyak permintaan, coba lagi nanti" }`.
- `500 Internal Server Error`: operasi sesi gagal, misalnya karena koneksi Redis terputus. Perintah Redis tidak mengantre karena `disableOfflineQueue` aktif.

## 2. Refresh Token (`POST /api/v1/auth/refresh`)

Menerbitkan access token baru sekaligus merotasi refresh token secara atomik di Redis pada `familyId` yang sama.

### Sumber Refresh Token

Server membaca refresh token dari cookie `refresh_token` terlebih dahulu. Apabila cookie tidak tersedia (misalnya pada klien CLI, server-to-server, atau pengujian API), server menggunakan fallback `body.refreshToken`.

| Field Body | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `refreshToken` | `string` | Tidak | Opsional; jika dikirim wajib berupa string non-kosong setelah `trim` |

Contoh request fallback non-browser:

```json
{
  "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

### Validasi, Rotasi, dan Deteksi Pemakaian Ulang

1. Server memverifikasi token dengan `JWT_REFRESH_SECRET` dan mewajibkan klaim `type: "refresh"`, `sub` (bilangan bulat positif), `jti`, serta `familyId`. Token akses atau token dengan tanda tangan yang tidak sah ditolak dengan `401 Unauthorized`.
2. Server memeriksa apakah akun masih aktif di MySQL (`deleted_at IS NULL`). Jika akun tidak aktif, server mencabut keluarga sesi di Redis dan mengembalikan `401 Unauthorized`.
3. Satu skrip Lua membandingkan token yang dikirim dengan token aktif keluarga. Jika cocok, skrip menghapus token lama, menyimpan token baru, dan memperbarui masa berlaku sesi menjadi 7 hari (`604800` detik). Server lalu mengirim cookie `refresh_token` baru.
4. Jika token tidak cocok, misalnya karena token lama dipakai ulang, skrip mencabut keluarga sesi beserta token aktifnya dan menghapus keluarga dari indeks pengguna. Server mengembalikan `401 Unauthorized`. Access token dari keluarga itu juga ditolak pada permintaan berikutnya.

### Respons Sukses (`200 OK`)

Disertai header `Set-Cookie` berisi cookie `refresh_token` hasil rotasi dan body JSON dengan struktur yang sama seperti endpoint login:

```json
{
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiredAt": "2026-12-10T02:00:00.000Z",
    "user": {
      "id": 1,
      "username": "admin",
      "name": "Super Admin",
      "role": "admin",
      "created_by": null,
      "updated_by": null,
      "created_at": "2026-12-10T00:00:00.000Z",
      "updated_at": "2026-12-10T00:00:00.000Z",
      "deleted_at": null
    }
  }
}
```

### Kondisi Galat

- `400 Bad Request`: `body.refreshToken` dikirim bukan string atau bernilai kosong, atau JSON rusak.
- `401 Unauthorized`: `{ "message": "Unauthorized" }` ketika token tidak ditemukan di cookie maupun body, tanda tangan tidak sah, kedaluwarsa, sesi tidak aktif, reuse terdeteksi, atau akun sudah dihapus lunak.
- `429 Too Many Requests`: `{ "message": "Terlalu banyak permintaan, coba lagi nanti" }`.
- `500 Internal Server Error`: operasi sesi gagal, misalnya karena koneksi Redis terputus. Perintah Redis tidak mengantre karena `disableOfflineQueue` aktif.

## 3. Logout (`POST /api/v1/auth/logout`)

Menghapus sesi refresh token di Redis secara idempoten dan membersihkan cookie `refresh_token` pada klien.

### Sumber Refresh Token

Membaca cookie `refresh_token`, dengan fallback `body.refreshToken` opsional apabila dipanggil tanpa cookie.

| Field Body | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `refreshToken` | `string` | Tidak | Opsional; jika dikirim wajib berupa string non-kosong setelah `trim` |

### Perilaku dan Respons Sukses (`204 No Content`)

Jika token valid, skrip Lua memakai `familyId` untuk mencabut keluarga beserta refresh token yang sedang aktif, lalu menghapus keluarga dari indeks pengguna. Jika token tidak ada, tidak sah, kedaluwarsa, atau keluarga sudah dicabut, logout tetap berhasil selama Redis tidak gagal pada operasi yang diperlukan. Pada respons `204 No Content`, server membersihkan cookie `refresh_token` pada `Path=/api/v1/auth`.

### Kondisi Galat

- `400 Bad Request`: `body.refreshToken` dikirim bukan teks atau string kosong, atau sintaks JSON rusak.
- `429 Too Many Requests`: `{ "message": "Terlalu banyak permintaan, coba lagi nanti" }`.
- `500 Internal Server Error`: operasi sesi gagal, misalnya karena koneksi Redis terputus. Perintah Redis tidak mengantre karena `disableOfflineQueue` aktif.

Lihat juga [users.md](./users.md) untuk endpoint manajemen pengguna dan [KNOWN_ISSUES.md](../../KNOWN_ISSUES.md) untuk catatan konfigurasi cookie lintas origin.
