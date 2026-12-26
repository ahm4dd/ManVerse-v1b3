import React from 'react';
import type { UpdateStatus as DesktopUpdateStatus } from '../lib/desktop';

type UpdateStatus = Partial<DesktopUpdateStatus> | null;

interface UpdateBannersProps {
  updateStatus: UpdateStatus;
  showUpdateAvailableBanner: boolean;
  showUpdateBanner: boolean;
  onDismiss: () => void;
  onInstall: () => void;
}

const UpdateBanners: React.FC<UpdateBannersProps> = ({
  updateStatus,
  showUpdateAvailableBanner,
  showUpdateBanner,
  onDismiss,
  onInstall,
}) => {
  return (
    <>
      {showUpdateAvailableBanner && (
        <div className="border-t border-white/10 bg-white/5">
          <div className="max-w-[1800px] mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-gray-200">
              <span className="font-semibold text-white">Update available.</span>
              <span className="text-gray-400 ml-2">
                {updateStatus?.version
                  ? `Version ${updateStatus.version} is downloading in the background.`
                  : 'A new version is downloading in the background.'}
              </span>
            </div>
            <button
              onClick={onDismiss}
              className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {showUpdateBanner && (
        <div className="border-t border-white/10 bg-primary/10">
          <div className="max-w-[1800px] mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-gray-200">
              <span className="font-semibold text-white">Update ready.</span>
              <span className="text-gray-400 ml-2">
                {updateStatus?.version
                  ? `Version ${updateStatus.version} is ready to install.`
                  : 'A new version is ready to install.'}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={onInstall}
                className="btn btn-primary min-h-0 h-9 px-3.5 text-xs"
              >
                Restart now
              </button>
              <button
                onClick={onDismiss}
                className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
              >
                Later
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default UpdateBanners;
