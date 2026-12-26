import React from 'react';
import { FilterIcon, SearchIcon, XIcon } from './Icons';
import SearchSourceMenu from './SearchSourceMenu';
import type { Source } from '../lib/providers';

type ProviderOption = {
  id: Source;
  shortLabel: string;
};

interface GlobalSearchBarProps {
  /** On a phone the search row opens from the search button; wide screens always show it. */
  phoneOpen: boolean;
  searchQuery: string;
  searchSource: Source;
  showSearchSourceMenu: boolean;
  showFilters: boolean;
  isFiltersDirty: boolean;
  reducedMotion: boolean;
  providers: ProviderOption[];
  experimentalProviders: ProviderOption[];
  onSearchSubmit: (event: React.FormEvent) => void;
  onSearchQueryChange: (query: string) => void;
  onSearchSourceChange: (source: Source) => void;
  onToggleSearchSourceMenu: () => void;
  onCloseSearchSourceMenu: () => void;
  onToggleFilters: () => void;
  onClearFilters: () => void;
}

const GlobalSearchBar: React.FC<GlobalSearchBarProps> = ({
  searchQuery,
  searchSource,
  showSearchSourceMenu,
  showFilters,
  isFiltersDirty,
  reducedMotion,
  providers,
  experimentalProviders,
  onSearchSubmit,
  onSearchQueryChange,
  onSearchSourceChange,
  onToggleSearchSourceMenu,
  onCloseSearchSourceMenu,
  onToggleFilters,
  onClearFilters,
  phoneOpen,
}) => {
  const placeholder =
    searchSource === 'AniList'
      ? phoneOpen
        ? 'Search manga'
        : 'Search manga and manhwa'
      : searchSource === 'AllProviders'
        ? 'Search all providers...'
        : 'Search Provider...';

  return (
    <div
      id="global-search"
      className={`${phoneOpen ? 'search-row flex' : 'hidden md:flex'} items-center justify-center w-full md:flex-1 md:min-w-0`}
    >
      <div className="relative mx-auto w-full max-w-xl flex items-center gap-2">
        <form
          onSubmit={onSearchSubmit}
          className="field relative w-full min-w-0 min-h-0 group flex items-center rounded-full p-0 m-0"
        >
          <div className="absolute inset-y-0 left-3.5 flex items-center pointer-events-none text-gray-500 group-focus-within:text-primary transition-colors z-10">
            <SearchIcon className="h-4 w-4" />
          </div>
          <input
            id="global-search-input"
            type="search"
            enterKeyHint="search"
            aria-label={placeholder}
            placeholder={placeholder}
            className="w-full min-w-0 h-11 md:h-10 bg-transparent border-0 rounded-full pl-10 pr-[124px] text-base md:text-sm text-white placeholder-gray-500 focus:outline-none focus-visible:outline-none"
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.target.value)}
          />

          <SearchSourceMenu
            open={showSearchSourceMenu}
            searchSource={searchSource}
            reducedMotion={reducedMotion}
            providers={providers}
            experimentalProviders={experimentalProviders}
            onToggle={onToggleSearchSourceMenu}
            onClose={onCloseSearchSourceMenu}
            onSelect={onSearchSourceChange}
          />
        </form>

        <button
          onClick={onToggleFilters}
          aria-expanded={showFilters}
          aria-controls="global-search-filters"
          data-active={showFilters || isFiltersDirty}
          className={`glass-control h-11 w-11 md:h-10 md:w-10 flex items-center justify-center rounded-full flex-shrink-0 ${
            showFilters || isFiltersDirty
              ? 'text-white'
              : 'text-gray-400 hover:text-white'
          }`}
          title="Toggle Filters"
          aria-label="Filters"
          type="button"
        >
          <FilterIcon className="w-4 h-4" />
        </button>

        {(searchQuery || isFiltersDirty) && (
          <button
            onClick={onClearFilters}
            className="glass-control h-11 w-11 md:h-10 md:w-10 flex items-center justify-center rounded-full text-gray-400 hover:text-white flex-shrink-0"
            title="Clear Search & Filters"
            aria-label="Clear search and filters"
            type="button"
            >
            <XIcon className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};

export default GlobalSearchBar;
