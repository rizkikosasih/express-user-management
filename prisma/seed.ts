import 'dotenv/config';
import { Role } from '../src/generated/prisma/client';
import { createDatabase } from '../src/prisma/client';
import * as bcrypt from 'bcrypt';
import { faker } from '@faker-js/faker';

const TARGET_DUMMY_USERS = 5000;
const CHUNK_SIZE = 500;

function readRequiredSeedEnv(key: string, minLength: number): string {
  const value = process.env[key]?.trim() ?? '';
  if (value.length < minLength) {
    throw new Error(`Environment variable ${key} wajib diisi minimal ${minLength} karakter`);
  }
  return value;
}

function buildValidName(rawName: string, index: number): string {
  const trimmed = rawName.trim().slice(0, 100);
  if (trimmed.length >= 4) {
    return trimmed;
  }
  return `User Dummy ${index}`;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('Environment variable DATABASE_URL wajib diisi');
  }
  const { prisma } = createDatabase(databaseUrl);

  try {
    const adminUsername = readRequiredSeedEnv('SEED_ADMIN_USERNAME', 4);
    const adminPasswordRaw = readRequiredSeedEnv('SEED_ADMIN_PASSWORD', 8);
    const userPasswordRaw = readRequiredSeedEnv('SEED_USER_PASSWORD', 8);
    const rounds = Number(process.env.BCRYPT_ROUNDS ?? '10');

    const [adminPasswordHash, dummyPasswordHash] = await Promise.all([
      bcrypt.hash(adminPasswordRaw, rounds),
      bcrypt.hash(userPasswordRaw, rounds)
    ]);

    const admin = await prisma.users.upsert({
      where: { username: adminUsername },
      update: {
        name: 'Super Admin',
        password_hash: adminPasswordHash,
        role: Role.admin,
        deleted_at: null
      },
      create: {
        username: adminUsername,
        name: 'Super Admin',
        password_hash: adminPasswordHash,
        role: Role.admin
      }
    });

    const existingDummyCount = await prisma.users.count({
      where: {
        role: Role.user,
        deleted_at: null
      }
    });

    if (existingDummyCount >= TARGET_DUMMY_USERS) {
      console.log(`Seed dilewati: sudah tersedia ${existingDummyCount} pengguna dummy aktif`);
      return;
    }

    faker.seed(20250101);
    const dummyUsers: Array<{
      username: string;
      name: string;
      password_hash: string;
      role: Role;
      created_by: number;
      created_at: Date;
    }> = [];

    for (let i = 0; i < TARGET_DUMMY_USERS; i += 1) {
      dummyUsers.push({
        username: `user${i}`,
        name: buildValidName(faker.person.fullName(), i),
        password_hash: dummyPasswordHash,
        role: Role.user,
        created_by: admin.id,
        created_at: faker.date.recent({ days: 90 })
      });
    }

    for (let i = 0; i < dummyUsers.length; i += CHUNK_SIZE) {
      const chunk = dummyUsers.slice(i, i + CHUNK_SIZE);
      await prisma.users.createMany({
        data: chunk,
        skipDuplicates: true
      });
    }

    console.log(`Seeding selesai: admin=${admin.username}, target_dummy=${TARGET_DUMMY_USERS}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('Seeding gagal:', err);
  process.exit(1);
});
