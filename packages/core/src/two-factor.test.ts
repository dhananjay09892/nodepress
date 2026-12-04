import { describe, expect, it } from 'vitest';
import { HookRegistry } from './hooks.js';
import { base32Decode, totpCode, totpStep } from './totp.js';
import {
  TwoFactorAlreadyEnabledError,
  createTwoFactorService,
  type TwoFactorRecord,
  type TwoFactorStore,
} from './two-factor.js';
import type { User } from './users.js';

const SERVER_SECRET = 'a server secret that is long enough to use';

function memoryStore() {
  const rows = new Map<number, TwoFactorRecord>();
  const codes = new Map<number, Set<string>>();
  const store: TwoFactorStore = {
    async find(id) {
      return rows.get(id);
    },
    async savePending(id, secretEnc) {
      const row = rows.get(id);
      if (row?.enabledAt) return false;
      rows.set(id, {
        userId: id,
        secretEnc,
        enabledAt: null,
        lastStep: null,
        createdAt: new Date(),
      });
      return true;
    },
    async activate(id, enabledAt, step) {
      const row = rows.get(id);
      if (!row || row.enabledAt) return false;
      rows.set(id, { ...row, enabledAt, lastStep: step });
      return true;
    },
    async claimStep(id, step) {
      const row = rows.get(id);
      if (!row || (row.lastStep !== null && row.lastStep >= step)) return false;
      row.lastStep = step;
      return true;
    },
    async remove(id) {
      codes.delete(id);
      return rows.delete(id);
    },
    async replaceRecoveryCodes(id, hashes) {
      codes.set(id, new Set(hashes));
    },
    async takeRecoveryCode(id, hash) {
      return codes.get(id)?.delete(hash) ?? false;
    },
    async countRecoveryCodes(id) {
      return codes.get(id)?.size ?? 0;
    },
  };
  return { store, rows, codes };
}

const user = (id: number): User => ({
  id,
  email: `u${id}@example.com`,
  displayName: `U${id}`,
  role: 'author',
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

function setup(now = { ms: 1_800_000_000_000 }) {
  const memory = memoryStore();
  const hooks = new HookRegistry();
  const service = createTwoFactorService({
    store: memory.store,
    hooks,
    serverSecret: SERVER_SECRET,
    issuer: () => 'Test Site',
    now: () => new Date(now.ms),
  });
  return { ...memory, hooks, service, now };
}

/** Run set-up to the end and return the secret and the recovery codes. */
async function enable(ctx: ReturnType<typeof setup>, id = 1) {
  const { secret } = await ctx.service.beginSetup(user(id));
  const key = base32Decode(secret);
  const codes = await ctx.service.confirmSetup(id, totpCode(key, ctx.now.ms));
  return { key, codes: codes! };
}

describe('set-up', () => {
  it('returns the key and URI once, stores the secret encrypted, and activates on a valid code', async () => {
    const ctx = setup();
    const { secret, otpauthUri } = await ctx.service.beginSetup(user(1));
    expect(otpauthUri).toContain(`secret=${secret}`);
    expect(otpauthUri).toContain('issuer=Test%20Site');
    expect(otpauthUri.startsWith('otpauth://totp/Test%20Site:u1%40example.com?')).toBe(true);
    // Stored encrypted: the key appears nowhere in the row, and it is not the raw bytes either.
    const row = ctx.rows.get(1)!;
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(row.secretEnc.startsWith('v1.')).toBe(true);
    expect(await ctx.service.isEnabled(1)).toBe(false);

    const key = base32Decode(secret);
    expect(await ctx.service.confirmSetup(1, '000000')).toBeNull();
    expect(await ctx.service.isEnabled(1)).toBe(false);
    const codes = await ctx.service.confirmSetup(1, totpCode(key, ctx.now.ms));
    expect(codes).toHaveLength(10);
    expect(await ctx.service.status(1)).toEqual({ enabled: true, recoveryCodesRemaining: 10 });
  });

  it('keeps recovery codes only as hashes', async () => {
    const ctx = setup();
    const { codes } = await enable(ctx);
    const stored = [...ctx.codes.get(1)!];
    expect(stored).toHaveLength(10);
    for (const code of codes) {
      expect(stored).not.toContain(code);
      expect(stored.join()).not.toContain(code.replace('-', ''));
    }
  });

  it('refuses to start again when it is already on, and cannot confirm twice', async () => {
    const ctx = setup();
    const { key } = await enable(ctx);
    await expect(ctx.service.beginSetup(user(1))).rejects.toBeInstanceOf(
      TwoFactorAlreadyEnabledError,
    );
    expect(await ctx.service.confirmSetup(1, totpCode(key, ctx.now.ms + 30_000))).toBeNull();
  });

  it('cannot confirm without starting, and starting again replaces an unconfirmed secret', async () => {
    const ctx = setup();
    expect(await ctx.service.confirmSetup(1, '123456')).toBeNull();
    const first = await ctx.service.beginSetup(user(1));
    const second = await ctx.service.beginSetup(user(1));
    expect(second.secret).not.toBe(first.secret);
    expect(
      await ctx.service.confirmSetup(1, totpCode(base32Decode(first.secret), ctx.now.ms)),
    ).toBeNull();
    expect(
      await ctx.service.confirmSetup(1, totpCode(base32Decode(second.secret), ctx.now.ms)),
    ).toHaveLength(10);
  });

  it('does not activate for a secret copied to another user', async () => {
    const ctx = setup();
    const { key } = await enable(ctx, 1);
    ctx.rows.set(2, { ...ctx.rows.get(1)!, userId: 2, enabledAt: new Date() });
    expect(await ctx.service.verifyCode(2, totpCode(key, ctx.now.ms + 30_000))).toBe(false);
  });

  it('announces enabling and disabling', async () => {
    const ctx = setup();
    const seen: string[] = [];
    ctx.hooks.addAction('auth:2fa-enabled', ({ userId }) => void seen.push(`on:${userId}`));
    ctx.hooks.addAction('auth:2fa-disabled', ({ userId }) => void seen.push(`off:${userId}`));
    await enable(ctx);
    expect(await ctx.service.remove(1)).toBe(true);
    expect(await ctx.service.remove(1)).toBe(false);
    expect(seen).toEqual(['on:1', 'off:1']);
    expect(await ctx.service.status(1)).toEqual({ enabled: false, recoveryCodesRemaining: 0 });
  });
});

describe('verifying codes', () => {
  it('accepts a later code, the previous and the next step, but each only once', async () => {
    const ctx = setup();
    const { key } = await enable(ctx);
    // The code used to confirm set-up cannot be reused to log in.
    expect(await ctx.service.verifyCode(1, totpCode(key, ctx.now.ms))).toBe(false);
    // Clock moves on 60 s: the code of the next step works once.
    ctx.now.ms += 60_000;
    const code = totpCode(key, ctx.now.ms);
    expect(await ctx.service.verifyCode(1, code)).toBe(true);
    expect(await ctx.service.verifyCode(1, code)).toBe(false);
    // The earlier step is now refused as well (never goes backwards) ...
    expect(await ctx.service.verifyCode(1, totpCode(key, ctx.now.ms - 30_000))).toBe(false);
    // ... while the next step (a phone clock a little ahead) is still accepted.
    expect(await ctx.service.verifyCode(1, totpCode(key, ctx.now.ms + 30_000))).toBe(true);
  });

  it('accepts the previous step when nothing newer was used', async () => {
    const ctx = setup();
    const { key } = await enable(ctx);
    ctx.now.ms += 90_000;
    expect(await ctx.service.verifyCode(1, totpCode(key, ctx.now.ms - 30_000))).toBe(true);
  });

  it('refuses codes two steps away and wrong or malformed codes', async () => {
    const ctx = setup();
    const { key } = await enable(ctx);
    ctx.now.ms += 120_000;
    expect(await ctx.service.verifyCode(1, totpCode(key, ctx.now.ms - 60_000))).toBe(false);
    expect(await ctx.service.verifyCode(1, totpCode(key, ctx.now.ms + 60_000))).toBe(false);
    for (const bad of ['', 'abcdef', '12345'])
      expect(await ctx.service.verifyCode(1, bad)).toBe(false);
  });

  it('lets only one of two simultaneous requests use a code', async () => {
    const ctx = setup();
    const { key } = await enable(ctx);
    ctx.now.ms += 60_000;
    const code = totpCode(key, ctx.now.ms);
    const results = await Promise.all([
      ctx.service.verifyCode(1, code),
      ctx.service.verifyCode(1, code),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('refuses users without two-factor authentication', async () => {
    const ctx = setup();
    expect(await ctx.service.verifyCode(9, '123456')).toBe(false);
    expect(await ctx.service.verifyRecoveryCode(9, 'ABCDE-FGHJK')).toBe(false);
  });

  it('keeps the step in the code window used for the last accepted step', () => {
    expect(totpStep(1_800_000_000_000)).toBe(60_000_000);
  });
});

describe('recovery codes', () => {
  it('work once, in any case or spacing, and only for their own user', async () => {
    const ctx = setup();
    const { codes } = await enable(ctx, 1);
    await enable(ctx, 2);
    const [first, second] = codes;
    expect(await ctx.service.verifyRecoveryCode(2, first!)).toBe(false);
    expect(await ctx.service.verifyRecoveryCode(1, first!.toLowerCase().replace('-', ' '))).toBe(
      true,
    );
    expect(await ctx.service.verifyRecoveryCode(1, first!)).toBe(false);
    expect(await ctx.service.verifyRecoveryCode(1, second!)).toBe(true);
    expect(await ctx.service.status(1)).toEqual({ enabled: true, recoveryCodesRemaining: 8 });
    expect(await ctx.service.verifyRecoveryCode(1, 'not a code')).toBe(false);
  });
});

describe('login requirement and challenge', () => {
  it('requires a second step only for users who enabled it', async () => {
    const ctx = setup();
    expect(await ctx.service.requirementFor(user(1))).toEqual({ required: false, factors: [] });
    await enable(ctx);
    expect(await ctx.service.requirementFor(user(1))).toEqual({
      required: true,
      factors: ['totp', 'recovery'],
    });
  });

  it('lets a plugin require and add a factor through auth:2fa-required, and verify it', async () => {
    const ctx = setup();
    ctx.hooks.addFilter('auth:2fa-required', (value, context) =>
      context.user.id === 5
        ? { required: true, factors: [...value.factors, 'hardware-key'] }
        : value,
    );
    ctx.hooks.addFilter('auth:2fa-verify', (value, context) =>
      context.factor === 'hardware-key' && context.code === 'tap' ? true : value,
    );
    expect(await ctx.service.requirementFor(user(5))).toEqual({
      required: true,
      factors: ['hardware-key'],
    });
    expect(await ctx.service.requirementFor(user(6))).toEqual({ required: false, factors: [] });
    expect(await ctx.service.verifyFactor(user(5), 'hardware-key', 'tap')).toBe(true);
    expect(await ctx.service.verifyFactor(user(5), 'hardware-key', 'nope')).toBe(false);
    expect(await ctx.service.verifyFactor(user(5), 'unknown', 'tap')).toBe(false);
  });

  it("isolates a failing plugin and never lets one switch off a user's own TOTP", async () => {
    const ctx = setup();
    await enable(ctx);
    ctx.hooks.addFilter('auth:2fa-required', () => {
      throw new Error('plugin bug');
    });
    ctx.hooks.addFilter('auth:2fa-required', () => ({ required: false, factors: [] }), {
      priority: 20,
    });
    ctx.hooks.addFilter('auth:2fa-verify', () => {
      throw new Error('plugin bug');
    });
    expect(await ctx.service.requirementFor(user(1))).toEqual({
      required: true,
      factors: ['totp', 'recovery'],
    });
    expect(await ctx.service.verifyFactor(user(1), 'other', '1')).toBe(false);
  });

  it('ignores a plugin that returns nonsense', async () => {
    const ctx = setup();
    ctx.hooks.addFilter('auth:2fa-required', () => ({ required: true, factors: 'x' }) as never);
    expect(await ctx.service.requirementFor(user(1))).toEqual({ required: false, factors: [] });
  });

  it('issues challenges that expire and cannot be forged', () => {
    const ctx = setup();
    const token = ctx.service.issueChallenge(7);
    expect(ctx.service.openChallenge(token)).toBe(7);
    const [payload, signature] = token.split('.');
    const forged = `${Buffer.from(`8.${ctx.now.ms + 1000}`).toString('base64url')}.${signature}`;
    expect(ctx.service.openChallenge(forged)).toBeNull();
    expect(ctx.service.openChallenge(`${payload}.${signature!.slice(1)}`)).toBeNull();
    expect(ctx.service.openChallenge(`${payload}.`)).toBeNull();
    expect(ctx.service.openChallenge('x')).toBeNull();
    expect(ctx.service.openChallenge(undefined)).toBeNull();
    expect(ctx.service.openChallenge(`${token}.x`)).toBeNull();
    ctx.now.ms += 5 * 60 * 1000 - 1;
    expect(ctx.service.openChallenge(token)).toBe(7);
    ctx.now.ms += 1;
    expect(ctx.service.openChallenge(token)).toBeNull();
  });

  it('does not accept a challenge from another server secret', () => {
    const a = setup();
    const b = createTwoFactorService({
      store: memoryStore().store,
      hooks: new HookRegistry(),
      serverSecret: `${SERVER_SECRET} but different`,
      now: () => new Date(a.now.ms),
    });
    expect(b.openChallenge(a.service.issueChallenge(1))).toBeNull();
  });
});
