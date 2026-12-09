# Katalog Kendala Teknis dan Mitigasi

Dokumen ini mencatat perilaku teknis spesifik pada MySQL 8.0, Prisma ORM, Redis, sesi HTTP, serta runtime pengujian dan eksekusi TypeScript di layanan `express-user-management` beserta solusi yang diterapkan di kode sumber.

## 1. Kunci Posisional (`f0`/`f1`) dan Tipe `BigInt` pada Prisma MySQL `$queryRaw` untuk Stored Procedure

Gejala: Eksekusi `CALL sp_count_active_users_by_role()` melalui `prisma.$queryRaw` pada MySQL tidak selalu mengembalikan kunci kolom bernama `role` dan `total`. Driver Prisma mengembalikan objek dengan kunci posisional `f0` dan `f1` (dan pada kondisi tertentu terbungkus dalam array bersarang), sedangkan nilai hasil `COUNT(*)` bertipe JavaScript `BigInt`. Pengiriman langsung nilai `BigInt` ke `res.json()` memicu galat `TypeError: Do not know how to serialize a BigInt`.

Akar masalah: Protokol eksekusi `CALL` pada query engine Prisma untuk MySQL memetakan kolom result set berdasarkan urutan posisi (`f0`, `f1`, dan seterusnya) serta mempertahankan hasil agregasi integer 64-bit sebagai `BigInt`.

Mitigasi yang diterapkan: Metode `UserRepository.countActiveUsersByRole()` pada [user.repository.ts](../src/repositories/user.repository.ts) membongkar lapisan array bersarang apabila elemen pertama berbentuk array, membaca kolom melalui fallback `row.role ?? row.f0` dan `row.total ?? row.f1 ?? 0`, lalu menormalisasi nilai jumlah menjadi tipe `number` menggunakan `Number(rawTotal)`. Selain itu, hasil akhir selalu diawali peta default `[admin: 0, user: 0]` sehingga kedua peran tetap muncul pada respons `GET /api/v1/users/summary` meski jumlah pengguna aktif salah satu peran bernilai `0`.

## 2. Kebijakan `@unique` pada Kolom `username` saat Soft Delete

Gejala: Pembuatan pengguna baru (`POST /api/v1/users`) atau pengubahan profil (`PUT`/`PATCH /api/v1/users/:id`) yang memakai `username` milik akun berstatus hapus lunak (`deleted_at IS NOT NULL`) ditolak dengan status `409 Conflict` dan pesan `{ "message": "Username sudah digunakan" }`.

Akar masalah: Model `users` pada [schema.prisma](../prisma/schema.prisma) mendefinisikan `@unique` pada kolom `username`. Indeks unik standar di MySQL 8.0 mencakup seluruh baris tabel termasuk baris yang kolom `deleted_at`-nya terisi.

Mitigasi dan kebijakan: Perilaku ini diterapkan secara sengaja agar jejak riwayat pada tabel `audit_logs` tetap merujuk pada identitas `username` historis yang tidak tertukar dengan akun baru. `UserRepository.existsByUsername()` memeriksa keberadaan `username` pada seluruh baris tabel, dan apabila terjadi kondisi balap (race condition) pada tingkat basis data, middleware galat [error.middleware.ts](../src/middlewares/error.middleware.ts) menangkap kode galat Prisma `P2002` lalu mengembalikan respons seragam `409 Conflict`.

## 3. Perilaku Case-Insensitive pada Operator `contains` Prisma di MySQL

Gejala: Menambahkan properti `mode: 'insensitive'` pada filter `contains` Prisma menghasilkan galat tipe TypeScript maupun galat runtime saat provider basis data adalah `mysql`.

Akar masalah: Opsi `mode: 'insensitive'` pada Prisma Client hanya tersedia untuk provider PostgreSQL dan MongoDB. Pada MySQL, kepekaan huruf besar-kecil diatur oleh collation kolom atau tabel (bawaan MySQL 8.0 memakai `utf8mb4_0900_ai_ci` atau `utf8mb4_unicode_ci` yang bersifat case-insensitive).

Mitigasi yang diterapkan: Fungsi `buildWhere()` di [user.repository.ts](../src/repositories/user.repository.ts) memakai `{ contains: filter.q }` tanpa properti `mode` pada pencarian `username` dan `name`. Pastikan skema basis data `user_management` dan `user_management_test` dibuat memakai collation case-insensitive (`utf8mb4_0900_ai_ci` atau `utf8mb4_unicode_ci`) agar kueri parameter `q` tetap cocok tanpa membedakan huruf kapital.

## 4. Klausa `DEFINER` pada Berkas Dump Stored Procedure MySQL

Gejala: Impor berkas SQL dump yang mengandung ``CREATE DEFINER=`user`@`host` PROCEDURE ...`` gagal di instance MySQL lain apabila akun pengimpor tidak memiliki privilese `SUPER` atau `SET_USER_ID`, atau bila akun `DEFINER` tidak tersedia.

Akar masalah: Utilitas `mysqldump --routines` menyisipkan identitas `DEFINER` secara otomatis pada definisi routine yang diekspor.

Mitigasi yang diterapkan: Skrip [db-dump.sh](../scripts/db-dump.sh) (`npm run db:dump`) menghapus seluruh klausa `DEFINER` menggunakan `sed` sebelum menyimpan hasil ke `prisma/dump.sql`, serta menambahkan flag `--skip-comments` dan `--set-gtid-purged=OFF`. Hasil dump dapat diimpor ulang lintas server MySQL 8.0 tanpa membawa kredensial maupun ketergantungan akun host asal.

## 5. Pengiriman Cookie `refresh_token` pada Klien Browser dan Non-Browser

Gejala: Endpoint `POST /api/v1/auth/refresh` mengembalikan `401 Unauthorized` meskipun pengguna baru saja login, khususnya saat frontend berjalan pada origin atau port berbeda (misalnya `http://localhost:3040` mengakses backend `http://127.0.0.1:4040`).

Akar masalah: Cookie `refresh_token` dikirim dengan atribut `HttpOnly`, `SameSite=Lax`, `Path=/api/v1/auth`, dan `Secure` (aktif saat `NODE_ENV=production`). Browser tidak menyimpan atau mengirim cookie tersebut jika permintaan lintas origin tidak mengaktifkan mode kredensial atau origin klien belum terdaftar di `CORS_ORIGIN`.

Mitigasi yang diterapkan: Daftarkan seluruh origin frontend secara eksplisit pada `CORS_ORIGIN` (dipisahkan koma tanpa wildcard `*`) dan aktifkan `credentials: 'include'` pada klien browser. Untuk klien non-browser atau pengujian API tanpa cookie jar, endpoint `POST /api/v1/auth/refresh` dan `POST /api/v1/auth/logout` menerima fallback `refreshToken` melalui body JSON. Rincian kontrak sesi tercantum pada [auth.md](./api/contracts/auth.md).

## 6. Galat MySQL 1295 saat Memasang Stored Procedure melalui Prisma `$executeRawUnsafe`

Gejala: Eksekusi pernyataan `DROP PROCEDURE` atau `CREATE PROCEDURE` melalui `prisma.$executeRawUnsafe()` pada MySQL 8.0 gagal dengan galat MySQL kode `1295` (`This command is not supported in the prepared statement protocol yet`).

Akar masalah: Protokol eksekusi prepared statement yang dipakai client Prisma untuk kueri mentah tidak mendukung pernyataan definisi routine (`CREATE PROCEDURE` dan `DROP PROCEDURE`) di MySQL.

Mitigasi yang diterapkan: Skrip [apply-procedure.ts](../prisma/apply-procedure.ts) (`npm run db:procedure`) mengeksekusi definisi SQL stored procedure melalui CLI `prisma db execute --stdin --schema prisma/schema.prisma`. Saat dipanggil dari kode pengujian (`applyStoredProcedure(testPrisma)`), skrip memeriksa nama basis data aktif lewat `SELECT DATABASE()` untuk mencocokkan target ke `TEST_DATABASE_URL` (`user_management_test`) sehingga pemasangan routine pada basis data utama maupun basis data pengujian berjalan tanpa galat protokol prepared statement.

## 7. Pembatasan Versi `vitest@^4.1.12` pada Runtime Node.js 20 LTS

Gejala: Peningkatan `vitest` dan `@vitest/coverage-v8` ke versi mayor `5.x` memicu peringatan ketidakcocokan engine (`EBADENGINE`) atau kegagalan eksekusi pengujian pada lingkungan lokal maupun container `node:20-alpine3.21`.

Akar masalah: Rilis `vitest@5.x` mensyaratkan runtime Node.js `>= 22.12.0`, sedangkan baseline runtime proyek ini adalah Node.js 20 LTS (`>= 20.19.0`, image produksi `node:20-alpine3.21`).

Mitigasi yang diterapkan: Dependensi pengujian pada [package.json](../package.json) dipertahankan pada `vitest@^4.1.12` dan `@vitest/coverage-v8@^4.1.12` (terpasang `4.1.12`). Versi tersebut mencatat 0 kerentanan pada `npm audit`, kompatibel penuh dengan Node.js 20 LTS, dan menjalankan seluruh suite unit test serta integration test. Peningkatan ke `vitest@5.x` baru dilakukan apabila seluruh runtime proyek dan image Docker dinaikkan ke Node.js 22 LTS atau lebih baru.

## 8. Eksekusi Skrip Prisma via `tsx` untuk `@faker-js/faker@10` ESM-Only di Paket CommonJS

Gejala: Menjalankan [seed.ts](../prisma/seed.ts) atau [apply-procedure.ts](../prisma/apply-procedure.ts) memakai `ts-node` setelah peningkatan `@faker-js/faker` ke versi `10.x` gagal dengan galat `ERR_REQUIRE_ESM` karena layanan backend dikompilasi sebagai paket CommonJS (`"module": "CommonJS"` pada [tsconfig.json](../tsconfig.json) tanpa `"type": "module"` pada [package.json](../package.json)).

Akar masalah: `@faker-js/faker@10` didistribusikan eksklusif sebagai paket ESM (ESM-only), sementara `ts-node` pada mode CommonJS menerjemahkan pernyataan `import` menjadi pemanggilan `require()` yang tidak dapat memuat modul ESM secara langsung.

Mitigasi yang diterapkan: Dependensi `ts-node` dan `ts-node-dev` diganti dengan `tsx` (`^4.23.15`, terpasang `4.23.15`) pada [package.json](../package.json) untuk skrip `dev` (`tsx watch src/server.ts`), `db:procedure` (`tsx prisma/apply-procedure.ts`), dan `seed` (`tsx prisma/seed.ts`). Runner `tsx` menangani interoperabilitas ESM dan CommonJS secara transparan tanpa mengubah konfigurasi kompilasi CommonJS pada layanan produksi.
