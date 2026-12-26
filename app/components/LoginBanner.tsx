import React, { useState } from 'react';
import { anilistApi } from '../lib/anilist';
import { desktopApi } from '../lib/desktop';
import {
  isOAuthLoopbackBlockedOnRemoteWeb,
  openConnectSheet,
  openLoginPairing,
  startAniListSignIn,
} from '../lib/connect';
import { XIcon } from './Icons';

interface LoginBannerProps {
  onOpenPairing?: () => void;
}

const LoginBanner: React.FC<LoginBannerProps> = ({ onOpenPairing }) => {
  const [visible, setVisible] = useState(true);
  const [connecting, setConnecting] = useState(false);

  if (!visible) return null;

  const handleConnect = async () => {
    if (desktopApi.isAvailable) {
      await startAniListSignIn();
      return;
    }
    setConnecting(true);
    try {
      const status = await anilistApi.getCredentialStatus();
      if (!status?.configured) {
        openConnectSheet();
        return;
      }
      if (isOAuthLoopbackBlockedOnRemoteWeb(status)) {
        if (onOpenPairing) {
          onOpenPairing();
        } else {
          openLoginPairing();
        }
        return;
      }
      await startAniListSignIn();
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className="card flex flex-col items-center justify-between gap-4 p-4 sm:flex-row sm:pl-5">
      <div className="text-center sm:text-left">
        <h3 className="text-sm font-semibold text-white">Keep your place everywhere</h3>
        <p className="text-sm text-gray-400">
          Connect AniList and your lists and chapters stay in step.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={connecting}
          onClick={() => void handleConnect()}
          className="btn btn-primary disabled:opacity-60"
        >
          {connecting ? 'Checking...' : 'Connect AniList'}
        </button>
        <button
          type="button"
          onClick={() => setVisible(false)}
          aria-label="Dismiss"
          className="btn btn-quiet w-10 px-0"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

export default LoginBanner;
