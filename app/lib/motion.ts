import type { Target, Transition } from 'framer-motion';

export const MOTION_DURATION = {
  xs: 0.12,
  sm: 0.18,
  md: 0.24,
  lg: 0.32,
  xl: 0.5,
} as const;

export const MOTION_EASE = {
  standard: [0.22, 1, 0.36, 1] as const,
  emphasized: [0.16, 1, 0.3, 1] as const,
  smooth: [0.25, 0.1, 0.25, 1] as const,
} as const;

type MotionVariant = {
  initial: Target;
  animate: Target;
  exit: Target;
  transition: Transition;
};

type MenuMotionVariant = {
  panel: MotionVariant;
  backdrop: MotionVariant;
};

export function getPageTransitionMotion(reduced: boolean): MotionVariant {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: {
        duration: MOTION_DURATION.sm,
        ease: MOTION_EASE.smooth,
      },
    };
  }

  return {
    initial: { opacity: 0, y: 15, scale: 0.98 },
    animate: { opacity: 1, y: 0, scale: 1 },
    exit: { opacity: 0, y: -15, scale: 0.98 },
    transition: {
      duration: MOTION_DURATION.lg,
      ease: MOTION_EASE.standard,
    },
  };
}

export function getCardEntranceMotion(index: number, reduced: boolean) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      transition: { duration: MOTION_DURATION.sm, ease: MOTION_EASE.smooth } satisfies Transition,
      whileHover: undefined,
    };
  }

  return {
    initial: { opacity: 0, y: 20 },
    animate: { opacity: 1, y: 0 },
    transition: {
      delay: Math.min(index, 10) * 0.04,
      duration: MOTION_DURATION.xl,
      ease: MOTION_EASE.emphasized,
    } satisfies Transition,
    whileHover: { y: -5 },
  };
}

export function getMenuMotion(reduced: boolean): MenuMotionVariant {
  if (reduced) {
    return {
      panel: {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: MOTION_DURATION.xs, ease: MOTION_EASE.smooth },
      },
      backdrop: {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: MOTION_DURATION.xs, ease: MOTION_EASE.smooth },
      },
    };
  }

  return {
    panel: {
      initial: { opacity: 0, y: -10, scale: 0.96, rotateX: -8, transformPerspective: 900 },
      animate: { opacity: 1, y: 0, scale: 1, rotateX: 0, transformPerspective: 900 },
      exit: { opacity: 0, y: -8, scale: 0.98, rotateX: -5, transformPerspective: 900 },
      transition: { duration: MOTION_DURATION.md, ease: MOTION_EASE.emphasized },
    },
    backdrop: {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: MOTION_DURATION.sm, ease: MOTION_EASE.smooth },
    },
  };
}

export function getShellSectionMotion(index: number, reduced: boolean) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      transition: {
        duration: MOTION_DURATION.sm,
        ease: MOTION_EASE.smooth,
      } satisfies Transition,
    };
  }

  return {
    // No `filter` here: it would stop the glass inside from blurring the page.
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0 },
    transition: {
      delay: Math.min(index, 6) * 0.06,
      duration: MOTION_DURATION.lg,
      ease: MOTION_EASE.emphasized,
    } satisfies Transition,
  };
}

export function getFilterRailMotion(reduced: boolean): MotionVariant {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: {
        duration: MOTION_DURATION.xs,
        ease: MOTION_EASE.smooth,
      },
    };
  }

  return {
    initial: { opacity: 0, height: 0, y: -6 },
    animate: { opacity: 1, height: 'auto', y: 0 },
    exit: { opacity: 0, height: 0, y: -4 },
    transition: {
      duration: MOTION_DURATION.md,
      ease: MOTION_EASE.standard,
    },
  };
}

export function getFloatingButtonMotion(reduced: boolean) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: MOTION_DURATION.xs, ease: MOTION_EASE.smooth } satisfies Transition,
      whileHover: undefined,
      whileTap: undefined,
    };
  }

  return {
    initial: { opacity: 0, y: 20, scale: 0.92 },
    animate: { opacity: 1, y: 0, scale: 1 },
    exit: { opacity: 0, y: 12, scale: 0.94 },
    transition: { duration: MOTION_DURATION.md, ease: MOTION_EASE.emphasized } satisfies Transition,
    whileHover: { scale: 1.06, y: -2 },
    whileTap: { scale: 0.96 },
  };
}

/** Springs tuned to settle quickly without a visible bounce. */
export const SPRING = {
  snappy: { type: 'spring', stiffness: 520, damping: 38, mass: 0.8 },
  gentle: { type: 'spring', stiffness: 260, damping: 32, mass: 0.9 },
} as const satisfies Record<string, Transition>;

export function getSheetMotion(reduced: boolean) {
  if (reduced) {
    return { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } };
  }
  return {
    initial: { opacity: 0, y: 28, scale: 0.97 },
    animate: { opacity: 1, y: 0, scale: 1, transition: SPRING.gentle },
    exit: { opacity: 0, y: 14, scale: 0.98, transition: { duration: MOTION_DURATION.sm } },
  };
}
