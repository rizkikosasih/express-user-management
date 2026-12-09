import { z, ZodError } from 'zod';

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function parseDateInput(value: string, endOfDay: boolean): Date | null {
  const trimmed = value.trim();
  if (DATE_ONLY_REGEX.test(trimmed)) {
    const suffix = endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z';
    const parsed = new Date(`${trimmed}${suffix}`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function requiredString(fieldName: string): z.ZodString {
  return z.string({
    error: (issue) =>
      issue.input === undefined ? `${fieldName} wajib diisi` : `${fieldName} harus berupa teks`
  });
}

const requiredRoleSchema = z.enum(['admin', 'user'], {
  error: (issue) =>
    issue.input === undefined ? 'role wajib diisi' : 'role harus bernilai admin atau user'
});

function createDateSchema(
  fieldName: string,
  endOfDay: boolean
): z.ZodType<Date | undefined, string | undefined> {
  return z
    .string()
    .trim()
    .optional()
    .transform((value, ctx) => {
      if (!value) {
        return undefined;
      }
      const parsed = parseDateInput(value, endOfDay);
      if (!parsed) {
        ctx.addIssue({
          code: 'custom',
          message: `${fieldName} harus berupa tanggal ISO 8601 yang valid`
        });
        return z.NEVER;
      }
      return parsed;
    });
}

export const loginSchema = z.object({
  username: requiredString('username')
    .trim()
    .min(4, 'username minimal 4 karakter')
    .max(100, 'username maksimal 100 karakter'),
  password: requiredString('password')
    .min(8, 'password minimal 8 karakter')
    .max(100, 'password maksimal 100 karakter')
});

export const refreshLogoutBodySchema = z
  .object({
    refreshToken: z
      .string({ error: 'refreshToken harus berupa teks' })
      .trim()
      .min(1, 'refreshToken tidak boleh kosong')
      .optional()
  })
  .optional()
  .default({});

export const userIdParamSchema = z.object({
  id: z.coerce
    .number({ error: 'id harus berupa angka' })
    .int('id harus berupa bilangan bulat')
    .positive('id harus lebih besar dari 0')
});

const uppercaseRegex = /[A-Z]/;
const lowercaseRegex = /[a-z]/;
const digitRegex = /[0-9]/;
const symbolRegex = /[^A-Za-z0-9]/;

export const complexPasswordSchema = requiredString('password')
  .min(8, 'password minimal 8 karakter')
  .max(100, 'password maksimal 100 karakter')
  .regex(uppercaseRegex, 'password harus mengandung minimal 1 huruf besar')
  .regex(lowercaseRegex, 'password harus mengandung minimal 1 huruf kecil')
  .regex(digitRegex, 'password harus mengandung minimal 1 angka')
  .regex(symbolRegex, 'password harus mengandung minimal 1 simbol');

const baseFilterSortShape = {
  q: z
    .string({ error: 'q harus berupa teks' })
    .trim()
    .max(100, 'q maksimal 100 karakter')
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
  role: z.enum(['admin', 'user']).optional(),
  status: z.enum(['active', 'deleted', 'all']).default('active'),
  createdFrom: createDateSchema('createdFrom', false),
  createdTo: createDateSchema('createdTo', true),
  sortBy: z
    .enum(['id', 'username', 'name', 'role', 'created_at', 'updated_at'])
    .default('created_at'),
  sortDir: z.enum(['asc', 'desc']).default('desc')
};

function validateDateRange(
  data: { createdFrom?: Date; createdTo?: Date },
  ctx: z.RefinementCtx
): void {
  if (data.createdFrom && data.createdTo && data.createdFrom.getTime() > data.createdTo.getTime()) {
    ctx.addIssue({
      code: 'custom',
      path: ['createdTo'],
      message: 'createdTo tidak boleh lebih awal dari createdFrom'
    });
  }
}

export const listUsersQuerySchema = z
  .object({
    page: z.coerce
      .number({ error: 'page harus berupa angka' })
      .int('page harus berupa bilangan bulat')
      .min(1, 'page minimal 1')
      .default(1),
    limit: z.coerce
      .number({ error: 'limit harus berupa angka' })
      .int('limit harus berupa bilangan bulat')
      .min(1, 'limit minimal 1')
      .max(100, 'limit maksimal 100')
      .default(10),
    ...baseFilterSortShape
  })
  .superRefine(validateDateRange);

export const exportUsersQuerySchema = z.object(baseFilterSortShape).superRefine(validateDateRange);

export const createUserSchema = z
  .object({
    name: requiredString('name')
      .trim()
      .min(4, 'name minimal 4 karakter')
      .max(100, 'name maksimal 100 karakter'),
    username: requiredString('username')
      .trim()
      .min(4, 'username minimal 4 karakter')
      .max(100, 'username maksimal 100 karakter'),
    password: complexPasswordSchema,
    confirm_password: requiredString('confirm_password'),
    role: requiredRoleSchema
  })
  .superRefine((data, ctx) => {
    if (data.password !== data.confirm_password) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirm_password'],
        message: 'confirm_password harus sama dengan password'
      });
    }
  });

export const replaceUserSchema = z.object({
  name: requiredString('name')
    .trim()
    .min(4, 'name minimal 4 karakter')
    .max(100, 'name maksimal 100 karakter'),
  username: requiredString('username')
    .trim()
    .min(4, 'username minimal 4 karakter')
    .max(100, 'username maksimal 100 karakter'),
  role: requiredRoleSchema
});

export const patchUserSchema = z
  .object({
    name: z
      .string({ error: 'name harus berupa teks' })
      .trim()
      .min(4, 'name minimal 4 karakter')
      .max(100, 'name maksimal 100 karakter')
      .optional(),
    username: z
      .string({ error: 'username harus berupa teks' })
      .trim()
      .min(4, 'username minimal 4 karakter')
      .max(100, 'username maksimal 100 karakter')
      .optional(),
    role: z
      .enum(['admin', 'user'], {
        error: 'role harus bernilai admin atau user'
      })
      .optional()
  })
  .superRefine((data, ctx) => {
    if (data.name === undefined && data.username === undefined && data.role === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: 'Minimal satu field (name, username, atau role) wajib diisi'
      });
    }
  });

export const changePasswordSchema = z
  .object({
    password: complexPasswordSchema,
    confirm_password: requiredString('confirm_password')
  })
  .superRefine((data, ctx) => {
    if (data.password !== data.confirm_password) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirm_password'],
        message: 'confirm_password harus sama dengan password'
      });
    }
  });

export const deleteUserSchema = z.object({
  confirm_password: requiredString('confirm_password')
    .min(8, 'confirm_password minimal 8 karakter')
    .max(100, 'confirm_password maksimal 100 karakter')
});

export function formatZodErrors(error: ZodError): Record<string, string> {
  const validations: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = issue.path.length > 0 ? issue.path.map(String).join('.') : 'body';
    if (!(field in validations)) {
      validations[field] = issue.message;
    }
  }
  return validations;
}
