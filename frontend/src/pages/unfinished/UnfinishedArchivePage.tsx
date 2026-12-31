import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Link, Outlet } from 'react-router-dom';
import { EmptyState } from '../../components/editorial/EmptyState';
import { getRoom, pathForSlug } from '../../content/rooms';
import { getUnfinishedItems } from '../../content';
import { formatDate } from '../../lib/format';
import {
  isOwnerCredentialConfigured,
  isOwnerUnlocked,
  lockOwner,
  setServerOwnerSession,
  unlockOwner,
} from '../../lib/owner';
import {
  OwnerApiError,
  OwnerUnavailableError,
  checkOwnerApi,
  fetchOwnerSession,
  loginOwner,
} from '../../lib/ownerApi';
import { RoomScaffold } from '../room/RoomScaffold';

const room = getRoom('unfinished');

/**
 * The door to the drafts. The archive itself ships in the bundle, so this
 * gate decides what ordinary navigation and casual deep links can see — and
 * it asks the server, not itself.
 *
 * With the owner API running, the session cookie is the answer: a live one
 * opens the gate on arrival, an email + password gets one, and both come
 * from `/api/owner/*`. With no API (a purely static build) it falls back to
 * the build-time passphrase exactly as before. With neither, it fails closed.
 */
function OwnerGate({ onUnlock }: { onUnlock: () => void }) {
  const [api, setApi] = useState<'checking' | 'up' | 'down'>('checking');
  const [configured, setConfigured] = useState(false);
  const [email, setEmail] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [password, setPassword] = useState('');
  const [wrong, setWrong] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* Is the endpoint there, does it have an owner, and is this browser
     already signed in? The gate never guesses: each answer is the server's. */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const health = await checkOwnerApi();
        if (cancelled) return;
        setConfigured(health.configured);
        setApi('up');
        if (!health.configured) return;
        const session = await fetchOwnerSession();
        if (cancelled) return;
        if (session.authenticated) {
          setServerOwnerSession(true, session.email);
          onUnlock();
        }
      } catch {
        if (!cancelled) setApi('down');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [onUnlock]);

  const serverLogin = api === 'up' && configured;
  const passphraseLogin = (api === 'down' || api === 'checking') && isOwnerCredentialConfigured();
  const canSubmit = serverLogin || passphraseLogin;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (serverLogin) {
      void (async () => {
        try {
          const who = await loginOwner(email, password);
          setServerOwnerSession(true, who);
          setWrong(false);
          onUnlock();
        } catch (err) {
          if (err instanceof OwnerUnavailableError) {
            setApi('down');
            return;
          }
          setWrong(true);
          setError(err instanceof OwnerApiError ? err.message : null);
        }
      })();
      return;
    }
    if (unlockOwner(passphrase)) {
      setWrong(false);
      onUnlock();
      return;
    }
    setWrong(true);
  };

  return (
    <form className="form" onSubmit={submit}>
      <p className="form__target">Owner only · private login</p>
      <p className="room__lede">
        This room holds the drafts and unfinished work. It stays out of the
        book's navigation until the owner signs in.
      </p>
      {api === 'checking' ? <p className="form__hint">Checking the door…</p> : null}
      {serverLogin ? (
        <>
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
                setWrong(false);
              }}
              type="email"
              value={email}
            />
          </div>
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
                setWrong(false);
              }}
              type="password"
              value={password}
            />
          </div>
          <p className="form__hint">
            <Link to="/owner/login">Forgot the password or need the recovery code?</Link>
          </p>
        </>
      ) : null}
      {passphraseLogin ? (
        <div className="form__field">
          <label className="form__label" htmlFor="owner-passphrase">
            Passphrase
          </label>
          <input
            autoComplete="current-password"
            className="form__input"
            id="owner-passphrase"
            onChange={(event) => {
              setPassphrase(event.target.value);
              setWrong(false);
            }}
            type="password"
            value={passphrase}
          />
        </div>
      ) : null}
      {!canSubmit && api !== 'checking' ? (
        <p className="form__error" role="status">
          {api === 'up'
            ? 'This server has no owner configured. Create the one account with `npm run owner -- setup`.'
            : 'This build has no owner credentials configured. Set VITE_OWNER_PASSPHRASE, or run the owner API, before building.'}
        </p>
      ) : null}
      {wrong ? (
        <p className="form__error" role="alert">
          {error ?? 'Those details do not open the archive.'}
        </p>
      ) : null}
      <div className="form__actions">
        <button className="form__submit" disabled={!canSubmit || api === 'checking'} type="submit">
          Open the archive
        </button>
      </div>
    </form>
  );
}

/**
 * The Unfinished Archive — drafts and works in progress, kept as they are.
 * Anything with `status: draft` appears here wherever else it is catalogued,
 * which is the one place a draft can be read, and only once the owner has
 * signed in during this tab.
 */
export function UnfinishedArchivePage() {
  const [unlocked, setUnlocked] = useState(() => isOwnerUnlocked());
  /* Stable identity: the gate's session probe runs once, on mount. */
  const unlock = useCallback(() => setUnlocked(true), []);

  if (!room) return null;

  const items = unlocked ? getUnfinishedItems() : [];

  const close = () => {
    lockOwner();
    setUnlocked(false);
  };

  return (
    <>
      <RoomScaffold
        count={unlocked ? items.length : undefined}
        room={room}
        wrap={false}
      >
        {!unlocked ? (
          <OwnerGate onUnlock={unlock} />
        ) : (
          <>
            <div className="form__actions mt-6">
              <button className="chunk-boundary__action" onClick={close} type="button">
                Close the archive
              </button>
            </div>
            {items.length === 0 ? (
              <EmptyState message={room.emptyMessage} title={room.emptyTitle} />
            ) : (
              <ul className="unfinished-grid">
                {items.map((item) => (
                  <li className="unfinished-card" key={item.id}>
                    <div className="unfinished-card__meta">
                      <span className="unfinished-card__status">
                        {item.status === 'draft' ? 'Draft' : 'In progress'}
                      </span>
                      <time dateTime={item.date}>{formatDate(item.date)}</time>
                    </div>
                    <h2 className="unfinished-card__title">
                      <Link data-entry-slug={item.slug} to={pathForSlug('unfinished', item.slug)}>
                        {item.title}
                      </Link>
                    </h2>
                    {item.summary ? (
                      <p className="unfinished-card__summary">{item.summary}</p>
                    ) : null}
                    <span aria-hidden="true" className="unfinished-card__mark">
                      <ArrowUpRight size={16} strokeWidth={1.4} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </RoomScaffold>
      {unlocked ? <Outlet /> : null}
    </>
  );
}
