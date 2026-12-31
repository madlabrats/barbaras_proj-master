import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EntranceCover } from './EntranceCover';
import { setMotionPref } from '../../lib/prefs';

/* React 19 requires this flag before `act` is used outside its own harness. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* ---------------------------------------------------------------------------
   The cover holds exactly one control — the page-curl corner. It must take
   focus the moment the dialog opens (so Escape works before the first Tab)
   and both Escape and a tap must start the page-flip, in reduced motion
   without touching WebGL.
   --------------------------------------------------------------------------- */

let container: HTMLDivElement;
let root: Root | null = null;

function renderCover(onEnter: () => void): HTMLButtonElement {
  act(() => {
    root = createRoot(container);
    root.render(createElement(EntranceCover, { onEnter }));
  });
  const curl = container.querySelector<HTMLButtonElement>('button[aria-label="Turn the page and enter the archive"]');
  if (!curl) throw new Error('page-curl corner not rendered');
  return curl;
}

function pressKey(target: Element, key: string): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  /* Reduced motion: opening uses the board path, so no rAF loop and no
     WebGL import are involved. */
  setMotionPref('off');
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
  setMotionPref('system');
});

describe('EntranceCover', () => {
  it('renders the page-curl corner as the only control — no star', () => {
    renderCover(() => {});
    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(container.textContent).not.toMatch(/\bEnter\b/i);
    expect(container.textContent).not.toMatch(/\bstar\b/i);
  });

  it('takes focus on open so Escape works before any keystroke', () => {
    const curl = renderCover(() => {});
    expect(document.activeElement).toBe(curl);
  });

  it('opens the book on Escape', () => {
    const onEnter = vi.fn();
    const curl = renderCover(onEnter);
    pressKey(curl, 'Escape');
    const cover = container.querySelector<HTMLElement>('.entrance');
    expect(cover?.getAttribute('data-stage')).toBe('opening');
  });

  it('opens the book when the page-curl corner is tapped', () => {
    const onEnter = vi.fn();
    const curl = renderCover(onEnter);
    act(() => {
      curl.click();
    });
    const cover = container.querySelector<HTMLElement>('.entrance');
    expect(cover?.getAttribute('data-stage')).toBe('opening');
  });

  it('has no star-phase attribute in reduced motion', () => {
    renderCover(() => {});
    const cover = container.querySelector<HTMLElement>('.entrance');
    expect(cover?.getAttribute('data-star-phase')).toBeNull();
    expect(cover?.getAttribute('data-motion')).toBe('reduced');
  });
});
