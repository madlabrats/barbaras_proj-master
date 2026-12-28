import { Link, Outlet } from 'react-router-dom';
import { EmptyState } from '../../components/editorial/EmptyState';
import { ThreadOrnament } from '../../components/features/ThreadOrnament';
import { getItemsByRoom } from '../../content';
import { getRoom, pathForSlug } from '../../content/rooms';
import type { ArchiveItem, VisualMedia } from '../../content/types';
import { formatDate } from '../../lib/format';
import { RoomScaffold } from '../room/RoomScaffold';

const room = getRoom('visuals');

function previewFor(entry: ArchiveItem): VisualMedia | undefined {
  return entry.media?.find((item) => item.kind === 'image') ?? entry.media?.[0];
}

function countLabel(media: readonly VisualMedia[] | undefined): string {
  if (!media || media.length === 0) return '';
  const images = media.filter((item) => item.kind === 'image').length;
  const videos = media.filter((item) => item.kind === 'video').length;
  const parts: string[] = [];
  if (images > 0) parts.push(`${images} ${images === 1 ? 'image' : 'images'}`);
  if (videos > 0) parts.push(`${videos} ${videos === 1 ? 'video' : 'videos'}`);
  return parts.join(' · ');
}

/**
 * Visuals — images and video gathered in one room. Each card shows the first
 * image (or the video's poster) and opens the full work in the reading view,
 * where every image and video is rendered with its caption.
 */
export function VisualsPage() {
  if (!room) return null;

  const entries = getItemsByRoom(room.id);

  return (
    <>
      <RoomScaffold count={entries.length} room={room}>
        {entries.length > 0 ? (
          <div className="visual-grid">
            {entries.map((entry) => {
              const preview = previewFor(entry);
              const image = preview?.kind === 'image' ? preview : undefined;
              const poster = preview?.kind === 'video' ? preview.poster : undefined;
              const thumbSrc = image?.src ?? poster;
              const mediaLabel = countLabel(entry.media);

              return (
                <Link
                  className="visual-card"
                  data-entry-slug={entry.slug}
                  key={entry.id}
                  to={pathForSlug(entry.room, entry.slug)}
                >
                  <div className="visual-card__media">
                    {thumbSrc ? (
                      <img
                        alt={image?.alt ?? ''}
                        loading="lazy"
                        src={thumbSrc}
                      />
                    ) : (
                      <span aria-hidden="true" className="visual-card__placeholder">
                        {preview?.kind === 'video' ? 'Video' : 'Visual'}
                      </span>
                    )}
                  </div>
                  <div className="visual-card__body">
                    <p className="visual-card__meta">
                      <time dateTime={entry.date}>{formatDate(entry.date)}</time>
                      {mediaLabel ? <span>{mediaLabel}</span> : null}
                    </p>
                    <h2 className="visual-card__title">{entry.title}</h2>
                    {entry.summary ? (
                      <p className="visual-card__summary">{entry.summary}</p>
                    ) : null}
                  </div>
                </Link>
              );
            })}
          </div>
        ) : (
          <div className="feature">
            <EmptyState message={room.emptyMessage} title={room.emptyTitle} />
            <ThreadOrnament />
          </div>
        )}
      </RoomScaffold>
      <Outlet />
    </>
  );
}

export default function VisualsRoute() {
  return <VisualsPage />;
}
