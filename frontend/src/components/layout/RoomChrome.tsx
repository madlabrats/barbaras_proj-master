import { useCallback, useState } from 'react';
import { List, Moon, Sun, Waves } from 'lucide-react';
import { Link } from 'react-router-dom';
import { site } from '../../content/site';
import { lockOwner, setServerOwnerSession } from '../../lib/owner';
import { useOwnerSession } from '../../lib/ownerSession';
import { logoutOwner } from '../../lib/ownerApi';
import {
  toggleReducedMotion,
  toggleTheme,
  useReducedMotionPref,
  useThemePref,
} from '../../lib/prefs';

/**
 * Room chrome: the BARBIE identity on the left with the book's subtitle
 * beside it, one navigation control, and the preferences — motion, then the
 * light/dark switch at the far right. Page titles live in the page beneath,
 * never repeated here.
 *
 * When the owner is signed in, a Reader/Author view switch appears in the
 * actions cluster — private to that session, invisible to public readers.
 * Both views keep the same design, rooms and navigation.
 */
export function RoomChrome({ onIndex }: { onIndex: () => void }) {
  const theme = useThemePref();
  const reduced = useReducedMotionPref();
  const owner = useOwnerSession();
  const [signedOut, setSignedOut] = useState(false);

  /* Leaving the archive closes the tab's latch and clears the cookie, so the
     Reader/Author switch disappears with it. */
  const signOut = useCallback(async () => {
    setSignedOut(true);
    try {
      await logoutOwner();
    } catch {
      /* no endpoint here — closing the latch is still the right answer */
    }
    lockOwner();
    setServerOwnerSession(false);
    setSignedOut(false);
  }, []);

  return (
    <header className="chrome">
      <div className="chrome__identity">
        <Link aria-label="BARBIE, go to the Foyer" className="chrome__brand" to="/">
          <span aria-hidden="true">BARBIE</span>
        </Link>
        {/* The persistent brand tab: "BARBIE — Mysteries of a Philosopher",
            on every page. It is chrome, never homepage content. */}
        <span className="chrome__subtitle" data-brand-tab="">
          — {site.subtitle}
        </span>
        {owner.unlocked && owner.view === 'author' ? (
          <span className="chrome__badge" data-author-badge="">
            Author
          </span>
        ) : null}
      </div>

      <nav aria-label="Rooms" className="chrome__nav">
        <button
          aria-label="Open the room index"
          className="chrome__btn"
          onClick={onIndex}
          type="button"
        >
          <List aria-hidden="true" size={14} strokeWidth={1.5} />
          <span className="chrome__btn-label">Index</span>
        </button>
      </nav>

      <div className="chrome__actions">
        {owner.unlocked ? (
          <button
            aria-label={
              owner.view === 'author'
                ? "Switch to Reader's View"
                : "Switch to Author's View"
            }
            className="chrome__btn"
            data-state={owner.view === 'author' ? 'on' : undefined}
            onClick={() => owner.setView(owner.view === 'author' ? 'reader' : 'author')}
            title={
              owner.view === 'author' ? "Reader's View" : "Author's View"
            }
            type="button"
          >
            <span aria-hidden="true" className="chrome__btn-glyph">
              {owner.view === 'author' ? '✎' : '◉'}
            </span>
            <span className="chrome__btn-label">
              {owner.view === 'author' ? 'Author' : 'Reader'}
            </span>
          </button>
        ) : null}

        {owner.unlocked ? (
          <button
            aria-label="Sign out"
            className="chrome__btn"
            disabled={signedOut}
            onClick={() => void signOut()}
            title="Sign out"
            type="button"
          >
            <span aria-hidden="true" className="chrome__btn-glyph">
              ↩
            </span>
            <span className="chrome__btn-label">Sign out</span>
          </button>
        ) : null}

        <button
          aria-label="Reduce motion"
          aria-pressed={reduced}
          className="chrome__btn"
          onClick={() => toggleReducedMotion(reduced)}
          type="button"
          title={reduced ? 'Motion is reduced' : 'Motion is full'}
        >
          <Waves aria-hidden="true" size={14} strokeWidth={1.5} />
          <span className="chrome__btn-label">Motion</span>
        </button>

        <button
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="chrome__btn"
          onClick={toggleTheme}
          type="button"
          title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
        >
          {theme === 'dark' ? (
            <Sun aria-hidden="true" size={14} strokeWidth={1.5} />
          ) : (
            <Moon aria-hidden="true" size={14} strokeWidth={1.5} />
          )}
          <span className="chrome__btn-label">{theme === 'dark' ? 'Light' : 'Dark'}</span>
        </button>
      </div>
    </header>
  );
}
