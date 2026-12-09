import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export async function initPrisma(client: PrismaClient = prisma): Promise<void> {
  await client.$connect();
}

export async function disconnectPrisma(client: PrismaClient = prisma): Promise<void> {
  await client.$disconnect();
}

export async function pingPrisma(client: PrismaClient = prisma): Promise<boolean> {
  try {
    await client.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export default prisma;
