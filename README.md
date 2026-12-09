# Backend RESTful API Manajemen Pengguna (`express-user-management`)

Layanan backend RESTful API berbasis Node.js 20 LTS (`>= 20.19.0`), Express 4, TypeScript 5.6+ (`strict: true`), Prisma 5 (MySQL 8.0), Redis 8, dan OpenAPI 3.0.3 untuk autentikasi sesi JWT, manajemen pengguna berdataset besar (>= 5000 baris), audit trail atomik, ringkasan via stored procedure, serta ekspor CSV streaming.

## Stack Teknologi dan Tooling

| Komponen | Teknologi dan Versi | Peran |
| :--- | :--- | :--- |
| Runtime | Node.js 20 LTS (`>= 20.19.0`, image `node:20-alpine3.21`) | Lingkungan eksekusi layanan dan build container |
| Framework HTTP | Express 4 (`4.22.3`, dependensi `^4.18.2`) | Routing RESTful API dan pipeline middleware |
| Bahasa dan Tipe | TypeScript 5.6+ (`^5.6.0`, terpasang `5.9.2`, `strict: true`) | Pengecekan tipe statis ketat tanpa tipe `any` |
| ORM dan Basis Data | Prisma 5 (`5.22.0`, `^5.15.0`) dan MySQL 8.0 | Migrasi skema, kueri relasional, transaksi audit, dan stored procedure |
| Cache dan Sesi | Redis 8 dengan klien `redis` v4 (`4.7.1`) | Sesi refresh token dan cache daftar/detail pengguna TTL 60 detik |
| Hashing dan Validasi | `bcrypt` v6 (`6.0.0`) dan `zod` v4 (`4.6.7`) | Hashing kata sandi serta validasi fail-fast env dan payload HTTP |
| Runner TypeScript | `tsx` v4 (`4.23.15`) | Mode dev (`tsx watch`) dan eksekusi skrip Prisma, menggantikan `ts-node` serta `ts-node-dev` |
| Seeder Dummy | `@faker-js/faker` v10 (`10.6.0`) | Pembangkitan 5000 akun dummy deterministik secara idempoten |
| Pengujian dan Cakupan | Vitest v4 (`4.1.12`), `@vitest/coverage-v8` (`4.1.12`), Supertest (`7.3.2`) | Unit test, integration test HTTP, dan cakupan kode v8 minimal 80% |
| Linter dan Formatter | ESLint v10 (`10.16.0`) Flat Config ([eslint.config.mjs](./eslint.config.mjs)) dan Prettier v3 (`3.6.2`) | Pemeriksaan aturan statis (`@eslint/js` `10.0.1`, `typescript-eslint` `8.75.0`, `eslint-config-prettier` `10.2.0`, `globals` `17.15.0`) dan format kode |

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
- `src/repositories/`: akses kueri Prisma untuk `users` dan `audit_logs`, eksekusi stored procedure `sp_count_active_users_by_role()`, serta operasi transaksi Redis `MULTI/EXEC` untuk sesi refresh token.

Kebijakan Fine-Grained Access Control (FGAC) diterapkan pada lapisan aplikasi untuk dua peran (`admin` dan `user`) tanpa menambah tabel baru:

- Peran `admin` memiliki seluruh 13 izin manajemen pengguna (`users:list`, `users:summary`, `users:export`, `users:read:any`, `users:read:own`, `users:create`, `users:edit:any`, `users:edit:own`, `users:edit:role`, `users:password:any`, `users:password:own`, `users:delete:any`, `users:restore:any`), dengan larangan menghapus akun miliknya sendiri (`403 Forbidden`), kewajiban verifikasi `confirm_password` saat penghapusan lunak, serta kemampuan memulihkan akun terhapus lunak lewat `POST /api/v1/users/:id/restore`.
- Peran `user` dibatasi pada kepemilikan akun sendiri (`users:read:own`, `users:edit:own`, `users:password:own`) dengan guard field-level `users:edit:role` yang menolak percobaan perubahan `role` pada `PUT` maupun `PATCH` (`403 Forbidden`).

## Prasyarat

- Node.js 20 LTS (`>= 20.19.0`) dan npm
- MySQL 8.0 (basis data `user_management` untuk aplikasi dan `user_management_test` untuk integration test dengan collation case-insensitive `utf8mb4_unicode_ci`)
- Redis 8 (klien `redis` v4; DB index `0` untuk aplikasi dan DB index `1` untuk isolasi integration test)
- Docker dan Docker Compose (opsional untuk orkestrasi container berbasis `node:20-alpine3.21` bersama layanan `local-mysql` dan `local-redis` pada jaringan eksternal `services_default`)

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
| `BCRYPT_ROUNDS` | Tidak | `10` | Jumlah putaran hashing bcrypt (`4` sampai `15`) |
| `SEED_ADMIN_USERNAME` | Seeder | - | Username akun admin awal (minimal 4 karakter) |
| `SEED_ADMIN_PASSWORD` | Seeder | - | Kata sandi akun admin awal (minimal 8 karakter) |
| `SEED_USER_PASSWORD` | Seeder | - | Kata sandi bersama untuk 5000 akun dummy seeder (minimal 8 karakter) |

## Penyiapan Basis Data, Stored Procedure, Seeder, dan SQL Dump

Instal dependensi dan hasilkan Prisma Client terlebih dahulu:

```bash
npm install
npm run prisma:generate
```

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

Skrip `prisma/apply-procedure.ts` dijalankan melalui `tsx` v4 (`4.23.15`) dan mengeksekusi definisi routine lewat `prisma db execute --stdin` agar terhindar dari batasan protokol prepared statement MySQL 1295. Berkas SQL definisi mandiri juga tersedia pada [prisma/stored_procedure.sql](./prisma/stored_procedure.sql).

### 3. Seeder >= 5000 Baris

Isi basis data dengan 1 akun admin dan 5000 akun dummy peran `user` menggunakan `@faker-js/faker` v10 (`10.6.0`) secara idempoten melalui `tsx` v4 (`4.23.15`), dengan hashing `bcrypt` v6 (`6.0.0`) dilakukan sekali di luar loop dan penyisipan per potongan 500 baris:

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

Image produksi pada `Dockerfile` memakai multi-stage build `node:20-alpine3.21`, paket `openssl` untuk query engine Prisma, user non-root `node`, exec-form `CMD`, dan `HEALTHCHECK` menuju `GET /api/v1/health`.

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
npm audit --omit=dev
npm run typecheck
npm run lint
npm run format
npm run build
npm run test:coverage
```

Kedua perintah audit (`npm audit` untuk seluruh dependensi dan `npm audit --omit=dev` untuk dependensi produksi) wajib keluar dengan status 0 dan `0 vulnerabilities`.

Skrip tambahan yang tersedia pada `package.json`:

- `npm run lint` dan `npm run lint:fix` menjalankan ESLint v10 Flat Config (`eslint .` dan `eslint . --fix`) sesuai [eslint.config.mjs](./eslint.config.mjs).
- `npm run format` dan `npm run format:fix` menjalankan Prettier v3 (`3.6.2`) pada `src/**/*.ts`, `prisma/**/*.ts`, dan `tests/**/*.ts` (`*.md` dikecualikan melalui `.prettierignore`).
- `npm run test:unit` untuk menjalankan unit test tanpa ketergantungan MySQL/Redis.
- `npm run test:integration` untuk menjalankan integration test terhadap `user_management_test` dan Redis DB index `1`.
- `npm test` untuk menjalankan seluruh suite Vitest tanpa laporan cakupan.

Konfigurasi Vitest v4 (`4.1.12`) pada [vitest.config.ts](./vitest.config.ts) bersama `@vitest/coverage-v8` (`4.1.12`) menetapkan ambang cakupan minimal `80%` untuk masing-masing metrik `Lines`, `Functions`, `Branches`, dan `Statements` (cakupan aktual terverifikasi: `12` berkas uji, `86` pengujian lulus; `Statements` `98.58%`, `Branches` `90.38%`, `Functions` `97.04%`, `Lines` `98.58%`). Versi Vitest dipertahankan pada cabang `4.x` demi kompatibilitas runtime Node.js 20 LTS (penjelasan pada [docs/KNOWN_ISSUES.md](./docs/KNOWN_ISSUES.md)). Sebelum menjalankan integration test, pastikan basis data uji `user_management_test` telah memiliki skema migrasi dan stored procedure sesuai `TEST_DATABASE_URL`, serta Redis dapat dijangkau pada `TEST_REDIS_URL`.

## Dokumentasi Terkait

- [DEV_LOG.md](./DEV_LOG.md): log aktivitas pengembangan harian bulan aktif.
- [docs/database/ERD.md](./docs/database/ERD.md): diagram relasi entitas, spesifikasi kolom, indeks B-Tree, dan stored procedure.
- [docs/api/STANDARDIZATION.md](./docs/api/STANDARDIZATION.md): standar RESTful API, amplop respons/galat, header, FGAC, paginasi, dan cache Redis.
- [docs/api/contracts/auth.md](./docs/api/contracts/auth.md): kontrak endpoint `/api/v1/auth/*` beserta diagram rotasi refresh token dan reuse detection.
- [docs/api/contracts/users.md](./docs/api/contracts/users.md): kontrak endpoint `/api/v1/users/*` (termasuk filter `status` dan `/restore`), `/api/v1/health`, dan `/api/docs*`.
- [docs/KNOWN_ISSUES.md](./docs/KNOWN_ISSUES.md): katalog kendala teknis MySQL, Prisma, Redis, Vitest, interoperabilitas ESM/CommonJS, dan mitigasinya.
