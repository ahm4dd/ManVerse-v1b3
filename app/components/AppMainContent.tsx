import React, { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PAGE_SCROLLER_ID } from '../lib/scroller';
import PageTransition from './PageTransition';
import type { PageEntrance } from '../hooks/useAppNavigation';
import type { SettingsSection } from '../pages/settings/config';
import type { FilterState } from './SearchFilters';
import type { Source } from '../lib/providers';
import type {
  DetailsViewData,
  NavOptions,
  ReaderViewData,
  View,
} from '../lib/navigation';
import type { LanAccessInfo } from '../lib/desktop';

/**
 * A page whose code loads on demand. Once it is here it renders at once, where a plain
 * `lazy` component would still show the loading state for a moment.
 */
function page<Props extends object>(load: () => Promise<{ default: React.ComponentType<Props> }>) {
  let ready: React.ComponentType<Props> | null = null;
  const fetchPage = () =>
    load().then((module) => {
      ready = module.default;
      return module;
    });
  const Waiting = lazy(fetchPage) as unknown as React.ComponentType<Props>;
  const Page: React.FC<Props> = (props) => {
    // Settled when the page mounts, so it never swaps underneath itself.
    const [Content] = useState<React.ComponentType<Props>>(() => ready ?? Waiting);
    return <Content {...props} />;
  };
  return Object.assign(Page, { fetchPage });
}

const Home = page(() => import('../pages/Home'));
const Details = page(() => import('../pages/Details'));
const Reader = page(() => import('../pages/Reader'));
const Login = lazy(() => import('../pages/Login'));
const Library = page(() => import('../pages/Library'));
const Recommendations = page(() => import('../pages/Recommendations'));
const RecentReads = page(() => import('../pages/RecentReads'));
const Settings = page(() => import('../pages/Settings'));

/** Fetches every page's code once the app is idle, so no navigation waits on it. */
export function preloadPages(): () => void {
  if (typeof window === 'undefined') return () => {};
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  if (saveData) return () => {};

  const isCoarsePointer = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const targets = isCoarsePointer
    ? [Details, Reader]
    : [Details, Library, RecentReads, Recommendations, Reader, Settings, Home];

  const loadAll = () => {
    for (const { fetchPage } of targets) {
      fetchPage().catch(() => {
        // The page loads again when it is opened.
      });
    }
  };

  const idleWindow = window as Window & {
    requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof idleWindow.requestIdleCallback === 'function') {
    const id = idleWindow.requestIdleCallback(loadAll, { timeout: 1500 });
    return () => idleWindow.cancelIdleCallback?.(id);
  }
  const timer = window.setTimeout(loadAll, 1500);
  return () => window.clearTimeout(timer);
}

type AppMainUser = {
  id?: number;
  name?: string;
  about?: string | null;
  bannerImage?: string | null;
  avatar?: {
    large?: string;
  };
} | null;

interface AppMainContentProps {
  isDesktop: boolean;
  currentView: View;
  entrance: PageEntrance;
  detailsData: DetailsViewData | null;
  readerData: ReaderViewData | null;
  user: AppMainUser;
  searchQuery: string;
  filters: FilterState;
  searchSource: Source;
  settingsTargetSection: SettingsSection | null;
  settingsTargetNonce: number;
  loginBlocked: boolean;
  loginBlockMessage: string | null;
  canManageRedirect: boolean;
  navigate: (view: View, data?: unknown, options?: NavOptions) => void;
  onBack: () => void;
  onToggleFilters: () => void;
  onOpenSetupGuide: () => void;
  onCredentialsSaved: () => void;
  onSettingsLanChange: (info: LanAccessInfo) => void;
  onOpenRedirectFix: () => void;
  onEnsureRedirectReady: () => Promise<boolean>;
  onSwitchAccount: () => void;
  onLoginSuccess: () => void;
}

const PRIMARY_VIEWS: ReadonlyArray<View> = ['home', 'library', 'recommendations', 'recent-reads'];

const isPrimaryView = (view: View): boolean => PRIMARY_VIEWS.includes(view);

const ViewLoadingState: React.FC = () => (
  <div className="min-h-[50vh] flex items-center justify-center">
    <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin" />
  </div>
);

const AppMainContent: React.FC<AppMainContentProps> = ({
  isDesktop,
  currentView,
  entrance,
  detailsData,
  readerData,
  user,
  searchQuery,
  filters,
  searchSource,
  settingsTargetSection,
  settingsTargetNonce,
  loginBlocked,
  loginBlockMessage,
  canManageRedirect,
  navigate,
  onBack,
  onToggleFilters,
  onOpenSetupGuide,
  onCredentialsSaved,
  onSettingsLanChange,
  onOpenRedirectFix,
  onEnsureRedirectReady,
  onSwitchAccount,
  onLoginSuccess,
}) => {
  const frame = useRef<HTMLElement>(null);
  const [visitedPrimaryViews, setVisitedPrimaryViews] = useState<Set<View>>(() => new Set(['home']));

  useLayoutEffect(() => {
    if (!isPrimaryView(currentView)) return;
    setVisitedPrimaryViews((prev) => {
      if (prev.has(currentView)) return prev;
      const next = new Set(prev);
      next.add(currentView);
      return next;
    });
  }, [currentView]);

  const isPrimaryVisited = (view: View): boolean =>
    currentView === view || visitedPrimaryViews.has(view);

  // The arrow and page keys scroll whatever has focus, and a new page starts without any.
  useEffect(() => {
    if (isDesktop && document.activeElement === document.body) frame.current?.focus({ preventScroll: true });
  }, [isDesktop, currentView, detailsData?.id]);

  return (
    <main
      id={isDesktop ? PAGE_SCROLLER_ID : undefined}
      ref={frame}
      tabIndex={isDesktop ? -1 : undefined}
      className={
        isDesktop
          ? 'h-full overflow-y-scroll overflow-x-hidden outline-none'
          : 'min-w-0 w-full flex-1 overflow-x-clip'
      }
      style={
        isDesktop
          ? ({
              '--app-height': `calc(100dvh - 2.25rem - ${
                currentView === 'reader' ? '0px' : 'var(--nav-height, 0px)'
              })`,
              paddingTop: currentView === 'reader' ? '0px' : 'var(--nav-height, 0px)',
              paddingBottom: currentView === 'reader' ? '0px' : 'var(--dock-space)',
            } as React.CSSProperties)
          : {
              paddingTop:
                currentView === 'reader' ? '0px' : 'var(--nav-height, var(--safe-top))',
              paddingBottom:
                currentView === 'reader' ? '0px' : 'calc(var(--safe-bottom) + var(--dock-space))',
              paddingLeft:
                currentView === 'reader' ? '0px' : 'var(--safe-left)',
              paddingRight:
                currentView === 'reader' ? '0px' : 'var(--safe-right)',
            }
      }
    >
      <Suspense fallback={<ViewLoadingState />}>
          {isPrimaryVisited('home') && (
            <div key="keep-home" hidden={currentView !== 'home'} aria-hidden={currentView !== 'home'}>
              <PageTransition entrance={currentView === 'home' ? entrance : 'still'}>
                <Home
                  onNavigate={navigate}
                  user={user}
                  globalSearchQuery={searchQuery}
                  globalFilters={filters}
                  globalSearchSource={searchSource}
                  toggleFilters={onToggleFilters}
                  active={currentView === 'home'}
                />
              </PageTransition>
            </div>
          )}

          {isPrimaryVisited('library') && (
            <div key="keep-library" hidden={currentView !== 'library'} aria-hidden={currentView !== 'library'}>
              <PageTransition entrance={currentView === 'library' ? entrance : 'still'}>
                <Library onNavigate={navigate} user={user} />
              </PageTransition>
            </div>
          )}

          {isPrimaryVisited('recommendations') && (
            <div
              key="keep-recommendations"
              hidden={currentView !== 'recommendations'}
              aria-hidden={currentView !== 'recommendations'}
            >
              <PageTransition entrance={currentView === 'recommendations' ? entrance : 'still'}>
                <Recommendations onNavigate={navigate} user={user} />
              </PageTransition>
            </div>
          )}

          {isPrimaryVisited('recent-reads') && (
            <div
              key="keep-recent-reads"
              hidden={currentView !== 'recent-reads'}
              aria-hidden={currentView !== 'recent-reads'}
            >
              <PageTransition entrance={currentView === 'recent-reads' ? entrance : 'still'}>
                <RecentReads onNavigate={navigate} user={user} active={currentView === 'recent-reads'} />
              </PageTransition>
            </div>
          )}

          {currentView === 'settings' && (
            <PageTransition key="settings" entrance={entrance}>
              <Settings
                onBack={onBack}
                onOpenSetup={onOpenSetupGuide}
                initialSection={settingsTargetSection ?? undefined}
                sectionRequestId={settingsTargetNonce}
                onCredentialsSaved={onCredentialsSaved}
                onLanChange={onSettingsLanChange}
              />
            </PageTransition>
          )}

          {currentView === 'details' && detailsData && (
            <PageTransition key={`details-${detailsData.id}`} entrance={entrance}>
              <Details
                key={detailsData.id}
                seriesId={detailsData.id}
                source={detailsData.source}
                onNavigate={navigate}
                onBack={onBack}
                user={user}
              />
            </PageTransition>
          )}

          {currentView === 'reader' && readerData && (
            <PageTransition key="reader" entrance="still">
              <Reader
                data={readerData}
                onBack={onBack}
                onNavigate={navigate}
              />
            </PageTransition>
          )}

          {currentView === 'login' && (
            <PageTransition key="login" entrance={entrance}>
              <Login
                onLoginSuccess={onLoginSuccess}
                onOpenSetup={onOpenSetupGuide}
                loginBlocked={loginBlocked}
                loginBlockMessage={loginBlockMessage}
                onFixRedirect={canManageRedirect ? onOpenRedirectFix : undefined}
                onEnsureRedirect={onEnsureRedirectReady}
                onSwitchAccount={onSwitchAccount}
              />
            </PageTransition>
          )}
      </Suspense>
    </main>
  );
};

export default React.memo(AppMainContent);
