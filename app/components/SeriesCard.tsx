import React from 'react';
import { Series } from '../types';
import { StarIcon } from './Icons';
import { rememberCover } from '../lib/cover-travel';
import { Providers, isProviderSource, providerShortLabel } from '../lib/providers';

interface SeriesCardProps {
  series: Series;
  onClick: (series: Series) => void;
}

const statusLabel = (status: string) => {
  const name = status.toUpperCase();
  // Most series are still running, so only the exceptions are worth a word.
  if (name === 'RELEASING' || name === 'ONGOING' || name === 'UNKNOWN') return null;
  if (name === 'NOT_YET_RELEASED') return 'Upcoming';
  return name.charAt(0) + name.slice(1).toLowerCase();
};

const SeriesCard: React.FC<SeriesCardProps> = ({ series, onClick }) => {
  const source = series.source;
  const provider = isProviderSource(source)
    ? `${providerShortLabel(source)}${source === Providers.AsuraScans ? ' (trusted)' : ''}`
    : null;
  const date =
    series.updatedAt && provider
      ? new Date(series.updatedAt * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
      : null;
  // AniList's "updated" is when its database entry last changed, not a chapter release,
  // so its cards say what the series is instead.
  const about = provider ? series.latestChapter : series.genres?.slice(0, 2).join(', ');
  const status = series.status ? statusLabel(series.status) : null;

  return (
    <button
      type="button"
      className="volume-link flex w-full min-w-0 flex-col gap-3 text-left"
      onClick={() => {
        rememberCover(series.id, series);
        onClick(series);
      }}
    >
      <span className="volume w-full">
        <img src={series.image} alt="" className="book" data-cover={series.id} loading="lazy" decoding="async" draggable={false} />
      </span>

      <span className="block min-w-0">
        <span className="line-clamp-2 text-[0.9375rem] font-semibold leading-snug text-white">{series.title}</span>
        <span className="mt-1 flex items-center gap-1.5 text-[0.8125rem] text-gray-400">
          {series.rating && series.rating !== 'N/A' && (
            <span className="flex flex-none items-center gap-1 text-gray-300">
              <StarIcon className="h-3 w-3" fill />
              {series.rating}
            </span>
          )}
          <span className="truncate">{[status, about].filter(Boolean).join(', ')}</span>
        </span>
        {provider && (
          <span className="mt-0.5 block truncate text-[0.8125rem] text-gray-500">{[provider, date].filter(Boolean).join(', ')}</span>
        )}
      </span>
    </button>
  );
};

export default React.memo(SeriesCard);
