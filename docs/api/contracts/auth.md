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
  AuthAPI->>Redis: "MULTI SET auth:refresh:<jti1> dan auth:family:<familyId> (TTL 7 hari)"
  AuthAPI-->>Klien: "200 OK { data: { token, user, expiredAt } } + Set-Cookie refresh_token"

  Klien->>AuthAPI: "POST /api/v1/auth/refresh (Cookie refresh_token jti1)"
  AuthAPI->>Redis: "Periksa auth:refresh:<jti1>"
  Redis-->>AuthAPI: "Sesi aktif ditemukan"
  AuthAPI->>MySQL: "Verifikasi pengguna masih aktif"
  AuthAPI->>Redis: "MULTI DEL jti1, SET auth:refresh:<jti2>, SET auth:family:<familyId>"
  AuthAPI-->>Klien: "200 OK { data: { token baru, user, expiredAt } } + Set-Cookie jti2"

  Klien->>AuthAPI: "POST /api/v1/auth/refresh (Token lama jti1 dipakai ulang)"
  AuthAPI->>Redis: "auth:refresh:<jti1> kosong, tetapi auth:family:<familyId> masih aktif"
  AuthAPI->>Redis: "Cabut seluruh keluarga sesi (DEL auth:family:<familyId> dan auth:refresh:<jti2>)"
  AuthAPI-->>Klien: "401 Unauthorized { message: Unauthorized }"
```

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

### Perilaku Validasi, Rotasi, dan Reuse Detection

1. Token diverifikasi menggunakan `JWT_REFRESH_SECRET` dan harus memiliki klaim `type: "refresh"`, `sub` (integer positif), `jti`, serta `familyId`. Token akses atau token bertanda tangan kunci lain ditolak `401 Unauthorized`.
2. Server memeriksa kunci Redis `auth:refresh:<jti>`. Jika kunci tidak ada sementara `auth:family:<familyId>` masih menyimpan `jti` aktif, server menganggap token lama dipakai ulang (token reuse), segera mencabut `auth:family:<familyId>` beserta `jti` aktifnya dari Redis, lalu menolak permintaan dengan `401 Unauthorized`.
3. Jika sesi ditemukan, server memeriksa keberadaan akun aktif di MySQL (`deleted_at IS NULL`). Jika akun sudah dihapus, seluruh keluarga sesi dicabut dari Redis dan permintaan ditolak `401 Unauthorized`.
4. Untuk sesi yang sah, server menjalankan transaksi Redis (`MULTI/EXEC`) untuk menghapus `auth:refresh:<oldJti>`, menulis `auth:refresh:<newJti>` dan `auth:family:<familyId>` dengan TTL baru 7 hari (`604800` detik), lalu mengirim cookie `refresh_token` baru.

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

## 3. Logout (`POST /api/v1/auth/logout`)

Menghapus sesi refresh token di Redis secara idempoten dan membersihkan cookie `refresh_token` pada klien.

### Sumber Refresh Token

Membaca cookie `refresh_token`, dengan fallback `body.refreshToken` opsional apabila dipanggil tanpa cookie.

| Field Body | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `refreshToken` | `string` | Tidak | Opsional; jika dikirim wajib berupa string non-kosong setelah `trim` |

### Perilaku dan Respons Sukses (`204 No Content`)

Apabila token valid, server menghapus kunci `auth:refresh:<jti>` dan `auth:family:<familyId>` melalui transaksi Redis. Jika token tidak ada, sudah kedaluwarsa, atau sesi telah dicabut sebelumnya, operasi tetap dianggap selesai tanpa galat (idempoten). Server selalu mengirim instruksi pembersihan cookie `refresh_token` pada `Path=/api/v1/auth` dengan body respons kosong (`204 No Content`).

### Kondisi Galat

- `400 Bad Request`: `body.refreshToken` dikirim bukan teks atau string kosong, atau sintaks JSON rusak.
- `429 Too Many Requests`: `{ "message": "Terlalu banyak permintaan, coba lagi nanti" }`.

Lihat juga [users.md](./users.md) untuk endpoint manajemen pengguna dan [KNOWN_ISSUES.md](../../KNOWN_ISSUES.md) untuk catatan konfigurasi cookie lintas origin.
