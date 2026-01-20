import React, { useMemo } from 'react';
import { allProviderOptions, type ProviderType } from '../lib/providers';
import type { ScraperLogHealth, ScraperQueueSnapshot } from '../types';
import { getProviderErrorInfo } from '../lib/provider-status';

type ProviderHealthStatus =
  | 'stable'
  | 'busy'
  | 'degraded'
  | 'blocked'
  | 'rate_limited'
  | 'unknown';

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
  showTagline?: boolean;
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

const RECENT_ERROR_MINUTES = 12;
const DEGRADED_FAILURE_RATE = 0.35;
const MIN_SAMPLES = 4;
const SLOW_AVG_MS = 6000;

const isRecent = (timestamp?: string, minutes = RECENT_ERROR_MINUTES) => {
  if (!timestamp) return false;
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) return false;
  return Date.now() - parsed < minutes * 60 * 1000;
};

const ProviderHealthPanel: React.FC<ProviderHealthPanelProps> = ({
  health,
  queue,
  className,
  showTagline = true,
}) => {
  const items = useMemo<ProviderHealthItem[]>(() => {
    const healthMap = new Map<ProviderType, ScraperLogHealth['providers'][number]>();
    health?.providers.forEach((provider) => {
      healthMap.set(provider.provider, provider);
    });

    const queueMap = new Map<ProviderType, ScraperQueueSnapshot['status']['providers'][number]>();
    queue?.status.providers.forEach((provider) => {
      queueMap.set(provider.provider, provider);
    });

    const queueEnabled = queue?.limits.enabled ?? false;

    return allProviderOptions.map((provider) => {
      const entry = healthMap.get(provider.id);
      const queueEntry = queueMap.get(provider.id);
      const total = entry?.total ?? 0;
      const failed = entry?.failed ?? 0;
      const avgDuration = entry?.avgDurationMs ?? 0;
      const lastError = entry?.lastError;
      const recentError = isRecent(lastError?.at);
      const errorInfo = lastError
        ? getProviderErrorInfo({ message: lastError.message, code: lastError.code })
        : null;

      const failureRate = total > 0 ? failed / total : 0;
      const highFailureRate = total >= MIN_SAMPLES && failureRate >= DEGRADED_FAILURE_RATE;
      const slowResponses = total >= MIN_SAMPLES && avgDuration >= SLOW_AVG_MS;

      const providerBusy =
        queueEnabled &&
        queueEntry &&
        (queueEntry.active >= queueEntry.limit || queueEntry.queued > 0);

      let status: ProviderHealthStatus = 'unknown';
      let detail = 'Collecting data.';

      if (recentError && errorInfo?.tone === 'blocked') {
        status = 'blocked';
        detail = 'Access blocked recently.';
      } else if (recentError && errorInfo?.tone === 'rate') {
        status = 'rate_limited';
        detail = 'Requests are being throttled.';
      } else if (recentError) {
        status = 'degraded';
        detail = errorInfo?.tone === 'timeout' ? 'Recent timeouts detected.' : 'Recent errors detected.';
      } else if (highFailureRate) {
        status = 'degraded';
        detail = `Errors ${failed}/${total}.`;
      } else if (slowResponses) {
        status = 'degraded';
        detail = `Slow responses (~${Math.round(avgDuration)}ms).`;
      } else if (providerBusy) {
        status = 'busy';
        detail = `Queue: ${queueEntry?.active ?? 0} active, ${queueEntry?.queued ?? 0} waiting.`;
      } else if (total > 0) {
        status = 'stable';
        detail = avgDuration
          ? `${Math.max(total - failed, 0)}/${total} OK · Avg ${Math.round(avgDuration)}ms.`
          : `${Math.max(total - failed, 0)}/${total} OK.`;
      }

      return {
        provider: provider.id,
        label: provider.label,
        status,
        detail,
      };
    });
  }, [health, queue]);

  return (
    <div
      className={`rounded-2xl border border-white/10 bg-surfaceHighlight/30 p-5 ${className ?? ''}`}
    >
      <div className="flex flex-col gap-1">
        <div className="text-xs font-semibold uppercase tracking-[0.2em] text-gray-400">
          Provider status
        </div>
        {showTagline && (
          <div className="text-xs text-gray-500">
            We chase nothing but reliability, accuracy, and speed. To us the most important thing is
            achieving the best, most convenient UX!
          </div>
        )}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {items.map((item) => (
          <div
            key={item.provider}
            className="rounded-xl border border-white/10 bg-white/5 px-3 py-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-white">{item.label}</span>
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-300">
                {statusLabels[item.status]}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs text-gray-400">
              <span className={`h-2 w-2 rounded-full ${toneDotClasses[item.status]}`} />
              <span>{item.detail}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default ProviderHealthPanel;
