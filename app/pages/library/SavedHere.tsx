import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { anilistApi } from '../../lib/anilist';
import { hasDeviceSession } from '../../lib/api-client';
import type { LibraryCollection, LibraryEntry } from './types';

const SETTLED_KEY = 'manverse_saved_here_settled';

const readSettled = (): number[] => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SETTLED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === 'number') : [];
  } catch {
    // Unreadable: offering again is harmless.
    return [];
  }
};

interface SavedHereProps {
  /** What the connected account already has. */
  entries: LibraryEntry[];
  onAdded: () => void;
}

/**
 * Series saved before an AniList account was connected. They stay on this device; adding
 * them to the account changes the reader's AniList profile, so it only happens when asked.
 */
const SavedHere: React.FC<SavedHereProps> = ({ entries, onAdded }) => {
  const [settled, setSettled] = useState(readSettled);
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const saved = useQuery({
    queryKey: ['device-library'],
    enabled: hasDeviceSession(),
    queryFn: async ({ signal }) => (await anilistApi.getDeviceLibrary({ signal })) as LibraryCollection,
  });

  const skip = new Set([...settled, ...entries.map((entry) => entry.media.id)]);
  const missing = (saved.data?.lists ?? [])
    .flatMap((list) => list.entries)
    .filter((entry) => !skip.has(entry.media.id));

  if (!progress && missing.length === 0) return null;

  const settle = (ids: number[]) => {
    const next = [...new Set([...readSettled(), ...ids])];
    try {
      localStorage.setItem(SETTLED_KEY, JSON.stringify(next));
    } catch {
      // Storage is full or blocked: the question comes back next time.
    }
    setSettled(next);
  };

  const add = async () => {
    const queue = missing;
    const added: number[] = [];
    setFailed(false);
    for (const [index, entry] of queue.entries()) {
      setProgress({ done: index, of: queue.length });
      const ok = await anilistApi.updateEntry({
        mediaId: entry.media.id,
        status: entry.status,
        progress: entry.progress ?? 0,
        ...(entry.score ? { score: entry.score } : {}),
        ...(entry.notes ? { notes: entry.notes } : {}),
      });
      if (ok) added.push(entry.media.id);
    }
    settle(added);
    setFailed(added.length < queue.length);
    setProgress(null);
    onAdded();
  };

  const count = missing.length === 1 ? '1 series' : `${missing.length} series`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 pt-6 md:px-8" role="status">
      <p className="text-[0.9375rem] text-gray-300">
        {progress
          ? `Adding ${progress.done + 1} of ${progress.of} to AniList...`
          : failed
            ? `${count} could not be added to AniList.`
            : `${count} you saved on this device ${missing.length === 1 ? 'is' : 'are'} not on AniList.`}
      </p>
      {!progress && (
        <div className="flex gap-2">
          <button type="button" onClick={() => void add()} className="btn btn-primary">
            {failed ? 'Try again' : 'Add to AniList'}
          </button>
          <button type="button" onClick={() => settle(missing.map((entry) => entry.media.id))} className="btn btn-quiet">
            Not now
          </button>
        </div>
      )}
    </div>
  );
};

export default SavedHere;
