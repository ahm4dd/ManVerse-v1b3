import React, { useEffect, useState } from 'react';
import logoUrl from '../assets/logo.png';
import { desktopApi } from '../lib/desktop';

const DesktopTitleBar: React.FC = () => {
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFocused, setIsFocused] = useState(true);

  useEffect(() => {
    if (!desktopApi.isAvailable) return;
    desktopApi.getWindowState?.().then((state) => {
      if (state) setIsMaximized(state.isMaximized);
    });
    const unsubscribeState = desktopApi.onWindowState?.((state) => {
      setIsMaximized(state.isMaximized);
    });
    const unsubscribeFocus = desktopApi.onWindowFocus?.((focused) => {
      setIsFocused(focused);
    });
    return () => {
      unsubscribeState?.();
      unsubscribeFocus?.();
    };
  }, []);

  const isMac = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac');

  if (!desktopApi.isAvailable || isMac) {
    return null;
  }

  return (
    <div
      data-tauri-drag-region
      className="relative z-[80] h-9 flex-none bg-background border-b border-white/5 flex items-center justify-between px-3 select-none"
    >
      <div
        data-tauri-drag-region
        className={`flex items-center gap-2 text-xs font-semibold text-gray-400 tracking-wide transition-opacity duration-150 ${
          isFocused ? 'opacity-100' : 'opacity-60'
        }`}
      >
        <img
          src={logoUrl}
          alt="ManVerse"
          data-tauri-drag-region="false"
          className="w-4 h-4 rounded-sm object-contain"
        />
        <span data-tauri-drag-region>ManVerse</span>
      </div>

      <div
        data-tauri-drag-region="false"
        className={`flex items-center gap-1 transition-opacity duration-150 ${
          isFocused ? 'opacity-100' : 'opacity-60'
        }`}
      >
        <button
          onClick={() => desktopApi.minimizeWindow?.()}
          className="h-6 w-10 rounded-md text-gray-300 hover:bg-white/10 transition-colors flex items-center justify-center"
          aria-label="Minimize"
        >
          <span className="w-3.5 h-[2px] bg-current" />
        </button>
        <button
          onClick={() => desktopApi.toggleMaximize?.()}
          className="h-6 w-10 rounded-md text-gray-300 hover:bg-white/10 transition-colors flex items-center justify-center"
          aria-label={isMaximized ? 'Restore' : 'Maximize'}
        >
          <span
            className={`w-3.5 h-3.5 border border-current ${
              isMaximized ? 'translate-y-[1px] translate-x-[1px]' : ''
            }`}
          />
        </button>
        <button
          onClick={() => desktopApi.closeWindow?.()}
          className="h-6 w-10 rounded-md text-gray-300 hover:bg-red-500/80 hover:text-white transition-colors flex items-center justify-center"
          aria-label="Close"
        >
          <span className="text-[18px] font-semibold leading-none translate-y-[-1px]">×</span>
        </button>
      </div>
    </div>
  );
};

export default DesktopTitleBar;
