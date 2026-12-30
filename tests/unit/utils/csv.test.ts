import { Role } from '../../../src/generated/prisma/client';
import { describe, expect, it } from 'vitest';
import { PublicUser } from '../../../src/types/user.type';
import { createUsersCsvStream, mapUserToCsvRow, sanitizeCsvCell } from '../../../src/utils/csv';

function buildUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: 1,
    username: 'alice',
    name: 'Alice Doe',
    role: Role.user,
    created_by: 10,
    updated_by: 11,
    created_at: new Date('2026-01-10T08:00:00.000Z'),
    updated_at: new Date('2026-01-11T09:30:00.000Z'),
    deleted_at: null,
    ...overrides
  };
}

async function readStreamToString(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('utils/csv', () => {
  it('sanitizes formula injection prefixes (=, +, -, @, tab, CR)', () => {
    expect(sanitizeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
    expect(sanitizeCsvCell('@HYPERLINK("http://evil")')).toBe('\'@HYPERLINK("http://evil")');
    expect(sanitizeCsvCell('\t=1+1')).toBe("'\t=1+1");
    expect(sanitizeCsvCell('\r=1+1')).toBe("'\r=1+1");
  });

  it('keeps non-formula cell values unchanged', () => {
    expect(sanitizeCsvCell('Alice Doe')).toBe('Alice Doe');
    expect(sanitizeCsvCell('john-doe')).toBe('john-doe');
    expect(sanitizeCsvCell('user@example.com')).toBe('user@example.com');
    expect(sanitizeCsvCell('')).toBe('');
  });

  it('maps PublicUser into sanitized CSV row without password fields', () => {
    const row = mapUserToCsvRow(
      buildUser({
        id: 7,
        username: '=evil_user',
        name: '+Admin Name',
        created_by: null,
        updated_by: null
      })
    );

    expect(row).toEqual({
      id: 7,
      username: "'=evil_user",
      name: "'+Admin Name",
      role: Role.user,
      created_by: '',
      updated_by: '',
      created_at: '2026-01-10T08:00:00.000Z',
      updated_at: '2026-01-11T09:30:00.000Z'
    });
    expect('password_hash' in row).toBe(false);
  });

  it('streams multi-chunk user rows to CSV with headers and sanitized cells', async () => {
    async function* generateChunks(): AsyncGenerator<PublicUser[], void, unknown> {
      yield [
        buildUser({ id: 1, username: '=cmd', name: 'First User' }),
        buildUser({ id: 2, username: 'normal_user', name: '@Formula' })
      ];
      yield [buildUser({ id: 3, username: 'third_user', name: '-Injected', role: Role.admin })];
    }

    const csv = await readStreamToString(createUsersCsvStream(generateChunks()));
    const lines = csv.trim().split('\n');

    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('id,username,name,role,created_by,updated_by,created_at,updated_at');
    expect(lines[1]).toContain("'=cmd");
    expect(lines[2]).toContain("'@Formula");
    expect(lines[3]).toContain("'-Injected");
    expect(csv).not.toContain('password_hash');
  });

  it('handles backpressure across large generated row sets', async () => {
    async function* generateMany(): AsyncGenerator<PublicUser[], void, unknown> {
      const batch: PublicUser[] = [];
      for (let i = 1; i <= 1200; i += 1) {
        batch.push(
          buildUser({
            id: i,
            username: `user_${i}`,
            name: `Name ${i} ${'x'.repeat(30)}`
          })
        );
      }
      yield batch;
    }

    const csv = await readStreamToString(createUsersCsvStream(generateMany()));
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(1201);
  });

  it('destroys stream with error when generator throws Error or non-Error value', async () => {
    async function* failingWithError(): AsyncGenerator<PublicUser[], void, unknown> {
      yield [buildUser({ id: 1 })];
      throw new Error('db stream failure');
    }

    await expect(readStreamToString(createUsersCsvStream(failingWithError()))).rejects.toThrow(
      'db stream failure'
    );

    async function* failingWithString(): AsyncGenerator<PublicUser[], void, unknown> {
      yield [buildUser({ id: 1 })];
      throw 'unexpected failure';
    }

    await expect(readStreamToString(createUsersCsvStream(failingWithString()))).rejects.toThrow(
      'unexpected failure'
    );
  });
});
