import { z } from 'zod';

const profileUpdateSchema = z
  .object({
    fullName: z
      .string({ required_error: 'Full name is required' })
      .trim()
      .min(1, 'Full name is required')
      .max(100, 'Full name cannot exceed 100 characters'),
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ required_error: 'Current password is required' })
      .min(1, 'Current password is required')
      .max(72, 'Password cannot exceed 72 characters'),
    newPassword: z
      .string({ required_error: 'New password is required' })
      .min(8, 'New password must be at least 8 characters')
      .max(72, 'New password cannot exceed 72 characters'),
  })
  .strict();

const deleteAccountSchema = z
  .object({
    password: z
      .string()
      .min(1, 'Password confirmation is required')
      .max(72, 'Password cannot exceed 72 characters')
      .optional(),
    confirmation: z.string().trim().min(1, 'Confirmation text is required').max(32).optional(),
  })
  .strict()
  .refine(
    (data) => Boolean(data.password) || Boolean(data.confirmation),
    {
      message: 'Password or DELETE confirmation is required',
      path: ['password'],
    }
  );

function formatZodFailure(error) {
  return {
    ok: false,
    error: 'Validation failed',
    details: error.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    })),
  };
}

export function validateProfileUpdate(payload) {
  const candidate =
    payload && typeof payload === 'object' && payload.fullName === undefined && payload.full_name !== undefined
      ? { fullName: payload.full_name }
      : payload;

  const parsed = profileUpdateSchema.safeParse(candidate);
  if (!parsed.success) {
    return formatZodFailure(parsed.error);
  }
  return { ok: true, data: parsed.data };
}

export function validateChangePassword(payload) {
  const parsed = changePasswordSchema.safeParse(payload);
  if (!parsed.success) {
    return formatZodFailure(parsed.error);
  }
  return { ok: true, data: parsed.data };
}

export function validateAccountDeletion(payload) {
  const parsed = deleteAccountSchema.safeParse(payload);
  if (!parsed.success) {
    return formatZodFailure(parsed.error);
  }
  return { ok: true, data: parsed.data };
}
