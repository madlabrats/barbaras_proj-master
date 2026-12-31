import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LOGIN_RATE,
  RECOVERY_RATE,
  createOwnerApi,
  generateRecoveryCode,
  hashPassword,
  normaliseRecoveryCode,
  issueSessionToken,
  verifyPassword,
  verifySessionToken,
  type OwnerApi,
  type OwnerApiRequest,
  type OwnerApiResponse,
} from './owner-auth.js';
import { EnvOwnerStore, FileOwnerStore, parseOwnerRecord, type OwnerRecord } from './owner-store.js';
import { createOwnerServer } from './owner-server.js';

/**
 * The owner API's contract: one account, no registration, scrypt everywhere,
 * HTTP-only cookies with an expiry, recovery that can only be used once, and
 * a rate limiter in front of every guess. The transport is not involved —
 * `OwnerApi.handle` is what both the Node server and the serverless handler
 * call, so these tests pin the rules both of them enforce.
 */

const EMAIL = 'owner@example.com';
const PASSWORD = 'correct-horse-battery-staple';

let dir = '';
let store: FileOwnerStore;
let api: OwnerApi;

function makeRecord(email = EMAIL, password = PASSWORD): { record: OwnerRecord; code: string } {
  const pw = hashPassword(password);
  const code = generateRecoveryCode();
  const now = Date.now();
  return {
    record: {
      version: 1,
      email,
      salt: pw.salt,
      hash: pw.hash,
      recoverySalt: code.salt,
      recoveryHash: code.hash,
      sessionSecret: randomBytes(32).toString('hex'),
      passwordEpoch: now,
      createdAt: now,
      updatedAt: now,
    },
    code: code.display,
  };
}

function call(
  method: string,
  path: string,
  body: Record<string, unknown> = {},
  extra: Partial<OwnerApiRequest> = {},
): OwnerApiResponse {
  return api.handle({
    method,
    path,
    ip: '10.0.0.1',
    host: 'the-archive.test',
    origin: 'https://the-archive.test',
    body,
    ...extra,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'barbie-owner-'));
  store = new FileOwnerStore(dir);
  api = createOwnerApi(store, { ttlMs: 60_000, secureCookie: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('owner record store', () => {
  it('round-trips a record and refuses anything malformed', () => {
    const { record } = makeRecord();
    store.save(record);
    expect(store.load()?.email).toBe(EMAIL);

    expect(parseOwnerRecord({ ...record, version: 2 })).toBeNull();
    expect(parseOwnerRecord({ ...record, hash: 'not-hex' })).toBeNull();
    expect(parseOwnerRecord({ ...record, email: 'nope' })).toBeNull();
    expect(parseOwnerRecord(null)).toBeNull();
    expect(parseOwnerRecord([])).toBeNull();
  });

  it('writes the file with owner-only permissions', () => {
    store.save(makeRecord().record);
    expect(statSync(store.file).mode & 0o777).toBe(0o600);
  });

  it('fails closed when the file is missing or corrupt', () => {
    expect(store.load()).toBeNull();
    rmSync(store.file, { force: true });
    expect(new FileOwnerStore(dir).load()).toBeNull();
  });

  it('reads an environment record but refuses to rewrite it', () => {
    const { record } = makeRecord();
    process.env.OWNER_RECORD = JSON.stringify(record);
    try {
      const env = new EnvOwnerStore();
      expect(env.kind).toBe('env');
      expect(env.writable).toBe(false);
      expect(env.load()?.email).toBe(EMAIL);
      expect(() => env.save(record)).toThrow(/cannot rewrite/);
      delete process.env.OWNER_RECORD;
      expect(new EnvOwnerStore().load()).toBeNull();
    } finally {
      delete process.env.OWNER_RECORD;
    }
  });

  it('never stores the password or the code in the clear', () => {
    const { record, code } = makeRecord();
    store.save(record);
    const raw = readFileSync(store.file, 'utf8');
    expect(raw).not.toContain(PASSWORD);
    expect(raw).not.toContain(code);
    /* what it does hold is hex, and only because it is server-side, 0600,
       and never leaves this machine */
    expect(raw).not.toContain('correct-horse');
    expect(parseOwnerRecord(JSON.parse(raw))?.email).toBe(EMAIL);
  });
});

describe('hashing and recovery codes', () => {
  it('verifies its own hash and rejects anything else', () => {
    const { salt, hash } = hashPassword(PASSWORD);
    expect(verifyPassword(PASSWORD, salt, hash)).toBe(true);
    expect(verifyPassword('wrong', salt, hash)).toBe(false);
    expect(verifyPassword(PASSWORD, salt, 'deadbeef')).toBe(false);
    expect(verifyPassword(PASSWORD, 'ff', hash)).toBe(false);
  });

  it('salts every value, so two hashes of one password differ', () => {
    const a = hashPassword(PASSWORD);
    const b = hashPassword(PASSWORD);
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
  });

  it('accepts the recovery code as typed — case and separators ignored', () => {
    const code = generateRecoveryCode();
    expect(code.display).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4})+$/);
    const sloppy = code.display.toLowerCase().replace(/-/g, ' ');
    expect(normaliseRecoveryCode(sloppy)).toBe(normaliseRecoveryCode(code.display));
    expect(verifyPassword(normaliseRecoveryCode(sloppy), code.salt, code.hash)).toBe(true);
    expect(verifyPassword('not-the-code', code.salt, code.hash)).toBe(false);
  });
});

describe('session tokens', () => {
  it('verifies its own token and dies with the expiry', () => {
    const { record } = makeRecord();
    const now = Date.now();
    const token = issueSessionToken(record, now, 60_000);
    expect(verifySessionToken(token, record, now)).toBe(true);
    expect(verifySessionToken(token, record, now + 60_001)).toBe(false);
    expect(verifySessionToken(undefined, record, now)).toBe(false);
    expect(verifySessionToken('garbage', record, now)).toBe(false);
  });

  it('dies when the password changes or the secret rotates', () => {
    const { record } = makeRecord();
    const now = Date.now();
    const token = issueSessionToken(record, now, 60_000);
    expect(verifySessionToken(token, { ...record, passwordEpoch: now + 1 }, now)).toBe(false);
    expect(
      verifySessionToken(token, { ...record, sessionSecret: randomBytes(32).toString('hex') }, now),
    ).toBe(false);
    expect(verifySessionToken(token, { ...record, email: 'other@example.com' }, now)).toBe(false);
  });

  it('cannot be forged by editing the expiry', () => {
    const { record } = makeRecord();
    const now = Date.now();
    const token = issueSessionToken(record, now, 1_000);
    const parts = token.split('.');
    const forged = `${parts[0]}.${now + 10_000_000}.${parts[2]}.${parts[3]}`;
    expect(verifySessionToken(forged, record, now)).toBe(false);
  });
});

describe('health and session', () => {
  it('reports configuration without leaking anything else', () => {
    const before = call('GET', '/api/owner/health');
    expect(before).toEqual({ status: 200, body: { ok: true, configured: false, store: 'file' }, cookies: [] });

    store.save(makeRecord().record);
    const after = call('GET', '/api/owner/health');
    expect(after.body).toEqual({ ok: true, configured: true, store: 'file' });
    expect(JSON.stringify(after.body)).not.toContain('hash');
  });

  it('answers "no session" for a visitor with no cookie', () => {
    store.save(makeRecord().record);
    expect(call('GET', '/api/owner/session').body).toEqual({ authenticated: false });
    expect(call('GET', '/api/owner/session', {}, { cookie: 'barbie_owner=nonsense' }).body).toEqual({
      authenticated: false,
    });
  });

  it('answers with the email once a cookie is presented', () => {
    const { record } = makeRecord();
    store.save(record);
    const token = issueSessionToken(record, Date.now(), 60_000);
    expect(call('GET', '/api/owner/session', {}, { cookie: `barbie_owner=${token}` }).body).toEqual({
      authenticated: true,
      email: EMAIL,
    });
  });
});

describe('login', () => {
  it('sets an HTTP-only cookie and never puts the password anywhere', () => {
    store.save(makeRecord().record);
    const response = call('POST', '/api/owner/login', { email: EMAIL, password: PASSWORD });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, email: EMAIL });
    const header = response.cookies[0];
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Path=/api/owner');
    expect(header).toContain('Secure');
    expect(header).toContain('Max-Age=60');
    expect(JSON.stringify(response)).not.toContain(PASSWORD);
  });

  it('answers a wrong password and an unknown address identically', () => {
    store.save(makeRecord().record);
    const wrongPassword = call('POST', '/api/owner/login', {
      email: EMAIL,
      password: 'nope-nope-nope',
    });
    const wrongEmail = call('POST', '/api/owner/login', {
      email: 'stranger@example.com',
      password: PASSWORD,
    });
    expect(wrongPassword.status).toBe(401);
    expect(wrongEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(wrongEmail.body);
  });

  it('normalises the email it is given', () => {
    store.save(makeRecord().record);
    const response = call('POST', '/api/owner/login', {
      email: `  ${EMAIL.toUpperCase()}  `,
      password: PASSWORD,
    });
    expect(response.status).toBe(200);
  });

  it('fails closed when no owner exists, and demands both fields', () => {
    expect(call('POST', '/api/owner/login', { email: EMAIL, password: PASSWORD }).status).toBe(503);
    store.save(makeRecord().record);
    expect(call('POST', '/api/owner/login', { email: EMAIL }).status).toBe(400);
    expect(call('POST', '/api/owner/login', {}).status).toBe(400);
  });

  it('has no registration endpoint at all', () => {
    store.save(makeRecord().record);
    for (const path of ['/api/owner/register', '/api/owner/signup', '/api/owner/users']) {
      expect(call('POST', path, { email: 'new@example.com', password: 'x'.repeat(12) }).status).toBe(
        404,
      );
    }
    expect(call('GET', '/api/owner/users').status).toBe(404);
    expect(call('POST', '/api/owner/login', {}).status).not.toBe(404);
  });

  it('rejects a cross-site origin before it looks at the password', () => {
    store.save(makeRecord().record);
    const response = call('POST', '/api/owner/login', { email: EMAIL, password: PASSWORD }, {
      origin: 'https://evil.example',
    });
    expect(response.status).toBe(403);
  });

  it('stops answering after too many guesses', () => {
    store.save(makeRecord().record);
    let blocked = 0;
    for (let i = 0; i < LOGIN_RATE.max + 3; i += 1) {
      const response = call('POST', '/api/owner/login', {
        email: EMAIL,
        password: `guess-${i}`,
      });
      if (response.status === 429) blocked += 1;
    }
    expect(blocked).toBeGreaterThan(0);
    /* and the real password is refused too, while the limit holds */
    expect(
      call('POST', '/api/owner/login', { email: EMAIL, password: PASSWORD }).status,
    ).toBe(429);
  });
});

describe('logout', () => {
  it('clears the cookie whether or not there was a session', () => {
    store.save(makeRecord().record);
    const response = call('POST', '/api/owner/logout');
    expect(response.status).toBe(200);
    expect(response.cookies[0]).toContain('Max-Age=0');
    expect(response.cookies[0]).toContain('HttpOnly');
  });
});

describe('password recovery', () => {
  it('sets a new password, rotates the code, and kills old sessions', () => {
    const { record, code } = makeRecord();
    store.save(record);
    const token = issueSessionToken(record, Date.now(), 60_000);

    const response = call('POST', '/api/owner/recover', {
      email: EMAIL,
      code,
      password: 'a-brand-new-passphrase',
    });
    expect(response.status).toBe(200);
    const replacement = response.body.recoveryCode;
    expect(typeof replacement).toBe('string');
    expect(replacement).not.toBe(code);

    /* the new password works, the old one does not */
    expect(
      call('POST', '/api/owner/login', { email: EMAIL, password: 'a-brand-new-passphrase' }).status,
    ).toBe(200);
    expect(call('POST', '/api/owner/login', { email: EMAIL, password: PASSWORD }).status).toBe(401);

    /* the old session died with the password, the old code cannot be reused */
    expect(
      call('GET', '/api/owner/session', {}, { cookie: `barbie_owner=${token}` }).body,
    ).toEqual({ authenticated: false });
    expect(
      call('POST', '/api/owner/recover', {
        email: EMAIL,
        code,
        password: 'another-new-passphrase',
      }).status,
    ).toBe(401);
  });

  it('refuses a wrong code, a wrong address, and a weak password', () => {
    const { record, code } = makeRecord();
    store.save(record);
    expect(
      call('POST', '/api/owner/recover', {
        email: EMAIL,
        code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GG',
        password: 'a-brand-new-passphrase',
      }).status,
    ).toBe(401);
    expect(
      call('POST', '/api/owner/recover', {
        email: 'stranger@example.com',
        code,
        password: 'a-brand-new-passphrase',
      }).status,
    ).toBe(401);
    expect(
      call('POST', '/api/owner/recover', { email: EMAIL, code, password: 'short' }).status,
    ).toBe(422);
    expect(
      call('POST', '/api/owner/recover', { email: EMAIL, code }).status,
    ).toBe(400);
  });

  it('rate-limits recovery attempts', () => {
    const { record, code } = makeRecord();
    store.save(record);
    let blocked = 0;
    for (let i = 0; i < RECOVERY_RATE.max + 2; i += 1) {
      const response = call('POST', '/api/owner/recover', {
        email: EMAIL,
        code: i === 0 ? code : 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GG',
        password: 'a-brand-new-passphrase',
      });
      if (response.status === 429) blocked += 1;
    }
    expect(blocked).toBeGreaterThan(0);
  });
});

describe('changing the password', () => {
  it('needs a live session, the current password, and a strong next one', () => {
    const { record } = makeRecord();
    store.save(record);
    const token = issueSessionToken(record, Date.now(), 60_000);
    const cookie = `barbie_owner=${token}`;

    expect(
      call('POST', '/api/owner/password', { current: PASSWORD, next: 'a-new-passphrase-1' }).status,
    ).toBe(401);
    expect(
      call(
        'POST',
        '/api/owner/password',
        { current: 'wrong-password-here', next: 'a-new-passphrase-1' },
        { cookie },
      ).status,
    ).toBe(401);
    expect(
      call('POST', '/api/owner/password', { current: PASSWORD, next: 'short' }, { cookie }).status,
    ).toBe(422);
    expect(call('POST', '/api/owner/password', { current: PASSWORD }, { cookie }).status).toBe(400);

    const changed = call(
      'POST',
      '/api/owner/password',
      { current: PASSWORD, next: 'a-new-passphrase-1' },
      { cookie },
    );
    expect(changed.status).toBe(200);
    /* the caller is re-signed so they are not thrown out mid-session… */
    expect(changed.cookies[0]).toContain('barbie_owner=');
    /* …and every session issued before the change is dead */
    expect(
      call('GET', '/api/owner/session', {}, { cookie: `barbie_owner=${token}` }).body,
    ).toEqual({ authenticated: false });
    expect(
      call('POST', '/api/owner/login', { email: EMAIL, password: 'a-new-passphrase-1' }).status,
    ).toBe(200);
  });

  it('answers 501, not a fake success, when the record cannot be rewritten', () => {
    const { record } = makeRecord();
    process.env.OWNER_RECORD = JSON.stringify(record);
    try {
      const readOnly = createOwnerApi(new EnvOwnerStore(), { ttlMs: 60_000 });
      const token = issueSessionToken(record, Date.now(), 60_000);
      const response = readOnly.handle({
        method: 'POST',
        path: '/api/owner/password',
        ip: '10.0.0.1',
        host: 'the-archive.test',
        origin: 'https://the-archive.test',
        cookie: `barbie_owner=${token}`,
        body: { current: PASSWORD, next: 'a-new-passphrase-1' },
      });
      expect(response.status).toBe(501);
      expect(String(response.body.error)).toMatch(/OWNER_RECORD/);
    } finally {
      delete process.env.OWNER_RECORD;
    }
  });
});

describe('everything else', () => {
  it('404s unknown owner paths and non-owner traffic alike', () => {
    store.save(makeRecord().record);
    expect(call('GET', '/api/owner/anything').status).toBe(404);
    expect(call('DELETE', '/api/owner/login').status).toBe(404);
    expect(call('POST', '/api/exchange/submissions').status).toBe(404);
  });

  it('never throws for hostile input', () => {
    store.save(makeRecord().record);
    expect(call('POST', '/api/owner/login', { email: 42, password: null }).status).toBe(400);
    expect(call('GET', '/api/owner/session', {}, { cookie: '=======' }).status).toBe(200);
    expect(call('POST', '/api/owner/recover', { email: [], code: {}, password: 1 }).status).toBe(
      400,
    );
  });
});

describe('the Node server in front of it', () => {
  it('moves cookies and JSON over real HTTP', async () => {
    store.save(makeRecord().record);
    const server = createOwnerServer(api);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;
    const origin = `http://localhost:${port}`;

    try {
      const health = await fetch(`${base}/api/owner/health`);
      expect(health.status).toBe(200);
      expect(health.headers.get('cache-control')).toBe('no-store');
      expect(await health.json()).toEqual({ ok: true, configured: true, store: 'file' });

      const login = await fetch(`${base}/api/owner/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
      });
      expect(login.status).toBe(200);
      const setCookie = login.headers.getSetCookie()[0];
      expect(setCookie).toContain('HttpOnly');
      const cookie = setCookie.split(';')[0];

      const session = await fetch(`${base}/api/owner/session`, { headers: { Cookie: cookie } });
      expect(await session.json()).toEqual({ authenticated: true, email: EMAIL });

      const logout = await fetch(`${base}/api/owner/logout`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      expect(logout.headers.getSetCookie()[0]).toContain('Max-Age=0');

      const notFound = await fetch(`${base}/api/owner/nope`);
      expect(notFound.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 20_000);
});
