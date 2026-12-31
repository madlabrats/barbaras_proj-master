import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import handler from '../api/owner/[...slug].js';

/* Point the store at an empty directory so every test sees an unconfigured
   server, whatever a developer may have locally in `.owner/`. */
process.env.OWNER_DATA_DIR = mkdtempSync(join(tmpdir(), 'owner-handler-test-'));
delete process.env.OWNER_RECORD;

/**
 * The serverless entry (`api/owner/[...slug].ts`) is a thin adapter over the
 * same `createOwnerApi` rules the local server runs. These tests drive it with
 * plain fake request/response objects — no Vercel runtime needed — and pin
 * down the two platform quirks it exists to absorb: the catch-all parameter
 * arrives as `slug` or `...slug`, and bodies arrive pre-parsed.
 */

type Outcome = {
  status?: number;
  headers: Record<string, string>;
  body?: Record<string, unknown>;
};

function call(options: {
  query?: Record<string, string | string[] | undefined>;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
} = {}): Outcome {
  const out: Outcome = { headers: {} };
  type FakeRes = {
    status(code: number): FakeRes;
    setHeader(name: string, value: string | string[]): void;
    json(body: unknown): void;
    end(): void;
  };
  const res: FakeRes = {
    status(code: number): FakeRes {
      out.status = code;
      return res;
    },
    setHeader(name: string, value: string | string[]): void {
      out.headers[name.toLowerCase()] = String(value);
    },
    json(body: unknown): void {
      out.body = body as Record<string, unknown>;
    },
    end(): void {
      /* nothing */
    },
  };
  handler(
    {
      method: options.method ?? 'GET',
      query: options.query ?? {},
      headers: { host: 'archive.example', ...options.headers },
      body: options.body,
    } as never,
    res as never,
  );
  return out;
}

describe('owner serverless handler', () => {
  it('answers health through the plain `slug` parameter', () => {
    const out = call({ query: { slug: 'health' } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true });
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.headers['content-type']).toContain('application/json');
  });

  it('answers health through the spread `...slug` parameter', () => {
    const out = call({ query: { '...slug': 'health' } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true });
  });

  it('reports an unauthenticated session without a cookie', () => {
    const out = call({ query: { slug: 'session' } });
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ authenticated: false });
  });

  it('fails login closed while the server has no owner record', () => {
    const out = call({
      method: 'POST',
      query: { slug: 'login' },
      body: { email: 'someone@example.com', password: 'guess' },
    });
    expect(out.status).toBe(503);
    expect(out.headers['set-cookie']).toBeUndefined();
    expect(String(out.body?.error)).toContain('not configured');
  });

  it('has no registration endpoint at all', () => {
    const out = call({
      method: 'POST',
      query: { slug: 'register' },
      body: { email: 'someone@example.com', password: 'guess' },
    });
    expect(out.status).toBe(404);
    expect(out.body).toEqual({ error: 'Not found.' });
  });

  it('rejects a cross-origin login before anything else', () => {
    const out = call({
      method: 'POST',
      query: { slug: 'login' },
      headers: { origin: 'https://evil.example' },
      body: { email: 'someone@example.com', password: 'guess' },
    });
    expect(out.status).toBe(403);
    expect(out.body).toEqual({ error: 'Blocked by origin check.' });
  });

  it('clears the session cookie on logout', () => {
    const out = call({ method: 'POST', query: { slug: 'logout' } });
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true });
    expect(out.headers['set-cookie']).toContain('Max-Age=0');
  });

  it('404s unknown endpoints and multi-segment paths', () => {
    expect(call({ query: { slug: 'sessions' } }).status).toBe(404);
    expect(call({ query: { '...slug': 'a/b' } }).status).toBe(404);
    expect(call({ query: {} }).status).toBe(404);
  });
});
