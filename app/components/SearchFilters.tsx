import React, { useState, useRef, useEffect, useCallback } from 'react';
import { ChevronDown, SortIcon, XIcon, CheckCircleIcon } from './Icons';
import { m, AnimatePresence } from 'framer-motion';

export interface FilterState {
  format: string;
  status: string;
  genre: string;
  country: string;
  sort: string;
}

interface SearchFiltersProps {
  filters: FilterState;
  onChange: (filters: FilterState) => void;
  availableGenres: string[];
  sortOptions?: string[];
  defaultSort?: string;
  layout?: 'row' | 'column';
}

const DEFAULT_SORT_OPTIONS = [
  'Popularity',
  'Title',
  'Score',
  'Progress',
  'Last Updated',
  'Last Added',
  'Start Date',
];
const STATUS_OPTIONS = ['All', 'Releasing', 'Finished', 'Hiatus', 'Cancelled', 'Not Yet Released'];
const FORMAT_OPTIONS = ['All', 'Manga', 'Novel', 'One Shot'];
const COUNTRY_OPTIONS = ['All', 'JP', 'KR', 'CN', 'TW'];

interface FilterDropdownProps {
  label: string;
  filterKey: keyof FilterState;
  options: string[];
  value: string;
  defaultValue?: string;
  icon?: React.ReactNode;
  highlight?: boolean;
  isOpen: boolean;
  onToggle: (key: keyof FilterState) => void;
  onSelect: (key: keyof FilterState, value: string) => void;
}

const FilterDropdown: React.FC<FilterDropdownProps> = React.memo(({
  label,
  filterKey,
  options,
  value,
  defaultValue = 'All',
  icon,
  highlight = false,
  isOpen,
  onToggle,
  onSelect,
}) => {
  const triggerId = `${filterKey}-filter-trigger`;
  const listboxId = `${filterKey}-filter-listbox`;

  return (
    <div className="relative group min-w-[140px] flex-1">
      <label className="text-[10px] font-bold text-gray-500  mb-1.5 block ml-1 flex items-center gap-1.5">
        {icon && <span className="text-primary/80">{icon}</span>}
        {label}
      </label>
      <button
        type="button"
        onClick={() => onToggle(filterKey)}
        id={triggerId}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        className={`w-full flex items-center justify-between px-3 py-2.5 bg-surface border rounded-lg transition-colors ${
          isOpen
            ? 'border-primary text-white ring-1 ring-primary/20'
            : value !== defaultValue
              ? 'border-white/30 text-white'
              : highlight
                ? 'border-primary/40 text-white hover:border-primary/70'
                : 'border-white/10 text-gray-400 hover:border-white/20 hover:text-gray-200'
        }`}
      >
        <span className="text-sm font-medium truncate pr-2">{value}</span>
        <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${isOpen ? 'rotate-180 text-primary' : 'opacity-50'}`} />
      </button>

      <AnimatePresence>
        {isOpen && (
          <m.div
            initial={{ opacity: 0, y: 5, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 5, scale: 0.98 }}
            transition={{ duration: 0.1 }}
            className="absolute top-full left-0 w-full min-w-[160px] mt-2 bg-surface border border-white/10 rounded-xl shadow-2xl z-50 overflow-hidden flex flex-col max-h-[300px]"
            style={{ zIndex: 100 }}
            id={listboxId}
            role="listbox"
            aria-label={`${label} options`}
            aria-labelledby={triggerId}
          >
            <div className="overflow-y-auto py-1 custom-scrollbar">
              {options.map((opt) => (
                <button
                  type="button"
                  key={opt}
                  onClick={() => onSelect(filterKey, opt)}
                  role="option"
                  aria-selected={value === opt}
                  className={`w-full text-left px-4 py-2.5 text-sm font-medium transition-colors flex items-center justify-between ${
                    value === opt
                      ? 'bg-primary/10 text-primary'
                      : 'text-gray-300 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  {opt}
                  {value === opt && <CheckCircleIcon className="w-3.5 h-3.5" />}
                </button>
              ))}
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
});
FilterDropdown.displayName = 'FilterDropdown';

const SORT_ICON = <SortIcon className="w-3.5 h-3.5" />;

const SearchFilters: React.FC<SearchFiltersProps> = ({ 
  filters, 
  onChange, 
  availableGenres,
  sortOptions,
  defaultSort,
  layout = 'row' 
}) => {
  const [activeDropdown, setActiveDropdown] = useState<keyof FilterState | null>(null);
  const resolvedSortOptions = sortOptions ?? DEFAULT_SORT_OPTIONS;
  const resolvedDefaultSort = defaultSort ?? resolvedSortOptions[0] ?? 'Popularity';

  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Close dropdowns when clicking outside
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setActiveDropdown(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setActiveDropdown(null);
      }
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, []);

  const handleToggle = useCallback((key: keyof FilterState) => {
    setActiveDropdown((prev) => (prev === key ? null : key));
  }, []);

  const handleSelect = useCallback((key: keyof FilterState, value: string) => {
    onChangeRef.current({ ...filtersRef.current, [key]: value });
    setActiveDropdown(null);
  }, []);

  const handleReset = () => {
    onChange({
      format: 'All',
      status: 'All',
      genre: 'All',
      country: 'All',
      sort: resolvedDefaultSort,
    });
  };

  return (
    <div 
      ref={containerRef} 
      className={
        layout === 'row' 
          ? "w-full flex flex-col lg:flex-row items-start lg:items-end gap-4 lg:gap-6"
          : "w-full flex flex-col gap-5"
      }
    >
      
      {/* Filters Container */}
      <div className={
         layout === 'row' 
          ? "flex-1 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 w-full"
          : "flex flex-col gap-4 w-full"
      }>
         <FilterDropdown 
            label="Sort" 
            filterKey="sort" 
            value={filters.sort} 
            options={resolvedSortOptions} 
            defaultValue={resolvedDefaultSort}
            icon={SORT_ICON}
            highlight={true}
            isOpen={activeDropdown === 'sort'}
            onToggle={handleToggle}
            onSelect={handleSelect}
         />
         <FilterDropdown 
            label="Genres" 
            filterKey="genre" 
            value={filters.genre} 
            options={availableGenres}
            isOpen={activeDropdown === 'genre'}
            onToggle={handleToggle}
            onSelect={handleSelect}
         />
         <FilterDropdown 
            label="Status" 
            filterKey="status" 
            value={filters.status} 
            options={STATUS_OPTIONS}
            isOpen={activeDropdown === 'status'}
            onToggle={handleToggle}
            onSelect={handleSelect}
         />
         <FilterDropdown 
            label="Format" 
            filterKey="format" 
            value={filters.format} 
            options={FORMAT_OPTIONS}
            isOpen={activeDropdown === 'format'}
            onToggle={handleToggle}
            onSelect={handleSelect}
         />
         <FilterDropdown 
            label="Country" 
            filterKey="country" 
            value={filters.country} 
            options={COUNTRY_OPTIONS}
            isOpen={activeDropdown === 'country'}
            onToggle={handleToggle}
            onSelect={handleSelect}
         />
      </div>

      {/* Actions */}
      <div className={
        layout === 'row'
          ? "flex items-center gap-3 w-full lg:w-auto"
          : "w-full pt-2"
      }>
         <button 
           type="button"
           onClick={handleReset}
           className={`rounded-lg border border-white/10 bg-surface text-gray-400 text-sm font-bold hover:bg-white/5 hover:text-white hover:border-white/20 transition-colors flex items-center gap-2 justify-center ${
             layout === 'row' ? "px-6 py-2.5 flex-1 lg:flex-none" : "w-full py-3"
           }`}
         >
           <XIcon className="w-4 h-4" />
           Reset
         </button>
      </div>
    </div>
  );
};

export default SearchFilters;
