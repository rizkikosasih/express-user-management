# Entity Relationship Diagram (ERD) dan Spesifikasi Skema

Basis data layanan backend `express-user-management` memakai MySQL 8.0 (`user_management` untuk aplikasi dan `user_management_test` untuk pengujian terisolasi dengan collation `utf8mb4_unicode_ci`) melalui Prisma ORM pada [schema.prisma](../../prisma/schema.prisma). Skema terdiri atas dua tabel utama (`users` dan `audit_logs`), satu tipe enum (`Role`), indeks B-Tree untuk kueri terpaginasi dan penyaringan, serta satu stored procedure (`sp_count_active_users_by_role`).

## Diagram Relasi Entitas

```mermaid
erDiagram
  users ||--o{ audit_logs : "actor_id"

  users {
    int id PK
    varchar username UK
    varchar name
    varchar password_hash
    enum role
    int created_by
    int updated_by
    datetime created_at
    datetime updated_at
    datetime deleted_at
  }

  audit_logs {
    int id PK
    int actor_id FK
    varchar entity
    int entity_id
    varchar action
    json before
    json after
    datetime created_at
  }
```

## Spesifikasi Tabel

### Tabel `users`

Menyimpan akun pengguna beserta kredensial terenkripsi, peran otorisasi, penanda aktor, dan penanda penghapusan lunak.

| Kolom | Tipe Fisik MySQL | Null | Default | Keterangan |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `INT AUTO_INCREMENT` | Tidak | Auto | Primary key identitas pengguna |
| `username` | `VARCHAR(100)` | Tidak | - | Nama pengguna unik global (termasuk baris yang dihapus lunak) |
| `name` | `VARCHAR(100)` | Tidak | - | Nama lengkap pengguna |
| `password_hash` | `VARCHAR(120)` | Tidak | - | Hasil hash bcrypt kata sandi, tidak pernah dikirim ke respons API maupun CSV |
| `role` | `ENUM('admin', 'user')` | Tidak | - | Peran otorisasi RBAC/FGAC |
| `created_by` | `INT` | Ya | `NULL` | ID aktor pembuat akun (`NULL` untuk akun admin awal dari seeder) |
| `updated_by` | `INT` | Ya | `NULL` | ID aktor yang terakhir mengubah profil, kata sandi, atau menghapus akun |
| `created_at` | `DATETIME(3)` | Tidak | `CURRENT_TIMESTAMP(3)` | Waktu pembuatan akun dalam UTC |
| `updated_at` | `DATETIME(3)` | Tidak | - | Waktu perubahan terakhir dalam UTC |
| `deleted_at` | `DATETIME(3)` | Ya | `NULL` | Waktu penghapusan lunak; bernilai `NULL` selama akun aktif |

Daftar indeks B-Tree pada `users`:

| Nama Indeks | Kolom | Tipe | Tujuan Kueri |
| :--- | :--- | :--- | :--- |
| `PRIMARY` | `(id)` | Primary Key | Pencarian langsung berdasarkan identitas pengguna |
| `users_username_key` | `(username)` | Unique | Pencarian saat login dan pencegahan duplikasi `username` |
| `idx_users_deleted_role_created` | `(deleted_at, role, created_at)` | Non-Unique | Filter pengguna aktif per `role` dengan urutan atau rentang `created_at` |
| `idx_users_deleted_created` | `(deleted_at, created_at)` | Non-Unique | Daftar pengguna aktif terpaginasi dan filter rentang tanggal `createdFrom` sampai `createdTo` |
| `idx_users_deleted_name` | `(deleted_at, name)` | Non-Unique | Pengurutan pengguna aktif berdasarkan kolom `name` |

### Tabel `audit_logs`

Mencatat jejak audit untuk seluruh operasi mutasi pengguna secara atomik bersama perubahan data utama.

| Kolom | Tipe Fisik MySQL | Null | Default | Keterangan |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `INT AUTO_INCREMENT` | Tidak | Auto | Primary key identitas entri audit |
| `actor_id` | `INT` | Tidak | - | Foreign key ke `users(id)` sebagai pelaksana operasi |
| `entity` | `VARCHAR(30)` | Tidak | - | Nama entitas terdampak (`users`) |
| `entity_id` | `INT` | Tidak | - | Nilai `id` baris entitas yang diubah |
| `action` | `VARCHAR(30)` | Tidak | - | Jenis aksi: `CREATE`, `UPDATE`, `UPDATE_PASSWORD`, `DELETE`, atau `RESTORE` |
| `before` | `JSON` | Ya | `NULL` | Snapshot field publik sebelum mutasi (bernilai `NULL` untuk `CREATE` dan `UPDATE_PASSWORD`) |
| `after` | `JSON` | Ya | `NULL` | Snapshot field publik sesudah mutasi (`{ "passwordChanged": true }` pada `UPDATE_PASSWORD`) |
| `created_at` | `DATETIME(3)` | Tidak | `CURRENT_TIMESTAMP(3)` | Waktu pencatatan audit dalam UTC |

Daftar indeks B-Tree pada `audit_logs`:

| Nama Indeks | Kolom | Tipe | Tujuan Kueri |
| :--- | :--- | :--- | :--- |
| `PRIMARY` | `(id)` | Primary Key | Identitas unik entri audit |
| `idx_audit_logs_actor_id` | `(actor_id)` | Non-Unique | Penelusuran riwayat aktivitas berdasarkan aktor |
| `idx_audit_logs_entity` | `(entity, entity_id)` | Non-Unique | Penelusuran seluruh perubahan pada satu entitas tertentu |
| `idx_audit_logs_created_at` | `(created_at)` | Non-Unique | Penyaringan dan pengurutan riwayat audit berdasarkan waktu |

## Integritas Relasi dan Transaksi

1. Kedua tabel memakai character set `utf8mb4` dengan collation `utf8mb4_unicode_ci` sebagaimana didefinisikan pada migrasi awal `prisma/migrations/20261209171811_init/migration.sql`.
2. Relasi `users(1) -> audit_logs(N)` melalui constraint `audit_logs_actor_id_fkey` (`audit_logs.actor_id -> users.id`, `ON DELETE RESTRICT ON UPDATE CASCADE`) menjaga keabsahan referensi pelaksana pada setiap catatan audit.
3. Penghapusan pengguna selalu mengisi `users.deleted_at` tanpa menghapus baris fisik (`DELETE FROM users`) agar foreign key pada `audit_logs` tetap utuh dan riwayat aktivitas tidak terputus.
4. Kolom `username` memakai constraint unik di tingkat tabel sehingga `username` milik akun yang dihapus lunak tidak dapat dipakai ulang oleh akun baru. Penjelasan teknis kebijakan ini tercantum di [KNOWN_ISSUES.md](../KNOWN_ISSUES.md).
5. Setiap mutasi (`CREATE`, `UPDATE`, `UPDATE_PASSWORD`, `DELETE`, `RESTORE`) dan penyisipan baris `audit_logs` dieksekusi dalam satu transaksi Prisma (`$transaction`). Apabila pencatatan audit gagal, perubahan pada tabel `users` dibatalkan otomatis.
6. Snapshot JSON `before` dan `after` selalu membersihkan `password_hash` maupun `password` sehingga tidak ada kredensial mentah ataupun hash yang tersimpan pada `audit_logs`.

## Stored Procedure `sp_count_active_users_by_role`

Stored procedure ini menghitung jumlah pengguna aktif (`deleted_at IS NULL`) untuk setiap peran secara deterministik dengan urutan `role ASC`, lalu diekspos melalui endpoint `GET /api/v1/users/summary`. Sumber definisi tersedia pada [stored_procedure.sql](../../prisma/stored_procedure.sql) dan dipasang lewat `npm run db:procedure` ([apply-procedure.ts](../../prisma/apply-procedure.ts)).

```sql
DROP PROCEDURE IF EXISTS sp_count_active_users_by_role;
DELIMITER $$
CREATE PROCEDURE sp_count_active_users_by_role()
BEGIN
SELECT role, COUNT(*) as total
FROM users
WHERE deleted_at IS NULL
GROUP BY role
ORDER BY role ASC;
END $$
DELIMITER ;
```

## Seeding dan SQL Dump

Skrip [seed.ts](../../prisma/seed.ts) (`npm run seed`) bersifat idempoten. Skrip membuat atau menyelaraskan satu akun admin dari variabel lingkungan (`SEED_ADMIN_USERNAME`, `SEED_ADMIN_PASSWORD`) serta menyisipkan 5000 akun dummy berstatus `user` menggunakan `@faker-js/faker` dengan seed deterministik (`20250101`). Hashing bcrypt untuk kata sandi admin dan dummy dijalankan sekali di luar loop, lalu penyisipan dilakukan per potongan 500 baris menggunakan `createMany` dengan `skipDuplicates: true`.

Skrip [db-dump.sh](../../scripts/db-dump.sh) (`npm run db:dump`) menghasilkan berkas `prisma/dump.sql` yang memuat struktur tabel, indeks, relasi foreign key, serta definisi routine `sp_count_active_users_by_role` tanpa kredensial dan tanpa klausa `DEFINER`.

Lihat [README.md](../../README.md) untuk panduan eksekusi migrasi, pemasangan stored procedure, seeding, dan impor dump SQL.
