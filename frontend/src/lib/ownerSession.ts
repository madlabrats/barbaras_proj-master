import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  getOwnerView,
  isOwnerUnlocked,
  lockOwner,
  setOwnerView,
  setServerOwnerSession,
  subscribeOwner,
  type OwnerView,
} from './owner';
import { fetchOwnerSession } from './ownerApi';

/* ---------------------------------------------------------------------------
   Owner session + Reader/Author view, as a tiny external store so the chrome
   can re-render when the view flips without prop-drilling through the router.
   --------------------------------------------------------------------------- */

function subscribe(listener: () => void): () => void {
  return subscribeOwner(listener);
}

function snapshot(): string {
  return `${isOwnerUnlocked() ? 'in' : 'out'}:${getOwnerView()}`;
}

/** Unlocked owner + which view they are in. */
export function useOwnerSession(): {
  unlocked: boolean;
  view: OwnerView;
  setView: (view: OwnerView) => void;
  lock: () => void;
} {
  const value = useSyncExternalStore(subscribe, snapshot, () => 'out:reader');
  const unlocked = value.startsWith('in:');
  const view: OwnerView = value.endsWith(':author') ? 'author' : 'reader';

  const setView = useCallback((next: OwnerView) => {
    setOwnerView(next);
  }, []);

  const lock = useCallback(() => {
    lockOwner();
  }, []);

  return { unlocked, view, setView, lock };
}

/** True when the document is currently in Author's View. */
export function useAuthorView(): boolean {
  const value = useSyncExternalStore(subscribe, snapshot, () => 'out:reader');
  return value.endsWith(':author');
}

/**
 * Ask the server once per page load whether this browser holds a live
 * session, and mirror the answer into the owner latch.
 *
 * The cookie is HTTP-only, so this round trip is the only way the front end
 * can ever know — it trusts the server's word and nothing it stored itself.
 * An absent endpoint answers "no session" and the public site is untouched.
 */
export function useOwnerSessionSync(): void {
  useEffect(() => {
    let cancelled = false;
    void fetchOwnerSession()
      .then((session) => {
        if (!cancelled) setServerOwnerSession(session.authenticated, session.email);
      })
      .catch(() => {
        /* no endpoint, or it hiccuped: the latch stays exactly as it is */
      });
    return () => {
      cancelled = true;
    };
  }, []);
}
