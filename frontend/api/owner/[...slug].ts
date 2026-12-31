/// <reference types="node" />
/* Specifiers end in `.js`, the canonical ESM style: `tsc` keeps them verbatim
   when it emits the serverless function, so the compiled handler imports the
   compiled `owner-auth.js` — a `.ts` specifier would point at a file the
   bundle does not contain. TypeScript and Vite map `.js` back to the `.ts`
   source for checking and tests. */
import { createOwnerApi, type OwnerApiRequest } from '../../scripts/owner-auth.js';
import { resolveOwnerStore } from '../../scripts/owner-store.js';

/**
 * `/api/owner/*` on a serverless host — the same `owner-auth.ts` rules the
 * local Node server runs, one handler for every owner endpoint.
 *
 * Catch-all route: `api/owner/[...slug].ts` answers
 * `health`, `session`, `login`, `logout`, `recover` and `password`.
 *
 * Configuration, all server-side and never shipped to the browser:
 *
 *   OWNER_RECORD          the owner record (from `npm run owner -- export-env`)
 *   OWNER_SESSION_TTL_HOURS   session lifetime (default 12)
 *
 * With no `OWNER_RECORD` the API reports `configured: false` and every
 * credential check fails closed. The record lives in an environment variable
 * because a serverless filesystem is ephemeral: logins, sessions and logout
 * work normally, while a password change or recovery must be written back
 * with `npm run owner -- set-password` (the endpoint says so explicitly
 * rather than pretending it persisted).
 */

type VercelRequest = {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  ip?: string;
};

type VercelResponse = {
  status(code: number): VercelResponse;
  setHeader(name: string, value: string | string[]): void;
  json(body: unknown): void;
  end(): void;
};

function header(req: VercelRequest, name: string): string | undefined {
  const value = req.headers[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

function clientIp(req: VercelRequest): string {
  const forwarded = header(req, 'x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.ip ?? 'unknown';
}

function parseBody(req: VercelRequest): Record<string, unknown> {
  const body = req.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  if (typeof body === 'string') {
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* fall through */
    }
  }
  return {};
}

export default function handler(req: VercelRequest, res: VercelResponse): void {
  /* The catch-all parameter arrives as `slug`, or as `...slug` — the Build
     Output API's spread naming for `[...slug]` — depending on whether the
     platform matched the function through its route table or the filesystem. */
  const raw = req.query?.slug ?? req.query?.['...slug'];
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' && raw ? raw.split('/') : [];
  const segments = parts.filter(Boolean);
  const path = `/api/owner/${segments.map((part) => encodeURIComponent(part)).join('/')}`;

  const request: OwnerApiRequest = {
    method: req.method ?? 'GET',
    path,
    ip: clientIp(req),
    host: header(req, 'host'),
    origin: header(req, 'origin'),
    cookie: header(req, 'cookie'),
    body: parseBody(req),
  };

  /* One API per request: the store is read from the environment each time. */
  const response = createOwnerApi(resolveOwnerStore()).handle(request);

  res.status(response.status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (response.cookies.length > 0) res.setHeader('Set-Cookie', response.cookies);
  res.json(response.body);
}
