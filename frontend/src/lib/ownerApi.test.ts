import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_API_BASE,
  OwnerApiError,
  OwnerUnavailableError,
  changeOwnerPassword,
  checkOwnerApi,
  fetchOwnerSession,
  loginOwner,
  logoutOwner,
  recoverOwnerPassword,
} from './ownerApi';

/**
 * The browser side of the owner API. Two properties matter above all:
 * a failure to reach the endpoint is never mistaken for an answer, and
 * nothing here ever claims success the server did not give it.
 */

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function html(): Response {
  return new Response('<!doctype html><title>app shell</title>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('checkOwnerApi', () => {
  it('reports a live endpoint with an owner configured', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: true, configured: true, store: 'file' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(checkOwnerApi()).resolves.toEqual({ configured: true });
    expect(fetchMock.mock.calls[0][0]).toBe(`${OWNER_API_BASE}/health`);
    expect(fetchMock.mock.calls[0][1].credentials).toBe('same-origin');
  });

  it('separates "no owner" from "no endpoint"', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ ok: true, configured: false })));
    await expect(checkOwnerApi()).resolves.toEqual({ configured: false });

    /* a host that rewrites everything to the app shell answers 200 HTML */
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(html()));
    await expect(checkOwnerApi()).rejects.toBeInstanceOf(OwnerUnavailableError);
  });

  it('raises OwnerUnavailableError when the network is not there', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(checkOwnerApi()).rejects.toBeInstanceOf(OwnerUnavailableError);
  });
});

describe('fetchOwnerSession', () => {
  it('passes the server verdict through', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(json({ authenticated: true, email: 'owner@example.com' })),
    );
    await expect(fetchOwnerSession()).resolves.toEqual({
      authenticated: true,
      email: 'owner@example.com',
    });
  });

  it('answers "no session" rather than throwing when the endpoint is missing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(fetchOwnerSession()).resolves.toEqual({ authenticated: false });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(html()));
    await expect(fetchOwnerSession()).resolves.toEqual({ authenticated: false });
  });
});

describe('login', () => {
  it('posts the credentials and returns the email the server confirmed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: true, email: 'owner@example.com' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(loginOwner('owner@example.com', 'a-password')).resolves.toBe('owner@example.com');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${OWNER_API_BASE}/login`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(JSON.parse(init.body)).toEqual({
      email: 'owner@example.com',
      password: 'a-password',
    });
  });

  it('carries the server refusal, status and all, and never invents a session', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(json({ error: 'That email and password do not open the archive.' }, 401)),
    );
    const error = await loginOwner('owner@example.com', 'wrong').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OwnerApiError);
    expect((error as OwnerApiError).status).toBe(401);
    expect((error as OwnerApiError).message).toBe(
      'That email and password do not open the archive.',
    );
  });

  it('raises OwnerUnavailableError when the endpoint is not deployed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(loginOwner('owner@example.com', 'a-password')).rejects.toBeInstanceOf(
      OwnerUnavailableError,
    );
  });
});

describe('logout, password change and recovery', () => {
  it('posts to logout', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(logoutOwner()).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0][0]).toBe(`${OWNER_API_BASE}/logout`);
  });

  it('sends the current and the new password to the password endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(changeOwnerPassword('old', 'new-one')).resolves.toBeUndefined();
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ current: 'old', next: 'new-one' });
  });

  it('returns the rotated recovery code the server minted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ ok: true, recoveryCode: 'AAAA-BBBB' })));
    await expect(recoverOwnerPassword('owner@example.com', 'OLD-CODE', 'a-new-passphrase')).resolves.toBe(
      'AAAA-BBBB',
    );
  });

  it('reports a rate limit as the server phrased it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(json({ error: 'Too many attempts. Try again in an hour.' }, 429)),
    );
    const error = await logoutOwner().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OwnerApiError);
    expect((error as OwnerApiError).status).toBe(429);
  });
});
