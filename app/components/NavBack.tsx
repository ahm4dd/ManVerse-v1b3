import React from 'react';
import { ChevronLeft } from './Icons';
import type { View } from '../lib/navigation';

const NAMES: Record<View, string> = {
  home: 'Home',
  details: 'Series',
  reader: 'Reader',
  login: 'Sign in',
  library: 'Library',
  recommendations: 'For you',
  'recent-reads': 'History',
  settings: 'Settings',
};

export const backLabel = (previousView: View | null) =>
  previousView ? `Back to ${NAMES[previousView]}` : 'Back';

interface NavBackProps {
  previousView: View | null;
  /** Null when there is nowhere to go back to. The button keeps its place so nothing shifts. */
  onBack: (() => void) | null;
}

/** Lives in the navigation bar, which stays in place on wide screens. Phones have it in PhoneDock. */
const NavBack: React.FC<NavBackProps> = ({ previousView, onBack }) => {
  const label = backLabel(onBack ? previousView : null);
  return (
    <button
      type="button"
      onClick={onBack ?? undefined}
      disabled={!onBack}
      aria-label={label}
      title={onBack ? `${label} (Alt + Left)` : undefined}
      className="btn -ml-1 hidden h-10 min-h-0 w-10 flex-none p-0 text-white hover:bg-white/10 disabled:opacity-20 md:inline-flex"
    >
      <ChevronLeft className="h-6 w-6" />
    </button>
  );
};

export default NavBack;
