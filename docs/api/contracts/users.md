# Kontrak API Manajemen Pengguna dan Operasional

Dokumen ini merinci seluruh endpoint manajemen pengguna di bawah `/api/v1/users` serta endpoint kesehatan layanan dan dokumentasi OpenAPI. Seluruh endpoint `/api/v1/users/*` wajib menyertakan header `Authorization: Bearer <access-token>` dan mematuhi otorisasi FGAC pada [STANDARDIZATION.md](../STANDARDIZATION.md).

## Ringkasan Endpoint

| Metode | Jalur | Permission FGAC | Status Sukses | Keterangan |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/users` | `users:list` | `200 OK` | Daftar pengguna terpaginasi (`status`: `active`/`deleted`/`all`), filter, sort, cache Redis 60 detik |
| `GET` | `/api/v1/users/summary` | `users:summary` | `200 OK` | Ringkasan jumlah pengguna aktif per peran via `sp_count_active_users_by_role` |
| `GET` | `/api/v1/users/export` | `users:export` | `200 OK` | Aliran unduhan CSV potongan 500 baris sesuai filter (`status`, `q`, `role`, tanggal) dan urutan |
| `GET` | `/api/v1/users/:id` | `users:read:any` atau `users:read:own` | `200 OK` | Detail satu pengguna aktif, cache Redis 60 detik |
| `POST` | `/api/v1/users` | `users:create` | `201 Created` | Pembuatan pengguna baru (validasi kompleksitas sandi) + header `Location` + audit `CREATE` |
| `PUT` | `/api/v1/users/:id` | `users:edit:any` atau `users:edit:own` + guard `users:edit:role` | `200 OK` | Penggantian utuh profil + audit `UPDATE` |
| `PATCH` | `/api/v1/users/:id` | `users:edit:any` atau `users:edit:own` + guard `users:edit:role` | `200 OK` | Mutasi parsial profil + audit `UPDATE` |
| `PUT` | `/api/v1/users/:id/password` | `users:password:any` atau `users:password:own` | `204 No Content` | Pengubahan kata sandi (validasi kompleksitas sandi) + audit `UPDATE_PASSWORD` |
| `DELETE` | `/api/v1/users/:id` | `users:delete:any` | `204 No Content` | Penghapusan lunak (`deleted_at`) + verifikasi `confirm_password` admin + audit `DELETE` |
| `POST` | `/api/v1/users/:id/restore` | `users:restore:any` | `200 OK` | Pemulihan pengguna terhapus lunak (`deleted_at = null`) + audit `RESTORE` |
| `GET` | `/api/v1/health` | Publik | `200 OK` / `503` | Pemeriksaan konektivitas MySQL dan Redis |
| `GET` | `/api/docs` | Publik | `200 OK` | Antarmuka Swagger UI OpenAPI 3.0.3 |
| `GET` | `/api/docs.json` | Publik | `200 OK` | Dokumen spesifikasi OpenAPI 3.0.3 JSON |

## Struktur Objek `PublicUser`

Seluruh respons JSON pengguna mengembalikan sembilan atribut berikut tanpa pernah menyertakan `password_hash`:

```json
{
  "id": 12,
  "username": "budi.santoso",
  "name": "Budi Santoso",
  "role": "user",
  "created_by": 1,
  "updated_by": 1,
  "created_at": "2026-12-10T00:15:00.000Z",
  "updated_at": "2026-12-10T00:20:00.000Z",
  "deleted_at": null
}
```

## 1. Daftar Pengguna (`GET /api/v1/users`)

Mengembalikan daftar pengguna dengan penyaringan status (`deleted_at IS NULL` untuk `active`, `deleted_at IS NOT NULL` untuk `deleted`, atau seluruh baris untuk `all`), paginasi offset, pencarian, pengurutan allowlist, serta cache Redis TTL 60 detik berbasis counter versi `users:list:version`. Hanya peran `admin` (`users:list`) yang diizinkan mengakses endpoint ini.

### Query Parameters

| Parameter | Tipe | Default | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `page` | `integer` | `1` | Bilangan bulat minimal `1` |
| `limit` | `integer` | `10` | Bilangan bulat `1` sampai `100` |
| `q` | `string` | - | Pencarian parsial case-insensitive pada `username` dan `name`, panjang maksimal 100 karakter |
| `role` | `enum` | - | Salah satu dari `admin` atau `user` |
| `status` | `enum` | `active` | Salah satu dari `active` (`deleted_at IS NULL`), `deleted` (`deleted_at IS NOT NULL`), atau `all` |
| `createdFrom` | `string` | - | Tanggal ISO 8601 atau `YYYY-MM-DD` (diperluas ke `T00:00:00.000Z`) |
| `createdTo` | `string` | - | Tanggal ISO 8601 atau `YYYY-MM-DD` (diperluas ke `T23:59:59.999Z`), tidak boleh lebih awal dari `createdFrom` |
| `sortBy` | `enum` | `created_at` | Allowlist: `id`, `username`, `name`, `role`, `created_at`, `updated_at` |
| `sortDir` | `enum` | `desc` | Allowlist: `asc` atau `desc` |

### Respons Sukses (`200 OK`)

```json
{
  "data": [
    {
      "id": 5001,
      "username": "user4999",
      "name": "Siti Rahma",
      "role": "user",
      "created_by": 1,
      "updated_by": null,
      "created_at": "2026-12-09T12:00:00.000Z",
      "updated_at": "2026-12-09T12:00:00.000Z",
      "deleted_at": null
    }
  ],
  "meta": {
    "totalData": 5001,
    "totalPage": 501,
    "currentPage": 1,
    "perPage": 10
  }
}
```

### Kondisi Galat

- `400 Bad Request`: parameter query tidak valid (misal `limit=101`, `sortBy` di luar allowlist, format tanggal salah, atau `createdFrom > createdTo`).
- `401 Unauthorized`: token akses tidak ada atau tidak sah.
- `403 Forbidden`: aktor tidak memiliki permission `users:list` (misal peran `user`).
- `429 Too Many Requests`: melebihi batas rate limiter.

## 2. Ringkasan Pengguna Aktif per Peran (`GET /api/v1/users/summary`)

Mengeksekusi stored procedure MySQL `sp_count_active_users_by_role()` untuk menghitung pengguna aktif (`deleted_at IS NULL`) per peran secara deterministik. Hanya peran `admin` (`users:summary`) yang berwenang.

### Respons Sukses (`200 OK`)

```json
{
  "data": [
    {
      "role": "admin",
      "total": 1
    },
    {
      "role": "user",
      "total": 5000
    }
  ]
}
```

Aplikasi memanggil stored procedure lewat driver MariaDB karena `$queryRaw` pada Prisma 7.10.1 tidak membaca hasil `CALL` dengan benar. Lihat [KNOWN_ISSUES.md](../../KNOWN_ISSUES.md).

### Kondisi Galat

- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: aktor tidak memiliki permission `users:summary`.
- `429 Too Many Requests`: melebihi batas rate limiter.

## 3. Ekspor CSV Streaming (`GET /api/v1/users/export`)

Mengalirkan daftar pengguna aktif dalam format CSV menggunakan `@fast-csv/format` dan `stream.pipeline` per potongan 500 baris agar konsumsi memori tetap terkendali pada dataset >= 5000 baris. Hanya peran `admin` (`users:export`) yang berwenang.

### Query Parameters

Menerima parameter penyaringan dan pengurutan yang sama seperti `GET /api/v1/users`: `q`, `role`, `status` (`active`, `deleted`, atau `all`, default `active`), `createdFrom`, `createdTo`, `sortBy`, dan `sortDir` (tanpa `page` dan `limit`).

### Respons Sukses (`200 OK`)

Header respons:

```http
Content-Type: text/csv; charset=utf-8
Content-Disposition: attachment; filename="users-export.csv"
```

Urutan kolom CSV adalah `id,username,name,role,created_by,updated_by,created_at,updated_at` tanpa `password_hash`. Nilai `username` dan `name` yang diawali karakter formula spreadsheet (`=`, `+`, `-`, `@`, `\t`, atau `\r`) otomatis diberi prefiks apostrof tunggal (`'`) untuk mencegah CSV Formula Injection.

Contoh isi respons CSV:

```csv
id,username,name,role,created_by,updated_by,created_at,updated_at
1,admin,Super Admin,admin,,,2026-12-10T00:00:00.000Z,2026-12-10T00:00:00.000Z
2,user0,'=SUM(A1:A2),user,1,,2026-12-10T00:01:00.000Z,2026-12-10T00:01:00.000Z
```

### Kondisi Galat

- `400 Bad Request`: parameter filter atau pengurutan tidak valid.
- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: aktor tidak memiliki permission `users:export`.
- `429 Too Many Requests`: melebihi batas rate limiter.

## 4. Detail Pengguna (`GET /api/v1/users/:id`)

Mengembalikan profil lengkap satu pengguna aktif tanpa `password_hash`, disertai cache Redis TTL 60 detik pada kunci `users:detail:<id>`.

### Otorisasi dan Path Parameter

- Path parameter `id`: bilangan bulat positif (`> 0`).
- Peran `admin` (`users:read:any`) dapat membaca profil pengguna mana pun.
- Peran `user` (`users:read:own`) hanya dapat membaca profil miliknya sendiri (`params.id === actor.id`); akses ke ID lain ditolak `403 Forbidden`.

### Respons Sukses (`200 OK`)

```json
{
  "data": {
    "id": 12,
    "username": "budi.santoso",
    "name": "Budi Santoso",
    "role": "user",
    "created_by": 1,
    "updated_by": null,
    "created_at": "2026-12-10T00:15:00.000Z",
    "updated_at": "2026-12-10T00:15:00.000Z",
    "deleted_at": null
  }
}
```

### Kondisi Galat

- `400 Bad Request`: parameter `id` bukan bilangan bulat positif.
- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: peran `user` mencoba membaca ID pengguna lain.
- `404 Not Found`: `{ "message": "User tidak ditemukan" }` bila ID tidak ada atau sudah dihapus lunak.
- `429 Too Many Requests`: melebihi batas rate limiter.

## 5. Pembuatan Pengguna (`POST /api/v1/users`)

Membuat akun pengguna baru dengan kata sandi ter-hash bcrypt, mencatat entri `audit_logs` (`action: CREATE`, `before: null`, `after: PublicUser`) dalam satu transaksi MySQL, lalu menginvalidasi cache daftar pengguna di Redis. Hanya peran `admin` (`users:create`) yang berwenang.

### Validasi Request Body

| Field | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `name` | `string` | Ya | Spasi tepi dipangkas (`trim`), 4 sampai 100 karakter |
| `username` | `string` | Ya | Spasi tepi dipangkas (`trim`), 4 sampai 100 karakter, unik global |
| `password` | `string` | Ya | 8 sampai 100 karakter; wajib memuat minimal 1 huruf besar (`A-Z`), 1 huruf kecil (`a-z`), 1 angka (`0-9`), dan 1 simbol (`[^A-Za-z0-9]`) |
| `confirm_password` | `string` | Ya | Harus persis sama dengan `password` |
| `role` | `enum` | Ya | `admin` atau `user` |

Contoh request:

```json
{
  "name": "Budi Santoso",
  "username": "budi.santoso",
  "password": "PasswordRahasia123!",
  "confirm_password": "PasswordRahasia123!",
  "role": "user"
}
```

### Respons Sukses (`201 Created`)

Header tambahan:

```http
Location: /api/v1/users/5002
```

Body respons:

```json
{
  "data": {
    "id": 5002,
    "username": "budi.santoso",
    "name": "Budi Santoso",
    "role": "user",
    "created_by": 1,
    "updated_by": null,
    "created_at": "2026-12-10T00:30:00.000Z",
    "updated_at": "2026-12-10T00:30:00.000Z",
    "deleted_at": null
  }
}
```

### Kondisi Galat

- `400 Bad Request`: validasi input gagal atau `confirm_password` tidak cocok.
- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: aktor tidak memiliki permission `users:create`.
- `409 Conflict`: `{ "message": "Username sudah digunakan" }`.
- `429 Too Many Requests`: melebihi batas rate limiter.

## 6. Penggantian Profil Utuh (`PUT /api/v1/users/:id`)

Mengganti seluruh field profil pengguna aktif (`name`, `username`, `role`), mengisi `updated_by`, mencatat `audit_logs` (`action: UPDATE`, memuat `before` dan `after` tanpa `password_hash`) secara atomik, lalu menginvalidasi cache Redis.

### Otorisasi dan Guard Eskalasi Peran

- Path parameter `id`: bilangan bulat positif.
- `admin` (`users:edit:any` + `users:edit:role`) dapat mengubah profil dan `role` pengguna mana pun.
- `user` (`users:edit:own` tanpa `users:edit:role`) hanya dapat mengubah akun sendiri (`params.id === actor.id`) dan wajib mengirim nilai `role` yang sama dengan perannya saat ini. Pengiriman nilai `role` berbeda (misalnya `admin`) ditolak `403 Forbidden`.

### Validasi Request Body

| Field | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `name` | `string` | Ya | Spasi tepi dipangkas (`trim`), 4 sampai 100 karakter |
| `username` | `string` | Ya | Spasi tepi dipangkas (`trim`), 4 sampai 100 karakter, unik global |
| `role` | `enum` | Ya | `admin` atau `user` |

Contoh request:

```json
{
  "name": "Budi Santoso Putra",
  "username": "budi.santoso",
  "role": "user"
}
```

### Respons Sukses (`200 OK`)

```json
{
  "data": {
    "id": 5002,
    "username": "budi.santoso",
    "name": "Budi Santoso Putra",
    "role": "user",
    "created_by": 1,
    "updated_by": 1,
    "created_at": "2026-12-10T00:30:00.000Z",
    "updated_at": "2026-12-10T00:35:00.000Z",
    "deleted_at": null
  }
}
```

### Kondisi Galat

- `400 Bad Request`: validasi `id` atau field body gagal.
- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: akses akun pengguna lain oleh peran `user`, atau percobaan mengubah `role` tanpa permission `users:edit:role`.
- `404 Not Found`: `{ "message": "User tidak ditemukan" }`.
- `409 Conflict`: `{ "message": "Username sudah digunakan" }`.
- `429 Too Many Requests`: melebihi batas rate limiter.

## 7. Mutasi Parsial Profil (`PATCH /api/v1/users/:id`)

Mengubah sebagian field profil pengguna aktif (`name`, `username`, atau `role`), mengisi `updated_by`, mencatat `audit_logs` (`action: UPDATE`) dalam satu transaksi, dan menginvalidasi cache Redis.

### Otorisasi dan Guard Eskalasi Peran

- Path parameter `id`: bilangan bulat positif.
- `admin` (`users:edit:any` + `users:edit:role`) dapat mengirim field mana pun untuk pengguna mana pun.
- `user` (`users:edit:own` tanpa `users:edit:role`) hanya dapat mengubah akun sendiri dan dilarang menyertakan field `role` pada payload. Apabila field `role` disertakan oleh aktor tanpa `users:edit:role`, server langsung menolak `403 Forbidden`.

### Validasi Request Body

Minimal satu field opsional wajib disertakan; body kosong ditolak `400 Bad Request` (`validations.body`).

| Field | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `name` | `string` | Tidak | Jika dikirim: `trim`, 4 sampai 100 karakter |
| `username` | `string` | Tidak | Jika dikirim: `trim`, 4 sampai 100 karakter, unik global |
| `role` | `enum` | Tidak | Jika dikirim: `admin` atau `user` (khusus aktor berizin `users:edit:role`) |

Contoh request:

```json
{
  "name": "Budi Santoso"
}
```

### Respons Sukses (`200 OK`)

Mengembalikan amplop `{ "data": PublicUser }` dengan struktur yang sama seperti `PUT /api/v1/users/:id`.

### Kondisi Galat

- `400 Bad Request`: body kosong tanpa field sah atau format field tidak sesuai.
- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: peran `user` mengakses ID pengguna lain atau menyertakan field `role`.
- `404 Not Found`: `{ "message": "User tidak ditemukan" }`.
- `409 Conflict`: `{ "message": "Username sudah digunakan" }`.
- `429 Too Many Requests`: melebihi batas rate limiter.

## 8. Pengubahan Kata Sandi (`PUT /api/v1/users/:id/password`)

Server menyimpan hash bcrypt baru, mengisi `updated_by`, dan mencatat `audit_logs` (`action: UPDATE_PASSWORD`, `before: null`, `after: { "passwordChanged": true }`, tanpa kata sandi maupun hash). Sebelum transaksi MySQL selesai, server mencabut sesi di Redis. Saat pengguna mengganti kata sandinya sendiri, hanya sesi yang sedang dipakai yang tetap aktif. Saat admin mengganti kata sandi pengguna lain, semua sesi pengguna tersebut dicabut. Jika operasi Redis gagal, transaksi MySQL dibatalkan dan server mengembalikan `500 Internal Server Error`. Server menginvalidasi cache setelah transaksi berhasil.

### Otorisasi dan Validasi Request Body

- Path parameter `id`: bilangan bulat positif.
- `admin` (`users:password:any`) dapat mengubah kata sandi pengguna mana pun.
- `user` (`users:password:own`) hanya dapat mengubah kata sandi miliknya sendiri (`params.id === actor.id`).

| Field | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `password` | `string` | Ya | 8 sampai 100 karakter; wajib memuat minimal 1 huruf besar (`A-Z`), 1 huruf kecil (`a-z`), 1 angka (`0-9`), dan 1 simbol (`[^A-Za-z0-9]`) |
| `confirm_password` | `string` | Ya | Harus persis sama dengan `password` |

Contoh request:

```json
{
  "password": "KataSandiBaru456!",
  "confirm_password": "KataSandiBaru456!"
}
```

### Respons Sukses (`204 No Content`)

Mengembalikan status `204 No Content` tanpa body.

### Kondisi Galat

- `400 Bad Request`: `password` terlalu pendek/panjang atau `confirm_password` tidak cocok.
- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: peran `user` mencoba mengubah kata sandi pengguna lain.
- `404 Not Found`: `{ "message": "User tidak ditemukan" }`.
- `429 Too Many Requests`: melebihi batas rate limiter.

## 9. Penghapusan Lunak Pengguna (`DELETE /api/v1/users/:id`)

Server menandai akun target sebagai terhapus lunak (`deleted_at = NOW()`, `updated_by = actor.id`) dan mencatat `audit_logs` (`action: DELETE`, dengan `before` dan `after` tanpa `password_hash`). Sebelum transaksi MySQL selesai, server mencabut semua sesi target di Redis. Jika operasi Redis gagal, transaksi dibatalkan dan server mengembalikan `500 Internal Server Error`. Server menginvalidasi cache setelah transaksi berhasil.

### Otorisasi dan Proteksi Penghapusan

- Hanya peran `admin` (`users:delete:any`) yang berwenang.
- Admin dilarang menghapus akunnya sendiri (`actor.id === params.id` ditolak `403 Forbidden`).
- Request body wajib menyertakan `confirm_password` yang diverifikasi terhadap `password_hash` milik admin yang sedang login. Apabila tidak cocok, server mengembalikan `400 Bad Request` dengan `validations.confirm_password`.

### Validasi Request Body

| Field | Tipe | Wajib | Aturan |
| :--- | :--- | :---: | :--- |
| `confirm_password` | `string` | Ya | 8 sampai 100 karakter, harus cocok dengan kata sandi admin pelaksana |

Contoh request:

```json
{
  "confirm_password": "AdminPassword123!"
}
```

### Respons Sukses (`204 No Content`)

Mengembalikan status `204 No Content` tanpa body.

### Kondisi Galat

- `400 Bad Request`: `confirm_password` kosong, di luar batas panjang, atau tidak cocok dengan kata sandi admin pelaksana.
- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: aktor bukan `admin`, atau admin mencoba menghapus akun miliknya sendiri.
- `404 Not Found`: `{ "message": "User tidak ditemukan" }` bila target tidak ada atau sudah dihapus lunak.
- `429 Too Many Requests`: melebihi batas rate limiter.

## 10. Pemulihan Pengguna Terhapus Lunak (`POST /api/v1/users/:id/restore`)

Memulihkan akun yang berstatus terhapus lunak (`deleted_at = null`, `updated_by = actor.id`), mencatat `audit_logs` (`action: RESTORE`, memuat snapshot `before` dan `after` tanpa `password_hash`) dalam satu transaksi MySQL, lalu menginvalidasi cache Redis (`users:list:version` dan `users:detail:<id>`).

### Otorisasi dan Path Parameter

- Hanya peran `admin` (`users:restore:any`) yang berwenang.
- Path parameter `id`: bilangan bulat positif (`> 0`).

### Respons Sukses (`200 OK`)

```json
{
  "data": {
    "id": 5002,
    "username": "budi.santoso",
    "name": "Budi Santoso",
    "role": "user",
    "created_by": 1,
    "updated_by": 1,
    "created_at": "2026-12-10T00:30:00.000Z",
    "updated_at": "2026-12-10T01:00:00.000Z",
    "deleted_at": null
  }
}
```

### Kondisi Galat

- `400 Bad Request`: parameter `id` bukan bilangan bulat positif.
- `401 Unauthorized`: token akses tidak sah.
- `403 Forbidden`: aktor tidak memiliki permission `users:restore:any` (misal peran `user`).
- `404 Not Found`: `{ "message": "User tidak ditemukan" }` bila ID tidak ada di basis data.
- `409 Conflict`: `{ "message": "Pengguna sudah dalam status aktif" }` bila target belum dihapus lunak (`deleted_at` bernilai `null`).
- `429 Too Many Requests`: melebihi batas rate limiter.

## 11. Endpoint Operasional dan Dokumentasi

### Pemeriksaan Kesehatan Layanan (`GET /api/v1/health`)

Endpoint publik tanpa autentikasi yang digunakan juga oleh Docker `HEALTHCHECK`. Server memeriksa koneksi MySQL (`SELECT 1`) dan Redis (`PING`) secara paralel.

Contoh respons `200 OK`:

```json
{
  "status": "ok",
  "services": {
    "database": "up",
    "redis": "up"
  },
  "timestamp": "2026-12-10T00:00:00.000Z"
}
```

Contoh respons `503 Service Unavailable` saat salah satu layanan dependensi gagal dijangkau:

```json
{
  "status": "degraded",
  "services": {
    "database": "down",
    "redis": "up"
  },
  "timestamp": "2026-12-10T00:00:00.000Z"
}
```

### Swagger UI dan Spesifikasi OpenAPI (`GET /api/docs` dan `GET /api/docs.json`)

- `GET /api/docs` menyajikan antarmuka Swagger UI interaktif untuk mencoba seluruh endpoint dan skema autentikasi (`bearerAuth` dan `refreshCookie`).
- `GET /api/docs.json` mengembalikan dokumen spesifikasi OpenAPI 3.0.3 berformat JSON yang mencakup seluruh endpoint `/api/v1/health`, `/api/v1/auth/*`, dan `/api/v1/users/*` beserta skema request, response, dan galat.

Lihat [auth.md](./auth.md) untuk kontrak autentikasi dan [ERD.md](../../database/ERD.md) untuk struktur tabel basis data.
