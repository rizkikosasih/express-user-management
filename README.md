# Backend RESTful API Manajemen Pengguna (`express-user-management`)

![Pratinjau layanan REST API manajemen pengguna](./docs/og-image.png)

Layanan REST API untuk manajemen pengguna dengan autentikasi JWT, pencatatan audit dalam transaksi, ringkasan lewat stored procedure, dan ekspor CSV streaming.

## Stack Teknologi dan Tooling

| Komponen | Teknologi dan Versi | Peran |
| :--- | :--- | :--- |
| Runtime | Node.js 24 LTS (minimal `24.15.0`, image `node:24-alpine3.24`) | Menjalankan layanan dan membangun image |
| Framework HTTP | Express 5 (`^5.3.0`) dan OpenAPI 3.0.3 | Rute, middleware, dan dokumentasi API |
| Bahasa dan Tipe | TypeScript 6.0 (`~6.0.3`, `strict: true`) | Pemeriksaan tipe statis |
| ORM dan Basis Data | Prisma `^7.10.1` dengan `@prisma/adapter-mariadb` `^7.10.1`, MySQL 8.0 | Migrasi, kueri, transaksi audit, dan stored procedure |
| Cache dan Sesi | Redis 8 dengan klien `redis` 6 (`^6.4.0`) | Penyimpanan sesi dan cache daftar/detail pengguna selama 60 detik |
| Hashing dan Validasi | `bcrypt` `^6.0.0` dan `zod` `^4.6.7` | Hashing kata sandi dan validasi variabel lingkungan serta permintaan HTTP |
| Runner TypeScript | `tsx` `^4.23.18` | Mode pengembangan dan eksekusi skrip Prisma |
| Seeder Dummy | `@faker-js/faker` `^10.6.0` | Membuat 5000 akun dummy secara deterministik dan idempoten |
| Pengujian dan Cakupan | Vitest 5 dan `@vitest/coverage-v8` (`^5.1.2`), Supertest (`^7.3.2`) | Unit test, integration test HTTP, dan pengukuran cakupan |
| Linter dan Formatter | ESLint `^10.17.0` ([eslint.config.mjs](./eslint.config.mjs)) dan Prettier `^3.10.3` | Pemeriksaan kode (`@eslint/js` `^10.0.1`, `typescript-eslint` `^8.79.0`, `eslint-config-prettier` `^10.2.0`, `globals` `^17.15.1`) dan pemeriksaan format |

## Arsitektur Berlapis dan Otorisasi FGAC

Aplikasi memisahkan inisialisasi router Express (`src/app.ts`) dari proses jaringan (`src/server.ts`) agar mudah diuji melalui Supertest tanpa membuka port TCP. Alur permintaan bergerak searah melintasi lima lapisan dengan injeksi kelas konkret (tanpa abstraksi interface 1:1):

```mermaid
flowchart LR
  Client["Klien (React SPA / API)"] --> MW["Middleware (Request-ID, Helmet, CORS, Rate Limit, Auth, Validate, FGAC)"]
  MW --> Routes["Routes (/api/v1/auth, /api/v1/users)"]
  Routes --> Controllers["Controllers (HTTP Parsing & Response)"]
  Controllers --> Services["Services (AuthService, UserService, AuditService)"]
  Services --> Repos["Repositories (AuthRepository, UserRepository, AuditRepository)"]
  Repos --> Store["MySQL 8.0 & Redis 8"]
```

Pembagian tanggung jawab antar lapisan pada `src/`:

- `src/config/`: validasi variabel lingkungan fail-fast memakai Zod v4 (`env.ts`), matriks izin FGAC (`permissions.ts`), dan dokumen OpenAPI 3.0.3 (`swagger.ts`).
- `src/middlewares/`: korelasi `X-Request-Id` dengan logger Winston JSON, pembatasan laju per IP, verifikasi JWT akses, validasi skema Zod v4 (`params`, `query`, `body`), guard FGAC (`authorize`), dan pemetaan galat terpusat (`errorMiddleware`).
- `src/routes/` dan `src/controllers/`: pendaftaran rute `/api/v1/*`, pembungkus async (`asyncHandler`), pembacaan cookie/body, serta pembentukan kode status dan header HTTP (`Location`, `Set-Cookie`, `Content-Disposition`).
- `src/services/`: orkestrasi autentikasi (rotasi refresh token dan reuse detection), caching daftar/detail pengguna di Redis TTL 60 detik dengan invalidasi O(1), kebijakan kompleksitas kata sandi pada pembuatan user dan penggantian kata sandi, filter status aktif/terhapus/semua, pemulihan akun terhapus lunak (`RESTORE`), transaksi atomik bersama `AuditService`, serta aliran ekspor CSV per potongan 500 baris.
- `src/repositories/`: kueri Prisma untuk `users` dan `audit_logs`, pemanggilan stored procedure `sp_count_active_users_by_role()` lewat driver MariaDB, serta operasi sesi di Redis.

Access token memuat `familyId`. Middleware memeriksa keluarga sesi di Redis pada setiap permintaan yang memerlukan autentikasi. Refresh token hanya bisa dipakai sekali. Skrip Lua merotasi token secara atomik dan mencabut keluarga sesi jika token lama dipakai ulang.

Saat pengguna mengganti kata sandinya sendiri, hanya sesi yang sedang dipakai yang tetap aktif. Saat admin mengganti kata sandi pengguna lain atau menghapus akunnya, semua sesi pengguna tersebut dicabut. Jika pencabutan di Redis gagal, transaksi MySQL dibatalkan. Saat koneksi Redis putus, permintaan yang perlu memeriksa atau mengubah sesi langsung gagal dengan `500` karena `disableOfflineQueue` aktif.

Kebijakan Fine-Grained Access Control (FGAC) diterapkan pada lapisan aplikasi untuk dua peran (`admin` dan `user`) tanpa menambah tabel baru:

- Peran `admin` memiliki seluruh 13 izin manajemen pengguna (`users:list`, `users:summary`, `users:export`, `users:read:any`, `users:read:own`, `users:create`, `users:edit:any`, `users:edit:own`, `users:edit:role`, `users:password:any`, `users:password:own`, `users:delete:any`, `users:restore:any`), dengan larangan menghapus akun miliknya sendiri (`403 Forbidden`), kewajiban verifikasi `confirm_password` saat penghapusan lunak, serta kemampuan memulihkan akun terhapus lunak lewat `POST /api/v1/users/:id/restore`.
- Peran `user` dibatasi pada kepemilikan akun sendiri (`users:read:own`, `users:edit:own`, `users:password:own`) dengan guard field-level `users:edit:role` yang menolak percobaan perubahan `role` pada `PUT` maupun `PATCH` (`403 Forbidden`).

## Prasyarat

- Node.js 24 LTS (minimal `24.15.0`) dan npm
- MySQL 8.0 (basis data `user_management` untuk aplikasi dan `user_management_test` untuk integration test dengan collation case-insensitive `utf8mb4_unicode_ci`)
- Redis 8 (DB `0` untuk aplikasi, DB `1` untuk integration test)
- Docker dan Docker Compose (opsional untuk menjalankan image `node:24-alpine3.24` bersama layanan `local-mysql` dan `local-redis` pada jaringan eksternal `services_default`)

## Konfigurasi `.env` dan Pemetaan Port

Salin berkas templat `.env.example` menjadi `.env`, lalu isi seluruh kredensial lokal. Berkas `.env` masuk ke `.gitignore` dan tidak boleh di-commit ke repositori.

```bash
cp .env.example .env
```

Pemetaan port antar mode eksekusi:

- Docker Compose (orkestrator root workspace): port host terikat pada loopback `127.0.0.1` dengan `BACKEND_PORT=4040` menuju port container `4000`, serta `FRONTEND_PORT=3040` menuju port container `3000`.
- Mode lokal (`npm run dev`): proses Express mendengarkan langsung pada nilai `PORT` di `.env` (default `4000`, `http://127.0.0.1:4000`).

Aplikasi memvalidasi seluruh variabel lingkungan secara fail-fast saat startup melalui `src/config/env.ts`:

| Variabel | Wajib | Default | Keterangan |
| :--- | :---: | :--- | :--- |
| `NODE_ENV` | Tidak | `development` | Salah satu dari `development`, `test`, atau `production` |
| `PORT` | Tidak | `4000` | Port internal server Express |
| `DATABASE_URL` | Ya | - | URI MySQL (`mysql://...`) menuju basis data utama `user_management` |
| `TEST_DATABASE_URL` | Pengujian | - | URI MySQL terisolasi menuju `user_management_test` untuk integration test |
| `REDIS_URL` | Ya | - | URI Redis (`redis://...` atau `rediss://...`), DB `0` untuk aplikasi |
| `TEST_REDIS_URL` | Pengujian | - | URI Redis DB `1` untuk isolasi integration test |
| `JWT_SECRET` | Ya | - | Kunci access token (minimal 32 karakter, masa berlaku 60 menit) |
| `JWT_REFRESH_SECRET` | Ya | - | Kunci refresh token (minimal 32 karakter, wajib berbeda dari `JWT_SECRET`, masa berlaku 7 hari) |
| `CORS_ORIGIN` | Ya | - | Daftar origin `http`/`https` dipisahkan koma tanpa wildcard (contoh: `http://localhost:3040,http://127.0.0.1:3040`) |
| `RATE_LIMIT_WINDOW_MS` | Tidak | `600000` | Jendela waktu pembatasan laju dalam milidetik (10 menit) |
| `RATE_LIMIT_MAX` | Tidak | `100` | Jumlah permintaan maksimum per IP dalam satu jendela waktu |
| `TRUST_PROXY_HOPS` | Tidak | `0` | Jumlah proxy tepercaya di depan Express. Isi `1` jika hanya ada satu Nginx. Nilai yang melebihi jumlah proxy nyata memungkinkan pemalsuan IP klien. |
| `BCRYPT_ROUNDS` | Tidak | `10` | Jumlah putaran hashing bcrypt (`4` sampai `15`) |
| `SEED_ADMIN_USERNAME` | Seeder | - | Username akun admin awal (minimal 4 karakter) |
| `SEED_ADMIN_PASSWORD` | Seeder | - | Kata sandi akun admin awal (minimal 8 karakter) |
| `SEED_USER_PASSWORD` | Seeder | - | Kata sandi bersama untuk 5000 akun dummy seeder (minimal 8 karakter) |

## Penyiapan Basis Data, Stored Procedure, Seeder, dan SQL Dump

Setelah clone, instal dependensi dan hasilkan Prisma Client:

```bash
npm ci
npx prisma generate
```

Prisma Client dihasilkan di `src/generated/prisma` dan tidak masuk Git. `npm run dev` menjalankan `prisma generate` otomatis lewat skrip `predev`. Prisma CLI membaca `DATABASE_URL` dan lokasi skema dari `prisma.config.ts`.

### 1. Migrasi Prisma

Jalankan migrasi pada lingkungan pengembangan lokal:

```bash
npm run prisma:migrate
```

Untuk lingkungan produksi, container, atau CI (termasuk penyiapan `user_management_test`), terapkan migrasi tanpa membuat berkas migrasi baru:

```bash
npm run prisma:migrate:deploy
```

### 2. Pemasangan Stored Procedure `sp_count_active_users_by_role`

Pasang stored procedure yang digunakan oleh `GET /api/v1/users/summary`:

```bash
npm run db:procedure
```

Skrip `prisma/apply-procedure.ts` dijalankan melalui `tsx` v4 (`^4.23.18`) dan mengeksekusi definisi routine lewat `prisma db execute --stdin` agar terhindar dari batasan protokol prepared statement MySQL 1295. Berkas SQL definisi mandiri juga tersedia pada [prisma/stored_procedure.sql](./prisma/stored_procedure.sql).

### 3. Seeder >= 5000 Baris

Isi basis data dengan 1 akun admin dan 5000 akun dummy peran `user` menggunakan `@faker-js/faker` v10 (`10.6.0`) secara idempoten melalui `tsx` v4 (`^4.23.18`), dengan hashing `bcrypt` v6 (`6.0.0`) dilakukan sekali di luar loop dan penyisipan per potongan 500 baris:

```bash
npm run seed
```

### 4. Generator dan Impor `prisma/dump.sql`

Buat ulang berkas `prisma/dump.sql` yang memuat struktur tabel `users`, `audit_logs`, seluruh indeks, relasi foreign key, serta routine `sp_count_active_users_by_role` tanpa klausa `DEFINER` dan tanpa kredensial:

```bash
npm run db:dump
```

Untuk mengimpor berkas `prisma/dump.sql` ke basis data MySQL 8.0 target secara mandiri:

```bash
mysql --host=127.0.0.1 --port=3306 --user=DB_USER -p user_management < prisma/dump.sql
```

## Menjalankan Aplikasi

Mode pengembangan lokal dengan auto-reload melalui `tsx watch`:

```bash
npm run dev
```

Mode produksi lokal setelah kompilasi TypeScript:

```bash
npm run build
npm start
```

Untuk menjalankan via Docker Compose (dari direktori induk `workspace-user-management`):

```bash
docker compose config
docker compose build backend
docker compose -f docker-compose.yml build backend
docker compose up -d
```

`Dockerfile` memakai `node:24-alpine3.24` untuk tahap build dan produksi. Tahap build memasang `openssl` dan menjalankan `npx prisma generate` sebelum kompilasi. Image produksi menjalankan layanan sebagai pengguna `node` dan memeriksa `GET /api/v1/health`.

## Versi API (`/api/v1`) dan Akses Dokumentasi Swagger

Seluruh endpoint bisnis berada di bawah prefiks versi mayor `/api/v1` (`/api/v1/auth/*`, `/api/v1/users/*`, dan `/api/v1/health`) guna menjaga kompatibilitas mundur konsumen API. Rute publik dokumentasi OpenAPI 3.0.3 tersedia pada:

- Swagger UI (Docker): `http://127.0.0.1:4040/api/docs`
- OpenAPI JSON (Docker): `http://127.0.0.1:4040/api/docs.json`
- Swagger UI (lokal `npm run dev`): `http://127.0.0.1:4000/api/docs`
- OpenAPI JSON (lokal `npm run dev`): `http://127.0.0.1:4000/api/docs.json`
- Pemeriksaan kesehatan layanan: `GET /api/v1/health`

## Kualitas Kode, Audit Dependensi, Build, dan Pengujian

Seluruh skrip verifikasi dapat dijalankan dari root repositori `express-user-management`:

```bash
npm audit
npm audit --omit=dev --audit-level=high
npm run typecheck
npm run lint
npm run format
npm run build
npm run test:coverage
```

Push ke `main` dan pull request dengan tujuan `main` menjalankan pemeriksaan CI `verifikasi`. Temuan audit dependensi produksi tingkat tinggi atau lebih berat menahan penggabungan PR. Audit penuh mingguan hanya melaporkan temuan.

Skrip tambahan yang tersedia pada `package.json`:

- `npm run lint` dan `npm run lint:fix` menjalankan ESLint v10 Flat Config (`eslint .` dan `eslint . --fix`) sesuai [eslint.config.mjs](./eslint.config.mjs).
- `npm run format` dan `npm run format:fix` menjalankan Prettier pada `src/**/*.ts`, `prisma/**/*.ts`, dan `tests/**/*.ts`. `.prettierignore` mengecualikan Markdown dan berkas hasil generasi Prisma.
- `npm run test:unit` untuk menjalankan unit test tanpa ketergantungan MySQL/Redis.
- `npm run test:integration` untuk menjalankan integration test terhadap `user_management_test` dan Redis DB index `1`.
- `npm test` untuk menjalankan seluruh suite Vitest tanpa laporan cakupan.

[vitest.config.ts](./vitest.config.ts) menetapkan ambang cakupan 80% untuk baris, fungsi, cabang, dan pernyataan. Sebelum menjalankan integration test, terapkan migrasi dan pasang stored procedure pada `user_management_test` sesuai `TEST_DATABASE_URL`. Pastikan Redis dapat dijangkau pada `TEST_REDIS_URL`.

## Dokumentasi Terkait

- [docs/database/ERD.md](./docs/database/ERD.md): diagram relasi entitas, spesifikasi kolom, indeks B-Tree, dan stored procedure.
- [docs/api/STANDARDIZATION.md](./docs/api/STANDARDIZATION.md): standar RESTful API, amplop respons/galat, header, FGAC, paginasi, dan cache Redis.
- [docs/api/contracts/auth.md](./docs/api/contracts/auth.md): kontrak endpoint `/api/v1/auth/*` beserta diagram rotasi refresh token dan reuse detection.
- [docs/api/contracts/users.md](./docs/api/contracts/users.md): kontrak endpoint `/api/v1/users/*` (termasuk filter `status` dan `/restore`), `/api/v1/health`, dan `/api/docs*`.
- [docs/KNOWN_ISSUES.md](./docs/KNOWN_ISSUES.md): kendala teknis yang diketahui dan penanganannya.
