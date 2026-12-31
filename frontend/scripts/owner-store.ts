import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The owner record: exactly one designated account for the whole archive.
 *
 * There is no registration anywhere in this system — a record only ever
 * exists because someone ran `npm run owner -- setup`, and there is only ever
 * one of them. It holds no plaintext secret: the password and the recovery
 * code are stored as scrypt hashes with per-value salts, and the session
 * secret only ever signs cookies that never leave the server.
 *
 * Two backends, chosen by `resolveOwnerStore()`:
 *
 * - **File** (`frontend/.owner/owner.json`, or `$OWNER_DATA_DIR`) — the
 *   default: local development and any host with a disk. Writable, so
 *   password changes and recovery can be persisted.
 * - **Env** (`$OWNER_RECORD`, the same JSON as one variable) — for
 *   serverless hosts where the filesystem is ephemeral. Read-only: it can
 *   verify logins forever, but a change must be written back with
 *   `npm run owner -- set-password` and redeployed.
 *
 * Nothing here is ever sent to the browser.
 */

export const OWNER_RECORD_VERSION = 1;

export type OwnerRecord = {
  version: number;
  /** Normalised (trimmed, lowercased) — the one owner's email. */
  email: string;
  /** scrypt hash of the password. */
  salt: string;
  hash: string;
  /** scrypt hash of the one-time recovery code. */
  recoverySalt: string;
  recoveryHash: string;
  /** Signs session cookies. Rotating it signs everyone out. */
  sessionSecret: string;
  /** Milliseconds of the last password change; sessions carry this. */
  passwordEpoch: number;
  createdAt: number;
  updatedAt: number;
};

export interface OwnerStore {
  /** Which backend serves this store. */
  readonly kind: 'file' | 'env';
  /** False when the record cannot be rewritten (serverless env backend). */
  readonly writable: boolean;
  /** The record, or null when absent, unreadable, or malformed — fail closed. */
  load(): OwnerRecord | null;
  /** Persist a record. Throws `OwnerStoreReadOnlyError` when not writable. */
  save(record: OwnerRecord): void;
}

export class OwnerStoreReadOnlyError extends Error {
  constructor(message = 'This owner store is read-only.') {
    super(message);
    this.name = 'OwnerStoreReadOnlyError';
  }
}

function isHex(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && value.length === bytes * 2 && /^[0-9a-f]+$/.test(value);
}

/** Parse untrusted JSON into a record, or null if any field is wrong. */
export function parseOwnerRecord(raw: unknown): OwnerRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.version !== OWNER_RECORD_VERSION) return null;
  if (typeof value.email !== 'string' || !value.email.includes('@')) return null;
  if (!isHex(value.salt, 16)) return null;
  if (!isHex(value.hash, 64)) return null;
  if (!isHex(value.recoverySalt, 16)) return null;
  if (!isHex(value.recoveryHash, 64)) return null;
  if (!isHex(value.sessionSecret, 32)) return null;
  if (typeof value.passwordEpoch !== 'number' || !Number.isFinite(value.passwordEpoch)) {
    return null;
  }
  if (typeof value.createdAt !== 'number' || typeof value.updatedAt !== 'number') return null;
  return {
    version: OWNER_RECORD_VERSION,
    email: value.email.trim().toLowerCase(),
    salt: value.salt,
    hash: value.hash,
    recoverySalt: value.recoverySalt,
    recoveryHash: value.recoveryHash,
    sessionSecret: value.sessionSecret,
    passwordEpoch: value.passwordEpoch,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

export class FileOwnerStore implements OwnerStore {
  readonly kind = 'file' as const;
  readonly writable = true;
  readonly file: string;

  constructor(dir?: string) {
    const base = dir ?? process.env.OWNER_DATA_DIR ?? join(process.cwd(), '.owner');
    this.file = join(base, 'owner.json');
  }

  load(): OwnerRecord | null {
    try {
      return parseOwnerRecord(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      /* absent, unreadable or malformed: the API reports "not configured" */
      return null;
    }
  }

  save(record: OwnerRecord): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.file);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      /* a host that ignores modes still has the file */
    }
  }
}

export class EnvOwnerStore implements OwnerStore {
  readonly kind = 'env' as const;
  readonly writable = false;
  private readonly name: string;

  constructor(name = 'OWNER_RECORD') {
    this.name = name;
  }

  load(): OwnerRecord | null {
    const raw = process.env[this.name];
    if (!raw) return null;
    try {
      return parseOwnerRecord(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  save(_record: OwnerRecord): void {
    throw new OwnerStoreReadOnlyError(
      `The owner record is held in ${this.name}, which this server cannot rewrite. ` +
        'Run `npm run owner -- set-password` where the record is managed and set the updated value.',
    );
  }
}

/**
 * The store this process should use: the environment record when one is
 * configured (the serverless case), otherwise the file beside the project.
 */
export function resolveOwnerStore(): OwnerStore {
  return process.env.OWNER_RECORD ? new EnvOwnerStore() : new FileOwnerStore();
}
