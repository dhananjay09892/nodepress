import {
  ApiTokenValidationError,
  DuplicateEmailError,
  MAX_PASSWORD_LENGTH,
  RateLimiter,
  verifyCsrfToken,
  type ApiToken,
  type ApiTokensService,
  type PasswordResetService,
  type SessionRecord,
  type SessionsService,
  TwoFactorAlreadyEnabledError,
  type TwoFactorService,
  type User,
  UserValidationError,
  type UsersService,
} from '@nodepress/core';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

/** Who is making a cookie-authenticated request. */
export interface AuthContext {
  user: User;
  session: SessionRecord;
  csrfToken: string;
  /** The raw cookie value, kept so logout can end exactly this session. */
  token: string;
}

/** Who is making a request, however they proved it. Set by the `authenticate` middleware. */
export type Principal =
  | { via: 'session'; user: User }
  | { via: 'token'; user: User; token: ApiToken };

export interface AuthEnv {
  Variables: { auth: AuthContext | null; principal: Principal | null };
}

export interface AuthOptions {
  users: Pick<UsersService, 'authenticate'> & Partial<Pick<UsersService, 'update' | 'findById'>>;
  sessions: SessionsService;
  /** Enables personal API tokens: Bearer authentication and the `/api/v1/tokens` routes. */
  apiTokens?: ApiTokensService;
  /** Send the cookie with `Secure` and the `__Host-` prefix. Default true; turn off only for plain-HTTP development. */
  secureCookies?: boolean;
  /** Read the client address from the last `X-Forwarded-For` entry. Only enable behind a proxy you control. */
  trustProxy?: boolean;
  /** Failed logins allowed per client address per window (default 20 per 15 minutes). */
  loginLimitByIp?: RateLimiter;
  /** Failed logins allowed per email per window (default 5 per 15 minutes). */
  loginLimitByEmail?: RateLimiter;
  /**
   * Enables "forgot password" (`/api/v1/auth/password-reset`). Without it those endpoints answer
   * 501, which is also what the admin uses to hide the link.
   */
  passwordReset?: {
    service: Pick<PasswordResetService, 'request' | 'confirm'>;
    /** Requests allowed per client address per hour (default 10). */
    limitByIp?: RateLimiter;
    /** Requests allowed per email address per hour (default 3). */
    limitByEmail?: RateLimiter;
  };
  /**
   * Enables two-factor authentication (TOTP): the set-up, confirm and disable routes under
   * `/api/v1/auth/2fa`, and the second login step. Without it those routes answer 501 and logins
   * never ask for a code. Needs `users.findById`.
   */
  twoFactor?: {
    service: TwoFactorService;
    /**
     * Whether administrators must use two-factor authentication (the `require_2fa_for_admins`
     * setting). An administrator without it can sign in but only reach `/api/v1/auth/*`
     * (to set it up) until they have turned it on.
     */
    requireForAdmins?: () => boolean | Promise<boolean>;
  };
  /** Extra origins (for example an admin served from another host) allowed to send cookie-authenticated writes. */
  allowedOrigins?: string[];
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_HEADER = 'x-csrf-token';
const MAX_BODY_BYTES = 8 * 1024;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const RESET_WINDOW_MS = 60 * 60 * 1000;
const TWO_FACTOR_NOT_CONFIGURED =
  'Two-factor authentication is not set up on this site. The administrator needs to set SERVER_SECRET (32 or more characters).';
const RESET_NOT_CONFIGURED =
  'Password reset by email is not set up on this site. The administrator needs to set MAIL_URL, MAIL_FROM and SITE_URL.';

export interface Auth {
  /** Routes for `/api/v1/auth` (login, logout, me). */
  routes: Hono<AuthEnv>;
  /** Loads the session from the cookie into `c.var.auth` (null when absent or invalid). Never rejects. */
  loadSession: MiddlewareHandler<AuthEnv>;
  /** Rejects with 401 without a session and 403 for a write without a valid CSRF token. Use after `loadSession`. */
  requireAuth: MiddlewareHandler<AuthEnv>;
  /** Rejects writes whose `Origin` header names another site. */
  originGuard: MiddlewareHandler<AuthEnv>;
  /**
   * For API routes that accept either credential. A valid `Authorization: Bearer` token
   * authenticates without CSRF checks (a browser never attaches it by itself); an invalid
   * one is a 401 and never falls back to the cookie. Without a Bearer header it behaves like
   * `loadSession` + `requireAuth`. Sets `c.var.principal`.
   */
  authenticate: MiddlewareHandler<AuthEnv>;
  /** Routes for `/api/v1/tokens` (list, create, revoke). Cookie sessions only, never tokens. */
  tokenRoutes: Hono<AuthEnv>;
  cookieName: string;
}

export function createAuth(options: AuthOptions): Auth {
  const secure = options.secureCookies ?? true;
  const cookieName = secure ? '__Host-np_session' : 'np_session';
  const byIp = options.loginLimitByIp ?? new RateLimiter({ max: 20, windowMs: LOGIN_WINDOW_MS });
  const byEmail =
    options.loginLimitByEmail ?? new RateLimiter({ max: 5, windowMs: LOGIN_WINDOW_MS });
  const resetByIp =
    options.passwordReset?.limitByIp ?? new RateLimiter({ max: 10, windowMs: RESET_WINDOW_MS });
  const resetByEmail =
    options.passwordReset?.limitByEmail ?? new RateLimiter({ max: 3, windowMs: RESET_WINDOW_MS });
  const resetConfirmByIp = new RateLimiter({ max: 20, windowMs: LOGIN_WINDOW_MS });
  const allowedOrigins = new Set((options.allowedOrigins ?? []).map((o) => o.toLowerCase()));

  const loadSession: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const token = getCookie(c, cookieName);
    const active = await options.sessions.validate(token);
    c.set(
      'auth',
      active && token
        ? { user: active.user, session: active.session, csrfToken: active.csrfToken, token }
        : null,
    );
    await next();
  };

  const originGuard: MiddlewareHandler<AuthEnv> = async (c, next) => {
    if (!SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin !== undefined && !originAllowed(c, origin, allowedOrigins)) {
        return c.json({ error: 'forbidden_origin' }, 403);
      }
    }
    await next();
  };

  const csrfOk = (c: Context<AuthEnv>, auth: AuthContext): boolean =>
    SAFE_METHODS.has(c.req.method) || verifyCsrfToken(auth.session.id, c.req.header(CSRF_HEADER));

  /** True for an administrator who must turn on two-factor authentication and has not yet. */
  const twoFactorSetupRequired = async (user: User): Promise<boolean> => {
    const tf = options.twoFactor;
    if (!tf?.requireForAdmins || user.role !== 'administrator') return false;
    if (!(await tf.requireForAdmins())) return false;
    return !(await tf.service.isEnabled(user.id));
  };

  /** The 403 for a session that has to finish two-factor set-up first; `/api/v1/auth/*` stays open for that. */
  const setupGate = async (c: Context<AuthEnv>, user: User): Promise<Response | null> =>
    !c.req.path.startsWith('/api/v1/auth/') && (await twoFactorSetupRequired(user))
      ? c.json(
          {
            error: 'two_factor_setup_required',
            message: 'Turn on two-factor authentication in your profile to continue.',
          },
          403,
        )
      : null;

  const requireAuth: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const auth = c.get('auth');
    if (!auth) return c.json({ error: 'unauthenticated' }, 401);
    if (!csrfOk(c, auth)) return c.json({ error: 'csrf_failed' }, 403);
    const gated = await setupGate(c, auth.user);
    if (gated) return gated;
    await next();
  };

  const clearCookie = (c: Context<AuthEnv>): void => {
    deleteCookie(c, cookieName, { path: '/', secure });
  };

  const bearerChallenge = (c: Context<AuthEnv>, error?: string) => {
    c.header('WWW-Authenticate', error ? `Bearer error="${error}"` : 'Bearer');
    return c.json({ error: error ?? 'unauthenticated' }, 401);
  };

  /** The secret from `Authorization: Bearer <token>`, `null` when no Bearer header is present. */
  const bearerToken = (c: Context<AuthEnv>): string | null => {
    const match = /^Bearer(?:[ \t]+(\S*))?[ \t]*$/i.exec(c.req.header('authorization') ?? '');
    return match ? (match[1] ?? '') : null;
  };

  const authenticate: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const bearer = bearerToken(c);
    if (bearer !== null) {
      if (!options.apiTokens) return bearerChallenge(c, 'invalid_token');
      const result = await options.apiTokens.authenticate(bearer);
      if (!result) return bearerChallenge(c, 'invalid_token');
      c.set('principal', { via: 'token', user: result.user, token: result.token });
      return next();
    }
    await loadSession(c, async () => {});
    const auth = c.get('auth');
    if (!auth) return bearerChallenge(c);
    if (!csrfOk(c, auth)) return c.json({ error: 'csrf_failed' }, 403);
    const gated = await setupGate(c, auth.user);
    if (gated) return gated;
    c.set('principal', { via: 'session', user: auth.user });
    return next();
  };

  const tokenRoutes = new Hono<AuthEnv>();
  tokenRoutes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  tokenRoutes.use('*', originGuard);
  tokenRoutes.use('*', loadSession);
  tokenRoutes.use('*', requireAuth);
  tokenRoutes.use('*', async (c, next) => {
    if (!options.apiTokens) return c.json({ error: 'not_found' }, 404);
    await next();
  });

  tokenRoutes.get('/', async (c) => {
    const tokens = await options.apiTokens!.list(c.get('auth')!.user.id);
    return c.json({ tokens: tokens.map(publicToken) });
  });

  tokenRoutes.post('/', async (c) => {
    const type = c.req.header('content-type') ?? '';
    if (!type.toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    const raw = await c.req.text();
    if (raw.length > MAX_BODY_BYTES) return c.json({ error: 'payload_too_large' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const { name, expiresAt } = (body ?? {}) as { name?: unknown; expiresAt?: unknown };
    if (typeof name !== 'string') return c.json({ error: 'invalid_request' }, 400);
    let expires: Date | null = null;
    if (expiresAt !== undefined && expiresAt !== null) {
      expires = typeof expiresAt === 'string' ? new Date(expiresAt) : new Date(Number.NaN);
      if (Number.isNaN(expires.getTime())) {
        return c.json({ error: 'invalid_request', message: 'expiresAt must be an ISO date' }, 400);
      }
    }
    try {
      const created = await options.apiTokens!.create(c.get('auth')!.user.id, {
        name,
        expiresAt: expires,
      });
      // The secret appears in this response and nowhere else.
      return c.json({ token: created.token, record: publicToken(created.record) }, 201);
    } catch (error) {
      if (error instanceof ApiTokenValidationError) {
        return c.json({ error: 'invalid_request', message: error.message }, 400);
      }
      throw error;
    }
  });

  tokenRoutes.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: 'not_found' }, 404);
    const removed = await options.apiTokens!.revoke(c.get('auth')!.user.id, id);
    return removed ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });

  const routes = new Hono<AuthEnv>();
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  routes.use('*', originGuard);
  routes.use('*', loadSession);

  /** Always start a fresh session at login, and end any old one (prevents session fixation). */
  const startSession = async (c: Context<AuthEnv>, user: User) => {
    await options.sessions.destroy(getCookie(c, cookieName));
    const created = await options.sessions.create(user.id);
    setCookie(c, cookieName, created.token, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/',
      expires: created.expiresAt,
      maxAge: Math.floor(options.sessions.ttlMs / 1000),
    });
    return c.json({
      user: publicUser(user),
      csrfToken: created.csrfToken,
      expiresAt: created.expiresAt.toISOString(),
    });
  };

  const attemptKeys = (c: Context<AuthEnv>, user: User) => ({
    ip: `ip:${clientIp(c, options.trustProxy ?? false)}`,
    email: `email:${user.email.toLowerCase()}`,
  });

  /** The login limits, shared by password attempts and code attempts. A 429 response when blocked. */
  const attemptLimit = (c: Context<AuthEnv>, user: User): Response | null => {
    const keys = attemptKeys(c, user);
    const blocked = [byIp.check(keys.ip), byEmail.check(keys.email)].filter((l) => !l.allowed);
    if (blocked.length === 0) return null;
    const wait = Math.max(...blocked.map((l) => l.retryAfterMs));
    c.header('Retry-After', String(Math.max(1, Math.ceil(wait / 1000))));
    return c.json({ error: 'rate_limited' }, 429);
  };

  const attemptFailed = (c: Context<AuthEnv>, user: User): void => {
    const keys = attemptKeys(c, user);
    byIp.fail(keys.ip);
    byEmail.fail(keys.email);
  };

  /** The signed-in session for a write, or the response to send instead. */
  const sessionForWrite = (c: Context<AuthEnv>): AuthContext | Response => {
    const auth = c.get('auth');
    if (!auth) return bearerChallenge(c);
    if (!csrfOk(c, auth)) return c.json({ error: 'csrf_failed' }, 403);
    return auth;
  };

  /** Checks the current password, counting a miss against the login limits. Null when it is right. */
  const proveCurrentPassword = async (
    c: Context<AuthEnv>,
    user: User,
    value: unknown,
  ): Promise<Response | null> => {
    if (typeof value !== 'string' || value.length === 0) {
      return c.json(
        {
          error: 'invalid_request',
          field: 'currentPassword',
          message: 'Enter your current password',
        },
        400,
      );
    }
    const limited = attemptLimit(c, user);
    if (limited) return limited;
    if (
      value.length > MAX_PASSWORD_LENGTH ||
      !(await options.users.authenticate(user.email, value))
    ) {
      attemptFailed(c, user);
      return c.json({ error: 'invalid_credentials', field: 'currentPassword' }, 403);
    }
    return null;
  };

  routes.post('/login', async (c) => {
    const type = c.req.header('content-type') ?? '';
    if (!type.toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    const raw = await c.req.text();
    if (raw.length > MAX_BODY_BYTES) return c.json({ error: 'payload_too_large' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const { email, password } = (body ?? {}) as { email?: unknown; password?: unknown };
    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      email.length === 0 ||
      password.length === 0 ||
      email.length > 254 ||
      password.length > MAX_PASSWORD_LENGTH
    ) {
      return c.json({ error: 'invalid_request' }, 400);
    }

    const ipKey = `ip:${clientIp(c, options.trustProxy ?? false)}`;
    const emailKey = `email:${email.trim().toLowerCase()}`;
    const limits = [byIp.check(ipKey), byEmail.check(emailKey)];
    const blocked = limits.filter((l) => !l.allowed);
    if (blocked.length > 0) {
      const wait = Math.max(...blocked.map((l) => l.retryAfterMs));
      c.header('Retry-After', String(Math.max(1, Math.ceil(wait / 1000))));
      return c.json({ error: 'rate_limited' }, 429);
    }

    const user = await options.users.authenticate(email, password);
    if (!user) {
      byIp.fail(ipKey);
      byEmail.fail(emailKey);
      return c.json({ error: 'invalid_credentials' }, 401);
    }

    // With a second step pending there is no session yet, and the failure count stays: a
    // correct password must not earn more guesses at the code.
    const tf = options.twoFactor;
    if (tf && options.users.findById) {
      const requirement = await tf.service.requirementFor(user);
      if (requirement.required) {
        return c.json({
          twoFactorRequired: true,
          factors: requirement.factors,
          challenge: tf.service.issueChallenge(user.id),
        });
      }
    }
    byEmail.reset(emailKey);
    return startSession(c, user);
  });

  /** Second login step: the signed challenge from the password step plus a code. */
  routes.post('/login/2fa', async (c) => {
    const tf = options.twoFactor;
    if (!tf || !options.users.findById) {
      return c.json({ error: 'not_implemented', message: TWO_FACTOR_NOT_CONFIGURED }, 501);
    }
    const body = await readJsonBody(c);
    if (body instanceof Response) return body;
    const { challenge, code } = body;
    const factor = body.factor ?? 'totp';
    if (
      typeof challenge !== 'string' ||
      typeof code !== 'string' ||
      code.length === 0 ||
      code.length > 64 ||
      typeof factor !== 'string' ||
      !/^[a-z0-9_-]{1,32}$/.test(factor)
    ) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const userId = tf.service.openChallenge(challenge);
    const user = userId === null ? undefined : await options.users.findById(userId);
    if (!user) {
      return c.json(
        { error: 'invalid_challenge', message: 'Your sign-in expired. Enter your password again.' },
        401,
      );
    }
    const limited = attemptLimit(c, user);
    if (limited) return limited;
    const requirement = await tf.service.requirementFor(user);
    if (!requirement.required || !requirement.factors.includes(factor)) {
      return c.json({ error: 'invalid_request', message: 'That method is not available' }, 400);
    }
    if (!(await tf.service.verifyFactor(user, factor, code))) {
      attemptFailed(c, user);
      return c.json({ error: 'invalid_code', message: 'That code is not valid' }, 401);
    }
    byEmail.reset(attemptKeys(c, user).email);
    return startSession(c, user);
  });

  /** Two-factor status of the signed-in user. */
  routes.get('/2fa', async (c) => {
    const auth = c.get('auth');
    if (!auth) return bearerChallenge(c);
    const tf = options.twoFactor;
    if (!tf) return c.json({ error: 'not_implemented', message: TWO_FACTOR_NOT_CONFIGURED }, 501);
    const status = await tf.service.status(auth.user.id);
    return c.json({ ...status, setupRequired: await twoFactorSetupRequired(auth.user) });
  });

  /** Start set-up: needs the current password. The only response that ever contains the secret. */
  routes.post('/2fa/setup', async (c) => {
    const auth = sessionForWrite(c);
    if (auth instanceof Response) return auth;
    const tf = options.twoFactor;
    if (!tf) return c.json({ error: 'not_implemented', message: TWO_FACTOR_NOT_CONFIGURED }, 501);
    const body = await readJsonBody(c);
    if (body instanceof Response) return body;
    const refused = await proveCurrentPassword(c, auth.user, body.currentPassword);
    if (refused) return refused;
    byEmail.reset(attemptKeys(c, auth.user).email);
    try {
      return c.json(await tf.service.beginSetup(auth.user));
    } catch (error) {
      if (error instanceof TwoFactorAlreadyEnabledError) {
        return c.json({ error: 'already_enabled', message: error.message }, 409);
      }
      throw error;
    }
  });

  /** Finish set-up with one valid code. Returns the recovery codes, once. */
  routes.post('/2fa/confirm', async (c) => {
    const auth = sessionForWrite(c);
    if (auth instanceof Response) return auth;
    const tf = options.twoFactor;
    if (!tf) return c.json({ error: 'not_implemented', message: TWO_FACTOR_NOT_CONFIGURED }, 501);
    const body = await readJsonBody(c);
    if (body instanceof Response) return body;
    const { code } = body;
    if (typeof code !== 'string' || code.length === 0 || code.length > 64) {
      return c.json({ error: 'invalid_request', field: 'code', message: 'Enter the code' }, 400);
    }
    const limited = attemptLimit(c, auth.user);
    if (limited) return limited;
    const recoveryCodes = await tf.service.confirmSetup(auth.user.id, code);
    if (!recoveryCodes) {
      attemptFailed(c, auth.user);
      return c.json(
        { error: 'invalid_code', field: 'code', message: 'That code is not valid' },
        400,
      );
    }
    return c.json({ enabled: true, recoveryCodes });
  });

  /** Turn it off: needs the password and a current code (or a recovery code). Refused while administrators must have it. */
  routes.post('/2fa/disable', async (c) => {
    const auth = sessionForWrite(c);
    if (auth instanceof Response) return auth;
    const tf = options.twoFactor;
    if (!tf) return c.json({ error: 'not_implemented', message: TWO_FACTOR_NOT_CONFIGURED }, 501);
    const body = await readJsonBody(c);
    if (body instanceof Response) return body;
    const { code } = body;
    const factor = body.factor ?? 'totp';
    if (
      typeof code !== 'string' ||
      code.length === 0 ||
      code.length > 64 ||
      (factor !== 'totp' && factor !== 'recovery')
    ) {
      return c.json({ error: 'invalid_request', field: 'code', message: 'Enter the code' }, 400);
    }
    if (!(await tf.service.isEnabled(auth.user.id))) {
      return c.json({ error: 'not_enabled' }, 409);
    }
    if (auth.user.role === 'administrator' && (await tf.requireForAdmins?.())) {
      return c.json(
        {
          error: 'two_factor_required',
          message: 'Administrators must use two-factor authentication on this site.',
        },
        403,
      );
    }
    const refused = await proveCurrentPassword(c, auth.user, body.currentPassword);
    if (refused) return refused;
    if (!(await tf.service.verifyFactor(auth.user, factor, code))) {
      attemptFailed(c, auth.user);
      return c.json(
        { error: 'invalid_code', field: 'code', message: 'That code is not valid' },
        403,
      );
    }
    byEmail.reset(attemptKeys(c, auth.user).email);
    await tf.service.remove(auth.user.id);
    return c.json({ enabled: false });
  });

  routes.get('/features', (c) =>
    c.json({
      passwordReset: options.passwordReset !== undefined,
      twoFactor: options.twoFactor !== undefined,
    }),
  );

  routes.post('/password-reset', async (c) => {
    const reset = options.passwordReset;
    if (!reset) return c.json({ error: 'not_implemented', message: RESET_NOT_CONFIGURED }, 501);
    const body = await readJsonBody(c);
    if (body instanceof Response) return body;
    const { email } = body as { email?: unknown };
    if (typeof email !== 'string' || email.length === 0 || email.length > 254) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    // Every request counts, whether or not the address exists, so the limit tells nothing.
    const ipKey = `ip:${clientIp(c, options.trustProxy ?? false)}`;
    const emailKey = `email:${email.trim().toLowerCase()}`;
    const blocked = [resetByIp.check(ipKey), resetByEmail.check(emailKey)].filter(
      (l) => !l.allowed,
    );
    if (blocked.length > 0) {
      const wait = Math.max(...blocked.map((l) => l.retryAfterMs));
      c.header('Retry-After', String(Math.max(1, Math.ceil(wait / 1000))));
      return c.json({ error: 'rate_limited' }, 429);
    }
    resetByIp.fail(ipKey);
    resetByEmail.fail(emailKey);
    // Done after answering, so the response time does not show whether the address exists.
    // `request` never rejects (it logs its own failures).
    void reset.service.request(email);
    return c.json(
      {
        message: 'If that address belongs to an account, an email with a reset link is on its way.',
      },
      202,
    );
  });

  routes.post('/password-reset/confirm', async (c) => {
    const reset = options.passwordReset;
    if (!reset) return c.json({ error: 'not_implemented', message: RESET_NOT_CONFIGURED }, 501);
    const body = await readJsonBody(c);
    if (body instanceof Response) return body;
    const { token, password } = body as { token?: unknown; password?: unknown };
    if (
      typeof token !== 'string' ||
      token.length > 200 ||
      typeof password !== 'string' ||
      password.length === 0 ||
      password.length > MAX_PASSWORD_LENGTH
    ) {
      return c.json(
        {
          error: 'invalid_request',
          message: `password must be 1 to ${MAX_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }
    const ipKey = `ip:${clientIp(c, options.trustProxy ?? false)}`;
    const limit = resetConfirmByIp.check(ipKey);
    if (!limit.allowed) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))));
      return c.json({ error: 'rate_limited' }, 429);
    }
    const outcome = await reset.service.confirm(token, password);
    if (outcome !== 'ok') {
      resetConfirmByIp.fail(ipKey);
      return c.json(
        { error: 'invalid_token', message: 'This reset link is invalid or has expired.' },
        400,
      );
    }
    return c.json({ ok: true });
  });

  routes.post('/logout', async (c) => {
    const auth = c.get('auth');
    if (auth) {
      if (!csrfOk(c, auth)) return c.json({ error: 'csrf_failed' }, 403);
      await options.sessions.destroy(auth.token);
    }
    clearCookie(c);
    return c.body(null, 204);
  });

  routes.get('/me', async (c) => {
    const bearer = bearerToken(c);
    if (bearer !== null) {
      const result = options.apiTokens ? await options.apiTokens.authenticate(bearer) : null;
      if (!result) return bearerChallenge(c, 'invalid_token');
      return c.json({ user: publicUser(result.user), tokenId: result.token.id });
    }
    const auth = c.get('auth');
    if (!auth) return bearerChallenge(c);
    return c.json({ user: publicUser(auth.user), csrfToken: auth.csrfToken });
  });

  routes.patch('/me', async (c) => {
    const auth = c.get('auth');
    if (!auth) return bearerChallenge(c);
    if (!csrfOk(c, auth)) return c.json({ error: 'csrf_failed' }, 403);
    if (!options.users.update) return c.json({ error: 'not_found' }, 404);
    const type = c.req.header('content-type') ?? '';
    if (!type.toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    const raw = await c.req.text();
    if (raw.length > MAX_BODY_BYTES) return c.json({ error: 'payload_too_large' }, 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const body = parsed as Record<string, unknown>;
    const { displayName, email, newPassword, currentPassword } = body;
    for (const [field, value] of Object.entries({
      displayName,
      email,
      newPassword,
      currentPassword,
    })) {
      if (value !== undefined && typeof value !== 'string') {
        return c.json({ error: 'invalid_request', message: `${field} must be a string` }, 400);
      }
    }
    if (
      typeof newPassword === 'string' &&
      (newPassword.length === 0 || newPassword.length > MAX_PASSWORD_LENGTH)
    ) {
      return c.json(
        {
          error: 'invalid_request',
          field: 'newPassword',
          message: `Password must be 1 to ${MAX_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }

    const user = auth.user;
    const emailChanged =
      typeof email === 'string' && email.trim().toLowerCase() !== user.email.toLowerCase();
    const passwordChanged = typeof newPassword === 'string';

    // A changed email or password proves the current password first (a stolen session alone is not enough).
    if (emailChanged || passwordChanged) {
      if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
        return c.json(
          {
            error: 'invalid_request',
            field: 'currentPassword',
            message: 'Enter your current password',
          },
          400,
        );
      }
      if (currentPassword.length > MAX_PASSWORD_LENGTH) {
        return c.json({ error: 'invalid_credentials', field: 'currentPassword' }, 403);
      }
      const key = `email:${user.email.toLowerCase()}`;
      const limit = byEmail.check(key);
      if (!limit.allowed) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))));
        return c.json({ error: 'rate_limited' }, 429);
      }
      if (!(await options.users.authenticate(user.email, currentPassword))) {
        byEmail.fail(key);
        return c.json({ error: 'invalid_credentials', field: 'currentPassword' }, 403);
      }
      byEmail.reset(key);
    }

    let updated: User;
    try {
      updated = await options.users.update(user.id, {
        ...(typeof displayName === 'string' ? { displayName } : {}),
        ...(emailChanged ? { email: email as string } : {}),
        ...(passwordChanged ? { password: newPassword as string } : {}),
      });
    } catch (error) {
      if (error instanceof DuplicateEmailError) {
        return c.json({ error: 'duplicate_email', field: 'email', message: error.message }, 409);
      }
      if (error instanceof UserValidationError) {
        const field = /email/i.test(error.message)
          ? 'email'
          : /display name/i.test(error.message)
            ? 'displayName'
            : undefined;
        return c.json(
          { error: 'invalid_request', ...(field ? { field } : {}), message: error.message },
          400,
        );
      }
      throw error;
    }

    if (!passwordChanged) return c.json({ user: publicUser(updated), csrfToken: auth.csrfToken });

    // A new password ends every session, this one included, and starts a fresh one here.
    await options.sessions.destroyAllForUser(user.id);
    const created = await options.sessions.create(user.id);
    setCookie(c, cookieName, created.token, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/',
      expires: created.expiresAt,
      maxAge: Math.floor(options.sessions.ttlMs / 1000),
    });
    return c.json({ user: publicUser(updated), csrfToken: created.csrfToken });
  });

  return { routes, loadSession, requireAuth, originGuard, authenticate, tokenRoutes, cookieName };
}

/** The parsed JSON object of a request, or the error response to send instead. */
async function readJsonBody(c: Context<AuthEnv>): Promise<Record<string, unknown> | Response> {
  const type = c.req.header('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) {
    return c.json({ error: 'unsupported_media_type' }, 415);
  }
  const raw = await c.req.text();
  if (raw.length > MAX_BODY_BYTES) return c.json({ error: 'payload_too_large' }, 413);
  try {
    const body: unknown = JSON.parse(raw);
    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : c.json({ error: 'invalid_request' }, 400);
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
}

function publicToken(token: ApiToken) {
  return {
    id: token.id,
    name: token.name,
    createdAt: token.createdAt.toISOString(),
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
    expiresAt: token.expiresAt?.toISOString() ?? null,
  };
}

function publicUser(user: User) {
  return { id: user.id, email: user.email, displayName: user.displayName, role: user.role };
}

function originAllowed(c: Context<AuthEnv>, origin: string, allowed: Set<string>): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false; // includes the literal "null" origin
  }
  if (allowed.has(parsed.origin.toLowerCase())) return true;
  const host = c.req.header('host') ?? new URL(c.req.url).host;
  return parsed.host.toLowerCase() === host.toLowerCase();
}

/** The address a request came from; `X-Forwarded-For` counts only when the proxy is trusted. */
export function clientIp(c: Context<AuthEnv>, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for')?.split(',').pop()?.trim();
    if (forwarded) return forwarded;
  }
  const env = c.env as unknown as
    | { incoming?: { socket?: { remoteAddress?: string } } }
    | undefined;
  return env?.incoming?.socket?.remoteAddress ?? 'unknown';
}
