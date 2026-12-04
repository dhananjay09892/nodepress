import { createHash, randomBytes } from 'node:crypto';
import type { HookRegistry } from './hooks.js';
import type { Logger } from './logger.js';
import type { MailAdapter, MailMessage } from './mail.js';
import { assertPassword } from './passwords.js';
import type { User } from './users.js';

/** A reset token as stored. `tokenHash` is the SHA-256 of the secret; the secret is never stored. */
export interface PasswordResetRecord {
  id: number;
  userId: number;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface NewPasswordResetRecord {
  userId: number;
  tokenHash: string;
  expiresAt: Date;
}

/** Storage behind the password reset service. `@nodepress/db` provides `createPasswordResetsStore()`. */
export interface PasswordResetsStore {
  insert(row: NewPasswordResetRecord): Promise<PasswordResetRecord>;
  /**
   * Delete the row with this hash and return it, in one statement, so a token can be used by
   * only one request even when two arrive together.
   */
  take(tokenHash: string): Promise<PasswordResetRecord | undefined>;
  deleteByUser(userId: number): Promise<number>;
  /** Remove tokens that expired at or before `now`. Returns how many were removed. */
  deleteExpired(now: Date): Promise<number>;
}

/** What the reset service needs from the users service. */
export interface PasswordResetUsers {
  findByEmail(email: string): Promise<User | undefined>;
  update(id: number, input: { password: string }): Promise<User>;
}

/** Everything a plugin may want to see in the reset email. */
export interface PasswordResetMailContext {
  user: User;
  /** The full link the person must open; also contained in the default text. */
  link: string;
  expiresAt: Date;
}

declare module './hooks.js' {
  interface FilterMap {
    /** Change the password reset email (subject, text) before it is sent. The recipient is fixed. */
    'mail:password-reset': { value: MailMessage; context: PasswordResetMailContext };
  }
  interface ActionMap {
    'password:reset-requested': [info: { userId: number }];
    'password:reset': [info: { userId: number }];
  }
}

export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
export const RESET_TOKEN_PREFIX = 'npr_';
/** Prefix plus 32 random bytes as base64url (always 43 characters). */
const TOKEN_PATTERN = /^npr_[A-Za-z0-9_-]{43}$/;

/** SHA-256 is enough because the secret is 256 bits of randomness, not a human password. */
export function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateResetToken(): string {
  return RESET_TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

export function isResetTokenShape(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_PATTERN.test(token);
}

export function buildResetLink(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/admin/reset-password?token=${encodeURIComponent(token)}`;
}

/** The default email; `mail:password-reset` filters may replace it. */
export function defaultResetMail(
  to: string,
  context: PasswordResetMailContext,
  siteName: string,
): MailMessage {
  const minutes = Math.round(PASSWORD_RESET_TTL_MS / 60_000);
  return {
    to,
    subject: `Reset your ${siteName} password`,
    text: [
      `Someone asked to reset the password for your ${siteName} account.`,
      '',
      `Open this link to choose a new password (it works once and for ${minutes} minutes):`,
      context.link,
      '',
      'If you did not ask for this, you can ignore this email; your password stays the same.',
    ].join('\n'),
  };
}

export interface PasswordResetServiceOptions {
  store: PasswordResetsStore;
  users: PasswordResetUsers;
  hooks: HookRegistry;
  mail: MailAdapter;
  /** Public address of the site, for the link (for example `https://example.com`). */
  baseUrl: string;
  /** Ends every session of a user. */
  destroySessions: (userId: number) => Promise<unknown>;
  siteName?: () => string;
  logger?: Logger;
  ttlMs?: number;
  now?: () => Date;
}

export type PasswordResetOutcome = 'ok' | 'invalid_token';

export class PasswordResetService {
  readonly #o: PasswordResetServiceOptions;
  readonly #ttlMs: number;
  readonly #now: () => Date;

  constructor(options: PasswordResetServiceOptions) {
    this.#o = options;
    this.#ttlMs = options.ttlMs ?? PASSWORD_RESET_TTL_MS;
    this.#now = options.now ?? (() => new Date());
    if (!(this.#ttlMs > 0)) throw new RangeError('ttlMs must be positive');
  }

  /**
   * Email a reset link if the address belongs to a user. Returns nothing either way, so the
   * caller cannot tell; failures are logged, never thrown.
   */
  async request(email: string): Promise<void> {
    try {
      await this.#o.store.deleteExpired(this.#now());
      const user = await this.#o.users.findByEmail(email);
      if (!user) return;
      const token = generateResetToken();
      const expiresAt = new Date(this.#now().getTime() + this.#ttlMs);
      await this.#o.store.insert({ userId: user.id, tokenHash: hashResetToken(token), expiresAt });
      const context: PasswordResetMailContext = {
        user,
        link: buildResetLink(this.#o.baseUrl, token),
        expiresAt,
      };
      const base = defaultResetMail(user.email, context, this.#o.siteName?.() ?? 'NodePress');
      const filtered = await this.#o.hooks.applyFilters('mail:password-reset', base, context);
      // A plugin may change the wording but never the recipient.
      await this.#o.mail.send({ ...filtered, to: user.email });
      await this.#o.hooks.doAction('password:reset-requested', { userId: user.id });
    } catch (error) {
      this.#o.logger?.warn(`Password reset email failed: ${String(error)}`);
    }
  }

  /**
   * Set a new password with a reset token. The password is checked before the token is spent,
   * so a rejected password does not cost the person their link. Throws what
   * `assertPassword` and the users service throw for a bad password.
   */
  async confirm(token: unknown, password: string): Promise<PasswordResetOutcome> {
    assertPassword(password);
    if (!isResetTokenShape(token)) return 'invalid_token';
    const row = await this.#o.store.take(hashResetToken(token));
    if (!row || row.expiresAt.getTime() <= this.#now().getTime()) return 'invalid_token';
    await this.#o.users.update(row.userId, { password });
    await this.#o.store.deleteByUser(row.userId);
    await this.#o.destroySessions(row.userId);
    await this.#o.hooks.doAction('password:reset', { userId: row.userId });
    return 'ok';
  }
}

export function createPasswordResetService(
  options: PasswordResetServiceOptions,
): PasswordResetService {
  return new PasswordResetService(options);
}
