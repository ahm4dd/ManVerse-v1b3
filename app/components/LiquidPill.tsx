import React from 'react';
import { m, useReducedMotion, type Transition } from 'framer-motion';

export const LIQUID_PILL_SPRING: Transition = {
  type: 'spring',
  stiffness: 480,
  damping: 34,
  mass: 0.78,
};

interface LiquidPillProps {
  layoutId: string;
  className?: string;
}

/**
 * Shared spring-morphed active pill used across navigation and segmented tab bars.
 * Carries a quiet top-edge specular highlight without competing animations.
 */
const LiquidPill: React.FC<LiquidPillProps> = ({ layoutId, className }) => {
  const reducedMotion = useReducedMotion();

  return (
    <m.span
      layoutId={layoutId}
      aria-hidden="true"
      className={className ? `segment-pill liquid-pill ${className}` : 'segment-pill liquid-pill'}
      transition={reducedMotion ? { duration: 0 } : LIQUID_PILL_SPRING}
    />
  );
};

export default React.memo(LiquidPill);
