import 'dotenv/config';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { PrismaClient } from '@prisma/client';

const PROCEDURE_SQL = `
DROP PROCEDURE IF EXISTS sp_count_active_users_by_role;
CREATE PROCEDURE sp_count_active_users_by_role()
BEGIN
  SELECT role, COUNT(*) AS total
  FROM users
  WHERE deleted_at IS NULL
  GROUP BY role
  ORDER BY role ASC;
END;
`;

function extractDatabaseName(url: string): string | null {
  try {
    return new URL(url).pathname.replace(/^\//, '') || null;
  } catch {
    return null;
  }
}

async function resolveTargetDatabaseUrl(
  prismaClient?: PrismaClient,
  explicitUrl?: string
): Promise<string> {
  if (explicitUrl) {
    return explicitUrl;
  }

  const envCandidates = [process.env.DATABASE_URL, process.env.TEST_DATABASE_URL].filter(
    (value): value is string => Boolean(value)
  );

  if (prismaClient) {
    const rows = await prismaClient.$queryRaw<Array<{ db: string | null }>>`
      SELECT DATABASE() AS db
    `;
    const activeDb = rows[0]?.db ?? null;
    if (activeDb) {
      const matched = envCandidates.find(
        (candidate) => extractDatabaseName(candidate) === activeDb
      );
      if (matched) {
        return matched;
      }
      if (envCandidates[0]) {
        const parsed = new URL(envCandidates[0]);
        parsed.pathname = `/${activeDb}`;
        return parsed.toString();
      }
    }
  }

  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }

  throw new Error('DATABASE_URL wajib tersedia untuk menerapkan stored procedure');
}

function executePrismaSql(sql: string, databaseUrl: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const binName = process.platform === 'win32' ? 'prisma.cmd' : 'prisma';
    const prismaBin = path.resolve(__dirname, '..', 'node_modules', '.bin', binName);
    const schemaPath = path.resolve(__dirname, 'schema.prisma');

    const child = spawn(prismaBin, ['db', 'execute', '--stdin', '--schema', schemaPath], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`prisma db execute gagal dengan kode ${code ?? -1}: ${stderr.trim()}`));
    });

    child.stdin.end(sql);
  });
}

export async function applyStoredProcedure(
  prismaClient?: PrismaClient,
  databaseUrl?: string
): Promise<void> {
  const targetUrl = await resolveTargetDatabaseUrl(prismaClient, databaseUrl);
  await executePrismaSql(PROCEDURE_SQL, targetUrl);
}

if (require.main === module) {
  applyStoredProcedure()
    .then(() => {
      console.log('Stored procedure sp_count_active_users_by_role applied');
    })
    .catch((err: unknown) => {
      console.error('Failed to apply stored procedure:', err);
      process.exitCode = 1;
    });
}
