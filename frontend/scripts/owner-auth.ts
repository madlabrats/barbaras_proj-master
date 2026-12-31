import { randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import {
  OwnerStoreReadOnlyError,
  type OwnerRecord,
  type OwnerStore,
} from './owner-store.js';

/**
 * Owner authentication — the rules, the hashing and the session tokens.
 *
 * Everything security-relevant lives here, deliberately free of HTTP so the
 * same code serves both the local Node server (`scripts/owner-server.ts`) and
 * the serverless handlers (`api/owner/…`): a caller builds an
 * `OwnerApiRequest`, gets an `OwnerApiResponse` back, and the transport only
 * has to move bytes and set cookies.
 *
 * What is enforced here, never in the browser:
 *
 * - one designated owner, created only by the `setup` command — no
 *   registration endpoint exists;
 * - scrypt (N=16384, r=8, p=1, 64-byte key) with a fresh 16-byte salt per
 *   secret, compared in constant time;
 * - generic failures: a wrong email and a wrong password are the same 401,
 *   so the endpoint never confirms that an address belongs to the owner;
 * - HTTP-only, SameSite session cookies carrying a signed expiry, a nonce and
 *   the password's epoch — changing the password signs every old session out;
 * - per-IP rate limits on login and recovery;
 * - an Origin check on state-changing requests, on top of SameSite;
 * - no secret in any response body except a *new* recovery code, returned
 *   only to a caller who already proved they hold the current one.
 */

export const OWNER_COOKIE = 'barbie_owner';
const TOKEN_VERSION = 'v1';
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 1024;

/** Login attempts allowed per IP before the door stops answering. */
export const LOGIN_RATE = { max: 8, windowMs: 15 * 60_000 };
/** Recovery and password-change attempts allowed per IP. */
export const RECOVERY_RATE = { max: 5, windowMs: 60 * 60_000 };

export type OwnerApiRequest = {
  method: string;
  /** Pathname only, e.g. `/api/owner/login`. */
  path: string;
  ip: string;
  host?: string;
  origin?: string;
  cookie?: string;
  body: Record<string, unknown>;
};

export type OwnerApiResponse = {
  status: number;
  body: Record<string, unknown>;
  /** Values for `Set-Cookie`, already formatted. */
  cookies: string[];
};

export type OwnerApiOptions = {
  store: OwnerStore;
  /** Session lifetime; defaults to `OWNER_SESSION_TTL_HOURS` or 12 hours. */
  ttlMs?: number;
  /**
   * `Secure` on the cookie: `'auto'` (default) sets it for every host except
   * loopback, where the site is served over plain http in development.
   */
  secureCookie?: boolean | 'auto';
  /** Clock, for tests. */
  now?: () => number;
};

export class OwnerApi {
  private readonly store: OwnerStore;
  private readonly ttlMs: number;
  private readonly secureCookie: boolean | 'auto';
  private readonly now: () => number;
  private readonly attempts = new Map<string, number[]>();

  constructor(options: OwnerApiOptions) {
    this.store = options.store;
    this.ttlMs =
      options.ttlMs ??
      (Number(process.env.OWNER_SESSION_TTL_HOURS) > 0
        ? Number(process.env.OWNER_SESSION_TTL_HOURS) * 3_600_000
        : 12 * 3_600_000);
    this.secureCookie = options.secureCookie ?? 'auto';
    this.now = options.now ?? Date.now;
  }

  /** The cookie flags this request should carry. */
  private secure(host: string | undefined): boolean {
    if (this.secureCookie !== 'auto') return this.secureCookie;
    return loopbackName((host ?? '').split(':')[0]) !== 'loopback';
  }

  /** Handle one request. Never throws for ordinary bad input. */
  handle(request: OwnerApiRequest): OwnerApiResponse {
    try {
      return this.route(request);
    } catch (error) {
      if (error instanceof OwnerStoreReadOnlyError) {
        return respond(501, { error: error.message });
      }
      return respond(500, { error: 'Something went wrong on the server.' });
    }
  }

  private route(request: OwnerApiRequest): OwnerApiResponse {
    const { method, path } = request;

    if (path === '/api/owner/health' && method === 'GET') {
      const record = this.store.load();
      return respond(200, {
        ok: true,
        configured: record !== null,
        store: this.store.kind,
      });
    }

    if (path === '/api/owner/session' && method === 'GET') {
      const record = this.store.load();
      const email = record ? this.sessionEmail(request.cookie, record) : null;
      return respond(200, { authenticated: email !== null, ...(email ? { email } : {}) });
    }

    if (path === '/api/owner/logout' && method === 'POST') {
      if (!this.originAllowed(request)) return respond(403, { error: 'Blocked by origin check.' });
      return respond(200, { ok: true }, [clearCookie(this.secure(request.host))]);
    }

    if (path === '/api/owner/login' && method === 'POST') {
      if (!this.originAllowed(request)) return respond(403, { error: 'Blocked by origin check.' });
      return this.login(request);
    }

    if (path === '/api/owner/recover' && method === 'POST') {
      if (!this.originAllowed(request)) return respond(403, { error: 'Blocked by origin check.' });
      return this.recover(request);
    }

    if (path === '/api/owner/password' && method === 'POST') {
      if (!this.originAllowed(request)) return respond(403, { error: 'Blocked by origin check.' });
      return this.changePassword(request);
    }

    /* No registration, no user listing, no nothing: the door has one lock. */
    return respond(404, { error: 'Not found.' });
  }

  /* --- rate limiting ------------------------------------------------------ */

  private allow(key: string, limit: { max: number; windowMs: number }): boolean {
    const now = this.now();
    const list = (this.attempts.get(key) ?? []).filter((at) => at >= now - limit.windowMs);
    if (list.length >= limit.max) {
      this.attempts.set(key, list);
      return false;
    }
    list.push(now);
    this.attempts.set(key, list);
    return true;
  }

  private originAllowed(request: OwnerApiRequest): boolean {
    if (!request.origin || !request.host) return true;
    try {
      return loopbackName(new URL(request.origin).hostname) === loopbackName(
        request.host.split(':')[0],
      );
    } catch {
      return false;
    }
  }

  /* --- login -------------------------------------------------------------- */

  private login(request: OwnerApiRequest): OwnerApiResponse {
    if (!this.allow(`login:${request.ip}`, LOGIN_RATE)) {
      return respond(429, { error: 'Too many attempts. Try again in a few minutes.' });
    }

    const record = this.store.load();
    if (!record) return respond(503, { error: 'Owner sign-in is not configured on this server.' });

    const email = typeof request.body.email === 'string' ? request.body.email : '';
    const password = typeof request.body.password === 'string' ? request.body.password : '';
    if (!email || !password) return respond(400, { error: 'Email and password are both required.' });

    const emailOk = constantTimeEquals(email.trim().toLowerCase(), record.email);
    const passwordOk = verifyPassword(password, record.salt, record.hash);
    if (!emailOk || !passwordOk) {
      return respond(401, { error: 'That email and password do not open the archive.' });
    }

    const token = issueSessionToken(record, this.now(), this.ttlMs);
    return respond(
      200,
      { ok: true, email: record.email },
      [sessionCookie(token, this.ttlMs, this.secure(request.host))],
    );
  }

  /* --- password recovery -------------------------------------------------- */

  private recover(request: OwnerApiRequest): OwnerApiResponse {
    if (!this.allow(`recover:${request.ip}`, RECOVERY_RATE)) {
      return respond(429, { error: 'Too many attempts. Try again in an hour.' });
    }

    const record = this.store.load();
    if (!record) return respond(503, { error: 'Owner sign-in is not configured on this server.' });

    const email = typeof request.body.email === 'string' ? request.body.email : '';
    const code = typeof request.body.code === 'string' ? request.body.code : '';
    const password = typeof request.body.password === 'string' ? request.body.password : '';
    if (!email || !code || !password) {
      return respond(400, { error: 'Email, recovery code and new password are all required.' });
    }

    const emailOk = constantTimeEquals(email.trim().toLowerCase(), record.email);
    const codeOk = verifyPassword(normaliseRecoveryCode(code), record.recoverySalt, record.recoveryHash);
    if (!emailOk || !codeOk) {
      return respond(401, { error: 'That email and recovery code do not match.' });
    }

    const policy = passwordProblem(password, record.email);
    if (policy) return respond(422, { error: policy });

    /* A recovery mints a fresh code, so a code used once never works twice. */
    const nextCode = generateRecoveryCode();
    const updated = withNewPassword(record, password, this.now());
    updated.recoverySalt = nextCode.salt;
    updated.recoveryHash = nextCode.hash;
    this.store.save(updated);

    return respond(200, { ok: true, recoveryCode: nextCode.display });
  }

  /* --- password change (session required) --------------------------------- */

  private changePassword(request: OwnerApiRequest): OwnerApiResponse {
    if (!this.allow(`password:${request.ip}`, RECOVERY_RATE)) {
      return respond(429, { error: 'Too many attempts. Try again in an hour.' });
    }

    const record = this.store.load();
    if (!record) return respond(503, { error: 'Owner sign-in is not configured on this server.' });
    if (!this.sessionEmail(request.cookie, record)) {
      return respond(401, { error: 'Sign in first.' });
    }

    const current = typeof request.body.current === 'string' ? request.body.current : '';
    const next = typeof request.body.next === 'string' ? request.body.next : '';
    if (!current || !next) {
      return respond(400, { error: 'Both the current and the new password are required.' });
    }
    if (!verifyPassword(current, record.salt, record.hash)) {
      return respond(401, { error: 'That is not the current password.' });
    }
    const policy = passwordProblem(next, record.email);
    if (policy) return respond(422, { error: policy });

    const updated = withNewPassword(record, next, this.now());
    this.store.save(updated);

    /* The epoch moved, so every other session died with it; this one is
       re-signed against the new password so the owner is not logged out. */
    const token = issueSessionToken(updated, this.now(), this.ttlMs);
    return respond(
      200,
      { ok: true },
      [sessionCookie(token, this.ttlMs, this.secure(request.host))],
    );
  }

  /* --- sessions ----------------------------------------------------------- */

  private sessionEmail(cookie: string | undefined, record: OwnerRecord): string | null {
    const token = readCookie(cookie, OWNER_COOKIE);
    return token && verifySessionToken(token, record, this.now()) ? record.email : null;
  }
}

/* --- hashing -------------------------------------------------------------- */

/**
 * scrypt with a fresh salt. N=16384, r=8, p=1 is Node's default and the
 * value OWASP recommends as a baseline; 64-byte keys, hex-encoded so the
 * record stays JSON.
 */
export function hashPassword(password: string, salt?: Buffer): { salt: string; hash: string } {
  const saltHex = (salt ?? randomBytes(16)).toString('hex');
  const hash = scryptSync(password, saltHex, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { salt: saltHex, hash };
}

export function verifyPassword(password: string, salt: string, hash: string): boolean {
  let given: Buffer;
  let expected: Buffer;
  try {
    given = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
    expected = Buffer.from(hash, 'hex');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function constantTimeEquals(a: string, b: string): boolean {
  const given = Buffer.from(a);
  const expected = Buffer.from(b);
  if (given.length !== expected.length) {
    /* Still burn a comparison so a wrong length is not measurably faster. */
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(given, expected);
}

function passwordProblem(password: string, email: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return 'That password is too long.';
  }
  if (password.trim().toLowerCase() === email) {
    return 'The password cannot be your email address.';
  }
  return null;
}

function withNewPassword(record: OwnerRecord, password: string, now: number): OwnerRecord {
  const next = hashPassword(password);
  return {
    ...record,
    salt: next.salt,
    hash: next.hash,
    passwordEpoch: now,
    updatedAt: now,
  };
}

/* --- recovery codes ------------------------------------------------------- */

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * A 120-bit code, Crockford base32, shown in six groups of four. Reading it
 * out over the phone is the point: no ambiguous I/L/O/U, no accidental
 * words, and a length that lands on a group boundary every time.
 */
export function generateRecoveryCode(): { display: string; salt: string; hash: string } {
  const bytes = randomBytes(15);
  let bits = 0;
  let value = 0;
  let text = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      text += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) text += CROCKFORD[(value << (5 - bits)) & 31];
  const display = (text.match(/.{1,4}/g) ?? []).join('-');
  const { salt, hash } = hashPassword(normaliseRecoveryCode(display));
  return { display, salt, hash };
}

/** Uppercase, drop separators, fold the ambiguous letters — as typed. */
export function normaliseRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

/* --- session tokens ------------------------------------------------------- */

/**
 * `<version>.<expiry>.<nonce>.<hmac>` — stateless, so it survives a restart
 * and needs no session table. The signature covers the email and the
 * password's epoch as well as the expiry — those live server-side in the
 * record, never in the token — so a changed password (or a rotated secret)
 * invalidates every token issued before it.
 */
export function issueSessionToken(record: OwnerRecord, now: number, ttlMs: number): string {
  const exp = now + ttlMs;
  const nonce = randomBytes(12).toString('base64url');
  return `${TOKEN_VERSION}.${exp}.${nonce}.${sign(record, `${TOKEN_VERSION}.${exp}.${nonce}`)}`;
}

export function verifySessionToken(
  token: string | undefined,
  record: OwnerRecord,
  now: number,
): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 4) return false;
  const [version, expRaw, nonce, sig] = parts;
  if (version !== TOKEN_VERSION) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= now) return false;

  let given: Buffer;
  let expected: Buffer;
  try {
    given = Buffer.from(sig ?? '', 'base64url');
    expected = Buffer.from(sign(record, `${version}.${expRaw}.${nonce ?? ''}`), 'base64url');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** HMAC over the header plus the record's identity and password epoch. */
function sign(record: OwnerRecord, header: string): string {
  return createHmac('sha256', Buffer.from(record.sessionSecret, 'hex'))
    .update(`${header}.${record.email}.${record.passwordEpoch}`)
    .digest('base64url');
}

/* --- cookies -------------------------------------------------------------- */

function cookieFlags(secure: boolean): string {
  return `HttpOnly; SameSite=Lax; Path=/api/owner${secure ? '; Secure' : ''}`;
}

export function sessionCookie(token: string, ttlMs: number, secure: boolean): string {
  return `${OWNER_COOKIE}=${token}; Max-Age=${Math.floor(ttlMs / 1000)}; ${cookieFlags(secure)}`;
}

export function clearCookie(secure: boolean): string {
  return `${OWNER_COOKIE}=; Max-Age=0; ${cookieFlags(secure)}`;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}

/* --- helpers -------------------------------------------------------------- */

function respond(
  status: number,
  body: Record<string, unknown>,
  cookies: string[] = [],
): OwnerApiResponse {
  return { status, body, cookies };
}

/** `localhost`, `127.0.0.1` and `[::1]` are one host to a browser. */
function loopbackName(hostname: string): string {
  const name = hostname.replace(/^\[|\]$/g, '');
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' ? 'loopback' : name;
}

/** Re-exported so both transports can build the API the same way. */
export function createOwnerApi(store: OwnerStore, options: Partial<OwnerApiOptions> = {}): OwnerApi {
  return new OwnerApi({ store, ...options });
}
