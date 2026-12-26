import React from 'react';
import DesktopTitleBar from './DesktopTitleBar';

interface AppShellProps {
  isDesktop: boolean;
  children: React.ReactNode;
}

const AppShell: React.FC<AppShellProps> = ({ isDesktop, children }) => {
  const theme = 'app-canvas bg-background text-white font-sans selection:bg-primary/30 flex flex-col';

  if (isDesktop) {
    // The title bar and navigation sit outside the part that scrolls (lib/scroller.ts).
    // `clip`, because focus moving to something off screen can still scroll a `hidden` box.
    return (
      <div className={`${theme} h-[100dvh] overflow-clip`}>
        <DesktopTitleBar />
        <div className="relative min-h-0 flex-1">{children}</div>
      </div>
    );
  }

  return (
    <div
      className={`${theme} min-h-app`}
      style={{
        minHeight: 'var(--app-height)',
      }}
    >
      <div className="relative z-[1] flex min-h-[inherit] w-full min-w-0 flex-col">{children}</div>
    </div>
  );
};

export default AppShell;
