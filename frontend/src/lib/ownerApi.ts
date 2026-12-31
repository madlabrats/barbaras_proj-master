/**
 * The owner API — browser side.
 *
 * Every call goes to `${OWNER_API_BASE}/*`, same-origin by default (the dev
 * server proxies `/api/owner` to the Node server; a host serves the
 * serverless handler). `VITE_OWNER_API_BASE` can point it elsewhere.
 *
 * This module holds no secret and never will: the password travels once in a
 * POST body, the session comes back as an HTTP-only cookie the JavaScript
 * here cannot read, and the only thing stored in the tab is the server's
 * answer. Whether the endpoint exists is a property of the deployment —
 * `checkOwnerApi` probes it once, a network failure raises
 * `OwnerUnavailableError`, and nothing here ever reports success it did not
 * get from the server.
 */

const envBase = import.meta.env.VITE_OWNER_API_BASE;

export const OWNER_API_BASE = (
  typeof envBase === 'string' && envBase.trim() !== ''
    ? envBase.trim().replace(/\/+$/, '')
    : '/api/owner'
);

/** The owner API is not reachable at all (not deployed, not running). */
export class OwnerUnavailableError extends Error {
  constructor(message = 'The owner sign-in endpoint is not reachable.') {
    super(message);
    this.name = 'OwnerUnavailableError';
  }
}

/** The server answered, and said no. `message` is safe to show. */
export class OwnerApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'OwnerApiError';
    this.status = status;
  }
}

export type OwnerHealth = { configured: boolean };
export type OwnerSession = { authenticated: boolean; email?: string };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${OWNER_API_BASE}${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  } catch {
    throw new OwnerUnavailableError();
  }

  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new OwnerApiError(
      typeof payload.error === 'string' ? payload.error : 'The server said no.',
      response.status,
    );
  }
  return payload as T;
}

/** Is the endpoint there, and does it have an owner configured? */
export async function checkOwnerApi(signal?: AbortSignal): Promise<OwnerHealth> {
  const health = await request<{ ok?: boolean; configured?: boolean }>('/health', {
    method: 'GET',
    signal,
  });
  /* A host that rewrites unknown paths to the app shell answers 200 with
     HTML, not this payload — that is "no endpoint", not "no owner". */
  if (health.ok !== true) throw new OwnerUnavailableError();
  return { configured: health.configured === true };
}

/** Is the cookie on this browser a live session? Never throws for "no". */
export async function fetchOwnerSession(signal?: AbortSignal): Promise<OwnerSession> {
  try {
    const session = await request<OwnerSession>('/session', { method: 'GET', signal });
    return { authenticated: session.authenticated === true, email: session.email };
  } catch (error) {
    if (error instanceof OwnerUnavailableError) return { authenticated: false };
    throw error;
  }
}

/** Email + password → HTTP-only session cookie. */
export async function loginOwner(email: string, password: string): Promise<string> {
  const result = await request<{ email?: string }>('/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  return result.email ?? email;
}

/** Clear the cookie. Succeeds even when there was nothing to clear. */
export async function logoutOwner(): Promise<void> {
  await request<{ ok: true }>('/logout', { method: 'POST', body: '{}' });
}

/** Session + current password → new password (other sessions die). */
export async function changeOwnerPassword(current: string, next: string): Promise<void> {
  await request<{ ok: true }>('/password', {
    method: 'POST',
    body: JSON.stringify({ current, next }),
  });
}

/** Recovery code + new password → the code is rotated. */
export async function recoverOwnerPassword(
  email: string,
  code: string,
  password: string,
): Promise<string> {
  const result = await request<{ recoveryCode?: string }>('/recover', {
    method: 'POST',
    body: JSON.stringify({ email, code, password }),
  });
  return result.recoveryCode ?? '';
}
