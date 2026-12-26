import React, { useMemo } from 'react';
import { allProviderOptions, type ProviderType } from '../lib/providers';
import type { ScraperLogHealth, ScraperQueueSnapshot } from '../types';
import { deriveProviderHealth, type ProviderHealthStatus } from '../lib/provider-health';

type ProviderHealthItem = {
  provider: ProviderType;
  label: string;
  status: ProviderHealthStatus;
  detail: string;
};

type ProviderHealthPanelProps = {
  health: ScraperLogHealth | null;
  queue: ScraperQueueSnapshot | null;
  className?: string;
};

const toneDotClasses: Record<ProviderHealthStatus, string> = {
  stable: 'bg-emerald-400',
  busy: 'bg-amber-400',
  degraded: 'bg-orange-400',
  blocked: 'bg-red-400',
  rate_limited: 'bg-amber-400',
  unknown: 'bg-gray-500',
};

const statusLabels: Record<ProviderHealthStatus, string> = {
  stable: 'Stable',
  busy: 'Busy',
  degraded: 'Degraded',
  blocked: 'Blocked',
  rate_limited: 'Rate limited',
  unknown: 'Unknown',
};

const ProviderHealthPanel: React.FC<ProviderHealthPanelProps> = ({
  health,
  queue,
  className,
}) => {
  const items = useMemo<ProviderHealthItem[]>(() => {
    return allProviderOptions.map((provider) => {
      const summary = deriveProviderHealth(provider.id, health, queue);
      return {
        provider: provider.id,
        label: provider.label,
        status: summary.status,
        detail: summary.detail,
      };
    });
  }, [health, queue]);

  return (
    <div
      className={`rounded-2xl border border-white/10 bg-surfaceHighlight/30 p-5 ${className ?? ''}`}
    >
      <div className="flex flex-col gap-1">
        <div className="text-xs font-semibold  text-gray-400">
          Provider status
        </div>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((item) => (
          <div
            key={item.provider}
            className="rounded-xl border border-white/10 bg-white/5 px-3 py-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-sm font-semibold text-white">{item.label}</span>
              <span className="shrink-0 text-[10px] font-bold text-gray-300">
                {statusLabels[item.status]}
              </span>
            </div>
            <div className="mt-1 flex items-start gap-2 text-xs text-gray-400">
              <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${toneDotClasses[item.status]}`} />
              <span className="min-w-0 break-words">{item.detail}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default ProviderHealthPanel;
