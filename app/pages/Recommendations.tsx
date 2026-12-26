import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import LiquidPill from '../components/LiquidPill';
import Deck from '../components/Deck';
import SeriesCard from '../components/SeriesCard';
import Shelf from '../components/Shelf';
import { useSeriesPages } from '../hooks/useSeriesPages';
import { anilistApi } from '../lib/anilist';
import type { Series } from '../types';
import type { View } from '../lib/navigation';

interface RecommendationsProps {
  onNavigate: (view: View, data?: unknown) => void;
  user?: { id?: number } | null;
  /** Arrived here with Back, so return to where the reader was. */
  restore?: boolean;
}

const GENRES = [
  'Action', 'Adventure', 'Fantasy', 'Romance', 'Drama', 'Comedy', 'Mystery', 'Thriller',
  'Supernatural', 'Psychological', 'Slice of Life', 'Sci-Fi', 'Horror', 'Sports',
];

interface LibraryShape {
  lists?: Array<{ entries?: Array<{ media: { id: number; genres?: string[] } }> }>;
}

let savedGenre = GENRES[0];

interface RowProps {
  id: readonly unknown[];
  title: string;
  load: (page: number, signal: AbortSignal) => Promise<Series[]>;
  open: (series: Series) => void;
  ranked?: boolean;
  exclude?: Set<string>;
}

const Row: React.FC<RowProps> = ({ id, title, load, open, ranked = false, exclude }) => {
  const { items, more, loading, failed, retry } = useSeriesPages(id, load);
  const shown = exclude ? items.filter((series) => !exclude.has(series.id)) : items;

  if (!loading && !failed && shown.length === 0) return null;

  return (
    <Shelf title={title} onNearEnd={more}>
      {shown.map((series, index) => (
        <div key={series.id} className={ranked ? 'flex items-start' : 'w-[150px] sm:w-[176px]'}>
          {ranked && (
            <span aria-hidden className="figure mr-3 select-none text-[4.5rem] !leading-[0.8] !text-gray-500">
              {index + 1}
            </span>
          )}
          <div className={ranked ? 'relative w-[150px] sm:w-[176px]' : ''}>
            <SeriesCard series={series} onClick={open} />
          </div>
        </div>
      ))}
      {loading &&
        Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="skeleton aspect-[2/3] w-[150px] sm:w-[176px]" />
        ))}
      {failed && (
        <div className="flex aspect-[2/3] w-[176px] flex-col items-center justify-center gap-3 p-4 text-center text-sm text-gray-400">
          Could not load more.
          <button type="button" onClick={() => void retry()} className="btn btn-quiet">
            Try again
          </button>
        </div>
      )}
    </Shelf>
  );
};

const Recommendations: React.FC<RecommendationsProps> = ({ onNavigate, user }) => {
  const [genre, setGenre] = useState(savedGenre);
  const open = (series: Series) => onNavigate('details', series.id);

  const trending = useSeriesPages(['trending'], (page, signal) => anilistApi.getTrending(page, { signal }));

  const library = useQuery({
    queryKey: ['library', user?.id ?? 0],
    enabled: Boolean(user) || !anilistApi.token,
    queryFn: async ({ signal }) =>
      (await anilistApi.getFullUserLibrary(user?.id ?? 0, { signal })) as LibraryShape,
    staleTime: 60_000,
  });

  // What the reader already has, and what they read most of.
  const mine = useMemo(() => {
    const entries = library.data?.lists?.flatMap((list) => list.entries ?? []) ?? [];
    const counts = new Map<string, number>();
    for (const entry of entries) {
      for (const name of entry.media.genres ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return {
      ids: new Set(entries.map((entry) => String(entry.media.id))),
      genres: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([name]) => name),
    };
  }, [library.data]);

  const byGenre = (name: string) => (page: number, signal: AbortSignal) =>
    anilistApi.search('', page, { genre: name, sort: 'Popularity' }, { signal });

  const explore = useSeriesPages(['genre', genre], byGenre(genre));

  return (
    <div aria-label="For you" role="region" className="mx-auto min-h-app max-w-[1600px] space-y-14 px-4 pb-24 pt-8 sm:px-6 lg:px-8">
      {trending.loading ? (
        <div className="skeleton h-[clamp(252px,30vw,384px)] w-full" />
      ) : (
        <Deck
          piles={[
            {
              name: 'Trending',
              items: trending.items.slice(0, 20).map((series) => ({
                id: series.id,
                title: series.title,
                cover: series.image,
                detail: [series.genres?.slice(0, 3).join(', '), series.rating !== 'N/A' && `rated ${series.rating}`].filter(Boolean).join(', '),
                action: 'Open',
                onAct: () => open(series),
                onOpen: () => open(series),
              })),
            },
          ]}
        />
      )}

      {mine.genres.map((name) => (
        <Row
          key={name}
          id={['genre', name]}
          title={`More ${name.toLowerCase()} you have not started`}
          load={byGenre(name)}
          exclude={mine.ids}
          open={open}
        />
      ))}

      <Row id={['trending']} title="Trending now" ranked load={(page, signal) => anilistApi.getTrending(page, { signal })} open={open} />
      <Row id={['popular']} title="All time popular" load={(page, signal) => anilistApi.getPopular(page, { signal })} open={open} />
      <Row id={['top-rated']} title="Top rated" load={(page, signal) => anilistApi.getTopRated(page, { signal })} open={open} />

      <section>
        <h2 className="title mb-4 text-[1.7rem]">Browse by genre</h2>
        <div className="shelf !gap-2" role="tablist" aria-label="Genres">
          {GENRES.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={genre === name}
              data-active={genre === name}
              onClick={() => {
                savedGenre = name;
                setGenre(name);
              }}
              className="segment"
            >
              {genre === name && <LiquidPill layoutId="genre-pill" />}
              <span className="relative">{name}</span>
            </button>
          ))}
        </div>

        <div key={genre} className="mt-7 grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-[repeat(auto-fill,minmax(176px,1fr))]">
          {explore.items.map((series) => (
            <SeriesCard key={series.id} series={series} onClick={open} />
          ))}
          {explore.loading &&
            Array.from({ length: 8 }, (_, index) => <div key={index} className="skeleton aspect-[2/3] w-full" />)}
        </div>
        {!explore.loading && explore.items.length === 0 && (
          <p className="py-10 text-center text-gray-500">
            {explore.failed ? 'Could not load this genre.' : 'No titles found.'}
          </p>
        )}
        {(explore.items.length > 0 || explore.failed) && (
          <div className="mt-8 text-center">
            <button
              type="button"
              disabled={explore.fetching}
              onClick={() => (explore.failed ? void explore.retry() : explore.more())}
              className="btn btn-quiet"
            >
              {explore.fetching ? 'Loading...' : explore.failed ? 'Try again' : 'Show more'}
            </button>
          </div>
        )}
      </section>
    </div>
  );
};

export default Recommendations;
