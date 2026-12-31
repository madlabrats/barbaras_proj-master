import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getOwnerView,
  isAuthorView,
  isOwnerPassphraseConfigured,
  isOwnerUnlocked,
  lockOwner,
  serverOwnerEmail,
  setOwnerView,
  setServerOwnerSession,
  subscribeOwner,
  unlockOwner,
} from './owner';
import {
  isMemberPassphraseConfigured,
  isMemberUnlocked,
  lockMember,
  unlockMember,
} from './members';

/**
 * The gates fail closed when the build has no passphrase, and open only for
 * an exact match when one was configured at build time. The owner's real
 * credential lives on the server: what reaches this module is only the
 * server's verdict about this browser's cookie. No credential is hardcoded
 * in the source — the env stubs below are test fixtures only.
 */

afterEach(() => {
  vi.unstubAllEnvs();
  lockOwner();
  lockMember();
});

describe('owner gate passphrase', () => {
  it('fails closed when VITE_OWNER_PASSPHRASE is unset', () => {
    vi.stubEnv('VITE_OWNER_PASSPHRASE', '');
    expect(isOwnerPassphraseConfigured()).toBe(false);
    expect(unlockOwner('')).toBe(false);
    expect(unlockOwner('anything')).toBe(false);
    expect(isOwnerUnlocked()).toBe(false);
  });

  it('fails closed when the env var is missing entirely', () => {
    vi.stubEnv('VITE_OWNER_PASSPHRASE', undefined as unknown as string);
    expect(isOwnerPassphraseConfigured()).toBe(false);
    expect(unlockOwner('anything')).toBe(false);
  });

  it('unlocks only for the configured phrase, for this tab', () => {
    vi.stubEnv('VITE_OWNER_PASSPHRASE', 'test-owner-phrase');
    expect(isOwnerPassphraseConfigured()).toBe(true);
    expect(unlockOwner('wrong')).toBe(false);
    expect(isOwnerUnlocked()).toBe(false);
    expect(unlockOwner('test-owner-phrase')).toBe(true);
    expect(isOwnerUnlocked()).toBe(true);
    lockOwner();
    expect(isOwnerUnlocked()).toBe(false);
  });
});

describe('owner server session latch', () => {
  it('stays shut until the server calls this browser signed in', () => {
    expect(isOwnerUnlocked()).toBe(false);
    setServerOwnerSession(false);
    expect(isOwnerUnlocked()).toBe(false);
    setServerOwnerSession(true, 'owner@example.com');
    expect(isOwnerUnlocked()).toBe(true);
    expect(serverOwnerEmail()).toBe('owner@example.com');
  });

  it('leaves a passphrase unlock alone when the server says no session', () => {
    vi.stubEnv('VITE_OWNER_PASSPHRASE', 'test-owner-phrase');
    unlockOwner('test-owner-phrase');
    setServerOwnerSession(false);
    expect(isOwnerUnlocked()).toBe(true);
    lockOwner();
    expect(isOwnerUnlocked()).toBe(false);
  });

  it('forgets the email the moment the session closes', () => {
    setServerOwnerSession(true, 'owner@example.com');
    lockOwner();
    expect(serverOwnerEmail()).toBe('');
    expect(isOwnerUnlocked()).toBe(false);
  });

  it('notifies subscribers when the session flips', () => {
    const seen: string[] = [];
    const off = subscribeOwner(() => seen.push('change'));
    setServerOwnerSession(true, 'owner@example.com');
    lockOwner();
    off();
    expect(seen).toEqual(['change', 'change']);
  });

  it('ignores a repeat of the answer it already has', () => {
    setServerOwnerSession(true, 'owner@example.com');
    let count = 0;
    const off = subscribeOwner(() => {
      count += 1;
    });
    setServerOwnerSession(true, 'owner@example.com');
    off();
    expect(count).toBe(0);
  });
});

describe('owner Reader / Author view', () => {
  it('stays in Reader when locked, even if a view is set', () => {
    lockOwner();
    setOwnerView('author');
    expect(getOwnerView()).toBe('reader');
    expect(isAuthorView()).toBe(false);
  });

  it('switches views only while unlocked, and lock resets to reader', () => {
    setServerOwnerSession(true, 'owner@example.com');
    expect(getOwnerView()).toBe('reader');
    setOwnerView('author');
    expect(getOwnerView()).toBe('author');
    expect(isAuthorView()).toBe(true);
    setOwnerView('reader');
    expect(isAuthorView()).toBe(false);
    setOwnerView('author');
    lockOwner();
    expect(getOwnerView()).toBe('reader');
    expect(isAuthorView()).toBe(false);
  });

  it('notifies subscribers when the view flips', () => {
    setServerOwnerSession(true, 'owner@example.com');
    let count = 0;
    const off = subscribeOwner(() => {
      count += 1;
    });
    setOwnerView('author');
    setOwnerView('author'); // no-op: same view
    off();
    expect(count).toBe(1);
    lockOwner();
  });
});

describe('members gate passphrase', () => {
  it('fails closed when VITE_MEMBER_PASSPHRASE is unset', () => {
    vi.stubEnv('VITE_MEMBER_PASSPHRASE', '');
    expect(isMemberPassphraseConfigured()).toBe(false);
    expect(unlockMember('')).toBe(false);
    expect(unlockMember('members')).toBe(false);
    expect(isMemberUnlocked()).toBe(false);
  });

  it('unlocks only for the configured phrase, for this tab', () => {
    vi.stubEnv('VITE_MEMBER_PASSPHRASE', 'test-member-phrase');
    expect(isMemberPassphraseConfigured()).toBe(true);
    expect(unlockMember('wrong')).toBe(false);
    expect(unlockMember('test-member-phrase')).toBe(true);
    expect(isMemberUnlocked()).toBe(true);
    lockMember();
    expect(isMemberUnlocked()).toBe(false);
  });
});
