import { titleIndex } from './titles';

export type TitleLookupRecord = {
  room: string;
  slug: string;
  title: string;
  status: 'draft' | 'published';
  summary?: string;
};

/**
 * The title record a reader may actually reach at a room URL.
 *
 * Ordinary rooms only serve published pieces, so a draft filed there must not
 * leak its title into the document title or the live-region announcement. The
 * Unfinished Archive is the one place any unfinished piece (draft or filed
 * there directly) can be read, matched by slug.
 */
export function readableTitleRecord(
  roomId: string,
  slug: string,
  records: readonly TitleLookupRecord[] = titleIndex,
): TitleLookupRecord | undefined {
  if (roomId === 'unfinished') {
    return records.find(
      (record) =>
        record.slug === slug &&
        (record.status === 'draft' || record.room === 'unfinished'),
    );
  }
  return records.find(
    (record) =>
      record.room === roomId && record.slug === slug && record.status === 'published',
  );
}
