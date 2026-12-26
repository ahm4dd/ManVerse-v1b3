import React from 'react';
import AniListConnect from './AniListConnect';
import AniListRedirectModal from './AniListRedirectModal';
import RestartPromptModal from './RestartPromptModal';
import type { RedirectModalReason } from '../hooks/useRedirectGuard';

type RestartPrompt = {
  title: string;
  description: string;
};

type SaveRedirectUri = (value: string) => Promise<{ ok: boolean; message?: string }>;

interface AppGlobalModalsProps {
  showSetupGuide: boolean;
  onCloseSetupGuide: () => void;
  onSignedIn: () => void | Promise<void>;
  showRedirectModal: boolean;
  expectedRedirectUri: string;
  configuredRedirectUri: string | null | undefined;
  redirectModalReason: RedirectModalReason;
  onCloseRedirectModal: () => void;
  onConfirmRedirect: () => Promise<void>;
  onOpenRedirectSettings: () => void;
  onSaveRedirectUri?: SaveRedirectUri;
  restartPrompt: RestartPrompt | null;
  onLaterRestart: () => void;
  onRestart: () => void;
}

const AppGlobalModals: React.FC<AppGlobalModalsProps> = ({
  showSetupGuide,
  onCloseSetupGuide,
  onSignedIn,
  showRedirectModal,
  expectedRedirectUri,
  configuredRedirectUri,
  redirectModalReason,
  onCloseRedirectModal,
  onConfirmRedirect,
  onOpenRedirectSettings,
  onSaveRedirectUri,
  restartPrompt,
  onLaterRestart,
  onRestart,
}) => {
  return (
    <>
      <AniListConnect open={showSetupGuide} onClose={onCloseSetupGuide} onSignedIn={onSignedIn} />
      <AniListRedirectModal
        open={showRedirectModal}
        expectedRedirectUri={expectedRedirectUri}
        configuredRedirectUri={configuredRedirectUri}
        reason={redirectModalReason}
        onClose={onCloseRedirectModal}
        onConfirm={onConfirmRedirect}
        onOpenSettings={onOpenRedirectSettings}
        onSaveRedirectUri={onSaveRedirectUri}
      />
      <RestartPromptModal
        open={Boolean(restartPrompt)}
        title={restartPrompt?.title || 'Restart required'}
        description={restartPrompt?.description || ''}
        onLater={onLaterRestart}
        onRestart={onRestart}
      />
    </>
  );
};

export default AppGlobalModals;
