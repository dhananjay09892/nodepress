import { createHmac, timingSafeEqual } from 'node:crypto';
import type { HookRegistry } from './hooks.js';
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from './recovery-codes.js';
import { deriveKey, openSecret, sealSecret } from './secret-box.js';
import { base32Encode, buildOtpauthUri, generateTotpSecret, verifyTotp } from './totp.js';
import type { User } from './users.js';

/** The `two_factor` row of a user. `secretEnc` is the encrypted TOTP secret; `enabledAt` is null until set-up is confirmed. */
export interface TwoFactorRecord {
  userId: number;
  secretEnc: string;
  enabledAt: Date | null;
  lastStep: number | null;
  createdAt: Date;
}

/** Storage behind the two-factor service. `@nodepress/db` provides `createTwoFactorStore()`. */
export interface TwoFactorStore {
  find(userId: number): Promise<TwoFactorRecord | undefined>;
  /** False (and nothing changed) when two-factor authentication is already on. */
  savePending(userId: number, secretEnc: string): Promise<boolean>;
  activate(userId: number, enabledAt: Date, step: number): Promise<boolean>;
  /** Accept a time step only if it is newer than the last accepted one; one statement, so a code is used once. */
  claimStep(userId: number, step: number): Promise<boolean>;
  remove(userId: number): Promise<boolean>;
  replaceRecoveryCodes(userId: number, hashes: string[]): Promise<void>;
  /** Delete the code with this hash; true when there was one (one statement, so a code is used once). */
  takeRecoveryCode(userId: number, hash: string): Promise<boolean>;
  countRecoveryCodes(userId: number): Promise<number>;
}

/** What a login needs: whether a second factor is asked for and which ones can answer it. */
export interface TwoFactorRequirement {
  required: boolean;
  /** Factor ids: `totp` and `recovery` are built in; plugins add their own. */
  factors: string[];
}

export interface TwoFactorVerifyContext {
  user: User;
  factor: string;
  code: string;
}

declare module './hooks.js' {
  interface FilterMap {
    /**
     * Runs after a correct password. Core sets `required` when the user has TOTP on; a plugin may
     * require a second step for other reasons and name its own factor in `factors`.
     */
    'auth:2fa-required': { value: TwoFactorRequirement; context: { user: User } };
    /** Check a code for a factor that a plugin added. Return `true` to accept; the default is `false`. */
    'auth:2fa-verify': { value: boolean; context: TwoFactorVerifyContext };
  }
  interface ActionMap {
    'auth:2fa-enabled': [info: { userId: number }];
    'auth:2fa-disabled': [info: { userId: number }];
  }
}

export const TWO_FACTOR_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const BUILT_IN_FACTORS = ['totp', 'recovery'] as const;

export class TwoFactorAlreadyEnabledError extends Error {
  constructor() {
    super('Two-factor authentication is already on');
    this.name = 'TwoFactorAlreadyEnabledError';
  }
}

export interface TwoFactorServiceOptions {
  store: TwoFactorStore;
  hooks: HookRegistry;
  /** The server secret (32+ characters); keys for the TOTP secrets, recovery codes and login challenges derive from it. */
  serverSecret: string;
  /** The name authenticator apps show next to the account. */
  issuer?: () => string;
  challengeTtlMs?: number;
  now?: () => Date;
}

export interface TwoFactorStatus {
  enabled: boolean;
  recoveryCodesRemaining: number;
}

export class TwoFactorService {
  readonly #o: TwoFactorServiceOptions;
  readonly #secretKey: Buffer;
  readonly #codeKey: Buffer;
  readonly #challengeKey: Buffer;
  readonly #now: () => Date;
  readonly #challengeTtlMs: number;

  constructor(options: TwoFactorServiceOptions) {
    this.#o = options;
    this.#secretKey = deriveKey(options.serverSecret, 'nodepress:2fa:secret:v1');
    this.#codeKey = deriveKey(options.serverSecret, 'nodepress:2fa:recovery:v1');
    this.#challengeKey = deriveKey(options.serverSecret, 'nodepress:2fa:challenge:v1');
    this.#now = options.now ?? (() => new Date());
    this.#challengeTtlMs = options.challengeTtlMs ?? TWO_FACTOR_CHALLENGE_TTL_MS;
  }

  async isEnabled(userId: number): Promise<boolean> {
    return (await this.#o.store.find(userId))?.enabledAt != null;
  }

  async status(userId: number): Promise<TwoFactorStatus> {
    const enabled = await this.isEnabled(userId);
    return {
      enabled,
      recoveryCodesRemaining: enabled ? await this.#o.store.countRecoveryCodes(userId) : 0,
    };
  }

  /**
   * Make a new secret and keep it (encrypted) until `confirmSetup` is called with a valid
   * code. This is the only time the secret leaves the service. Starting again replaces an
   * unconfirmed secret; throws `TwoFactorAlreadyEnabledError` when it is already on.
   */
  async beginSetup(user: User): Promise<{ secret: string; otpauthUri: string }> {
    const secret = generateTotpSecret();
    const saved = await this.#o.store.savePending(
      user.id,
      sealSecret(secret, this.#secretKey, aad(user.id)),
    );
    if (!saved) throw new TwoFactorAlreadyEnabledError();
    return {
      secret: base32Encode(secret),
      otpauthUri: buildOtpauthUri({
        issuer: this.#o.issuer?.() ?? 'NodePress',
        account: user.email,
        secret,
      }),
    };
  }

  /**
   * Turn two-factor authentication on after one valid code. Returns the 10 recovery codes
   * (shown once; only keyed hashes are stored), or `null` for a wrong code or when set-up
   * was not started.
   */
  async confirmSetup(userId: number, code: string): Promise<string[] | null> {
    const row = await this.#o.store.find(userId);
    if (!row || row.enabledAt) return null;
    const secret = openSecret(row.secretEnc, this.#secretKey, aad(userId));
    if (!secret) return null;
    const step = verifyTotp(secret, code, { now: this.#now().getTime(), minStep: row.lastStep });
    if (step === null) return null;
    const codes = generateRecoveryCodes();
    await this.#o.store.replaceRecoveryCodes(
      userId,
      codes.map((c) => hashRecoveryCode(c, this.#codeKey)),
    );
    if (!(await this.#o.store.activate(userId, this.#now(), step))) return null;
    await this.#o.hooks.doAction('auth:2fa-enabled', { userId });
    return codes;
  }

  /** Check a TOTP code of an enabled user. Each time step works once, whichever of the three in the window it was. */
  async verifyCode(userId: number, code: string): Promise<boolean> {
    const row = await this.#o.store.find(userId);
    if (!row?.enabledAt) return false;
    const secret = openSecret(row.secretEnc, this.#secretKey, aad(userId));
    if (!secret) return false;
    const step = verifyTotp(secret, code, { now: this.#now().getTime(), minStep: row.lastStep });
    if (step === null) return false;
    // Atomic: of two requests with the same code only one gets true.
    return this.#o.store.claimStep(userId, step);
  }

  /** Use up one recovery code. Spaces, hyphens and case do not matter. */
  async verifyRecoveryCode(userId: number, input: string): Promise<boolean> {
    const code = normalizeRecoveryCode(input);
    if (!code || !(await this.isEnabled(userId))) return false;
    return this.#o.store.takeRecoveryCode(userId, hashRecoveryCode(code, this.#codeKey));
  }

  /** Check an answer to the login challenge for any factor: built in, or one a plugin added. */
  async verifyFactor(user: User, factor: string, code: string): Promise<boolean> {
    if (factor === 'totp') return this.verifyCode(user.id, code);
    if (factor === 'recovery') return this.verifyRecoveryCode(user.id, code);
    const accepted = await this.#o.hooks.applyFilters('auth:2fa-verify', false, {
      user,
      factor,
      code,
    });
    return accepted === true;
  }

  /** Turn it off (disable by the user, or reset by an administrator). True if there was anything to remove. */
  async remove(userId: number): Promise<boolean> {
    const removed = await this.#o.store.remove(userId);
    if (removed) await this.#o.hooks.doAction('auth:2fa-disabled', { userId });
    return removed;
  }

  /**
   * Whether this login must pass a second step. Plugins can change the answer through the
   * `auth:2fa-required` filter; a plugin that throws or returns nonsense is ignored.
   */
  async requirementFor(user: User): Promise<TwoFactorRequirement> {
    const enabled = await this.isEnabled(user.id);
    const base: TwoFactorRequirement = {
      required: enabled,
      factors: enabled ? [...BUILT_IN_FACTORS] : [],
    };
    const result = await this.#o.hooks.applyFilters('auth:2fa-required', base, { user });
    const added =
      result && Array.isArray(result.factors)
        ? result.factors.filter((f): f is string => typeof f === 'string' && f !== '')
        : [];
    // A plugin can add a step but never switch off the user's own TOTP.
    const factors = [...new Set([...base.factors, ...added])];
    const required = enabled || (result?.required === true && factors.length > 0);
    return { required, factors: required ? factors : [] };
  }

  /** A signed, short-lived ticket that says "this person passed the password step". */
  issueChallenge(userId: number): string {
    const payload = Buffer.from(
      `${userId}.${this.#now().getTime() + this.#challengeTtlMs}`,
    ).toString('base64url');
    return `${payload}.${this.#sign(payload)}`;
  }

  /** The user id a challenge was issued for, or `null` when it is forged, damaged or expired. */
  openChallenge(token: unknown): number | null {
    if (typeof token !== 'string' || token.length > 200) return null;
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra !== undefined) return null;
    const expected = Buffer.from(this.#sign(payload));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const [id, expires] = Buffer.from(payload, 'base64url').toString().split('.').map(Number);
    if (!Number.isSafeInteger(id) || !Number.isFinite(expires)) return null;
    if (expires! <= this.#now().getTime()) return null;
    return id!;
  }

  #sign(payload: string): string {
    return createHmac('sha256', this.#challengeKey).update(payload).digest('base64url');
  }
}

function aad(userId: number): string {
  return `user:${userId}`;
}

export function createTwoFactorService(options: TwoFactorServiceOptions): TwoFactorService {
  return new TwoFactorService(options);
}
