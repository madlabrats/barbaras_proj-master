import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { site } from '../../content/site';
import { lockOwner, setServerOwnerSession, serverOwnerEmail } from '../../lib/owner';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import {
  OwnerApiError,
  OwnerUnavailableError,
  changeOwnerPassword,
  checkOwnerApi,
  fetchOwnerSession,
  loginOwner,
  logoutOwner,
  recoverOwnerPassword,
} from '../../lib/ownerApi';

/**
 * The owner's private door — `/owner/login`, outside the book's shell, so a
 * deep link lands here without passing through the entrance cover and
 * without any chrome, index or navigation that would advertise it.
 *
 * Everything is decided by the server: this page holds no credential, never
 * sees the session cookie, and shows only what `/api/owner/*` answers. With
 * the endpoint missing it says so plainly rather than pretending to sign
 * anyone in; with no owner configured it says that instead.
 */

type Phase = 'checking' | 'login' | 'recover' | 'in' | 'unavailable' | 'unconfigured';

export function OwnerLoginPage() {
  useDocumentTitle(`Owner sign-in — ${site.masthead}`);

  const [phase, setPhase] = useState<Phase>('checking');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [code, setCode] = useState('');
  const [recovered, setRecovered] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /* One probe: is the endpoint there, does it have an owner, is this browser
     already signed in? Each answer replaces the last; nothing is assumed. */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const health = await checkOwnerApi();
        if (cancelled) return;
        if (!health.configured) {
          setPhase('unconfigured');
          return;
        }
        const session = await fetchOwnerSession();
        if (cancelled) return;
        if (session.authenticated) {
          setServerOwnerSession(true, session.email);
          setPhase('in');
          return;
        }
        setPhase('login');
      } catch {
        if (!cancelled) setPhase('unavailable');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const fail = useCallback((err: unknown) => {
    if (err instanceof OwnerUnavailableError) {
      setPhase('unavailable');
      return;
    }
    setError(err instanceof OwnerApiError || err instanceof Error ? err.message : 'That did not work.');
  }, []);

  async function handleLogin(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const who = await loginOwner(email, password);
      setServerOwnerSession(true, who);
      setPassword('');
      setPhase('in');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleRecover(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const replacement = await recoverOwnerPassword(email, code, password);
      setRecovered(replacement);
      setCode('');
      setPassword('');
      setPhase('login');
      setNotice('Your password has been changed. Keep the new recovery code below.');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleChange(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await changeOwnerPassword(current, next);
      setCurrent('');
      setNext('');
      setNotice('Password changed. Every other session has been signed out.');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut(): Promise<void> {
    setBusy(true);
    try {
      await logoutOwner();
    } catch {
      /* no endpoint — closing the tab's latch is still the right answer */
    }
    lockOwner();
    setServerOwnerSession(false);
    setNotice(null);
    setError(null);
    setPhase('login');
    setBusy(false);
  }

  return (
    <div className="admin owner-door">
      <header className="admin__head">
        <p className="kicker">{site.subtitle}</p>
        <h1 className="admin__title">{site.masthead}</h1>
        <p className="admin__lede">
          The owner's entrance. Readers never see this page: it is not linked
          from the book, and nothing behind it is public.
        </p>
        <Link className="admin__back" to="/">
          Return to the archive
        </Link>
      </header>

      {phase === 'checking' ? (
        <p className="meta owner-door__status">Checking the door…</p>
      ) : null}

      {phase === 'unavailable' ? (
        <div className="form owner-door__panel">
          <p className="form__target">Owner sign-in</p>
          <p className="form__error" role="status">
            The owner sign-in endpoint is not reachable on this deployment, so
            nobody can sign in — including you. Start it with{' '}
            <code>npm run owner</code>, or set <code>OWNER_RECORD</code> where
            the site is hosted.
          </p>
        </div>
      ) : null}

      {phase === 'unconfigured' ? (
        <div className="form owner-door__panel">
          <p className="form__target">Owner sign-in</p>
          <p className="form__error" role="status">
            This server has no owner configured. Create the one account with{' '}
            <code>npm run owner -- setup</code>.
          </p>
        </div>
      ) : null}

      {phase === 'login' || phase === 'recover' ? (
        <form className="form owner-door__panel" onSubmit={phase === 'login' ? handleLogin : handleRecover}>
          <p className="form__target">
            {phase === 'login' ? 'Owner only · private login' : 'Owner only · recovery'}
          </p>
          {notice ? (
            <p className="form__hint" role="status">
              {notice}
            </p>
          ) : null}
          {recovered ? (
            <p className="form__hint" role="status">
              New recovery code — store it now, it is shown once: <strong>{recovered}</strong>
            </p>
          ) : null}

          <div className="form__field">
            <label className="form__label" htmlFor="owner-email">
              Email
            </label>
            <input
              autoComplete="username"
              className="form__input"
              id="owner-email"
              onChange={(event) => {
                setEmail(event.target.value);
                setError(null);
              }}
              type="email"
              value={email}
            />
          </div>

          {phase === 'recover' ? (
            <>
              <div className="form__field">
                <label className="form__label" htmlFor="owner-code">
                  Recovery code
                </label>
                <input
                  autoComplete="one-time-code"
                  className="form__input"
                  id="owner-code"
                  onChange={(event) => {
                    setCode(event.target.value);
                    setError(null);
                  }}
                  spellCheck={false}
                  value={code}
                />
              </div>
              <div className="form__field">
                <label className="form__label" htmlFor="owner-next">
                  New password
                </label>
                <input
                  autoComplete="new-password"
                  className="form__input"
                  id="owner-next"
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setError(null);
                  }}
                  type="password"
                  value={password}
                />
                <p className="form__hint">At least 12 characters.</p>
              </div>
            </>
          ) : (
            <div className="form__field">
              <label className="form__label" htmlFor="owner-password">
                Password
              </label>
              <input
                autoComplete="current-password"
                className="form__input"
                id="owner-password"
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
                type="password"
                value={password}
              />
            </div>
          )}

          {error ? (
            <p className="form__error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="form__actions">
            <button className="form__submit" disabled={busy} type="submit">
              {phase === 'login' ? 'Sign in' : 'Set new password'}
            </button>
            <button
              className="form__link"
              disabled={busy}
              onClick={() => {
                setPhase(phase === 'login' ? 'recover' : 'login');
                setError(null);
                setNotice(null);
              }}
              type="button"
            >
              {phase === 'login' ? 'Forgot the password?' : 'Back to sign-in'}
            </button>
          </div>
        </form>
      ) : null}

      {phase === 'in' ? (
        <div className="form owner-door__panel">
          <p className="form__target">Signed in</p>
          <p className="room__lede">
            {serverOwnerEmail()} — the Reader's View / Author's View switch is
            in the header on every page of the archive.
          </p>
          {notice ? (
            <p className="form__hint" role="status">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p className="form__error" role="alert">
              {error}
            </p>
          ) : null}

          <form className="owner-door__change" onSubmit={handleChange}>
            <div className="form__row">
              <div className="form__field">
                <label className="form__label" htmlFor="owner-current">
                  Current password
                </label>
                <input
                  autoComplete="current-password"
                  className="form__input"
                  id="owner-current"
                  onChange={(event) => setCurrent(event.target.value)}
                  type="password"
                  value={current}
                />
              </div>
              <div className="form__field">
                <label className="form__label" htmlFor="owner-new">
                  New password
                </label>
                <input
                  autoComplete="new-password"
                  className="form__input"
                  id="owner-new"
                  onChange={(event) => setNext(event.target.value)}
                  type="password"
                  value={next}
                />
              </div>
            </div>
            <div className="form__actions">
              <button className="form__submit" disabled={busy} type="submit">
                Change password
              </button>
            </div>
          </form>

          <div className="form__actions">
            <Link className="form__submit" to="/">
              Open the archive
            </Link>
            <button className="form__link" disabled={busy} onClick={handleSignOut} type="button">
              Sign out
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
