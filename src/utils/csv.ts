import { Readable } from 'stream';
import { format } from '@fast-csv/format';
import { PublicUser } from '../types/user.type';

const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(value: string): string {
  if (FORMULA_PREFIX_REGEX.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function mapUserToCsvRow(user: PublicUser): Record<string, string | number> {
  return {
    id: user.id,
    username: sanitizeCsvCell(user.username),
    name: sanitizeCsvCell(user.name),
    role: user.role,
    created_by: user.created_by ?? '',
    updated_by: user.updated_by ?? '',
    created_at: user.created_at.toISOString(),
    updated_at: user.updated_at.toISOString()
  };
}

export function createUsersCsvStream(
  chunkGenerator: AsyncGenerator<PublicUser[], void, unknown>
): Readable {
  const csvStream = format({ headers: true });

  void (async (): Promise<void> => {
    try {
      for await (const chunk of chunkGenerator) {
        for (const user of chunk) {
          const canContinue = csvStream.write(mapUserToCsvRow(user));
          if (!canContinue) {
            await new Promise<void>((resolve) => {
              csvStream.once('drain', resolve);
            });
          }
        }
      }
      csvStream.end();
    } catch (err: unknown) {
      csvStream.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  return csvStream;
}
