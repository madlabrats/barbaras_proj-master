/* ---------------------------------------------------------------------------
   The owner's private view: Reader's View / Author's View, and the latch on
   the Unfinished Archive (`/unfinished`).

   Two ways in, and neither puts a secret in the bundle:

   - **Server session** (`lib/ownerApi.ts`) — the real thing. Email + password
     are checked by `/api/owner/*`, which answers with an HTTP-only cookie
     this code cannot read; on each load the shell asks the server whether
     that cookie is alive and flips this latch to match. Unreachable server,
     no cookie, expired cookie: the latch stays shut.
   - **Gate passphrase** (`VITE_OWNER_PASSPHRASE`) — the build-time latch for
     the members'/owner gate, kept as it was: a phrase baked into the build,
     not a credential store.

   Unlocking lasts for the tab's session. Once unlocked, the owner may switch
   between Reader's View and Author's View without leaving the site; both
   views keep the same design, rooms and navigation.
   --------------------------------------------------------------------------- */

const STORAGE_KEY = 'barbie:owner';
const VIEW_KEY = 'barbie:owner-view';

export type OwnerView = 'reader' | 'author';

/** Set when sessionStorage is unavailable, so a previously unlocked tab still works. */
let memoryUnlocked = false;
let memoryView: OwnerView = 'reader';
/** True while the server says this browser holds a live session. */
let serverUnlocked = false;
let serverEmail = '';

/* Subscribers (chrome, document flag) re-render when the latch or view flips. */
const listeners = new Set<() => void>();

/** Subscribe to owner unlock/view changes; returns an unsubscribe function. */
export function subscribeOwner(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyOwner(): void {
  for (const listener of listeners) listener();
}

function envString(name: string): string {
  const value = (import.meta.env as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
}

/**
 * The passphrase baked into this build, or `''` when none was configured.
 * Read on each call so a test (or a future reload path) never sees a stale
 * module-level snapshot.
 */
function configuredPassphrase(): string {
  return envString('VITE_OWNER_PASSPHRASE');
}

/** True when this build has an owner passphrase at all. */
export function isOwnerPassphraseConfigured(): boolean {
  return configuredPassphrase().length > 0;
}

/** True when this build has the gate passphrase that opens `/unfinished`. */
export function isOwnerCredentialConfigured(): boolean {
  return isOwnerPassphraseConfigured();
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** True once the owner has been admitted in this tab, by server or phrase. */
export function isOwnerUnlocked(): boolean {
  if (serverUnlocked || memoryUnlocked) return true;
  try {
    return storage()?.getItem(STORAGE_KEY) === 'unlocked';
  } catch {
    return false;
  }
}

/**
 * The server's answer about this browser's cookie, applied on every load.
 * `false` is the normal case for a public reader and closes the latch.
 */
export function setServerOwnerSession(authenticated: boolean, email?: string): void {
  const next = authenticated === true;
  if (next === serverUnlocked && (email ?? '') === serverEmail) return;
  serverUnlocked = next;
  serverEmail = next ? (email ?? '') : '';
  /* A "no session" answer only closes the server's own latch — a passphrase
     unlock in this tab is a different key and stays put until `lockOwner`. */
  notifyOwner();
}

/** The email the server confirmed, or `''` when there is no session. */
export function serverOwnerEmail(): string {
  return serverUnlocked ? serverEmail : '';
}

function markUnlocked(): void {
  memoryUnlocked = true;
  try {
    storage()?.setItem(STORAGE_KEY, 'unlocked');
  } catch {
    /* storage unavailable — the in-memory latch above still holds */
  }
  notifyOwner();
}

/** Accept or reject the gate passphrase; a match unlocks this tab. */
export function unlockOwner(passphrase: string): boolean {
  if (!matchesPassphrase(passphrase)) return false;
  markUnlocked();
  return true;
}

/** Close the archive again (the gate's own control) and return to Reader's View. */
export function lockOwner(): void {
  const wasOpen = serverUnlocked || memoryUnlocked || isOwnerUnlocked();
  serverUnlocked = false;
  serverEmail = '';
  memoryUnlocked = false;
  memoryView = 'reader';
  try {
    storage()?.removeItem(STORAGE_KEY);
    storage()?.removeItem(VIEW_KEY);
  } catch {
    /* storage unavailable — nothing to clear */
  }
  if (wasOpen) notifyOwner();
}

/** Which view the unlocked owner is using. Readers always start as `reader`. */
export function getOwnerView(): OwnerView {
  if (!isOwnerUnlocked()) return 'reader';
  try {
    const stored = storage()?.getItem(VIEW_KEY);
    if (stored === 'author') return 'author';
    if (stored === 'reader') return 'reader';
  } catch {
    /* fall through to memory */
  }
  return memoryView === 'author' ? 'author' : 'reader';
}

/** Switch between Reader's View and Author's View (owner only). */
export function setOwnerView(view: OwnerView): void {
  if (!isOwnerUnlocked()) return;
  const next: OwnerView = view === 'author' ? 'author' : 'reader';
  if (getOwnerView() === next) return;
  memoryView = next;
  try {
    storage()?.setItem(VIEW_KEY, memoryView);
  } catch {
    /* in-memory view still holds for this tab */
  }
  notifyOwner();
}

export function isAuthorView(): boolean {
  return getOwnerView() === 'author';
}

/** Length-independent comparison, so a wrong guess leaks nothing extra. */
function matchesPassphrase(value: string): boolean {
  const expected = configuredPassphrase();
  if (expected === '') return false;
  return constantTimeEquals(value.trim(), expected);
}

function constantTimeEquals(given: string, expected: string): boolean {
  if (expected === '') return false;
  let diff = given.length ^ expected.length;
  const limit = Math.max(given.length, expected.length);
  for (let i = 0; i < limit; i += 1) {
    diff |= (given.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  }
  return diff === 0;
}
