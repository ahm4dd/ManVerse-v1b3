import React, { useState } from 'react';
import type { Series } from '../../types';
import { isProviderSource, providerLabel, type ProviderType } from '../../lib/providers';
import type { ProviderErrorInfo, ProviderSearchStatus } from '../../lib/provider-status';
import { LIKELY_MATCH, byBestMatch, scoreTitleMatch } from './provider-search';

interface WhereToReadProps {
  providers: ProviderType[];
  results: Series[];
  /** Every name the series goes by, to tell the right result from a lookalike. */
  names: string[];
  statuses: Partial<Record<ProviderType, ProviderSearchStatus>>;
  errors: Partial<Record<ProviderType, ProviderErrorInfo>>;
  /** The names each provider has been searched with so far. */
  tried: Partial<Record<ProviderType, string[]>>;
  /** Names worth trying when the first one finds nothing. */
  fallbackTerms: string[];
  loadingSelection?: { id: string; provider: ProviderType } | null;
  onOpen: (id: string, provider: ProviderType) => void;
  onCancelLoad?: () => void;
  onTryNames: (provider: ProviderType) => void;
}

/**
 * One line per provider that always answers "can I read it there?": the match, or why
 * there is none. Looser results stay folded under it.
 */
const WhereToRead: React.FC<WhereToReadProps> = ({
  providers,
  results,
  names,
  statuses,
  errors,
  tried,
  fallbackTerms,
  loadingSelection,
  onOpen,
  onCancelLoad,
  onTryNames,
}) => {
  const [unfolded, setUnfolded] = useState<ProviderType | null>(null);
  const isAnyLoading = Boolean(loadingSelection);

  return (
    <ul className="divide-y divide-white/10 border-y border-white/10">
      {providers.map((provider) => {
        const own = results
          .filter((series) => isProviderSource(series.source) && series.source === provider)
          .sort(byBestMatch(names));
        const match = own[0] && scoreTitleMatch(own[0].title, names) >= LIKELY_MATCH ? own[0] : null;
        const others = own.filter((series) => series !== match);
        const status = statuses[provider];
        const used = tried[provider] ?? [];
        const untried = fallbackTerms.some((term) => !used.includes(term));
        const open = unfolded === provider;
        const isLoadingThis = loadingSelection?.provider === provider;
        const compactStatus =
          status === 'pending'
            ? { label: 'Searching…', className: 'text-amber-300/90' }
            : match
              ? { label: 'Matched', className: 'text-emerald-400' }
              : status === 'failed'
                ? { label: errors[provider]?.label ?? 'Unavailable', className: 'text-rose-400/90' }
                : { label: 'Not found', className: 'text-gray-400' };

        return (
          <li key={provider} className="py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
              <div className="flex items-center justify-between gap-2 sm:w-32 sm:flex-none sm:flex-col sm:items-start sm:gap-1">
                <span className="text-sm font-semibold text-white/90">{providerLabel(provider)}</span>
                <span className={`text-xs font-medium ${compactStatus.className}`}>
                  {compactStatus.label}
                </span>
              </div>

              {match ? (
                <button
                  type="button"
                  disabled={isAnyLoading}
                  onClick={() => onOpen(match.id, provider)}
                  className="flex w-full min-w-0 flex-1 items-center gap-3.5 rounded-xl p-1.5 -mx-1.5 sm:mx-0 text-left transition-colors hover:bg-white/[0.05] disabled:opacity-70"
                >
                  <img src={match.image} alt="" loading="lazy" decoding="async" className="book h-20 w-14 flex-none object-cover" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 font-semibold leading-snug text-white">{match.title}</span>
                    {match.latestChapter && (
                      <span className="mt-1 block truncate text-xs text-gray-400">{match.latestChapter}</span>
                    )}
                    {isLoadingThis && (
                      <span
                        className="mt-1.5 flex items-center gap-2 text-xs font-medium text-primary"
                        role="status"
                        aria-live="polite"
                      >
                        <span className="spinner h-3.5 w-3.5 flex-none" aria-hidden="true" />
                        <span>Loading chapters from {providerLabel(provider)}…</span>
                      </span>
                    )}
                  </span>
                </button>
              ) : (
                <div className="min-w-0 flex-1 text-sm text-gray-400">
                  <p>
                    {status === 'pending' ? (
                      'Looking...'
                    ) : status === 'failed' ? (
                      (errors[provider]?.message ?? 'Did not respond.')
                    ) : used.length > 1 ? (
                      <>Not listed under any of its {used.length} names.</>
                    ) : used.length === 1 ? (
                      <>Nothing called “{used[0]}”.{untried && ' It may be listed under another name.'}</>
                    ) : (
                      'Not searched yet.'
                    )}
                  </p>
                  {isLoadingThis && (
                    <p
                      className="mt-1.5 flex items-center gap-2 text-xs font-medium text-primary"
                      role="status"
                      aria-live="polite"
                    >
                      <span className="spinner h-3.5 w-3.5 flex-none" aria-hidden="true" />
                      <span>Loading chapters from {providerLabel(provider)}…</span>
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 sm:flex-none sm:justify-end">
                {others.length > 0 && (
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setUnfolded(open ? null : provider)}
                    className="btn btn-quiet"
                  >
                    {open ? 'Hide' : `${others.length} ${match ? 'other' : 'similar'}`}
                  </button>
                )}
                {isLoadingThis ? (
                  onCancelLoad ? (
                    <button type="button" onClick={onCancelLoad} className="btn btn-quiet">
                      Cancel
                    </button>
                  ) : (
                    <button type="button" disabled className="btn btn-quiet">
                      Loading…
                    </button>
                  )
                ) : match ? (
                  <button
                    type="button"
                    disabled={isAnyLoading}
                    onClick={() => onOpen(match.id, provider)}
                    className="btn btn-primary"
                  >
                    Read here
                  </button>
                ) : status === 'failed' ? (
                  <button
                    type="button"
                    disabled={isAnyLoading}
                    onClick={() => onTryNames(provider)}
                    className="btn btn-quiet"
                  >
                    Try again
                  </button>
                ) : (
                  status === 'success' &&
                  untried && (
                    <button
                      type="button"
                      disabled={isAnyLoading}
                      onClick={() => onTryNames(provider)}
                      className="btn btn-quiet"
                    >
                      Try other names
                    </button>
                  )
                )}
              </div>
            </div>

            {open && (
              <ul className="mt-3 grid grid-cols-1 gap-2 sm:ml-[9.25rem] sm:grid-cols-2 lg:grid-cols-3">
                {others.map((series) => (
                  <li key={series.id}>
                    <button
                      type="button"
                      disabled={isAnyLoading}
                      onClick={() => onOpen(series.id, provider)}
                      className="flex w-full min-w-0 items-center gap-3 rounded-xl p-1.5 text-left transition-colors hover:bg-white/[0.05] disabled:opacity-70"
                    >
                      <img src={series.image} alt="" loading="lazy" decoding="async" className="book h-14 w-10 flex-none object-cover" />
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 text-sm font-medium leading-snug text-white">{series.title}</span>
                        <span className="block truncate text-xs text-gray-500">{series.latestChapter}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
};

export default WhereToRead;
