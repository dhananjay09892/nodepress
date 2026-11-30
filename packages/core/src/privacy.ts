import { createHash } from 'node:crypto';
import { isEmailAddress } from './mail.js';

declare module './options.js' {
  interface OptionMap {
    /** Contact messages older than this many days are deleted every day. 0 (the default) keeps them. */
    contact_retention_days: number;
  }
}

declare module './hooks.js' {
  interface ActionMap {
    /** Personal data was exported or erased (or removed by the retention job). Counts only. */
    'privacy:action': [entry: PrivacyAuditEntry];
  }
}

export const PRIVACY_RETENTION_JOB = 'privacy:retention';
export const RETENTION_OPTION = 'contact_retention_days';
export const MAX_RETENTION_DAYS = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;

export type PrivacyAction = 'export' | 'erase' | 'retention';

/** What the audit log keeps: who, when and how many records. Never the data itself. */
export interface PrivacyAuditEntry {
  id: number;
  action: PrivacyAction;
  /** The administrator who ran it; `null` for the retention job. */
  actorId: number | null;
  /** SHA-256 of the lower-cased email, so a request can be matched without keeping the address. */
  subjectHash: string | null;
  counts: Record<string, number>;
  createdAt: Date;
}

export type NewPrivacyAuditEntry = Omit<PrivacyAuditEntry, 'id' | 'createdAt'>;

export interface PrivacyAuditStore {
  insert(entry: NewPrivacyAuditEntry): Promise<PrivacyAuditEntry>;
  /** Newest first. */
  list(options: { limit: number; offset: number }): Promise<PrivacyAuditEntry[]>;
  count(): Promise<number>;
}

export interface PrivacyUser {
  id: number;
  email: string;
  displayName: string;
  role: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrivacyContentItem {
  id: number;
  type: string;
  status: string;
  title: string;
  slug: string;
  createdAt: Date;
}

export interface PrivacyApiToken {
  id: number;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
}

export interface PrivacyContactMessage {
  id: number;
  form: string;
  name: string;
  email: string;
  message: string;
  mailStatus: string;
  createdAt: Date;
}

/** The parts of the system the privacy tools read and change. `main.ts` wires the real ones. */
export interface PrivacyPorts {
  users: {
    /** `email` is already lower-cased. */
    findByEmail(email: string): Promise<PrivacyUser | undefined>;
    /** Replace the address and name with placeholders and make the password unusable. */
    anonymise(id: number): Promise<unknown>;
  };
  content: {
    listByAuthor(userId: number): Promise<PrivacyContentItem[]>;
    /** Keep the content, set its author (and its revisions' author) to nobody. Returns the count. */
    detachAuthor(userId: number): Promise<number>;
  };
  tokens: {
    list(userId: number): Promise<PrivacyApiToken[]>;
    revokeAll(userId: number): Promise<number>;
  };
  sessions: { destroyAllForUser(userId: number): Promise<number> };
  contact: {
    /** Case-insensitive match on the sender's address. */
    findByEmail(email: string): Promise<PrivacyContactMessage[]>;
    deleteByEmail(email: string): Promise<number>;
    deleteOlderThan(before: Date): Promise<number>;
  };
  audit: PrivacyAuditStore;
  /** Called after each audit row is written. */
  notify?: (entry: PrivacyAuditEntry) => void | Promise<void>;
  now?: () => Date;
}

export class PrivacyError extends Error {
  constructor(
    readonly code: 'invalid_email' | 'confirmation_mismatch' | 'cannot_erase_self',
    message: string,
  ) {
    super(message);
    this.name = 'PrivacyError';
  }
}

export interface PrivacyExport {
  generatedAt: string;
  email: string;
  user: {
    id: number;
    email: string;
    displayName: string;
    role: string;
    createdAt: string;
    updatedAt: string;
  } | null;
  content: Array<Omit<PrivacyContentItem, 'createdAt'> & { createdAt: string }>;
  contactSubmissions: Array<Omit<PrivacyContactMessage, 'createdAt'> & { createdAt: string }>;
  apiTokens: Array<{
    id: number;
    name: string;
    createdAt: string;
    lastUsedAt: string | null;
    expiresAt: string | null;
  }>;
  counts: Record<string, number>;
}

export interface PrivacyErasure {
  email: string;
  userAnonymised: boolean;
  contentKept: number;
  contactDeleted: number;
  tokensRevoked: number;
  sessionsEnded: number;
}

/** `contact_retention_days` as a positive whole number of days, or `null` when retention is off. */
export function parseRetentionDays(value: unknown): number | null {
  if (value === undefined || value === null || value === 0 || value === '') return null;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_RETENTION_DAYS
  ) {
    throw new RangeError(
      `Use a whole number of days from 1 to ${MAX_RETENTION_DAYS}, or 0 to keep messages.`,
    );
  }
  return value === 0 ? null : value;
}

/** Hash that identifies an address in the audit log without keeping it. */
export function hashSubject(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

function normalise(email: unknown): string {
  const value = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!isEmailAddress(value)) {
    throw new PrivacyError('invalid_email', 'Enter a valid email address.');
  }
  return value;
}

/**
 * Answers personal data requests: export everything stored about an email address, erase it, and
 * delete old contact messages. Every call is written to the audit log with counts only.
 */
export class PrivacyService {
  readonly #ports: PrivacyPorts;
  readonly #now: () => Date;

  constructor(ports: PrivacyPorts) {
    this.#ports = ports;
    this.#now = ports.now ?? (() => new Date());
  }

  async export(emailInput: unknown, actorId: number | null): Promise<PrivacyExport> {
    const email = normalise(emailInput);
    const { users, content, tokens, contact } = this.#ports;
    const user = await users.findByEmail(email);
    const [items, apiTokens, messages] = await Promise.all([
      user ? content.listByAuthor(user.id) : [],
      user ? tokens.list(user.id) : [],
      contact.findByEmail(email),
    ]);
    const counts = {
      user: user ? 1 : 0,
      content: items.length,
      contactSubmissions: messages.length,
      apiTokens: apiTokens.length,
    };
    const result: PrivacyExport = {
      generatedAt: this.#now().toISOString(),
      email,
      user: user
        ? {
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            role: user.role,
            createdAt: user.createdAt.toISOString(),
            updatedAt: user.updatedAt.toISOString(),
          }
        : null,
      content: items.map((i) => ({
        id: i.id,
        type: i.type,
        status: i.status,
        title: i.title,
        slug: i.slug,
        createdAt: i.createdAt.toISOString(),
      })),
      contactSubmissions: messages.map((m) => ({
        id: m.id,
        form: m.form,
        name: m.name,
        email: m.email,
        message: m.message,
        mailStatus: m.mailStatus,
        createdAt: m.createdAt.toISOString(),
      })),
      apiTokens: apiTokens.map((t) => ({
        id: t.id,
        name: t.name,
        createdAt: t.createdAt.toISOString(),
        lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
        expiresAt: t.expiresAt?.toISOString() ?? null,
      })),
      counts,
    };
    await this.#audit('export', actorId, email, counts);
    return result;
  }

  /**
   * Delete the contact messages of `email`, anonymise its user account (content stays, with no
   * author) and end its sessions and tokens. `confirm` must equal the address. An administrator
   * cannot erase their own account; the users service refuses to erase the last administrator.
   */
  async erase(
    emailInput: unknown,
    confirm: unknown,
    actorId: number | null,
  ): Promise<PrivacyErasure> {
    const email = normalise(emailInput);
    if (typeof confirm !== 'string' || confirm.trim().toLowerCase() !== email) {
      throw new PrivacyError(
        'confirmation_mismatch',
        'The confirmation must equal the email address.',
      );
    }
    const { users, content, tokens, sessions, contact } = this.#ports;
    const user = await users.findByEmail(email);
    if (user && user.id === actorId) {
      throw new PrivacyError('cannot_erase_self', 'You cannot erase your own account.');
    }
    const result: PrivacyErasure = {
      email,
      userAnonymised: false,
      contentKept: 0,
      contactDeleted: 0,
      tokensRevoked: 0,
      sessionsEnded: 0,
    };
    if (user) {
      // The account goes first: the users service refuses the last administrator, and then
      // nothing has been changed yet.
      await users.anonymise(user.id);
      result.userAnonymised = true;
      result.contentKept = await content.detachAuthor(user.id);
      result.tokensRevoked = await tokens.revokeAll(user.id);
      result.sessionsEnded = await sessions.destroyAllForUser(user.id);
    }
    result.contactDeleted = await contact.deleteByEmail(email);
    await this.#audit('erase', actorId, email, {
      user: result.userAnonymised ? 1 : 0,
      contentKept: result.contentKept,
      contactDeleted: result.contactDeleted,
      apiTokens: result.tokensRevoked,
      sessions: result.sessionsEnded,
    });
    return result;
  }

  /** Delete contact messages older than `retentionDays` (the option value). Returns how many. */
  async runRetention(retentionDays: unknown): Promise<number> {
    let days: number | null;
    try {
      days = parseRetentionDays(retentionDays);
    } catch {
      return 0; // a bad stored value must not delete anything
    }
    if (days === null) return 0;
    const deleted = await this.#ports.contact.deleteOlderThan(
      new Date(this.#now().getTime() - days * DAY_MS),
    );
    if (deleted > 0) await this.#audit('retention', null, null, { contactDeleted: deleted });
    return deleted;
  }

  async auditLog(options: { limit: number; offset: number }) {
    const [items, total] = await Promise.all([
      this.#ports.audit.list(options),
      this.#ports.audit.count(),
    ]);
    return { items, total };
  }

  async #audit(
    action: PrivacyAction,
    actorId: number | null,
    email: string | null,
    counts: Record<string, number>,
  ): Promise<void> {
    const entry = await this.#ports.audit.insert({
      action,
      actorId,
      subjectHash: email === null ? null : hashSubject(email),
      counts,
    });
    try {
      await this.#ports.notify?.(entry);
    } catch {
      // A failing listener must not undo a finished request.
    }
  }
}

export function createPrivacyService(ports: PrivacyPorts): PrivacyService {
  return new PrivacyService(ports);
}
