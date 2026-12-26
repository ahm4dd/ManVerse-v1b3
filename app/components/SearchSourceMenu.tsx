import React from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronDown } from './Icons';
import type { Source } from '../lib/providers';

type ProviderOption = {
  id: Source;
  shortLabel: string;
};

interface SearchSourceMenuProps {
  open: boolean;
  searchSource: Source;
  reducedMotion: boolean;
  providers: ProviderOption[];
  experimentalProviders: ProviderOption[];
  onToggle: () => void;
  onClose: () => void;
  onSelect: (source: Source) => void;
}

const SearchSourceMenu: React.FC<SearchSourceMenuProps> = ({
  open,
  searchSource,
  reducedMotion,
  providers,
  experimentalProviders,
  onToggle,
  onClose,
  onSelect,
}) => {
  const currentSourceLabel =
    searchSource === 'AllProviders'
      ? 'All Providers'
      : searchSource === 'AniList'
        ? 'AniList'
        : providers.find((provider) => provider.id === searchSource)?.shortLabel ||
          experimentalProviders.find((provider) => provider.id === searchSource)?.shortLabel ||
          String(searchSource);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen === open) return;
    if (nextOpen) {
      onToggle();
      return;
    }
    onClose();
  };

  return (
    <DropdownMenu.Root open={open} onOpenChange={handleOpenChange}>
      <div className="absolute right-1 top-1 bottom-1 z-10">
        <div className="relative h-full">
          <DropdownMenu.Trigger asChild>
            <button
              aria-controls="search-source-menu"
              aria-expanded={open}
              aria-haspopup="menu"
              className="glass-control h-full rounded-full flex items-center gap-1.5 px-3 text-gray-300 text-xs font-semibold"
              type="button"
            >
              <span className="max-w-[90px] sm:max-w-[120px] truncate">{currentSourceLabel}</span>
              <ChevronDown
                className={`w-3 h-3 text-gray-400 transition-transform ${
                  open ? 'rotate-180' : ''
                }`}
              />
            </button>
          </DropdownMenu.Trigger>

          <DropdownMenu.Portal>
            <DropdownMenu.Content
              id="search-source-menu"
              role="menu"
              align="end"
              sideOffset={10}
              data-radix-menu-content
              data-reduced={reducedMotion ? 'true' : 'false'}
              aria-label="Search source selection"
              className="glass-popover z-[80] w-56 max-h-[70vh] overflow-y-auto p-1.5"
            >
              <DropdownMenu.Label className="px-3 pb-1 pt-2.5 text-[11px] font-semibold text-gray-500">
                Search Source
              </DropdownMenu.Label>

              {[
                { id: 'AniList' as Source, label: 'AniList' },
                { id: 'AllProviders' as Source, label: 'All Providers' },
              ].map((option) => (
                <DropdownMenu.Item
                  key={option.id}
                  onSelect={() => onSelect(option.id)}
                  className={`w-full cursor-pointer rounded-xl text-left px-3 py-2.5 text-sm font-medium transition-colors flex items-center justify-between outline-none ${
                    searchSource === option.id
                      ? 'bg-primary/15 text-white'
                      : 'text-gray-300 hover:text-white hover:bg-white/5 focus:bg-white/5'
                  }`}
                >
                  {option.label}
                  {searchSource === option.id && <span aria-hidden className="text-primary">✓</span>}
                </DropdownMenu.Item>
              ))}

              <DropdownMenu.Separator className="h-px bg-white/10" />
              <DropdownMenu.Label className="px-3 pb-1 pt-2.5 text-[11px] font-semibold text-gray-500">
                Providers
              </DropdownMenu.Label>

              {providers.map((provider) => (
                <DropdownMenu.Item
                  key={provider.id}
                  onSelect={() => onSelect(provider.id)}
                  className={`w-full cursor-pointer rounded-xl text-left px-3 py-2.5 text-sm font-medium transition-colors flex items-center justify-between outline-none ${
                    searchSource === provider.id
                      ? 'bg-primary/15 text-white'
                      : 'text-gray-300 hover:text-white hover:bg-white/5 focus:bg-white/5'
                  }`}
                >
                  {provider.shortLabel}
                  {searchSource === provider.id && <span aria-hidden className="text-primary">✓</span>}
                </DropdownMenu.Item>
              ))}

              {experimentalProviders.length > 0 && (
                <>
                  <DropdownMenu.Separator className="h-px bg-white/10" />
                  <DropdownMenu.Label className="px-3 pb-1 pt-2.5 text-[11px] font-semibold text-amber-300/80">
                    Experimental
                  </DropdownMenu.Label>
                  {experimentalProviders.map((provider) => (
                    <DropdownMenu.Item
                      key={provider.id}
                      onSelect={() => onSelect(provider.id)}
                      className={`w-full cursor-pointer rounded-xl text-left px-3 py-2.5 text-sm font-medium transition-colors flex items-center justify-between outline-none ${
                        searchSource === provider.id
                          ? 'bg-primary/15 text-white'
                          : 'text-gray-300 hover:text-white hover:bg-white/5 focus:bg-white/5'
                      }`}
                    >
                      {provider.shortLabel}
                      {searchSource === provider.id && <span aria-hidden className="text-primary">✓</span>}
                    </DropdownMenu.Item>
                  ))}
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </div>
      </div>
    </DropdownMenu.Root>
  );
};

export default SearchSourceMenu;
