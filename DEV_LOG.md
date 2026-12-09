# Log Pengembangan Harian (`DEV_LOG.md`)

Catatan aktivitas teknis harian untuk repositori `express-user-management` pada bulan aktif (Desember 2026).

## 2026-12-10

Branch aktif: `feat/implementasi-backend-user-management`

### Basis Data, Migrasi, Stored Procedure, Seeder, dan SQL Dump

- Menjalankan `npx prisma generate` dan menerapkan migrasi awal Prisma (`prisma/migrations/20261209171811_init/migration.sql`) pada basis data `user_management` dan `user_management_test` dengan tabel `users`, tabel `audit_logs`, enum `Role`, foreign key `audit_logs_actor_id_fkey`, serta indeks B-Tree.
- Menyesuaikan `prisma/apply-procedure.ts` agar memasang `sp_count_active_users_by_role` melalui `prisma db execute --stdin --schema prisma/schema.prisma` dengan resolusi nama basis data aktif via `SELECT DATABASE()`. Pendekatan ini menyelesaikan galat MySQL kode `1295` pada protokol prepared statement sekaligus mendukung eksekusi langsung ke `user_management_test` dari suite integration test.
- Menjalankan seeder idempoten `npm run seed` (`prisma/seed.ts`) pada `user_management` dan memverifikasi hasil `CALL sp_count_active_users_by_role()` berjumlah `1` admin dan `5000` pengguna dummy aktif.
- Menghasilkan `prisma/dump.sql` melalui `npm run db:dump` (`scripts/db-dump.sh`) berisi DDL tabel, indeks, relasi, dan routine `sp_count_active_users_by_role` tanpa klausa `DEFINER` dan tanpa kredensial.

### Layanan Backend RESTful API

- Menetapkan fondasi aplikasi Express + TypeScript (`strict: true`, tanpa tipe `any`) dengan validasi variabel lingkungan fail-fast Zod (`src/config/env.ts`), matriks izin FGAC 12 permission (`src/config/permissions.ts`), logger Winston JSON berkorelasi `X-Request-Id`, proteksi `helmet`, CORS allowlist dengan `credentials: true`, rate limiter per IP, serta penanganan galat terpusat (`src/middlewares/error.middleware.ts`).
- Menerapkan autentikasi `/api/v1/auth` (login, refresh, logout) dengan pemisahan kunci `JWT_SECRET` (60 menit) dan `JWT_REFRESH_SECRET` (7 hari), pengiriman refresh token via cookie `HttpOnly` (fallback `body.refreshToken` pada `/refresh` dan `/logout`), rotasi atomik Redis (`MULTI/EXEC`), dan pencabutan keluarga sesi saat reuse token lama terdeteksi.
- Menerapkan manajemen pengguna `/api/v1/users` (daftar terpaginasi, ringkasan stored procedure, ekspor CSV streaming 500 baris per potongan dengan sanitasi CSV Formula Injection, detail, pembuatan, penggantian utuh `PUT`, mutasi parsial `PATCH`, ubah kata sandi, dan penghapusan lunak disertai verifikasi `confirm_password` admin), dilengkapi cache Redis TTL 60 detik dengan invalidasi O(1) dan pencatatan `audit_logs` atomik.
- Menyediakan pemeriksaan kesehatan `GET /api/v1/health` serta dokumentasi OpenAPI 3.0.3 pada `GET /api/docs` dan `GET /api/docs.json`.

### Dokumentasi Repositori dan Kontrak API

- Menyusun [README.md](./README.md) mencakup arsitektur berlapis, kebijakan FGAC, prasyarat, konfigurasi `.env` dan port (`4040`/`3040`), alur migrasi/stored procedure/seeder/SQL dump, akses Swagger, versi `/api/v1`, serta perintah verifikasi dan pengujian.
- Menyusun [docs/database/ERD.md](./docs/database/ERD.md) berisi diagram ERD Mermaid, rincian kolom fisik, indeks B-Tree, transaksi audit, dan definisi stored procedure.
- Menyusun [docs/api/STANDARDIZATION.md](./docs/api/STANDARDIZATION.md), [docs/api/contracts/auth.md](./docs/api/contracts/auth.md), dan [docs/api/contracts/users.md](./docs/api/contracts/users.md) sebagai referensi kontrak RESTful API.
- Menyusun [docs/KNOWN_ISSUES.md](./docs/KNOWN_ISSUES.md) untuk mendokumentasikan perilaku kunci posisional `f0`/`f1` + `BigInt` Prisma pada stored procedure MySQL, kebijakan `@unique` username pada soft delete, perilaku `contains` case-insensitive MySQL, penghapusan klausa `DEFINER`, pengaturan cookie lintas origin, serta mitigasi galat MySQL `1295`.

### Remediasi Kerentanan Dependensi, Migrasi Zod v4, dan ESLint 10 Flat Config

- Meremediasi seluruh 37 kerentanan npm (1 low, 12 moderate, 18 high, 6 critical; 13 produksi dan 24 pengembangan) hingga `npm audit` dan `npm audit --omit=dev` mencatat `0 vulnerabilities` (exit 0) tanpa menggunakan `--force`.
- Memperbarui paket produksi dan pengembangan pada [package.json](./package.json) serta `package-lock.json`: `express` ke `4.22.3` (`^4.18.2`), `bcrypt` ke `6.0.0` (`^6.0.0`), `zod` ke `4.6.7` (`^4.6.7`), `vitest` dan `@vitest/coverage-v8` ke `4.1.12` (`^4.1.12`), `@faker-js/faker` ke `10.6.0` (`^10.6.0`), serta mengganti `ts-node` dan `ts-node-dev` dengan `tsx` `4.23.15` (`^4.23.15`) untuk skrip `dev`, `db:procedure`, dan `seed`.
- Memigrasikan skema validasi Zod v3 ke Zod v4 pada [src/config/env.ts](./src/config/env.ts), [src/utils/validation.ts](./src/utils/validation.ts), [src/middlewares/validate.middleware.ts](./src/middlewares/validate.middleware.ts), dan [tests/unit/middlewares/auth-rbac-error.test.ts](./tests/unit/middlewares/auth-rbac-error.test.ts) dengan mengganti `required_error`/`invalid_type_error` ke opsi `error`, `z.ZodIssueCode.custom` ke `'custom'`, menyederhanakan generik `z.ZodType`, dan menormalisasi `issue.path.map(String).join('.')` sambil mempertahankan seluruh pesan galat Bahasa Indonesia dan kontrak respons `{ message: "Invalid Input", validations }`.
- Memigrasikan linter dari `.eslintrc.js` (ESLint 8, berkas dihapus) ke ESLint 10 (`10.16.0`) Flat Config pada [eslint.config.mjs](./eslint.config.mjs) memakai `@eslint/js` (`10.0.1`), `typescript-eslint` (`8.75.0`), `eslint-config-prettier` (`10.2.0`), dan `globals` (`17.15.0`) dengan penegakan `@typescript-eslint/no-explicit-any: "error"` serta skrip `lint` (`eslint .`) dan `lint:fix` (`eslint . --fix`).
- Memverifikasi seluruh pemeriksaan pascaremediasi: `npm audit` (0 kerentanan), `npm audit --omit=dev` (0 kerentanan), `npm run typecheck`, `npm run lint`, `npm run format`, `npm run build`, `npm run db:procedure`, `npm run seed`, `npm run test:coverage` (`12` berkas uji, `85` pengujian lulus; cakupan v8 Lines `98.52%`, Statements `98.52%`, Functions `96.95%`, Branches `90.3%`), serta build Docker produksi (`docker compose -f docker-compose.yml build backend`) dan pengembangan (`docker compose build backend`) pada image `node:20-alpine3.21`.
- Menyelaraskan dokumentasi versi stack teknologi, perintah audit dependensi, serta catatan kendala teknis pada [README.md](./README.md), [docs/KNOWN_ISSUES.md](./docs/KNOWN_ISSUES.md), dan `PRD.md` pada repositori induk `workspace-user-management`.

### Kebijakan Kompleksitas Kata Sandi, Filter Status, dan Pemulihan Pengguna Terhapus Lunak

Branch aktif: `feat/kebijakan-sandi-dan-soft-delete`

- Menambahkan `complexPasswordSchema` di [src/utils/validation.ts](./src/utils/validation.ts) (panjang `8-100` karakter disertai minimal 1 huruf besar, 1 huruf kecil, 1 angka, dan 1 simbol) khusus pada `createUserSchema` dan `changePasswordSchema`, sementara `loginSchema` dan `deleteUserSchema` tetap tidak dibatasi aturan kompleksitas agar akun seeder dan akun lama tetap dapat masuk serta melakukan konfirmasi hapus.
- Menambahkan tipe `UserStatusFilter` (`active | deleted | all`, default `active`) pada [src/types/user.type.ts](./src/types/user.type.ts), [src/utils/validation.ts](./src/utils/validation.ts), [src/repositories/user.repository.ts](./src/repositories/user.repository.ts), dan [src/services/user.service.ts](./src/services/user.service.ts) untuk endpoint `GET /api/v1/users` dan `GET /api/v1/users/export`, termasuk memasukkan nilai `status` ke hash kunci cache `hashListQuery` di Redis.
- Menambahkan permission `users:restore:any` ke matriks `ROLE_PERMISSIONS.admin` (total 13 izin admin) pada [src/config/permissions.ts](./src/config/permissions.ts) serta endpoint `POST /api/v1/users/:id/restore` di [src/controllers/user.controller.ts](./src/controllers/user.controller.ts), [src/routes/user.route.ts](./src/routes/user.route.ts), dan [src/config/swagger.ts](./src/config/swagger.ts) lengkap dengan transaksi Prisma pencatat `audit_logs` (`action: RESTORE`), penanganan konflik `409` saat akun sudah aktif, serta invalidasi cache Redis `users:list:version` dan `users:detail:<id>`.
- Memperbarui unit test dan integration test pada `tests/unit/` dan `tests/integration/users.integration.test.ts` serta memverifikasi kelulusan penuh: `npm audit` dan `npm audit --omit=dev` (`0 vulnerabilities`), `typecheck`, `lint`, `format`, `build`, dan `npm run test:coverage` (`12` berkas uji, `86` pengujian lulus; `Statements` `98.58%`, `Branches` `90.38%`, `Functions` `97.04%`, `Lines` `98.58%`).
- Menyelaraskan dokumentasi kontrak API di [README.md](./README.md), [docs/api/STANDARDIZATION.md](./docs/api/STANDARDIZATION.md), dan [docs/api/contracts/users.md](./docs/api/contracts/users.md).

### Penamaan Ulang Identitas Layanan dan Skema Basis Data

Branch aktif: `chore/rename-backend-user-management`

- Mengubah identitas paket di [package.json](./package.json) dan [package-lock.json](./package-lock.json) dari `backend` menjadi `express-user-management` tanpa mengubah daftar maupun versi dependensi.
- Memindahkan target skema basis data MySQL ke `user_management` dan `user_management_test` ber-collation `utf8mb4_unicode_ci` pada [.env.example](./.env.example), penjaga isolasi [tests/integration/setup.ts](./tests/integration/setup.ts), dan seluruh fixture unit test terkait.
- Menerapkan migrasi Prisma, memasang stored procedure `sp_count_active_users_by_role`, menjalankan seeder pada `user_management`, serta menghasilkan ulang [prisma/dump.sql](./prisma/dump.sql) melalui `npm run db:dump` tanpa klausa `DEFINER` maupun rujukan skema lama.
- Menyelaraskan dokumentasi pada [README.md](./README.md), [docs/api/STANDARDIZATION.md](./docs/api/STANDARDIZATION.md), [docs/database/ERD.md](./docs/database/ERD.md), dan [docs/KNOWN_ISSUES.md](./docs/KNOWN_ISSUES.md) ke domain `express-user-management`.
