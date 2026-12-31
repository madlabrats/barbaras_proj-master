import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useReducedMotionPref } from '../../lib/prefs';
import { site } from '../../content/site';
import type { CurlSession } from '../pageturn/curl';

type CurlModule = typeof import('../pageturn/curl');

type Stage = 'idle' | 'opening' | 'curling' | 'done';
/**
 * Life of the golden star: it appears beside the subtitle, introduces it,
 * dims away, then returns brighter — blinking and bouncing — before drifting
 * to the page-flip corner, where it keeps bouncing and blinking.
 */
type StarPhase =
  | 'hidden'
  | 'intro'
  | 'dim'
  | 'gone'
  | 'bright'
  | 'travel'
  | 'rest';

const OPEN_MS = 1100;
const FAST_OPEN_MS = 520;
const REDUCED_OPEN_MS = 280;

const INTRO_DELAY_MS = 520;
const SUBTITLE_HOLD_MS = 720;
const HOLD_MS = 860;
const DIM_MS = 460;
const GONE_MS = 240;
const POP_MS = 540;
const TRAVEL_MS = 900;

/**
 * The clone is a brand-new node, so entrance CSS animations would replay
 * mid-rasterise. Restyle it as a reduced-motion cover: still, fully painted.
 */
function freezeCoverClone(clone: HTMLElement) {
  clone.setAttribute('data-motion', 'reduced');
}

function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}

function animateValue(
  from: number,
  to: number,
  durationMs: number,
  ease: (t: number) => number,
  apply: (value: number) => void,
): Promise<void> {
  return new Promise((resolve) => {
    const start = performance.now();
    const tick = (now: number) => {
      const t = durationMs <= 0 ? 1 : Math.min(1, (now - start) / durationMs);
      apply(from + (to - from) * ease(t));
      if (t < 1) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

type StarPoint = { x: number; y: number };

type Journey = {
  /** Where the star appears — clear of the wordmark and the subtitle. */
  intro: StarPoint;
  /** Quadratic control point: keeps the whole path clear of the text. */
  control: StarPoint;
  /** The page-flip corner, where the star rests. */
  rest: StarPoint;
};

/**
 * The star never crosses the lettering: it starts beside (or beneath) the
 * subtitle and the path only ever moves away from the text — down the right
 * side, or right along the clear band under the subtitle.
 */
function measureJourney(root: HTMLElement, subtitle: HTMLElement): Journey {
  const r = root.getBoundingClientRect();
  const s = subtitle.getBoundingClientRect();
  const inset = Math.max(36, Math.min(r.width, r.height) * 0.055);
  /* The star's box, mirrored from `.entrance__star` in entrance.css. */
  const size = 44;
  /* Far enough in that the star sits inside the double gold rail, never
     straddling it. */
  const gap = Math.max(40, Math.round(inset * 0.6));
  const rest = { x: r.width - size - gap, y: r.height - size - gap };

  /* Rest just above the bottom-right corner scroll rather than on it: the
     flourish carries its own small star at the elbow, and two stars side by
     side would read as a duplicate. */
  const flourish = root.querySelector<HTMLElement>('.entrance__flourish--br');
  if (flourish) {
    const f = flourish.getBoundingClientRect();
    const above = f.top - r.top - size - 14;
    const floor = s.bottom - r.top + 40; /* never up into the subtitle's band */
    if (above > floor) rest.y = above;
  }

  const sideX = s.right - r.left + 30;
  if (sideX + size + 12 < r.width && s.height > 0) {
    /* Beside the subtitle: x never enters its span, y only descends. */
    const intro = { x: sideX, y: s.top - r.top + s.height / 2 };
    return { intro, control: { x: intro.x, y: rest.y }, rest };
  }
  /* Narrow cover: beneath the subtitle, in the clear band under the text. */
  const intro = { x: r.width / 2, y: s.bottom - r.top + 34 };
  return { intro, control: { x: rest.x, y: intro.y }, rest };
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
 * around the edges, irregular leopard-print corner decorations, and ONE
 * luminous golden star — the only invitation.
 *
 * The fur is deep burgundy-wine in dark mode and blush-pink in light mode,
 * generated from layered CSS strand patterns so it stays photographic,
 * tactile and crisp at every size.
 *
 * The star appears beside the subtitle and introduces it, dims away, then
 * returns brighter — blinking and bouncing — and drifts to the page-flip
 * corner, where it keeps gently bouncing and blinking. Tapping it lifts the
 * cover with the archive's own page-curl. Reduced motion, or a browser
 * without WebGL, falls back to the book board swinging open.
 */
export function EntranceCover({ onEnter }: { onEnter: () => void }) {
  const reduced = useReducedMotionPref();
  const [stage, setStage] = useState<Stage>('idle');
  const [fast, setFast] = useState(false);
  const [starPhase, setStarPhase] = useState<StarPhase>('hidden');
  const [subtitleShown, setSubtitleShown] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const starRef = useRef<HTMLButtonElement>(null);
  const subtitleRef = useRef<HTMLParagraphElement>(null);
  const busyRef = useRef(false);
  const sessionRef = useRef<CurlSession | null>(null);
  const curlRef = useRef<Promise<CurlModule> | null>(null);

  /* Pull the curl engine in while the reader looks at the cover. */
  useEffect(() => {
    if (reduced) return;
    curlRef.current = import('../pageturn/curl');
    void curlRef.current.then((curl) => curl.warmCaptureFonts());
  }, [reduced]);

  /* --- the star's life ----------------------------------------------------- */

  useEffect(() => {
    if (stage !== 'idle') return undefined;
    let cancelled = false;

    const place = (point: StarPoint) => {
      const star = starRef.current;
      if (!star) return;
      star.style.left = `${point.x}px`;
      star.style.top = `${point.y}px`;
    };

    const run = async () => {
      const root = rootRef.current;
      const subtitle = subtitleRef.current;
      if (!root || !subtitle || cancelled) return;

      const path = measureJourney(root, subtitle);

      if (reduced) {
        place(path.rest);
        if (!cancelled) {
          setSubtitleShown(true);
          setStarPhase('rest');
        }
        return;
      }

      /* The cover settles, then the star sets out beside the subtitle. */
      await wait(INTRO_DELAY_MS);
      if (cancelled) {
        return;
      }

      place(path.intro);
      setStarPhase('intro');

      /* The star introduces the subtitle… */
      await wait(SUBTITLE_HOLD_MS);
      if (cancelled) {
        return;
      }
      setSubtitleShown(true);

      /* …holds while it is read, then dims and disappears… */
      await wait(HOLD_MS);
      if (cancelled) {
        return;
      }
      setStarPhase('dim');
      await wait(DIM_MS);
      if (cancelled) {
        return;
      }
      setStarPhase('gone');
      await wait(GONE_MS);
      if (cancelled) {
        return;
      }

      /* …and returns brighter, blinking and bouncing… */
      setStarPhase('bright');
      await wait(POP_MS);
      if (cancelled) {
        return;
      }

      /* …then drifts along a clear path down to the page-flip corner. */
      setStarPhase('travel');
      const { intro, control, rest } = path;
      await animateValue(0, 1, TRAVEL_MS, easeInOut, (t) => {
        const star = starRef.current;
        if (!star) return;
        const u = 1 - t;
        star.style.left = `${u * u * intro.x + 2 * u * t * control.x + t * t * rest.x}px`;
        star.style.top = `${u * u * intro.y + 2 * u * t * control.y + t * t * rest.y}px`;
      });
      if (cancelled) {
        return;
      }

      place(path.rest);
      setStarPhase('rest');
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [stage, reduced]);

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
      /* Whatever beat the star is on, the cover is captured with its
         subtitle in place — the sheet must never peel away half-written. */
      setSubtitleShown(true);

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
      /* The cover holds one control: keep focus on the star while open. */
      if (event.key === 'Tab' && stage === 'idle') {
        event.preventDefault();
        starRef.current?.focus();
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
      data-star-phase={starPhase}
      data-subtitle={subtitleShown ? 'shown' : undefined}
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
            uncluttered for the wordmark and the star. */}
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
          <p aria-hidden="true" className="entrance__subtitle" ref={subtitleRef}>
            {site.subtitle}
          </p>
          <span aria-hidden="true" className="entrance__rule" />
        </div>

        {/* The single invitation: one luminous star that introduces the
            subtitle, dims away, returns brighter — blinking and bouncing —
            and rests at the page-flip corner doing the same. Tap → page curl.
            autoFocus puts focus here the moment the dialog opens, so Escape
            works before the first Tab (the keydown handler lives on the
            cover, not the document). */}
        <button
          aria-label="Enter the archive"
          autoFocus
          className="entrance__star"
          data-phase={starPhase}
          disabled={stage !== 'idle'}
          onClick={enter}
          ref={starRef}
          type="button"
        >
          <svg aria-hidden="true" className="entrance__star-glyph" viewBox="0 0 24 24">
            <path
              d="M12 0.8 Q13.1 10.9 23.2 12 Q13.1 13.1 12 23.2 Q10.9 13.1 0.8 12 Q10.9 10.9 12 0.8 Z"
              fill="currentColor"
            />
          </svg>
        </button>
      </div>
    </div>
  );
}
