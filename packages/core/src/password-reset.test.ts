import { describe, expect, it } from 'vitest';
import { HookRegistry } from './hooks.js';
import {
  buildResetLink,
  createPasswordResetService,
  generateResetToken,
  hashResetToken,
  isResetTokenShape,
  PASSWORD_RESET_TTL_MS,
  type PasswordResetRecord,
  type PasswordResetsStore,
} from './password-reset.js';
import { createLogMailAdapter, createMemoryMailAdapter, isLogMailAdapter } from './mail.js';
import { silentLogger } from './logger.js';
import type { User } from './users.js';

const user: User = {
  id: 7,
  email: 'ada@example.com',
  displayName: 'Ada',
  role: 'author',
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

function memoryStore() {
  const rows = new Map<number, PasswordResetRecord>();
  let nextId = 1;
  const store: PasswordResetsStore & { rows: typeof rows } = {
    rows,
    async insert(row) {
      const rec = { id: nextId++, ...row, createdAt: new Date() };
      rows.set(rec.id, rec);
      return rec;
    },
    async take(hash) {
      const rec = [...rows.values()].find((r) => r.tokenHash === hash);
      if (rec) rows.delete(rec.id);
      return rec;
    },
    async deleteByUser(userId) {
      let n = 0;
      for (const [id, r] of rows) if (r.userId === userId && rows.delete(id)) n++;
      return n;
    },
    async deleteExpired(now) {
      let n = 0;
      for (const [id, r] of rows) if (r.expiresAt <= now && rows.delete(id)) n++;
      return n;
    },
  };
  return store;
}

function setup(over: { now?: () => Date; mailFails?: boolean } = {}) {
  const store = memoryStore();
  const mail = createMemoryMailAdapter();
  const hooks = new HookRegistry();
  const passwords: Array<[number, string]> = [];
  const destroyed: number[] = [];
  const warnings: string[] = [];
  const service = createPasswordResetService({
    store,
    hooks,
    mail: over.mailFails
      ? {
          async send() {
            throw new Error('smtp down');
          },
        }
      : mail,
    baseUrl: 'https://example.com/',
    users: {
      async findByEmail(email) {
        return email === user.email ? user : undefined;
      },
      async update(id, input) {
        passwords.push([id, input.password]);
        return user;
      },
    },
    destroySessions: async (id) => void destroyed.push(id),
    logger: { ...silentLogger, warn: (m: string) => void warnings.push(m) },
    ...(over.now ? { now: over.now } : {}),
  });
  return { store, mail, hooks, service, passwords, destroyed, warnings };
}

function tokenFromMail(text: string): string {
  const match = /token=(npr_[A-Za-z0-9_-]{43})/.exec(text);
  if (!match) throw new Error('no token in mail');
  return match[1]!;
}

describe('reset tokens', () => {
  it('are random, well formed and hashed with SHA-256', () => {
    const a = generateResetToken();
    expect(a).not.toBe(generateResetToken());
    expect(isResetTokenShape(a)).toBe(true);
    expect(isResetTokenShape('npr_short')).toBe(false);
    expect(isResetTokenShape(42)).toBe(false);
    expect(hashResetToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashResetToken(a)).not.toContain(a);
  });

  it('build a link under /admin with the token encoded', () => {
    expect(buildResetLink('https://x.test/', 'npr_a')).toBe(
      'https://x.test/admin/reset-password?token=npr_a',
    );
  });
});

describe('PasswordResetService.request', () => {
  it('emails a link to a known user and stores only the hash', async () => {
    const { service, mail, store } = setup();
    await service.request('ada@example.com');
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe('ada@example.com');
    expect(mail.sent[0]!.text).toContain('https://example.com/admin/reset-password?token=npr_');
    const token = tokenFromMail(mail.sent[0]!.text);
    const [row] = [...store.rows.values()];
    expect(row!.tokenHash).toBe(hashResetToken(token));
    expect(JSON.stringify([...store.rows.values()])).not.toContain(token);
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBeLessThanOrEqual(
      PASSWORD_RESET_TTL_MS + 1000,
    );
  });

  it('does nothing visible for an unknown address', async () => {
    const { service, mail, store } = setup();
    await service.request('nobody@example.com');
    expect(mail.sent).toHaveLength(0);
    expect(store.rows.size).toBe(0);
  });

  it('logs a mail failure instead of throwing', async () => {
    const { service, warnings } = setup({ mailFails: true });
    await expect(service.request('ada@example.com')).resolves.toBeUndefined();
    expect(warnings.join()).toContain('smtp down');
  });

  it('lets mail:password-reset change the text but never the recipient', async () => {
    const { service, mail, hooks } = setup();
    hooks.addFilter('mail:password-reset', (msg, ctx) => ({
      ...msg,
      to: 'evil@example.com',
      subject: `Hi ${ctx.user.displayName}`,
    }));
    await service.request('ada@example.com');
    expect(mail.sent[0]).toMatchObject({ to: 'ada@example.com', subject: 'Hi Ada' });
  });

  it('survives a throwing filter and sends the default mail', async () => {
    const { service, mail, hooks } = setup();
    hooks.addFilter('mail:password-reset', () => {
      throw new Error('plugin bug');
    });
    await service.request('ada@example.com');
    expect(mail.sent).toHaveLength(1);
  });
});

describe('PasswordResetService.confirm', () => {
  it('sets the password, ends sessions and removes the other tokens', async () => {
    const { service, mail, store, passwords, destroyed } = setup();
    await service.request('ada@example.com');
    await service.request('ada@example.com');
    expect(store.rows.size).toBe(2);
    const token = tokenFromMail(mail.sent[0]!.text);
    expect(await service.confirm(token, 'a brand new password')).toBe('ok');
    expect(passwords).toEqual([[7, 'a brand new password']]);
    expect(destroyed).toEqual([7]);
    expect(store.rows.size).toBe(0);
  });

  it('works only once', async () => {
    const { service, mail, passwords } = setup();
    await service.request('ada@example.com');
    const token = tokenFromMail(mail.sent[0]!.text);
    expect(await service.confirm(token, 'first password')).toBe('ok');
    expect(await service.confirm(token, 'second password')).toBe('invalid_token');
    expect(passwords).toHaveLength(1);
  });

  it('rejects an expired token after one hour', async () => {
    let now = new Date('2030-01-01T00:00:00Z');
    const { service, mail, passwords } = setup({ now: () => now });
    await service.request('ada@example.com');
    const token = tokenFromMail(mail.sent[0]!.text);
    now = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);
    expect(await service.confirm(token, 'late password')).toBe('invalid_token');
    expect(passwords).toHaveLength(0);
  });

  it('accepts a token just before it expires', async () => {
    let now = new Date('2030-01-01T00:00:00Z');
    const { service, mail } = setup({ now: () => now });
    await service.request('ada@example.com');
    const token = tokenFromMail(mail.sent[0]!.text);
    now = new Date(now.getTime() + PASSWORD_RESET_TTL_MS - 1);
    expect(await service.confirm(token, 'in time password')).toBe('ok');
  });

  it('rejects unknown and malformed tokens', async () => {
    const { service, passwords } = setup();
    expect(await service.confirm(generateResetToken(), 'whatever pw')).toBe('invalid_token');
    expect(await service.confirm('garbage', 'whatever pw')).toBe('invalid_token');
    expect(await service.confirm(undefined, 'whatever pw')).toBe('invalid_token');
    expect(passwords).toHaveLength(0);
  });

  it('does not spend the token on a rejected password', async () => {
    const { service, mail } = setup();
    await service.request('ada@example.com');
    const token = tokenFromMail(mail.sent[0]!.text);
    await expect(service.confirm(token, '')).rejects.toThrow();
    expect(await service.confirm(token, 'a fine password')).toBe('ok');
  });
});

describe('log mail adapter', () => {
  it('is recognised so password reset can stay off', () => {
    expect(isLogMailAdapter(createLogMailAdapter(silentLogger))).toBe(true);
    expect(isLogMailAdapter(createMemoryMailAdapter())).toBe(false);
  });
});
