import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import {
  createOwnerApi,
  generateRecoveryCode,
  hashPassword,
  normaliseRecoveryCode,
  verifyPassword,
  type OwnerApi,
  type OwnerApiResponse,
} from './owner-auth.js';
import {
  FileOwnerStore,
  resolveOwnerStore,
  type OwnerRecord,
  type OwnerStore,
} from './owner-store.js';

/**
 * The owner API — a single-file, zero-dependency Node server, and the CLI
 * that gives the archive its one designated owner.
 *
 *   npm run owner -- setup            # first run: create the owner record
 *   npm run owner                     # serve the API (0.0.0.0:8788)
 *   npm run owner -- status           # is an owner configured?
 *   npm run owner -- set-password     # change it (current password or code)
 *   npm run owner -- recover          # recovery-code path
 *   npm run owner -- export-env       # the record as JSON, for a host env var
 *
 * Endpoints (all same-origin, no CORS, JSON, `Cache-Control: no-store`):
 *
 *   GET  /api/owner/health      configured? (public, leaks nothing else)
 *   GET  /api/owner/session     is this cookie a session? -> { authenticated }
 *   POST /api/owner/login       email + password -> HTTP-only session cookie
 *   POST /api/owner/logout      clears the cookie
 *   POST /api/owner/recover     email + recovery code + new password
 *   POST /api/owner/password    session + current + new password
 *
 * The rules live in `owner-auth.ts`, which this file and the serverless
 * handlers in `api/owner/` share verbatim — the HTTP layer only moves bytes,
 * reads cookies and writes `Set-Cookie`.
 *
 * The record lives in `.owner/owner.json` (git-ignored, mode 0600) or, when
 * `OWNER_RECORD` is set, in that variable. No credential is ever printed by
 * `status`, and none is ever sent to the browser.
 */

const PORT = Number(process.env.OWNER_PORT ?? 8788);
const HOST = process.env.OWNER_HOST ?? '0.0.0.0';
const MAX_BODY_BYTES = 16 * 1024;

/* --- HTTP ----------------------------------------------------------------- */

function send(res: ServerResponse, response: OwnerApiResponse): void {
  const headers: Record<string, string | string[]> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (response.cookies.length > 0) headers['Set-Cookie'] = response.cookies;
  res.writeHead(response.status, headers);
  res.end(JSON.stringify(response.body));
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        resolve(
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {},
        );
      } catch {
        reject(new Error('Invalid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/**
 * Only trust `X-Forwarded-For` when a proxy in front of this server sets it,
 * otherwise a client could rotate the header to walk around the rate limits.
 */
function rateLimitKey(req: IncomingMessage): string {
  return process.env.OWNER_TRUST_PROXY === '1'
    ? clientIp(req)
    : (req.socket.remoteAddress ?? 'unknown');
}

export function createOwnerServer(api: OwnerApi) {
  return createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const method = req.method ?? 'GET';

      if (!url.pathname.startsWith('/api/owner/')) {
        send(res, { status: 404, body: { error: 'Not found.' }, cookies: [] });
        return;
      }

      let body: Record<string, unknown> = {};
      if (method === 'POST') {
        try {
          body = await readBody(req);
        } catch {
          send(res, { status: 400, body: { error: 'Invalid JSON body.' }, cookies: [] });
          return;
        }
      }

      const cookie = req.headers.cookie;
      const response = api.handle({
        method,
        path: url.pathname,
        ip: rateLimitKey(req),
        host: typeof req.headers.host === 'string' ? req.headers.host : undefined,
        origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
        cookie: typeof cookie === 'string' ? cookie : undefined,
        body,
      });
      send(res, response);
    })().catch(() => {
      if (!res.headersSent) {
        send(res, {
          status: 500,
          body: { error: 'Something went wrong on the server.' },
          cookies: [],
        });
      } else {
        res.end();
      }
    });
  });
}

/* --- CLI ------------------------------------------------------------------ */

function flagValue(name: string): string | undefined {
  const args = process.argv.slice(3);
  const index = args.indexOf(`--${name}`);
  if (index !== -1 && index + 1 < args.length) return args[index + 1];
  const inline = args.find((arg) => arg.startsWith(`--${name}=`));
  return inline ? inline.slice(name.length + 3) : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.slice(3).some((key) => key === `--${name}` || key.startsWith(`--${name}=`));
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/* Control characters, named rather than typed: carriage return, erase-to-EOL,
   end-of-input and delete. */
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);
const ESC = String.fromCharCode(27);
const EOT = String.fromCharCode(3);
const DEL = String.fromCharCode(127);
const BS = String.fromCharCode(8);

/** A prompt that does not echo: the password never lands in scrollback. */
async function askSecret(question: string): Promise<string> {
  if (!process.stdin.isTTY) return (await ask(question)).trim();
  process.stdout.write(question);
  const stdin = process.stdin;
  const wasRaw = stdin.isRaw ?? false;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve) => {
    let value = '';
    const redraw = (): void => {
      /* back to column one, erase the line, re-prompt, one star per key */
      process.stdout.write(CR + ESC + '[K' + question + '*'.repeat(value.length));
    };
    const finish = (result: string): void => {
      stdin.off('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stdout.write(LF);
      resolve(result);
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === CR || char === LF) {
          finish(value);
          return;
        }
        if (char === EOT) {
          process.stdout.write(LF);
          process.exit(130);
        }
        if (char === DEL || char === BS) {
          value = value.slice(0, -1);
          continue;
        }
        value += char;
      }
      redraw();
    };
    stdin.on('data', onData);
  });
}

function passwordProblem(password: string, email: string): string | null {
  if (password.length < 12) return 'Use at least 12 characters.';
  if (password.length > 1024) return 'That password is too long.';
  if (password.trim().toLowerCase() === email) return 'The password cannot be your email address.';
  return null;
}

/** Read a new password twice on a TTY, once from a flag or a pipe. */
async function readNewPassword(email: string): Promise<string> {
  const flag = flagValue('next');
  if (flag) return flag;
  for (;;) {
    const first = await askSecret('New password (min 12 characters): ');
    const problem = passwordProblem(first, email);
    if (problem) {
      console.log(`  ${problem}`);
      if (!process.stdin.isTTY) return first;
      continue;
    }
    if (!process.stdin.isTTY) return first;
    const again = await askSecret('Again: ');
    if (again === first) return first;
    console.log('  Those did not match. Try again.');
  }
}

async function createRecord(store: OwnerStore, force: boolean): Promise<void> {
  const existing = store.load();
  if (existing && !force) {
    console.error(
      `An owner is already configured for this archive (${existing.email}).\n` +
        'Run `npm run owner -- set-password` to change the password, or ' +
        '`--force` to replace the account entirely (everyone is signed out).',
    );
    process.exitCode = 1;
    return;
  }

  console.log('Owner setup — one designated account for the whole archive.');
  console.log('There is no registration anywhere: this command is the only way in.\n');

  const email = (flagValue('email') ?? (await ask('Email: '))).trim().toLowerCase();
  if (!email.includes('@')) {
    console.error('That does not look like an email address.');
    process.exitCode = 1;
    return;
  }

  let password = flagValue('password') ?? '';
  if (!password) {
    for (;;) {
      password = await askSecret('Password (min 12 characters): ');
      const problem = passwordProblem(password, email);
      if (!problem) break;
      console.log(`  ${problem}`);
      if (!process.stdin.isTTY) break;
      const again = await askSecret('Again: ');
      if (again === password) break;
      console.log('  Those did not match. Try again.');
    }
  }
  const problem = passwordProblem(password, email);
  if (problem) {
    console.error(`  ${problem}`);
    process.exitCode = 1;
    return;
  }

  const now = Date.now();
  const pw = hashPassword(password);
  const code = generateRecoveryCode();
  const record: OwnerRecord = {
    version: 1,
    email,
    salt: pw.salt,
    hash: pw.hash,
    recoverySalt: code.salt,
    recoveryHash: code.hash,
    sessionSecret: randomBytes(32).toString('hex'),
    passwordEpoch: now,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };
  store.save(record);

  console.log('\nOwner created.\n');
  console.log('  Recovery code (shown ONCE — store it somewhere safe):');
  console.log(`    ${code.display}\n`);
  if (store instanceof FileOwnerStore) {
    console.log(`  Record: ${store.file} (git-ignored, mode 600)`);
    console.log('  Start the API with `npm run owner`, or export it for a host:');
    console.log('    npm run owner -- export-env\n');
  } else {
    console.log(`  Record stored in the ${store.kind} backend.\n`);
  }
}

async function updatePassword(store: OwnerStore, requireCurrent: boolean): Promise<void> {
  const record = store.load();
  if (!record) {
    console.error('No owner is configured yet. Run `npm run owner -- setup` first.');
    process.exitCode = 1;
    return;
  }

  if (requireCurrent) {
    const current = flagValue('current') ?? (await askSecret('Current password: '));
    if (!verifyPassword(current, record.salt, record.hash)) {
      console.error('That is not the current password.');
      process.exitCode = 1;
      return;
    }
  } else {
    const code = flagValue('recovery') ?? flagValue('code') ?? (await ask('Recovery code: '));
    if (!verifyPassword(normaliseRecoveryCode(code), record.recoverySalt, record.recoveryHash)) {
      console.error('That recovery code is not correct.');
      process.exitCode = 1;
      return;
    }
  }

  const next = await readNewPassword(record.email);
  const problem = passwordProblem(next, record.email);
  if (problem) {
    console.error(`  ${problem}`);
    process.exitCode = 1;
    return;
  }

  const pw = hashPassword(next);
  const now = Date.now();
  store.save({ ...record, salt: pw.salt, hash: pw.hash, passwordEpoch: now, updatedAt: now });
  console.log('Password changed. Every other session has been signed out.');
}

async function main(): Promise<void> {
  const [command = 'serve'] = process.argv.slice(2);
  const store = resolveOwnerStore();

  switch (command) {
    case 'setup':
      await createRecord(store, hasFlag('force'));
      return;

    case 'status': {
      const record = store.load();
      console.log(
        `store:    ${store.kind}${store instanceof FileOwnerStore ? ` (${store.file})` : ''}`,
      );
      console.log(`writable: ${store.writable}`);
      if (!record) {
        console.log('owner:    not configured — run `npm run owner -- setup`');
        return;
      }
      console.log(`owner:    ${record.email}`);
      console.log(`created:  ${new Date(record.createdAt).toISOString()}`);
      console.log(`updated:  ${new Date(record.updatedAt).toISOString()}`);
      return;
    }

    case 'set-password':
      await updatePassword(store, !hasFlag('recovery') && !hasFlag('code'));
      return;

    case 'recover':
      await updatePassword(store, false);
      return;

    case 'export-env': {
      const record = store.load();
      if (!record) {
        console.error('No owner is configured yet. Run `npm run owner -- setup` first.');
        process.exitCode = 1;
        return;
      }
      console.error('This is the owner record, including password hashes.');
      console.error(
        "Paste it into your host's environment (e.g. OWNER_RECORD) and never commit it.",
      );
      process.stdout.write(`${JSON.stringify(record)}\n`);
      return;
    }

    case 'serve':
      break;

    default:
      console.error(
        `Unknown command "${command}". Try: setup, serve, status, set-password, recover, export-env`,
      );
      process.exitCode = 1;
      return;
  }

  const api = createOwnerApi(store);
  const server = createOwnerServer(api);
  server.listen(PORT, HOST, () => {
    const record = store.load();
    console.log(`[owner] listening on http://${HOST}:${PORT}/api/owner`);
    console.log(
      `[owner] store: ${store.kind}${store instanceof FileOwnerStore ? ` — ${store.file}` : ''}`,
    );
    console.log(
      record
        ? `[owner] configured for ${record.email}`
        : '[owner] NOT CONFIGURED — run `npm run owner -- setup` first',
    );
    if (!store.writable) {
      console.log('[owner] read-only store: password changes must be made with the CLI');
    }
  });
  server.on('error', (error) => {
    console.error('[owner] failed to start:', error.message);
    process.exitCode = 1;
  });
}

const isMain =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  await main();
}
