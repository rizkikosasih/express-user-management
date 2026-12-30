# Standar API RESTful

Dokumen ini menetapkan konvensi jalur URI, versi API, semantik HTTP, amplop respons, penanganan galat, autentikasi, otorisasi FGAC, paginasi, caching Redis, serta proteksi transport pada layanan backend `express-user-management`.

## 1. Base URL, Konvensi URI, dan Versi

Seluruh endpoint bisnis berada di bawah prefiks versi mayor `/api/v1/*`. Nama koleksi memakai kata benda jamak huruf kecil (`/api/v1/users`), sedangkan operasi sesi dan pemeriksaan kesehatan layanan menggunakan prefiks `/api/v1/auth/*` dan `/api/v1/health`.

Dokumen spesifikasi OpenAPI 3.0.3 tersaji di `/api/docs` (Swagger UI) dan `/api/docs.json` (JSON mentah). Kedua jalur tersebut tidak memakai prefiks versi karena mencakup keseluruhan spesifikasi layanan.

| Lingkungan | Base URL API | Dokumentasi Swagger UI | Spesifikasi OpenAPI JSON |
| :--- | :--- | :--- | :--- |
| Docker Compose (host loopback) | `http://127.0.0.1:4040/api/v1` | `http://127.0.0.1:4040/api/docs` | `http://127.0.0.1:4040/api/docs.json` |
| Pengembangan lokal (`npm run dev`) | `http://127.0.0.1:4000/api/v1` | `http://127.0.0.1:4000/api/docs` | `http://127.0.0.1:4000/api/docs.json` |

Kebijakan kompatibilitas versi: penghapusan field respons, perubahan tipe data, atau perubahan field opsional menjadi wajib tidak dilakukan pada `/api/v1`. Perubahan yang memutus kontrak klien mengharuskan penerbitan versi mayor baru.

## 2. Semantik Metode HTTP dan Kode Status

### Metode HTTP

| Metode | Kegunaan | Idempoten | Kode Status Sukses |
| :--- | :--- | :---: | :--- |
| `GET` | Membaca resource, daftar terpaginasi, ringkasan, atau aliran ekspor CSV | Ya | `200 OK` |
| `POST` | Membuat resource baru, memulihkan akun, atau menjalankan aksi autentikasi sesi | Tidak | `201 Created` (dengan header `Location`), `200 OK` (`/login`, `/refresh`, `/restore`), `204 No Content` (`/logout`) |
| `PUT` | Mengganti profil secara utuh atau mengganti kata sandi | Ya | `200 OK` (profil), `204 No Content` (kata sandi) |
| `PATCH` | Mengubah sebagian field profil pengguna | Tidak | `200 OK` |
| `DELETE` | Menghapus lunak pengguna (`deleted_at`) | Ya | `204 No Content` |

### Daftar Kode Status Galat

| Status HTTP | Struktur Pesan | Kapan Digunakan |
| :--- | :--- | :--- |
| `400 Bad Request` | `{ "message": "Invalid Input", "validations": { ... } }` | Validasi Zod pada `params`, `query`, atau `body` gagal, atau `confirm_password` admin tidak cocok saat hapus pengguna |
| `400 Bad Request` | `{ "message": "Bad Request" }` | Payload JSON rusak (malformed syntax) atau permintaan tidak dapat diproses secara sintaksis |
| `401 Unauthorized` | `{ "message": "username atau password salah" }` | Kredensial login salah, pengguna tidak ditemukan, atau akun sudah dihapus lunak |
| `401 Unauthorized` | `{ "message": "Unauthorized" }` | Header `Authorization` kosong/tidak sah, JWT kedaluwarsa, token salah tipe, sesi refresh tidak ditemukan, atau reuse token terdeteksi |
| `403 Forbidden` | `{ "message": "Forbidden" }` | Peran tidak memiliki permission FGAC, akses data milik pengguna lain tanpa izin `*:any`, percobaan eskalasi `role`, atau admin mencoba menghapus akun sendiri |
| `404 Not Found` | `{ "message": "User tidak ditemukan" }` | ID pengguna tidak ditemukan atau sudah berstatus dihapus lunak |
| `404 Not Found` | `{ "message": "Resource tidak ditemukan" }` | Jalur endpoint tidak terdaftar pada router aplikasi |
| `409 Conflict` | `{ "message": "Username sudah digunakan" }` atau `{ "message": "Pengguna sudah dalam status aktif" }` | Konflik keunikan kolom `username` (termasuk terhadap akun terhapus lunak) atau pemulihan terhadap pengguna yang masih aktif |
| `429 Too Many Requests` | `{ "message": "Terlalu banyak permintaan, coba lagi nanti" }` | Melebihi kuota rate limiter per IP |
| `500 Internal Server Error` | `{ "message": "Internal Server Error" }` | Galat internal tak terduga; detail stack trace dan SQL dicatat di log server, tidak dikirim ke klien |
| `503 Service Unavailable` | `{ "status": "degraded", "services": { ... }, "timestamp": "..." }` | Hanya pada `GET /api/v1/health` ketika MySQL atau Redis gagal dijangkau |

## 3. Konvensi Header dan Format Data

Header permintaan yang dipakai layanan:

- `Content-Type: application/json` untuk seluruh body JSON, dengan batas ukuran maksimum `100kb`.
- `Authorization: Bearer <access-token>` wajib dikirim pada seluruh endpoint di bawah `/api/v1/users/*`.
- `X-Request-Id` bersifat opsional (menerima pola `^[a-zA-Z0-9_-]{1,64}$`). Apabila tidak dikirim atau formatnya di luar pola, middleware menerbitkan UUID baru dan mengembalikannya lewat header respons `X-Request-Id`.
- `Cookie: refresh_token=<token>` digunakan oleh klien browser pada `POST /api/v1/auth/refresh` dan `POST /api/v1/auth/logout`.

Header respons yang diterapkan secara konsisten:

- `Content-Type: application/json; charset=utf-8` untuk respons JSON, atau `text/csv; charset=utf-8` disertai `Content-Disposition: attachment; filename="users-export.csv"` pada `GET /api/v1/users/export`.
- `Location: /api/v1/users/<id>` pada respons `201 Created` pembuatan pengguna.
- `X-Request-Id` pada setiap respons untuk pelacakan korelasi log terstruktur Winston.
- Header standar `RateLimit` dan `RateLimit-Policy` (`draft-7`, tanpa legacy header `X-RateLimit-*`).
- Header proteksi HTTP bawaan `helmet` (disertai penonaktifan `X-Powered-By`; CSP dilonggarkan khusus pada `/api/docs` untuk aset Swagger UI sedangkan seluruh rute `/api/v1/*` memakai konfigurasi ketat default).

Seluruh stempel waktu pada payload JSON maupun kolom ekspor CSV memakai format ISO 8601 UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`). Parameter filter tanggal `createdFrom` dan `createdTo` menerima timestamp ISO 8601 lengkap atau format tanggal `YYYY-MM-DD` (otomatis diperluas menjadi `T00:00:00.000Z` untuk `createdFrom` dan `T23:59:59.999Z` untuk `createdTo`).

## 4. Amplop Respons dan Amplop Galat

Respons resource tunggal membungkus objek di dalam kunci `data`:

```json
{
  "data": {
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
```

Respons koleksi terpaginasi menyertakan array `data` dan objek `meta`:

```json
{
  "data": [],
  "meta": {
    "totalData": 5001,
    "totalPage": 501,
    "currentPage": 1,
    "perPage": 10
  }
}
```

Amplop galat validasi input (`400 Bad Request`):

```json
{
  "message": "Invalid Input",
  "validations": {
    "username": "username minimal 4 karakter",
    "confirm_password": "confirm_password harus sama dengan password"
  }
}
```

Amplop galat umum (`400`, `401`, `403`, `404`, `409`, `429`, `500`):

```json
{
  "message": "Forbidden"
}
```

## 5. Autentikasi JWT dan Kebijakan Otorisasi FGAC

Access token berlaku 60 menit, memuat `familyId`, dan ditandatangani memakai `JWT_SECRET`. Pada setiap permintaan yang memerlukan autentikasi, middleware memeriksa keluarga sesi di Redis. Token tanpa `familyId` atau dengan keluarga yang sudah dicabut ditolak dengan `401 Unauthorized`. Jika Redis terputus, pemeriksaan sesi langsung gagal dengan `500 Internal Server Error` karena `disableOfflineQueue` aktif.

Refresh token berlaku 7 hari, memuat `jti` dan `familyId`, serta ditandatangani memakai `JWT_REFRESH_SECRET` yang wajib berbeda dari `JWT_SECRET`. Token dikirim melalui cookie `refresh_token` (`HttpOnly`, `SameSite=Lax`, `Path=/api/v1/auth`, `Secure` aktif di `production`). Skrip Lua merotasi token sekali pakai secara atomik dan mencabut keluarga sesi jika token lama dipakai ulang.

Otorisasi menggabungkan peran (`admin` dan `user`) dengan kebijakan Fine-Grained Access Control (FGAC) yang didefinisikan pada [permissions.ts](../../src/config/permissions.ts):

| Permission | `admin` | `user` | Cakupan Akses |
| :--- | :---: | :---: | :--- |
| `users:list` | Ya | Tidak | Mengakses daftar pengguna terpaginasi |
| `users:summary` | Ya | Tidak | Mengakses ringkasan jumlah pengguna aktif per peran |
| `users:export` | Ya | Tidak | Mengunduh ekspor CSV streaming |
| `users:read:any` | Ya | Tidak | Melihat detail akun pengguna mana pun |
| `users:read:own` | Ya | Ya | Melihat detail akun sendiri (`params.id === actor.id`) |
| `users:create` | Ya | Tidak | Membuat pengguna baru |
| `users:edit:any` | Ya | Tidak | Mengubah profil pengguna mana pun |
| `users:edit:own` | Ya | Ya | Mengubah profil sendiri (`params.id === actor.id`) |
| `users:edit:role` | Ya | Tidak | Mengubah nilai kolom `role` (mencegah eskalasi peran) |
| `users:password:any` | Ya | Tidak | Mengubah kata sandi pengguna mana pun |
| `users:password:own` | Ya | Ya | Mengubah kata sandi sendiri (`params.id === actor.id`) |
| `users:delete:any` | Ya | Tidak | Menghapus lunak pengguna lain (penghapusan diri sendiri ditolak `403`) |
| `users:restore:any` | Ya | Tidak | Memulihkan pengguna berstatus terhapus lunak (`deleted_at = null`) |

## 6. Kebijakan Kompleksitas Kata Sandi, Paginasi, Pengurutan, dan Caching Redis

Kebijakan kompleksitas kata sandi mewajibkan panjang `8` sampai `100` karakter serta minimal 1 huruf besar (`A-Z`), 1 huruf kecil (`a-z`), 1 angka (`0-9`), dan 1 simbol (`[^A-Za-z0-9]`). Aturan ini ditegakkan pada `POST /api/v1/users` dan `PUT /api/v1/users/:id/password`, sedangkan `POST /api/v1/auth/login` dan verifikasi `confirm_password` pada `DELETE /api/v1/users/:id` tetap menerima panjang minimal `8` sampai `100` karakter agar akun lama/seeder tidak terkunci.

Daftar pengguna menerapkan offset-based pagination dengan parameter `page` (bilangan bulat minimal `1`, default `1`), `limit` (bilangan bulat `1` sampai `100`, default `10`), serta filter status `status` (`active`, `deleted`, atau `all`; default `active`).

Pengurutan hanya menerima kolom dalam allowlist (`id`, `username`, `name`, `role`, `created_at`, `updated_at`; default `created_at`) dengan arah `asc` atau `desc` (default `desc`). Untuk kolom selain `id`, kueri menambahkan tie-breaker deterministik berdasarkan `id` dengan arah yang sama agar urutan antar indeks paginasi tetap konsisten.

Layanan menerapkan cache Redis ber-TTL 60 detik pada dua titik baca utama:

- Daftar pengguna (`GET /api/v1/users`) memakai counter versi `users:list:version` dan kunci `users:list:v<version>:<sha256-query>` (hash menyertakan parameter `status` untuk mencegah tabrakan cache antar filter status).
- Detail pengguna (`GET /api/v1/users/:id`) memakai kunci `users:detail:<id>`.

Setiap mutasi (`POST /users`, `PUT`, `PATCH`, `PUT /password`, `DELETE`, `POST /restore`) menginvalidasi cache secara O(1) dengan `INCR users:list:version` dan `DEL users:detail:<id>` tanpa menjalankan perintah pemindaian global `KEYS *`.

## 7. Proteksi Transport, Rate Limiting, dan Logging

- Kebijakan CORS mengizinkan origin secara eksplisit dari daftar `CORS_ORIGIN` (dipisahkan koma, tanpa wildcard `*`) dengan `credentials: true`.
- Batas laju bawaan ialah `RATE_LIMIT_MAX=100` permintaan per `RATE_LIMIT_WINDOW_MS=600000` (10 menit) untuk setiap IP. `TRUST_PROXY_HOPS` bernilai `0` secara bawaan. Isi `1` jika Express berada di balik satu Nginx. Jika nilainya melebihi jumlah proxy nyata, IP klien bisa dipalsukan.
- Logger Winston menulis JSON terstruktur berisi `requestId`, `method`, `path`, `statusCode`, `durationMs`, dan `ip`. Header `Authorization`, nilai cookie, dan kata sandi tidak pernah ditulis ke log.

Rincian payload dan skenario respons per domain tersedia pada [auth.md](./contracts/auth.md) dan [users.md](./contracts/users.md), sedangkan struktur skema data dicatat pada [ERD.md](../database/ERD.md).
