import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { getEnv } from '../config/env';
import { PrismaClient } from '../generated/prisma/client';

const CONNECT_TIMEOUT_MS = 5_000;

type ConnectedAdapter = Awaited<ReturnType<PrismaMariaDb['connect']>>;

export type ProcedureName = 'sp_count_active_users_by_role';
export type ProcedureRow = Record<string, unknown>;
export type ProcedureCaller = (name: ProcedureName) => Promise<ProcedureRow[]>;

export interface Database {
  prisma: PrismaClient;
  callProcedure: ProcedureCaller;
}

class SharedPoolAdapter extends PrismaMariaDb {
  private connected: ConnectedAdapter | null = null;

  override async connect(): Promise<ConnectedAdapter> {
    this.connected = await super.connect();
    return this.connected;
  }

  async callProcedure(name: ProcedureName): Promise<ProcedureRow[]> {
    if (!this.connected) {
      throw new Error('Koneksi database belum siap');
    }
    const [rows] = await this.connected
      .underlyingDriver()
      .query<[ProcedureRow[], unknown]>(`CALL ${name}()`);
    return rows;
  }
}

function withConnectTimeout(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  if (!url.searchParams.has('connectTimeout')) {
    url.searchParams.set('connectTimeout', String(CONNECT_TIMEOUT_MS));
  }
  return url.toString();
}

export function createDatabase(databaseUrl: string): Database {
  const adapter = new SharedPoolAdapter(withConnectTimeout(databaseUrl));
  const prisma = new PrismaClient({ adapter });
  return {
    prisma,
    callProcedure: async (name) => {
      await prisma.$connect();
      return adapter.callProcedure(name);
    }
  };
}

let defaultDatabase: Database | null = null;

export function getDatabase(): Database {
  defaultDatabase ??= createDatabase(getEnv().DATABASE_URL);
  return defaultDatabase;
}

export async function pingPrisma(client: PrismaClient): Promise<boolean> {
  try {
    await client.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
