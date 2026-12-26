import React from 'react';
import type { PageEntrance } from '../hooks/useAppNavigation';

interface PageTransitionProps {
  children: React.ReactNode;
  entrance?: PageEntrance;
}

/**
 * Marks how a page was reached. Tabs switch at once; deeper pages fade in briefly. There
 * is deliberately no exit animation, because waiting for one made navigation feel slow.
 */
const PageTransition: React.FC<PageTransitionProps> = ({ children, entrance = 'fade' }) => (
  <div className="page" data-enter={entrance}>
    {children}
  </div>
);

export default PageTransition;
