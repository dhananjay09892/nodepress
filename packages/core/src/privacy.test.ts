import { describe, expect, it } from 'vitest';
import {
  createPrivacyService,
  hashSubject,
  parseRetentionDays,
  PrivacyError,
  type NewPrivacyAuditEntry,
  type PrivacyAuditEntry,
  type PrivacyContactMessage,
  type PrivacyPorts,
} from './privacy.js';

const NOW = new Date('2026-06-01T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function setup(options: { lastAdmin?: boolean } = {}) {
  const audit: PrivacyAuditEntry[] = [];
  const calls: string[] = [];
  const messages: PrivacyContactMessage[] = [
    {
      id: 1,
      form: 'contact',
      name: 'Ada',
      email: 'Ada@Example.com',
      message: 'secret words',
      mailStatus: 'sent',
      createdAt: new Date(NOW.getTime() - 40 * DAY),
    },
    {
      id: 2,
      form: 'contact',
      name: 'Bob',
      email: 'bob@example.com',
      message: 'recent',
      mailStatus: 'sent',
      createdAt: new Date(NOW.getTime() - 2 * DAY),
    },
  ];
  const ports: PrivacyPorts = {
    now: () => NOW,
    users: {
      async findByEmail(email) {
        return email === 'ada@example.com'
          ? {
              id: 7,
              email,
              displayName: 'Ada',
              role: 'author',
              createdAt: NOW,
              updatedAt: NOW,
            }
          : undefined;
      },
      async anonymise(id) {
        if (options.lastAdmin) throw new Error('The last administrator cannot be removed');
        calls.push(`anonymise ${id}`);
      },
    },
    content: {
      async listByAuthor() {
        return [
          { id: 3, type: 'post', status: 'published', title: 'Hi', slug: 'hi', createdAt: NOW },
        ];
      },
      async detachAuthor(id) {
        calls.push(`detach ${id}`);
        return 1;
      },
    },
    tokens: {
      async list() {
        return [{ id: 9, name: 'CI', createdAt: NOW, lastUsedAt: null, expiresAt: null }];
      },
      async revokeAll() {
        calls.push('revoke');
        return 1;
      },
    },
    sessions: {
      async destroyAllForUser() {
        calls.push('sessions');
        return 2;
      },
    },
    contact: {
      async findByEmail(email) {
        return messages.filter((m) => m.email.toLowerCase() === email);
      },
      async deleteByEmail(email) {
        const before = messages.length;
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i]!.email.toLowerCase() === email) messages.splice(i, 1);
        }
        return before - messages.length;
      },
      async deleteOlderThan(date) {
        const before = messages.length;
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i]!.createdAt < date) messages.splice(i, 1);
        }
        return before - messages.length;
      },
    },
    audit: {
      async insert(entry: NewPrivacyAuditEntry) {
        const row = { ...entry, id: audit.length + 1, createdAt: NOW };
        audit.push(row);
        return row;
      },
      async list() {
        return [...audit].reverse();
      },
      async count() {
        return audit.length;
      },
    },
  };
  return { service: createPrivacyService(ports), audit, calls, messages };
}

describe('export', () => {
  it('returns the account, content, messages and token names, without secrets', async () => {
    const { service } = setup();
    const result = await service.export(' ADA@example.com ', 1);
    expect(result.email).toBe('ada@example.com');
    expect(result.user).toMatchObject({ id: 7, displayName: 'Ada', role: 'author' });
    expect(result.content.map((c) => c.title)).toEqual(['Hi']);
    expect(result.contactSubmissions.map((m) => m.message)).toEqual(['secret words']);
    expect(result.apiTokens).toEqual([expect.objectContaining({ name: 'CI' })]);
    const text = JSON.stringify(result);
    expect(text).not.toMatch(/passwordHash|tokenHash|ipHash/);
    expect(result.counts).toEqual({ user: 1, content: 1, contactSubmissions: 1, apiTokens: 1 });
  });

  it('answers an address with no data with empty lists', async () => {
    const { service } = setup();
    const result = await service.export('nobody@example.com', 1);
    expect(result.user).toBeNull();
    expect(result.counts).toEqual({ user: 0, content: 0, contactSubmissions: 0, apiTokens: 0 });
  });

  it('rejects an invalid address and writes no audit row', async () => {
    const { service, audit } = setup();
    await expect(service.export('nope', 1)).rejects.toMatchObject({ code: 'invalid_email' });
    expect(audit).toHaveLength(0);
  });

  it('writes an audit row with counts and a hash, never the data', async () => {
    const { service, audit } = setup();
    await service.export('ada@example.com', 5);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'export', actorId: 5 });
    expect(audit[0]!.subjectHash).toBe(hashSubject('ada@example.com'));
    const text = JSON.stringify(audit[0]);
    expect(text).not.toContain('ada@example.com');
    expect(text).not.toContain('secret words');
  });
});

describe('erase', () => {
  it('needs the confirmation to equal the address', async () => {
    const { service, calls, messages } = setup();
    await expect(service.erase('ada@example.com', 'other@example.com', 1)).rejects.toBeInstanceOf(
      PrivacyError,
    );
    await expect(service.erase('ada@example.com', undefined, 1)).rejects.toMatchObject({
      code: 'confirmation_mismatch',
    });
    expect(calls).toEqual([]);
    expect(messages).toHaveLength(2);
  });

  it('anonymises the account, keeps content, ends sessions and tokens, deletes messages', async () => {
    const { service, calls, messages, audit } = setup();
    const result = await service.erase('ada@example.com', 'ADA@example.com', 1);
    expect(result).toEqual({
      email: 'ada@example.com',
      userAnonymised: true,
      contentKept: 1,
      contactDeleted: 1,
      tokensRevoked: 1,
      sessionsEnded: 2,
    });
    expect(calls).toEqual(['anonymise 7', 'detach 7', 'revoke', 'sessions']);
    expect(messages.map((m) => m.name)).toEqual(['Bob']);
    expect(audit[0]).toMatchObject({ action: 'erase', actorId: 1 });
    expect(JSON.stringify(audit[0])).not.toContain('ada@example.com');
  });

  it('refuses to erase the account of the person asking', async () => {
    const { service, calls } = setup();
    await expect(service.erase('ada@example.com', 'ada@example.com', 7)).rejects.toMatchObject({
      code: 'cannot_erase_self',
    });
    expect(calls).toEqual([]);
  });

  it('changes nothing when the account cannot be anonymised', async () => {
    const { service, calls, messages, audit } = setup({ lastAdmin: true });
    await expect(service.erase('ada@example.com', 'ada@example.com', 1)).rejects.toThrow(
      /last administrator/,
    );
    expect(calls).toEqual([]);
    expect(messages).toHaveLength(2);
    expect(audit).toHaveLength(0);
  });

  it('deletes only messages for an address with no account', async () => {
    const { service } = setup();
    const result = await service.erase('bob@example.com', 'bob@example.com', 1);
    expect(result).toMatchObject({ userAnonymised: false, contactDeleted: 1, tokensRevoked: 0 });
  });
});

describe('retention', () => {
  it('does nothing while off or with a bad value', async () => {
    const { service, messages, audit } = setup();
    for (const value of [undefined, 0, null, -3, 1.5, 'x', 99999]) {
      expect(await service.runRetention(value)).toBe(0);
    }
    expect(messages).toHaveLength(2);
    expect(audit).toHaveLength(0);
  });

  it('deletes messages older than the limit and writes an audit row', async () => {
    const { service, messages, audit } = setup();
    expect(await service.runRetention(30)).toBe(1);
    expect(messages.map((m) => m.name)).toEqual(['Bob']);
    expect(audit[0]).toMatchObject({ action: 'retention', actorId: null, subjectHash: null });
    expect(audit[0]!.counts).toEqual({ contactDeleted: 1 });
    expect(await service.runRetention(30)).toBe(0);
    expect(audit).toHaveLength(1);
  });
});

describe('parseRetentionDays', () => {
  it('maps off values to null and validates the rest', () => {
    expect(parseRetentionDays(0)).toBeNull();
    expect(parseRetentionDays(null)).toBeNull();
    expect(parseRetentionDays(90)).toBe(90);
    expect(() => parseRetentionDays(-1)).toThrow(RangeError);
    expect(() => parseRetentionDays(2.5)).toThrow(RangeError);
    expect(() => parseRetentionDays('30')).toThrow(RangeError);
    expect(() => parseRetentionDays(4000)).toThrow(RangeError);
  });
});
