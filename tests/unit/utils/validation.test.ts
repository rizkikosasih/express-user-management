import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  changePasswordSchema,
  createUserSchema,
  deleteUserSchema,
  exportUsersQuerySchema,
  formatZodErrors,
  listUsersQuerySchema,
  loginSchema,
  patchUserSchema,
  refreshLogoutBodySchema,
  replaceUserSchema,
  userIdParamSchema
} from '../../../src/utils/validation';

describe('utils/validation', () => {
  describe('loginSchema', () => {
    it('accepts valid credentials and trims username', () => {
      const parsed = loginSchema.parse({ username: '  admin1  ', password: 'password123' });
      expect(parsed).toEqual({ username: 'admin1', password: 'password123' });
    });

    it('rejects username and password boundary violations', () => {
      const shortResult = loginSchema.safeParse({ username: 'abc', password: '1234567' });
      expect(shortResult.success).toBe(false);
      if (!shortResult.success) {
        const errors = formatZodErrors(shortResult.error);
        expect(errors.username).toBe('username minimal 4 karakter');
        expect(errors.password).toBe('password minimal 8 karakter');
      }

      const longResult = loginSchema.safeParse({
        username: 'a'.repeat(101),
        password: 'b'.repeat(101)
      });
      expect(longResult.success).toBe(false);
    });
  });

  describe('refreshLogoutBodySchema', () => {
    it('defaults undefined body to empty object and accepts valid refreshToken', () => {
      expect(refreshLogoutBodySchema.parse(undefined)).toEqual({});
      expect(refreshLogoutBodySchema.parse({})).toEqual({});
      expect(refreshLogoutBodySchema.parse({ refreshToken: '  token-value  ' })).toEqual({
        refreshToken: 'token-value'
      });
    });

    it('rejects blank refreshToken string', () => {
      const result = refreshLogoutBodySchema.safeParse({ refreshToken: '   ' });
      expect(result.success).toBe(false);
    });
  });

  describe('userIdParamSchema', () => {
    it('coerces positive integer string and rejects invalid values', () => {
      expect(userIdParamSchema.parse({ id: '42' })).toEqual({ id: 42 });
      expect(userIdParamSchema.safeParse({ id: '0' }).success).toBe(false);
      expect(userIdParamSchema.safeParse({ id: '-3' }).success).toBe(false);
      expect(userIdParamSchema.safeParse({ id: '1.5' }).success).toBe(false);
      expect(userIdParamSchema.safeParse({ id: 'abc' }).success).toBe(false);
    });
  });

  describe('listUsersQuerySchema and exportUsersQuerySchema', () => {
    it('applies defaults and parses date-only and ISO date ranges', () => {
      const defaults = listUsersQuerySchema.parse({});
      expect(defaults).toEqual({
        page: 1,
        limit: 10,
        q: undefined,
        role: undefined,
        status: 'active',
        createdFrom: undefined,
        createdTo: undefined,
        sortBy: 'created_at',
        sortDir: 'desc'
      });

      const dateRange = listUsersQuerySchema.parse({
        page: '2',
        limit: '100',
        q: '  alice  ',
        role: 'admin',
        status: 'deleted',
        createdFrom: '2026-01-01',
        createdTo: '2026-01-31',
        sortBy: 'username',
        sortDir: 'asc'
      });

      expect(dateRange.page).toBe(2);
      expect(dateRange.limit).toBe(100);
      expect(dateRange.q).toBe('alice');
      expect(dateRange.role).toBe('admin');
      expect(dateRange.status).toBe('deleted');
      expect(dateRange.createdFrom?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
      expect(dateRange.createdTo?.toISOString()).toBe('2026-01-31T23:59:59.999Z');

      const blankOptional = listUsersQuerySchema.parse({
        q: '   ',
        createdFrom: '',
        createdTo: '2026-02-01T12:30:00.000Z'
      });
      expect(blankOptional.q).toBeUndefined();
      expect(blankOptional.createdFrom).toBeUndefined();
      expect(blankOptional.createdTo?.toISOString()).toBe('2026-02-01T12:30:00.000Z');
    });

    it('enforces pagination bounds, sort allowlist, and createdFrom <= createdTo', () => {
      expect(listUsersQuerySchema.safeParse({ page: '0' }).success).toBe(false);
      expect(listUsersQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
      expect(listUsersQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
      expect(listUsersQuerySchema.safeParse({ q: 'x'.repeat(101) }).success).toBe(false);
      expect(listUsersQuerySchema.safeParse({ sortBy: 'password_hash' }).success).toBe(false);
      expect(listUsersQuerySchema.safeParse({ sortDir: 'invalid' }).success).toBe(false);
      expect(listUsersQuerySchema.safeParse({ status: 'archived' }).success).toBe(false);
      expect(listUsersQuerySchema.safeParse({ status: 'all' }).success).toBe(true);
      expect(listUsersQuerySchema.safeParse({ createdFrom: 'not-a-date' }).success).toBe(false);
      expect(listUsersQuerySchema.safeParse({ createdTo: '2026-99-99' }).success).toBe(false);

      for (const field of ['id', 'username', 'name', 'role', 'created_at', 'updated_at']) {
        expect(listUsersQuerySchema.safeParse({ sortBy: field }).success).toBe(true);
      }

      const invertedList = listUsersQuerySchema.safeParse({
        createdFrom: '2026-03-10',
        createdTo: '2026-03-01'
      });
      expect(invertedList.success).toBe(false);
      if (!invertedList.success) {
        expect(formatZodErrors(invertedList.error).createdTo).toBe(
          'createdTo tidak boleh lebih awal dari createdFrom'
        );
      }

      const invertedExport = exportUsersQuerySchema.safeParse({
        createdFrom: '2026-05-02T00:00:00.000Z',
        createdTo: '2026-05-01T00:00:00.000Z'
      });
      expect(invertedExport.success).toBe(false);
    });
  });

  describe('user mutation schemas', () => {
    it('validates createUserSchema including password complexity and confirm_password match', () => {
      const validSecret = 'StrongPass123!';
      const mismatchSecret = 'OtherStrong123!';

      const valid = createUserSchema.parse({
        name: 'Alice Doe',
        username: 'alice_doe',
        password: validSecret,
        confirm_password: validSecret,
        role: 'user'
      });
      expect(valid.username).toBe('alice_doe');

      const noUpper = createUserSchema.safeParse({
        name: 'Alice Doe',
        username: 'alice_doe',
        password: 'weakpass1!',
        confirm_password: 'weakpass1!',
        role: 'user'
      });
      expect(noUpper.success).toBe(false);
      if (!noUpper.success) {
        expect(formatZodErrors(noUpper.error).password).toBe(
          'password harus mengandung minimal 1 huruf besar'
        );
      }

      const noLower = createUserSchema.safeParse({
        name: 'Alice Doe',
        username: 'alice_doe',
        password: 'WEAKPASS1!',
        confirm_password: 'WEAKPASS1!',
        role: 'user'
      });
      expect(noLower.success).toBe(false);
      if (!noLower.success) {
        expect(formatZodErrors(noLower.error).password).toBe(
          'password harus mengandung minimal 1 huruf kecil'
        );
      }

      const noDigit = createUserSchema.safeParse({
        name: 'Alice Doe',
        username: 'alice_doe',
        password: 'WeakPassword!',
        confirm_password: 'WeakPassword!',
        role: 'user'
      });
      expect(noDigit.success).toBe(false);
      if (!noDigit.success) {
        expect(formatZodErrors(noDigit.error).password).toBe(
          'password harus mengandung minimal 1 angka'
        );
      }

      const noSymbol = createUserSchema.safeParse({
        name: 'Alice Doe',
        username: 'alice_doe',
        password: 'WeakPassword1',
        confirm_password: 'WeakPassword1',
        role: 'user'
      });
      expect(noSymbol.success).toBe(false);
      if (!noSymbol.success) {
        expect(formatZodErrors(noSymbol.error).password).toBe(
          'password harus mengandung minimal 1 simbol'
        );
      }

      const mismatch = createUserSchema.safeParse({
        name: 'Alice Doe',
        username: 'alice_doe',
        password: validSecret,
        confirm_password: mismatchSecret,
        role: 'user'
      });
      expect(mismatch.success).toBe(false);
      if (!mismatch.success) {
        expect(formatZodErrors(mismatch.error).confirm_password).toBe(
          'confirm_password harus sama dengan password'
        );
      }
    });

    it('validates replaceUserSchema and patchUserSchema', () => {
      expect(
        replaceUserSchema.safeParse({ name: 'Bob Smith', username: 'bobsmith', role: 'admin' })
          .success
      ).toBe(true);
      expect(replaceUserSchema.safeParse({ name: 'Bob Smith', username: 'bobsmith' }).success).toBe(
        false
      );

      expect(patchUserSchema.safeParse({ name: 'Updated Name' }).success).toBe(true);
      expect(patchUserSchema.safeParse({ username: 'new_username' }).success).toBe(true);
      expect(patchUserSchema.safeParse({ role: 'admin' }).success).toBe(true);

      const emptyPatch = patchUserSchema.safeParse({});
      expect(emptyPatch.success).toBe(false);
      if (!emptyPatch.success) {
        expect(formatZodErrors(emptyPatch.error).body).toContain('Minimal satu field');
      }
    });

    it('validates changePasswordSchema complexity and keeps deleteUserSchema compatible', () => {
      expect(
        changePasswordSchema.safeParse({
          password: 'NewPassword1!',
          confirm_password: 'NewPassword1!'
        }).success
      ).toBe(true);

      expect(
        changePasswordSchema.safeParse({
          password: 'newpassword1',
          confirm_password: 'newpassword1'
        }).success
      ).toBe(false);

      const mismatch = changePasswordSchema.safeParse({
        password: 'NewPassword1!',
        confirm_password: 'NewPassword2!'
      });
      expect(mismatch.success).toBe(false);
      if (!mismatch.success) {
        expect(formatZodErrors(mismatch.error).confirm_password).toBe(
          'confirm_password harus sama dengan password'
        );
      }

      expect(deleteUserSchema.safeParse({ confirm_password: 'adminpassword' }).success).toBe(true);
      expect(deleteUserSchema.safeParse({ confirm_password: 'short' }).success).toBe(false);
    });
  });

  describe('formatZodErrors', () => {
    it('maps root issues to body and preserves first message per field', () => {
      const rootSchema = z.string().refine(() => false, 'root error');
      const rootResult = rootSchema.safeParse('value');
      expect(rootResult.success).toBe(false);
      if (!rootResult.success) {
        expect(formatZodErrors(rootResult.error)).toEqual({ body: 'root error' });
      }

      const duplicateFieldSchema = z.object({
        username: z.string().min(4, 'pertama').regex(/^a/, 'kedua')
      });
      const dupResult = duplicateFieldSchema.safeParse({ username: 'bc' });
      expect(dupResult.success).toBe(false);
      if (!dupResult.success) {
        expect(formatZodErrors(dupResult.error)).toEqual({ username: 'pertama' });
      }
    });
  });
});
