import { describe, expect, it } from 'vitest';
import { readableTitleRecord } from './titleLookup';

const records = [
  { room: 'podcast', slug: 'live', title: 'Live Episode', status: 'published' as const },
  { room: 'podcast', slug: 'draft', title: 'Draft Episode', status: 'draft' as const },
  { room: 'essays', slug: 'filed-away', title: 'Filed Away', status: 'draft' as const },
  {
    room: 'unfinished',
    slug: 'direct-draft',
    title: 'Direct Draft',
    status: 'published' as const,
  },
];

describe('readableTitleRecord', () => {
  it('resolves a published piece in its own room', () => {
    expect(readableTitleRecord('podcast', 'live', records)?.title).toBe('Live Episode');
  });

  it('does not leak a draft title at its ordinary room URL', () => {
    expect(readableTitleRecord('podcast', 'draft', records)).toBeUndefined();
    expect(readableTitleRecord('essays', 'filed-away', records)).toBeUndefined();
  });

  it('resolves any unfinished piece through the Unfinished Archive', () => {
    expect(readableTitleRecord('unfinished', 'draft', records)?.title).toBe(
      'Draft Episode',
    );
    expect(readableTitleRecord('unfinished', 'filed-away', records)?.title).toBe(
      'Filed Away',
    );
    expect(readableTitleRecord('unfinished', 'direct-draft', records)?.title).toBe(
      'Direct Draft',
    );
  });

  it('returns undefined for a path with nothing behind it', () => {
    expect(readableTitleRecord('visuals', 'nope', records)).toBeUndefined();
  });
});
