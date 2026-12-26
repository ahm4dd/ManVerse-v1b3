import React from 'react';
import logoUrl from '../assets/logo.png';
import { ClockIcon, CompassIcon, HomeIcon, LibraryIcon } from './Icons';
import type { View } from '../lib/navigation';
import LiquidPill from './LiquidPill';

interface TopNavPrimaryProps {
  currentView: View;
  hasSearchQuery: boolean;
  onNavigateHome: () => void;
  onNavigateRecommendations: () => void;
  onNavigateRecentReads: () => void;
  onNavigateLibrary: () => void;
  back?: React.ReactNode;
  children?: React.ReactNode;
}

const TopNavPrimary: React.FC<TopNavPrimaryProps> = ({
  currentView,
  hasSearchQuery,
  onNavigateHome,
  onNavigateRecommendations,
  onNavigateRecentReads,
  onNavigateLibrary,
  back,
  children,
}) => {
  const destinations = [
    {
      label: 'Home',
      icon: HomeIcon,
      active: currentView === 'home' && !hasSearchQuery,
      onSelect: onNavigateHome,
    },
    {
      label: 'For you',
      icon: CompassIcon,
      active: currentView === 'recommendations',
      onSelect: onNavigateRecommendations,
    },
    {
      label: 'History',
      icon: ClockIcon,
      active: currentView === 'recent-reads',
      onSelect: onNavigateRecentReads,
    },
    {
      label: 'Library',
      icon: LibraryIcon,
      active: currentView === 'library',
      onSelect: onNavigateLibrary,
    },
  ];

  return (
    <div className="flex items-center gap-3 min-w-0 w-full md:w-auto md:flex-none">
      {back}

      <button
        type="button"
        className="btn h-10 w-10 min-h-0 flex-shrink-0 p-0"
        aria-label="ManVerse home"
        onClick={onNavigateHome}
      >
        <img src={logoUrl} alt="ManVerse Logo" className="h-9 w-9 rounded-xl object-contain" />
      </button>

      <nav aria-label="Primary" className="segmented hidden md:inline-flex">
        {destinations.map(({ label, icon: Icon, active, onSelect }) => (
          <button
            key={label}
            type="button"
            onClick={onSelect}
            data-active={active}
            aria-current={active ? 'page' : undefined}
            aria-label={label}
            title={label}
            className="segment"
          >
            {active && <LiquidPill layoutId="primary-nav-pill" />}
            <Icon className="relative h-[18px] w-[18px] [@media(min-width:1180px)]:hidden" />
            <span className="relative hidden [@media(min-width:1180px)]:inline">{label}</span>
          </button>
        ))}
      </nav>

      {children}
    </div>
  );
};

export default TopNavPrimary;
