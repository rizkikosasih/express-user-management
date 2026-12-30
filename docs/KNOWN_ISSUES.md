# Katalog Kendala Teknis dan Mitigasi

Dokumen ini mencatat perilaku teknis spesifik pada MySQL 8.0, Prisma ORM, Redis, sesi HTTP, serta runtime pengujian dan eksekusi TypeScript di layanan `express-user-management` beserta solusi yang diterapkan di kode sumber.

## 1. Hasil `CALL` melalui `$queryRaw` pada Prisma 7.10.1

Adapter MariaDB Prisma 7.10.1 salah membaca hasil `CALL sp_count_active_users_by_role()` lewat `$queryRaw`: nama kolom dan baris hasil hilang. [src/prisma/client.ts](../src/prisma/client.ts) memanggil stored procedure lewat `underlyingDriver()` dengan pool koneksi yang sama. `UserRepository.countActiveUsersByRole()` membaca kolom `role` dan `total`, mengubah jumlah menjadi `number`, dan tetap mengembalikan kedua peran meski salah satunya bernilai `0`.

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

Mitigasi yang diterapkan: Skrip [apply-procedure.ts](../prisma/apply-procedure.ts) (`npm run db:procedure`) mengeksekusi definisi SQL stored procedure melalui CLI `prisma db execute --stdin`. Saat dipanggil dari kode pengujian (`applyStoredProcedure(testPrisma)`), skrip memeriksa nama basis data aktif lewat `SELECT DATABASE()` untuk mencocokkan target ke `TEST_DATABASE_URL` (`user_management_test`) sehingga pemasangan routine pada basis data utama maupun basis data pengujian berjalan tanpa galat protokol prepared statement.

## 7. Batas Versi Runtime dan Tooling

- Node.js 24 (minimal `24.15.0`) menggantikan Node.js 20. Vitest dan `@vitest/coverage-v8` kini memakai `^5.1.2`.
- TypeScript tetap di `~6.0.3` karena `typescript-eslint` hanya menerima TypeScript di bawah 6.1. TypeScript 7 ditahan.
- Prisma tetap pada `^7.10.1` karena dukungan MySQL pada Prisma 8 masih Early Access dan memerlukan MySQL 8.4. Proyek masih memakai MySQL 8.0.

## 8. Eksekusi Skrip Prisma via `tsx` untuk `@faker-js/faker@10` ESM-Only di Paket CommonJS

Gejala: Menjalankan [seed.ts](../prisma/seed.ts) atau [apply-procedure.ts](../prisma/apply-procedure.ts) memakai `ts-node` setelah peningkatan `@faker-js/faker` ke versi `10.x` gagal dengan galat `ERR_REQUIRE_ESM` karena layanan backend dikompilasi sebagai paket CommonJS (`"module": "CommonJS"` pada [tsconfig.json](../tsconfig.json) tanpa `"type": "module"` pada [package.json](../package.json)).

Akar masalah: `@faker-js/faker@10` didistribusikan eksklusif sebagai paket ESM (ESM-only), sementara `ts-node` pada mode CommonJS menerjemahkan pernyataan `import` menjadi pemanggilan `require()` yang tidak dapat memuat modul ESM secara langsung.

Skrip `dev`, `db:procedure`, dan `seed` pada [package.json](../package.json) dijalankan lewat `tsx` (`^4.23.18`). Hasil kompilasi layanan produksi tetap memakai CommonJS.

## 9. Versi Paksa Dependensi Prisma

`overrides` pada [package.json](../package.json) memaksa `effect` ke `3.22.6` dan `mysql2` ke `3.27.0` untuk menutup kerentanan tingkat tinggi pada dependensi bawaan Prisma 7.10.1. Hapus kedua aturan setelah Prisma memakai versi paket yang sudah diperbaiki.

## 10. Login Bersamaan dengan Perubahan Kata Sandi

Permintaan login yang sudah membaca hash lama masih bisa lolos dalam selang sangat singkat saat kata sandi diganti. Jika permintaan itu membuat keluarga sesi setelah pencabutan selesai, sesi baru tersebut tetap aktif.

## 11. Login Ulang Setelah Pemasangan

Semua pengguna harus login ulang satu kali setelah versi ini dipasang. Access token lama tidak membawa `familyId`, dan sesi lama tidak tercatat di indeks keluarga per pengguna.

## 12. Ekstensi Impor Prisma Client pada Image Produksi

Pertahankan `importFileExtension = ""` pada generator di [schema.prisma](../prisma/schema.prisma). Impor relatif hasil generasi harus tanpa ekstensi agar hasil kompilasi CommonJS dapat dimuat saat image produksi dijalankan.
