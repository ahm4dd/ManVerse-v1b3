import React, { useState, useEffect, useMemo, useCallback } from 'react';
import UpdateBanners from './components/UpdateBanners';
import AppGlobalModals from './components/AppGlobalModals';
import AppMainContent, { preloadPages } from './components/AppMainContent';
import PhoneDock, { type DockView } from './components/PhoneDock';
import GlobalSearchBar from './components/GlobalSearchBar';
import TopNavMobileActions from './components/TopNavMobileActions';
import TopNavPrimary from './components/TopNavPrimary';
import TopNavActions from './components/TopNavActions';
import TopNav from './components/TopNav';
import AppShell from './components/AppShell';
import ScrollToTopButton from './components/ScrollToTopButton';
import type { SettingsSection } from './pages/settings/config';
import { resolveDesktopApiUrl, setRuntimeApiUrl } from './lib/api-client';
import { getExpectedAniListRedirectUrl } from './lib/anilist-redirect';
import { ThemeProvider, useTheme, themes, type CustomTheme, type Theme } from './lib/theme';
import { NotificationProvider, useNotification } from './lib/notifications';
import { flushSync } from 'react-dom';
import { AnimatePresence, LazyMotion, MotionConfig, domMax, useReducedMotion } from 'framer-motion';
import SearchFilters, { FilterState } from './components/SearchFilters';
import {
  providerOptions,
  experimentalProviderOptions,
  type Source,
  isProviderSource,
} from './lib/providers';
import { desktopApi, type LanAccessInfo } from './lib/desktop';
import { installExternalLinkHandler } from './lib/external';
import { installBackShortcuts } from './lib/back-shortcuts';
import NavBack from './components/NavBack';
import {
  isLoopbackHost,
  onConnectSheetRequested,
  onLoginPairingRequested,
} from './lib/connect';
import { rendererLogger } from './lib/renderer-logger';
import { useMediaQuery } from './lib/useMediaQuery';
import { initOpticsGovernor } from './lib/optics';
import LiquidOpticsFilter from './components/LiquidOpticsFilter';
import {
  type NavOptions,
  toDetailsViewData,
  toReaderViewData,
  type View,
} from './lib/navigation';
import { useAppNavigation } from './hooks/useAppNavigation';
import { useDesktopUpdates } from './hooks/useDesktopUpdates';
import { useAppChromeLayout } from './hooks/useAppChromeLayout';
import { useRedirectGuard } from './hooks/useRedirectGuard';
import { readDesktopBootstrapState, useAuthBootstrap } from './hooks/useAuthBootstrap';
import { useAniListSession } from './hooks/useAniListSession';
import { useAppMenus } from './hooks/useAppMenus';
import { useAuthActions } from './hooks/useAuthActions';

const DEFAULT_FILTERS: FilterState = {
  format: 'All',
  status: 'All',
  genre: 'All',
  country: 'All',
  sort: 'Popularity',
};

const SORT_OPTIONS_ANILIST = [
  'Popularity',
  'Title',
  'Score',
  'Progress',
  'Last Updated',
  'Last Added',
  'Start Date',
];

const SORT_OPTIONS_PROVIDER = ['Relevance', 'Chapters (High)', 'Chapters (Low)', 'Title'];

const AVAILABLE_GENRES = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'
];

const AppContent: React.FC = () => {
  const {
    currentView,
    viewData,
    navigate: baseNavigate,
    handleBack,
    entrance,
    canGoBack,
    previousView,
    initializeFromParams,
  } = useAppNavigation();
  const {
    user,
    isVerifying,
    setIsVerifying,
    syncPending,
    syncLoading,
    loadUser,
    handleSyncNow,
    clearSession,
  } = useAniListSession({ paused: currentView === 'reader' });
  const {
    theme,
    setTheme,
    themeOverrides,
    setThemeOverrides,
    setThemePreview,
    customThemes,
    activeCustomThemeId,
    setActiveCustomThemeId,
  } = useTheme();
  const { notify } = useNotification();
  const isPhoneLayout = useMediaQuery('(max-width: 767px)');
  const prefersReducedMotion = useReducedMotion();
  const logDesktop = useCallback((message: string, data?: Record<string, unknown>) => {
    if (!desktopApi.isAvailable) return;
    desktopApi.log(message, data).catch(() => {});
  }, []);

  useEffect(() => {
    rendererLogger.init();
  }, []);

  useEffect(() => {
    if (!desktopApi.isAvailable) return;
    let firstFrame = 0;
    let secondFrame = 0;
    firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        void desktopApi.showWindow?.();
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, []);

  useEffect(() => installExternalLinkHandler(), []);
  useEffect(() => initOpticsGovernor(), []);
  useEffect(() => preloadPages(), []);
  useEffect(() => installBackShortcuts(handleBack), [handleBack]);
  useEffect(() => onConnectSheetRequested(() => setShowSetupGuide(true)), []);

  const baseThemes = useMemo(() => themes.filter((option) => option.id !== 'custom'), []);

  const handleSelectTheme = (nextTheme: Theme) => {
    setTheme(nextTheme);
    setThemePreview(null);
    setActiveCustomThemeId(null);
    if (nextTheme !== 'custom' && themeOverrides.enabled) {
      setThemeOverrides({ ...themeOverrides, enabled: false });
    }
  };

  const handleSelectCustomTheme = (customTheme?: CustomTheme) => {
    const nextOverrides = {
      ...themeOverrides,
      ...(customTheme?.overrides ?? {}),
      enabled: true,
    };
    setTheme('custom');
    setThemeOverrides(nextOverrides);
    setThemePreview(null);
    setActiveCustomThemeId(customTheme?.id ?? null);
  };
  const { isDesktop, navRef } = useAppChromeLayout({ currentView });
  const {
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
    anyMenuOpen,
  } = useAppMenus(navRef);
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [restartPrompt, setRestartPrompt] = useState<{
    title: string;
    description: string;
  } | null>(null);
  const [settingsTargetSection, setSettingsTargetSection] = useState<SettingsSection | null>(null);
  const [settingsTargetNonce, setSettingsTargetNonce] = useState(0);

  // Global Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [phoneSearch, setPhoneSearch] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [filtersOverflowVisible, setFiltersOverflowVisible] = useState(false);
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);

  useEffect(() => {
    if (!showFilters) {
      setFiltersOverflowVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setFiltersOverflowVisible(true), 240);
    return () => window.clearTimeout(timer);
  }, [showFilters]);
  const [searchSource, setSearchSource] = useState<Source>('AniList');
  const {
    updateStatus,
    showUpdateBanner,
    showUpdateAvailableBanner,
    dismissUpdateBanner,
    installUpdate,
  } = useDesktopUpdates();
  const navigate = useCallback(
    (view: View, data?: unknown, options?: NavOptions) => {
      closeAllMenus();
      baseNavigate(view, data, options);
    },
    [closeAllMenus, baseNavigate],
  );
  useEffect(() => onLoginPairingRequested(() => navigate('login')), [navigate]);
  // Check if filters are active (dirty)
  const isProviderSearch = searchSource === 'AllProviders' || isProviderSource(searchSource);
  const defaultSort = isProviderSearch ? 'Relevance' : 'Popularity';
  const isFiltersDirty = 
    filters.format !== 'All' || 
    filters.status !== 'All' || 
    filters.genre !== 'All' || 
    filters.country !== 'All' || 
    filters.sort !== defaultSort;
  const canManageRedirect =
    desktopApi.isAvailable ||
    (typeof window !== 'undefined' && isLoopbackHost(window.location.hostname));
  const {
    redirectGuard,
    showRedirectModal,
    redirectModalReason,
    setShowRedirectModal,
    closeRedirectModal,
    refreshRedirectGuard,
    ensureRedirectReady,
    handleConfirmRedirect,
    handleSaveRedirectUri,
    handleCredentialsSaved,
    openRedirectFix,
  } = useRedirectGuard({
    canManageRedirect,
    notify,
    onRestartRequired: (prompt) => setRestartPrompt(prompt),
  });
  const loginBlocked = Boolean(redirectGuard?.blocked);
  const loginBlockMessage = loginBlocked
    ? canManageRedirect
      ? redirectGuard?.requiresConfirmation
        ? 'LAN hosting changed. Confirm the redirect URL before logging in.'
        : redirectGuard?.reason === 'missing'
          ? 'Add the redirect URL in Settings to enable AniList login.'
          : 'Redirect URL mismatch. Fix it in Settings before logging in.'
      : 'AniList login is locked to localhost on the host PC. Sign in with a pairing code, or ask the host to update the redirect URL.'
    : null;

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      closeAllMenus();
      setShowRedirectModal(false);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [closeAllMenus, setShowRedirectModal]);

  useAuthBootstrap({
    setIsVerifying,
    initializeFromParams,
    logDesktop,
    loadUser,
    canManageRedirect,
    refreshRedirectGuard,
    notify,
  });

  useEffect(() => {
    if (!desktopApi.isAvailable) return;
    let cancelled = false;
    void (async () => {
      try {
        const boot = await readDesktopBootstrapState();
        if (cancelled) return;
        if (boot) {
          if (boot.apiUrl) {
            setRuntimeApiUrl(resolveDesktopApiUrl(boot.apiUrl));
          }
          if (boot.lanEnabled === false) {
            void refreshRedirectGuard({ suppressModal: true });
            return;
          }
          if (boot.lanInfo) {
            if (boot.lanInfo.apiUrl) {
              setRuntimeApiUrl(resolveDesktopApiUrl(boot.lanInfo.apiUrl));
            }
            void refreshRedirectGuard({ lanInfo: boot.lanInfo, suppressModal: true });
            return;
          }
        }
        const info = await desktopApi.getLanInfo();
        if (cancelled) return;
        if (info?.apiUrl) {
          setRuntimeApiUrl(resolveDesktopApiUrl(info.apiUrl));
        }
        void refreshRedirectGuard({ lanInfo: info, suppressModal: true });
      } catch {
        // Ignore LAN info failures during boot.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const openSettingsSection = (section: SettingsSection | null) => {
    setSettingsTargetSection(section);
    setSettingsTargetNonce((prev) => prev + 1);
    navigate('settings');
  };

  const {
    handleLogout,
    handleSwitchAccount,
    handleLoginSuccess,
    handleOAuthLogin,
    handleDemoLogin,
  } = useAuthActions({
    navigate,
    clearSession,
    loadUser,
    ensureRedirectReady,
    notify,
    onCloseAuthMenus: closeAuthMenus,
  });

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // Puts the phone's keyboard away, so the results can be seen.
    if (isPhoneLayout) (document.activeElement as HTMLElement | null)?.blur();
    if (currentView !== 'home') {
       navigate('home', undefined, { replace: true });
    }
    // Optional: Open filters automatically on search if you want
    // setShowFilters(true);
  };

  useEffect(() => {
    const options = isProviderSearch ? SORT_OPTIONS_PROVIDER : SORT_OPTIONS_ANILIST;
    setFilters((prev) => {
      if (options.includes(prev.sort)) return prev;
      return { ...prev, sort: options[0] };
    });
  }, [searchSource, isProviderSearch]);

  const clearFilters = () => {
    setFilters({ ...DEFAULT_FILTERS, sort: defaultSort });
    setSearchQuery('');
    setShowFilters(false);
  };

  // Home is where search results show, so going there also leaves a search.
  const goTo = (view: DockView) => {
    if (view === 'home') {
      setSearchQuery('');
      setPhoneSearch(false);
    }
    navigate(view);
  };

  const togglePhoneSearch = () => {
    if (phoneSearch) {
      setPhoneSearch(false);
      setSearchQuery('');
      setShowFilters(false);
      return;
    }
    // Phones only raise the keyboard for a field focused within the tap itself.
    flushSync(() => setPhoneSearch(true));
    document.getElementById('global-search-input')?.focus();
  };

  const detailsData = useMemo(
    () => (currentView === 'details' ? toDetailsViewData(viewData) : null),
    [currentView, viewData],
  );
  const readerData = useMemo(
    () => (currentView === 'reader' ? toReaderViewData(viewData) : null),
    [currentView, viewData],
  );
  const handleSettingsLanChange = useCallback(
    (info: LanAccessInfo) => {
      if (info?.apiUrl) {
        setRuntimeApiUrl(resolveDesktopApiUrl(info.apiUrl));
      }
      let shouldReload = false;
      if (info?.uiUrl) {
        try {
          shouldReload = new URL(info.uiUrl).origin !== window.location.origin;
        } catch {
          shouldReload = false;
        }
      }
      if (shouldReload) {
        void refreshRedirectGuard({ lanInfo: info, suppressModal: true });
      } else {
        void refreshRedirectGuard({
          lanInfo: info,
          forceModal: true,
          reason: 'confirm',
          suppressModal: !canManageRedirect,
        });
      }
    },
    [refreshRedirectGuard, canManageRedirect],
  );

  const handleToggleFilters = useCallback(() => {
    setShowFilters((prev) => !prev);
  }, []);

  const handleOpenSetupGuide = useCallback(() => {
    setShowSetupGuide(true);
  }, []);

  const handleCredentialsSavedCallback = useCallback(() => {
    void handleCredentialsSaved();
  }, [handleCredentialsSaved]);

  const handleSwitchAccountCallback = useCallback(() => {
    void handleSwitchAccount();
  }, [handleSwitchAccount]);

  const handleLoginSuccessCallback = useCallback(() => {
    void handleLoginSuccess();
  }, [handleLoginSuccess]);

  useEffect(() => {
    if (currentView === 'details' && !detailsData) {
      navigate('home', undefined, { replace: true });
      return;
    }
    if (currentView === 'reader' && !readerData) {
      navigate('home', undefined, { replace: true });
    }
  }, [currentView, detailsData, readerData]);

  const navigateFromProfileMenu = (view: View) => {
    setShowProfileMenu(false);
    navigate(view);
  };

  const openSettingsAccount = () => {
    closeAuthMenus();
    openSettingsSection('account');
  };

  const openSetupGuideFromMenu = () => {
    closeAuthMenus();
    setShowSetupGuide(true);
  };

  const openRedirectFixFromLoginMenu = () => {
    setShowLoginMenu(false);
    openRedirectFix();
  };

  const handleMenuOAuthLogin = () => {
    setShowLoginMenu(false);
    if (loginBlocked) {
      openRedirectFix();
      return;
    }
    void handleOAuthLogin();
  };

  const handleMenuDemoLogin = () => {
    setShowLoginMenu(false);
    handleDemoLogin();
  };

  const navigateToLoginDetails = () => {
    setShowLoginMenu(false);
    navigate('login');
  };

  if (isVerifying) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center space-y-4">
        <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-gray-400 font-medium animate-pulse">Verifying with AniList...</p>
      </div>
    );
  }

  return (
    <AppShell isDesktop={isDesktop}>
      {/* Top Navigation Bar - Global - Hidden in Reader Mode */}
      {currentView !== 'reader' && (
        <TopNav
          navRef={navRef}
          isDesktop={isDesktop}
          tuckAway={isPhoneLayout && !anyMenuOpen && !showFilters}
          pageKey={`${currentView}:${detailsData?.id ?? ''}`}
        >
            {/* Grid Layout: [Left Content] [Search Bar] [Right Actions] */}
            <div className="flex flex-col gap-2 py-1.5 md:flex-row md:items-center md:gap-3 md:py-0 md:h-16">
              
              {/* Left Section: Logo & Links */}
              <TopNavPrimary
                back={<NavBack previousView={previousView} onBack={canGoBack ? handleBack : null} />}
                currentView={currentView}
                hasSearchQuery={Boolean(searchQuery)}
                onNavigateHome={() => goTo('home')}
                onNavigateRecommendations={() => navigate('recommendations')}
                onNavigateRecentReads={() => navigate('recent-reads')}
                onNavigateLibrary={() => navigate('library')}
              >
                <TopNavMobileActions
                  searchOpen={phoneSearch}
                  onToggleSearch={togglePhoneSearch}
                  user={user}
                  reducedMotion={Boolean(prefersReducedMotion)}
                  showNotifications={showNotifications}
                  showProfileMenu={showProfileMenu}
                  showLoginMenu={showLoginMenu}
                  syncLoading={syncLoading}
                  syncPending={syncPending}
                  loginBlocked={loginBlocked}
                  loginBlockMessage={loginBlockMessage}
                  canManageRedirect={canManageRedirect}
                  onToggleNotifications={() => setShowNotifications((prev) => !prev)}
                  onCloseNotifications={() => setShowNotifications(false)}
                  onSyncNow={handleSyncNow}
                  onToggleProfileMenu={() => setShowProfileMenu((prev) => !prev)}
                  onCloseProfileMenu={() => setShowProfileMenu(false)}
                  onToggleLoginMenu={() => setShowLoginMenu((prev) => !prev)}
                  onCloseLoginMenu={() => setShowLoginMenu(false)}
                  onNavigateLibrary={() => navigateFromProfileMenu('library')}
                  onNavigateRecentReads={() => navigateFromProfileMenu('recent-reads')}
                  onOpenSettingsAccount={openSettingsAccount}
                  onOpenSetupGuide={openSetupGuideFromMenu}
                  onSwitchAccount={() => {
                    void handleSwitchAccount();
                  }}
                  onLogout={handleLogout}
                  onOpenRedirectFix={openRedirectFixFromLoginMenu}
                  onOAuthLogin={handleMenuOAuthLogin}
                  onDemoLogin={handleMenuDemoLogin}
                  onNavigateLogin={navigateToLoginDetails}
                />
              </TopNavPrimary>

              {/* Center Section: Search Bar */}
              <GlobalSearchBar
                phoneOpen={phoneSearch}
                searchQuery={searchQuery}
                searchSource={searchSource}
                showSearchSourceMenu={showSearchSourceMenu}
                showFilters={showFilters}
                isFiltersDirty={isFiltersDirty}
                reducedMotion={Boolean(prefersReducedMotion)}
                providers={providerOptions.map((provider) => ({
                  id: provider.id,
                  shortLabel: provider.shortLabel,
                }))}
                experimentalProviders={experimentalProviderOptions.map((provider) => ({
                  id: provider.id,
                  shortLabel: provider.shortLabel,
                }))}
                onSearchSubmit={handleSearchSubmit}
                onSearchQueryChange={(query) => {
                  setSearchQuery(query);
                  if (currentView !== 'home') navigate('home', undefined, { replace: true });
                }}
                onSearchSourceChange={setSearchSource}
                onToggleSearchSourceMenu={() => setShowSearchSourceMenu((prev) => !prev)}
                onCloseSearchSourceMenu={() => setShowSearchSourceMenu(false)}
                onToggleFilters={() => setShowFilters((prev) => !prev)}
                onClearFilters={clearFilters}
              />

              {/* Right Section: Actions & Profile */}
              <TopNavActions
                user={user}
                theme={theme}
                prefersReducedMotion={Boolean(prefersReducedMotion)}
                baseThemes={baseThemes}
                customThemes={customThemes}
                activeCustomThemeId={activeCustomThemeId}
                themePrimaryColor={themeOverrides.primary}
                showThemeMenu={showThemeMenu}
                showNotifications={showNotifications}
                showProfileMenu={showProfileMenu}
                showLoginMenu={showLoginMenu}
                syncLoading={syncLoading}
                syncPending={syncPending}
                loginBlocked={loginBlocked}
                loginBlockMessage={loginBlockMessage}
                canManageRedirect={canManageRedirect}
                onToggleThemeMenu={() => setShowThemeMenu((prev) => !prev)}
                onCloseThemeMenu={() => setShowThemeMenu(false)}
                onSelectTheme={handleSelectTheme}
                onSelectCustomTheme={handleSelectCustomTheme}
                onToggleNotifications={() => setShowNotifications((prev) => !prev)}
                onCloseNotifications={() => setShowNotifications(false)}
                onSyncNow={handleSyncNow}
                onToggleProfileMenu={() => setShowProfileMenu((prev) => !prev)}
                onCloseProfileMenu={() => setShowProfileMenu(false)}
                onToggleLoginMenu={() => setShowLoginMenu((prev) => !prev)}
                onCloseLoginMenu={() => setShowLoginMenu(false)}
                onNavigateLibrary={() => navigateFromProfileMenu('library')}
                onNavigateRecentReads={() => navigateFromProfileMenu('recent-reads')}
                onOpenSettingsAccount={openSettingsAccount}
                onOpenSetupGuide={openSetupGuideFromMenu}
                onSwitchAccount={() => {
                  void handleSwitchAccount();
                }}
                onLogout={handleLogout}
                onOpenRedirectFix={openRedirectFixFromLoginMenu}
                onOAuthLogin={handleMenuOAuthLogin}
                onDemoLogin={handleMenuDemoLogin}
                onNavigateLogin={navigateToLoginDetails}
              />
            </div>

          <UpdateBanners
            updateStatus={updateStatus}
            showUpdateAvailableBanner={showUpdateAvailableBanner}
            showUpdateBanner={showUpdateBanner}
            onDismiss={dismissUpdateBanner}
            onInstall={installUpdate}
          />
          
          {/* Horizontal Filter Bar (Sticky below Nav) */}
          <div
            id="global-search-filters"
            data-open={showFilters ? 'true' : 'false'}
            aria-hidden={!showFilters}
            onTransitionEnd={(event) => {
              if (event.propertyName === 'grid-template-rows' && showFilters) {
                setFiltersOverflowVisible(true);
              }
            }}
            className={`filter-rail grid transition-[grid-template-rows,opacity] ${
              showFilters
                ? 'grid-rows-[1fr] opacity-100 border-t border-white/10'
                : 'grid-rows-[0fr] opacity-0 pointer-events-none border-t border-transparent'
            }`}
          >
            <div
              className={`min-h-0 ${
                showFilters && filtersOverflowVisible ? 'overflow-visible' : 'overflow-hidden'
              }`}
            >
              <div className="py-4">
                <SearchFilters
                  filters={filters}
                  onChange={setFilters}
                  availableGenres={AVAILABLE_GENRES}
                  sortOptions={isProviderSearch ? SORT_OPTIONS_PROVIDER : SORT_OPTIONS_ANILIST}
                  defaultSort={defaultSort}
                />
              </div>
            </div>
          </div>
        </TopNav>
      )}

      <AppMainContent
        isDesktop={isDesktop}
        currentView={currentView}
        detailsData={detailsData}
        readerData={readerData}
        user={user}
        searchQuery={searchQuery}
        filters={filters}
        searchSource={searchSource}
        settingsTargetSection={settingsTargetSection}
        settingsTargetNonce={settingsTargetNonce}
        loginBlocked={loginBlocked}
        loginBlockMessage={loginBlockMessage}
        canManageRedirect={canManageRedirect}
        navigate={navigate}
        onBack={handleBack}
        entrance={entrance}
        onToggleFilters={handleToggleFilters}
        onOpenSetupGuide={handleOpenSetupGuide}
        onCredentialsSaved={handleCredentialsSavedCallback}
        onSettingsLanChange={handleSettingsLanChange}
        onOpenRedirectFix={openRedirectFix}
        onEnsureRedirectReady={ensureRedirectReady}
        onSwitchAccount={handleSwitchAccountCallback}
        onLoginSuccess={handleLoginSuccessCallback}
      />

      <AnimatePresence>
        {isPhoneLayout && currentView !== 'reader' && (
          <PhoneDock
            key="dock"
            currentView={currentView}
            previousView={previousView}
            isDesktop={isDesktop}
            onSelect={goTo}
            onBack={canGoBack ? handleBack : null}
          />
        )}
      </AnimatePresence>

      <ScrollToTopButton isPhoneLayout={isPhoneLayout} currentView={currentView} />

      <LiquidOpticsFilter />
      <AppGlobalModals
        showSetupGuide={showSetupGuide}
        onCloseSetupGuide={() => setShowSetupGuide(false)}
        onSignedIn={handleLoginSuccess}
        showRedirectModal={showRedirectModal}
        expectedRedirectUri={redirectGuard?.expectedRedirectUri || getExpectedAniListRedirectUrl()}
        configuredRedirectUri={redirectGuard?.configuredRedirectUri}
        redirectModalReason={redirectModalReason}
        onCloseRedirectModal={closeRedirectModal}
        onConfirmRedirect={handleConfirmRedirect}
        onOpenRedirectSettings={() => {
          closeRedirectModal();
          openSettingsSection('account');
        }}
        onSaveRedirectUri={desktopApi.isAvailable ? handleSaveRedirectUri : undefined}
        restartPrompt={restartPrompt}
        onLaterRestart={() => setRestartPrompt(null)}
        onRestart={() => {
          setRestartPrompt(null);
          void desktopApi.restartApp();
        }}
      />
    </AppShell>
  );
};

const App: React.FC = () => {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domMax} strict>
        <ThemeProvider>
          <NotificationProvider>
            <AppContent />
          </NotificationProvider>
        </ThemeProvider>
      </LazyMotion>
    </MotionConfig>
  );
};

export default App;
