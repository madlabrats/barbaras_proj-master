import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useReducedMotionPref } from '../../lib/prefs';
import { site } from '../../content/site';
import type { CurlSession } from '../pageturn/curl';

type CurlModule = typeof import('../pageturn/curl');

type Stage = 'idle' | 'opening' | 'curling' | 'done';

const OPEN_MS = 1100;
const FAST_OPEN_MS = 520;
const REDUCED_OPEN_MS = 280;

/**
 * The clone is a brand-new node, so entrance CSS animations would replay
 * mid-rasterise. Restyle it as a reduced-motion cover: still, fully painted.
 */
function freezeCoverClone(clone: HTMLElement) {
  clone.setAttribute('data-motion', 'reduced');
}

/**
 * One ornate corner scroll — double outer rule curling into spirals, a
 * gilded leaf sweeping the diagonal, an inner hairline, and a small
 * celestial star at the elbow. Drawn once and mirrored into all four
 * corners of the frame by CSS.
 */
function CornerFlourish({ position }: { position: 'tl' | 'tr' | 'bl' | 'br' }) {
  return (
    <span aria-hidden="true" className={`entrance__flourish entrance__flourish--${position}`}>
      <svg className="entrance__flourish-svg" fill="none" viewBox="0 0 160 160">
        <g
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {/* outer arms, each ending in a spiral */}
          <path d="M4 4 H92 C112 4 124 14 124 30 C124 43 114 52 103 50 C94 48.4 89 39 95 32" strokeWidth="2" />
          <path d="M4 4 V92 C4 112 14 124 30 124 C43 124 52 114 50 103 C48.4 94 39 89 32 95" strokeWidth="2" />
          {/* inner hairline */}
          <path d="M13 13 H70" opacity="0.65" strokeWidth="1" />
          <path d="M13 13 V70" opacity="0.65" strokeWidth="1" />
          {/* the leaf sweeping the diagonal */}
          <path
            d="M15 15 C45 23 67 45 75 75 C45 67 23 45 15 15 Z"
            fill="currentColor"
            fillOpacity="0.14"
            strokeWidth="1.4"
          />
          <path d="M23 23 C43 31 57 45 65 65" opacity="0.6" strokeWidth="0.9" />
          {/* inner scroll curls */}
          <path d="M70 13 C90 13 102 21 102 33 C102 43 94 49 86 46 C80 43.8 78 37 82 33.5" strokeWidth="1.3" />
          <path d="M13 70 C13 90 21 102 33 102 C43 102 49 94 46 86 C43.8 80 37 78 33.5 82" strokeWidth="1.3" />
          {/* a small celestial star at the elbow */}
          <path
            d="M38 27 L40.6 35.4 L49 38 L40.6 40.6 L38 49 L35.4 40.6 L27 38 L35.4 35.4 Z"
            fill="currentColor"
            stroke="none"
          />
          {/* accent beads */}
          <circle cx="134" cy="9" fill="currentColor" r="2.2" stroke="none" />
          <circle cx="9" cy="134" fill="currentColor" r="2.2" stroke="none" />
          <circle cx="76" cy="76" fill="currentColor" r="1.7" stroke="none" />
          <circle cx="112" cy="60" fill="currentColor" r="1.5" stroke="none" />
          <circle cx="60" cy="112" fill="currentColor" r="1.5" stroke="none" />
        </g>
      </svg>
    </span>
  );
}

/**
 * The entrance: a full-screen luxury fur cover carrying the pink BARBIE
 * wordmark (perfectly still), the subtitle beneath it, ornate gold borders
 * around the edges, irregular leopard-print corner decorations, and one
 * Enter control — the only invitation.
 *
 * The fur is deep burgundy-wine in dark mode and blush-pink in light mode,
 * generated from layered CSS strand patterns so it stays photographic,
 * tactile and crisp at every size.
 *
 * Tapping Enter lifts the cover with the archive's own page-curl. Escape
 * enters immediately. Reduced motion, or a browser without WebGL, falls
 * back to the book board swinging open.
 */
export function EntranceCover({ onEnter }: { onEnter: () => void }) {
  const reduced = useReducedMotionPref();
  const [stage, setStage] = useState<Stage>('idle');
  const [fast, setFast] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const curlCornerRef = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(false);
  const sessionRef = useRef<CurlSession | null>(null);
  const curlRef = useRef<Promise<CurlModule> | null>(null);

  /* Pull the curl engine in while the reader looks at the cover. */
  useEffect(() => {
    if (reduced) return;
    curlRef.current = import('../pageturn/curl');
    void curlRef.current.then((curl) => curl.warmCaptureFonts());
  }, [reduced]);

  /* --- the book-board fallback -------------------------------------------- */

  useEffect(() => {
    if (stage !== 'opening') return undefined;

    const openMs = reduced ? REDUCED_OPEN_MS : fast ? FAST_OPEN_MS : OPEN_MS;
    const timer = window.setTimeout(() => setStage('done'), openMs);
    return () => window.clearTimeout(timer);
  }, [stage, reduced, fast]);

  useEffect(() => {
    if (stage !== 'done') return undefined;
    const timer = window.setTimeout(onEnter, 40);
    return () => window.clearTimeout(timer);
  }, [stage, onEnter]);

  useEffect(
    () => () => {
      sessionRef.current?.destroy();
      sessionRef.current = null;
    },
    [],
  );

  const openBoard = useCallback((isFast: boolean) => {
    setFast(isFast);
    setStage('opening');
  }, []);

  const openSheet = useCallback(
    async (isFast: boolean): Promise<boolean> => {
      const cover = rootRef.current;
      const shell = document.querySelector<HTMLElement>('.shell');
      if (!cover || !shell) return false;

      let curl: CurlModule;
      try {
        curl = await (curlRef.current ?? import('../pageturn/curl'));
      } catch {
        return false;
      }

      const session = await curl.prepareCurl(1, {
        outgoing: { root: cover, prepareClone: freezeCoverClone },
        incoming: { root: shell },
      });
      if (!session) return false;

      sessionRef.current = session;
      setStage('curling');
      session.mount();
      cover.style.visibility = 'hidden';

      const floored = await session.captureIncoming();
      if (!floored) {
        session.destroy();
        sessionRef.current = null;
        cover.style.visibility = '';
        return false;
      }

      await session.animate(isFast ? FAST_OPEN_MS : OPEN_MS);
      session.destroy();
      sessionRef.current = null;
      onEnter();
      return true;
    },
    [onEnter],
  );

  const begin = useCallback(
    (isFast: boolean) => {
      if (busyRef.current) return;
      busyRef.current = true;

      if (reduced) {
        openBoard(isFast);
        return;
      }

      void openSheet(isFast).then((usedSheet) => {
        if (!usedSheet) openBoard(isFast);
      });
    },
    [reduced, openBoard, openSheet],
  );

  const enter = useCallback(() => begin(false), [begin]);
  const enterFast = useCallback(() => begin(true), [begin]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        enterFast();
        return;
      }
      /* The cover holds one control: keep focus on the page-curl corner while open. */
      if (event.key === 'Tab' && stage === 'idle') {
        event.preventDefault();
        curlCornerRef.current?.focus();
      }
    },
    [enterFast, stage],
  );

  return (
    <div
      aria-label={site.masthead}
      aria-modal="true"
      className="entrance"
      data-fast={fast ? '1' : undefined}
      data-motion={reduced ? 'reduced' : 'full'}
      data-stage={stage}
      inert={stage === 'idle' ? undefined : true}
      onKeyDown={handleKeyDown}
      ref={rootRef}
      role="dialog"
    >
      <div className="entrance__leaf">
        <span aria-hidden="true" className="entrance__frame" />
        <span aria-hidden="true" className="entrance__frame entrance__frame--inner" />

        {/* Fantasy gold borders: a tiled filigree rail along each edge, with
            an acanthus scroll at every corner. Edges only — the centre stays
            uncluttered for the wordmark and Enter. */}
        <span aria-hidden="true" className="entrance__rail entrance__rail--top" />
        <span aria-hidden="true" className="entrance__rail entrance__rail--bottom" />
        <span aria-hidden="true" className="entrance__rail entrance__rail--left" />
        <span aria-hidden="true" className="entrance__rail entrance__rail--right" />
        <CornerFlourish position="tl" />
        <CornerFlourish position="tr" />
        <CornerFlourish position="bl" />
        <CornerFlourish position="br" />

        {/* Leopard-print corner decorations: irregular organic shapes in
            glittering antique gold with black rosettes, concentrated at the
            corners so the centre stays clear. */}
        <span aria-hidden="true" className="entrance__leopard entrance__leopard--tl" />
        <span aria-hidden="true" className="entrance__leopard entrance__leopard--tr" />
        <span aria-hidden="true" className="entrance__leopard entrance__leopard--bl" />
        <span aria-hidden="true" className="entrance__leopard entrance__leopard--br" />

        <span aria-hidden="true" className="entrance__spine" />

        <div className="entrance__card">
          <span aria-hidden="true" className="entrance__rule entrance__rule--top" />
          {/* BARBIE never moves: no per-letter animation, no unfolding. */}
          <p aria-hidden="true" className="entrance__wordmark">
            {site.masthead}
          </p>
          <p aria-hidden="true" className="entrance__subtitle">
            {site.subtitle}
          </p>
          <span aria-hidden="true" className="entrance__rule" />
        </div>

        {/* The single invitation: a small page-curl at the bottom-right
            corner, the quiet sign that this page can be turned. Tap → page
            curl. autoFocus puts focus here the moment the dialog opens, so
            Escape works before the first Tab. */}
        <button
          aria-label="Turn the page and enter the archive"
          autoFocus
          className="entrance__curl entrance__curl--br"
          disabled={stage !== 'idle'}
          onClick={enter}
          ref={curlCornerRef}
          type="button"
        >
          <span aria-hidden="true" className="entrance__curl-fold" />
          <span className="sr-only">Turn the page</span>
        </button>
      </div>
    </div>
  );
}
