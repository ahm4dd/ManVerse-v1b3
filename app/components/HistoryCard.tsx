import React from 'react';
import { ChevronRight, XIcon } from './Icons';
import { isProviderSource, providerShortLabel, type Source } from '../lib/providers';
import { rememberCover } from '../lib/cover-travel';
import { useMediaQuery } from '../lib/useMediaQuery';

interface HistoryItem {
  id: string;
  title: string;
  image: string;
  chapterNumber: string | number;
  chapterId?: string;
  timestamp: number;
  source: Source;
  progressSource: 'AniList' | 'Local';
}

interface HistoryCardProps<T extends HistoryItem = HistoryItem> {
  item?: T;
  onClick?: (item?: T) => void;
  onResume?: (item?: T) => void;
  onInfo?: (item?: T) => void;
  onRemove?: (id: string) => void;
  isViewMore?: boolean;
  viewLabel?: string;
  disableClick?: boolean;
}

function HistoryCard<T extends HistoryItem = HistoryItem>({
  item,
  onClick,
  onResume,
  onInfo,
  onRemove,
  isViewMore = false,
  viewLabel,
  disableClick = false,
}: HistoryCardProps<T>) {
  const isPhoneLayout = useMediaQuery('(max-width: 767px)');

  if (isViewMore) {
    return (
      <button
        type="button"
        className="flex h-36 w-28 flex-col items-center justify-center gap-2 rounded-md text-sm font-semibold text-gray-400 hover:bg-white/10 hover:text-white"
        onClick={() => {
          if (!disableClick) onClick?.(item);
        }}
      >
        <ChevronRight className="h-5 w-5" />
        {viewLabel || 'View Library'}
      </button>
    );
  }

  if (!item) return null;

  const open = () => {
    if (disableClick) return;
    if (isPhoneLayout && onResume) {
      onResume(item);
      return;
    }
    rememberCover(item.id, item);
    (onInfo || onClick)?.(item);
  };

  const unread = Number(item.chapterNumber) === 0 && !item.chapterId;
  const chapter = unread
    ? 'Not started'
    : String(item.chapterNumber).toLowerCase().includes('chapter')
    ? String(item.chapterNumber)
    : `Chapter ${item.chapterNumber}`;
  const source = isProviderSource(item.source) ? providerShortLabel(item.source) : '';

  return (
    <div className="group relative flex h-36 w-[296px] gap-4">
      <button type="button" onClick={open} aria-label={`Open ${item.title}`} className="volume-link h-full flex-none">
        <span className="volume h-full">
          <img src={item.image} alt="" loading="lazy" decoding="async" draggable={false} data-cover={item.id} className="book" />
        </span>
      </button>

      <div className="flex min-w-0 flex-1 flex-col items-start">
        <h3 className="line-clamp-2 pr-6 text-[0.9375rem] font-semibold leading-snug text-white">{item.title}</h3>
        <p className="mt-1 text-sm text-gray-300">{chapter}</p>
        <p className="truncate text-[0.8125rem] text-gray-500">
          {!isProviderSource(item.source)
            ? item.progressSource === 'Local' ? 'In your library' : 'On AniList'
            : item.progressSource === 'Local' ? `${source}, only here` : `${source}, tracked`}
        </p>
        {(onResume || onClick) && (
          <button
            type="button"
            onClick={() => {
              if (!disableClick) (onResume || onClick)?.(item);
            }}
            className="btn btn-quiet mt-auto h-9 min-h-0 px-4"
          >
            {unread ? 'Open' : 'Continue'}
          </button>
        )}
      </div>

      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${item.title}`}
          className="absolute right-0 top-0 rounded-md p-1.5 text-gray-500 opacity-0 hover:bg-white/10 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
          onClick={() => onRemove(item.id)}
        >
          <XIcon className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export default React.memo(HistoryCard) as typeof HistoryCard;
