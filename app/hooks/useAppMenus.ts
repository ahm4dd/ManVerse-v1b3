import { useCallback, useEffect, useState, type RefObject } from 'react';

export const useAppMenus = (navRef: RefObject<HTMLElement | null>) => {
  const [showThemeMenu, setShowThemeMenu] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showLoginMenu, setShowLoginMenu] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showSearchSourceMenu, setShowSearchSourceMenu] = useState(false);

  const closeAllMenus = useCallback(() => {
    setShowThemeMenu(false);
    setShowNotifications(false);
    setShowLoginMenu(false);
    setShowProfileMenu(false);
    setShowSearchSourceMenu(false);
  }, []);

  const closeAuthMenus = useCallback(() => {
    setShowLoginMenu(false);
    setShowProfileMenu(false);
  }, []);

  const anyMenuOpen =
    showThemeMenu || showNotifications || showLoginMenu || showProfileMenu || showSearchSourceMenu;

  // Each menu's own backdrop only covers the bar it is in. A press on the page closes the
  // menu too, and does nothing else, so it cannot open whatever happened to be there.
  useEffect(() => {
    if (!anyMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (navRef.current?.contains(event.target as Node)) return;
      closeAllMenus();
      const swallow = (click: MouseEvent) => {
        click.preventDefault();
        click.stopPropagation();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 500);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [anyMenuOpen, closeAllMenus, navRef]);

  return {
    anyMenuOpen,
    showThemeMenu,
    setShowThemeMenu,
    showNotifications,
    setShowNotifications,
    showLoginMenu,
    setShowLoginMenu,
    showProfileMenu,
    setShowProfileMenu,
    showSearchSourceMenu,
    setShowSearchSourceMenu,
    closeAllMenus,
    closeAuthMenus,
  };
};
