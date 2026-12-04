// Form helpers for the Profile screen. No imports, so they can be tested without the admin build.

export const MAX_PASSWORD_LENGTH = 1024;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_TOKEN_NAME_LENGTH = 100;

export interface ProfileValues {
  displayName: string;
  email: string;
}

export type FieldErrors<K extends string> = Partial<Record<K, string>>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Only the fields that changed (names trimmed, emails lower-cased, as the server stores them). */
export function diffProfile(current: ProfileValues, draft: ProfileValues): Partial<ProfileValues> {
  const patch: Partial<ProfileValues> = {};
  const displayName = draft.displayName.trim();
  const email = draft.email.trim().toLowerCase();
  if (displayName !== current.displayName) patch.displayName = displayName;
  if (email !== current.email.toLowerCase()) patch.email = email;
  return patch;
}

export type ProfileField = 'displayName' | 'email' | 'currentPassword';

/** Problems with a profile edit, by field. A changed email needs the current password. */
export function validateProfile(
  current: ProfileValues,
  draft: ProfileValues & { currentPassword: string },
): FieldErrors<ProfileField> {
  const errors: FieldErrors<ProfileField> = {};
  const patch = diffProfile(current, draft);
  if (draft.displayName.trim() === '') errors.displayName = 'Enter a display name.';
  if (draft.email.trim() === '' || !EMAIL_PATTERN.test(draft.email.trim())) {
    errors.email = 'Enter a valid email address.';
  }
  if (patch.email !== undefined && draft.currentPassword === '') {
    errors.currentPassword = 'Enter your current password to change your email.';
  }
  return errors;
}

export type PasswordField = 'currentPassword' | 'newPassword' | 'confirmPassword';

export function validatePasswordChange(draft: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): FieldErrors<PasswordField> {
  const errors: FieldErrors<PasswordField> = {};
  if (draft.currentPassword === '') errors.currentPassword = 'Enter your current password.';
  if (draft.newPassword.length < MIN_PASSWORD_LENGTH) {
    errors.newPassword = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  } else if (draft.newPassword.length > MAX_PASSWORD_LENGTH) {
    errors.newPassword = `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  } else if (draft.newPassword === draft.currentPassword) {
    errors.newPassword = 'Choose a password different from the current one.';
  }
  if (draft.confirmPassword !== draft.newPassword) {
    errors.confirmPassword = 'The two passwords do not match.';
  }
  return errors;
}

/** A token name is trimmed and must be 1 to 100 characters; returns an error text or null. */
export function validateTokenName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'Enter a name for the token.';
  if (trimmed.length > MAX_TOKEN_NAME_LENGTH) {
    return `Use at most ${MAX_TOKEN_NAME_LENGTH} characters.`;
  }
  return null;
}

/** "Never" or a readable date for the token table. Invalid input reads as "Unknown". */
export function formatTokenDate(iso: string | null, empty = 'Never'): string {
  if (iso === null) return empty;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}
