import React from 'react';
import { XIcon } from './Icons';

interface RestartPromptModalProps {
  open: boolean;
  title: string;
  description: string;
  onRestart: () => void;
  onLater: () => void;
}

const RestartPromptModal: React.FC<RestartPromptModalProps> = ({
  open,
  title,
  description,
  onRestart,
  onLater,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center px-4 py-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onLater} />
      <div className="sheet relative w-full max-w-lg overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div>
            <p className="text-[11px]  text-gray-500">Restart required</p>
            <h2 className="text-xl font-bold text-white">{title}</h2>
          </div>
          <button
            onClick={onLater}
            className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/5 transition"
          >
            <XIcon className="w-5 h-5" />
          </button>
        </div>

        <div className="px-6 py-6 space-y-4">
          <p className="text-sm text-gray-300">{description}</p>
          <div className="card !rounded-2xl px-4 py-3 text-xs text-gray-400">
            The app will relaunch and you can continue signing in right away.
          </div>
        </div>

        <div className="px-6 py-4 border-t border-white/10 flex items-center justify-end gap-3">
          <button
            onClick={onLater}
            className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
          >
            Later
          </button>
          <button
            onClick={onRestart}
            className="btn btn-primary min-h-0 h-9 px-3.5 text-xs"
          >
            Restart now
          </button>
        </div>
      </div>
    </div>
  );
};

export default RestartPromptModal;
