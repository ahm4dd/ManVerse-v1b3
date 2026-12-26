import type { ProviderType } from '@manverse/core';
import {
  getProviderReleaseState,
  listReadingProviderEntries,
  upsertProviderReleaseState,
} from '@manverse/database';
import { parseChapterNumber } from '@manverse/scrapers';
import { ScraperService } from './scraper-service.ts';

export interface ChapterReleaseUpdate {
  anilistId: number;
  provider: string;
  providerId: string;
  providerMangaId: number;
  seriesTitle: string | null;
  chapterNumber: string;
  chapterTitle: string | null;
  releaseDate: string | null;
}

const DEFAULT_STATUS = 'CURRENT';
const MAX_CONCURRENCY = 2;
const MIN_CHECK_INTERVAL_MS = 5 * 60 * 1000;
// One check must answer well inside the server's and the desktop's request timeouts.
const CHECK_BUDGET_MS = 60 * 1000;
const ENTRY_TIMEOUT_MS = 45 * 1000;

function parseChapterValue(value: string | null | undefined): number | null {
  if (!value) return null;
  const extracted = parseChapterNumber(value);
  if (!extracted) return null;
  const parsed = Number.parseFloat(extracted);
  return Number.isFinite(parsed) ? parsed : null;
}

function pickLatestChapter(
  chapters: Array<Record<string, unknown>>,
): (Record<string, unknown> & { _value: number | null }) | null {
  if (!chapters.length) return null;
  const enriched: Array<Record<string, unknown> & { _value: number | null }> = chapters.map(
    (chapter) => ({
      ...chapter,
      _value: parseChapterValue((chapter.chapterNumber as string | undefined) ?? ''),
    }),
  );
  const withNumbers = enriched.filter((chapter) => chapter._value !== null);
  if (withNumbers.length) {
    return withNumbers.sort((a, b) => (b._value ?? 0) - (a._value ?? 0))[0];
  }
  return enriched[0];
}

export class NotifierService {
  private scraper: Pick<ScraperService, 'getSeriesDetails'>;
  private inFlight: Promise<ChapterReleaseUpdate[]> | null = null;
  private lastCheckAt = 0;

  constructor(scraper: Pick<ScraperService, 'getSeriesDetails'> = new ScraperService()) {
    this.scraper = scraper;
  }

  private async checkEntry(
    entry: ReturnType<typeof listReadingProviderEntries>[number],
    signal?: AbortSignal,
  ): Promise<ChapterReleaseUpdate | null> {
    const provider = entry.provider as ProviderType;
    if (!provider || !entry.providerId) return null;

    const details = await this.scraper.getSeriesDetails(entry.providerId, provider, {
      refresh: true,
      signal,
    });
    const latest = pickLatestChapter(details.chapters ?? []);
    if (!latest) return null;

    const latestNumber = (latest.chapterNumber as string | undefined) ?? '';
    const latestTitle = (latest.chapterTitle as string | undefined) ?? null;
    const latestDate = (latest.releaseDate as string | undefined) ?? null;

    const previous = getProviderReleaseState(entry.providerMangaId);
    const latestValue = parseChapterValue(latestNumber);
    const previousValue = parseChapterValue(previous?.last_chapter ?? null);

    // The first look only records where the series stands; nothing is "new" yet.
    const hasChange = !previous?.last_chapter
      ? false
      : latestValue !== null && previousValue !== null
        ? latestValue > previousValue
        : latestNumber !== previous.last_chapter;

    const now = Math.floor(Date.now() / 1000);
    upsertProviderReleaseState({
      providerMangaId: entry.providerMangaId,
      // Keep the highest seen: a source dropping a chapter must not announce it again later.
      lastChapter:
        previousValue !== null && latestValue !== null && latestValue < previousValue
          ? previous?.last_chapter
          : latestNumber || previous?.last_chapter || null,
      lastTitle: latestTitle ?? previous?.last_title ?? null,
      lastCheckedAt: now,
      lastSeenAt: hasChange ? now : (previous?.last_seen_at ?? now),
    });

    if (!hasChange) return null;

    return {
      anilistId: entry.anilistId,
      provider: entry.provider,
      providerId: entry.providerId,
      providerMangaId: entry.providerMangaId,
      seriesTitle: entry.seriesTitle,
      chapterNumber: latestNumber,
      chapterTitle: latestTitle,
      releaseDate: latestDate,
    };
  }

  async checkReadingUpdates(
    status: string = DEFAULT_STATUS,
    options?: { userId?: string; force?: boolean },
  ): Promise<ChapterReleaseUpdate[]> {
    if (this.inFlight) {
      return this.inFlight;
    }

    if (!options?.force && Date.now() - this.lastCheckAt < MIN_CHECK_INTERVAL_MS) {
      // Already reported by that run; returning them again would notify twice.
      return [];
    }

    const run = async (): Promise<ChapterReleaseUpdate[]> => {
      const entries = listReadingProviderEntries(status, options?.userId);
      if (entries.length === 0) {
        this.lastCheckAt = Date.now();
        return [];
      }

      // Longest unchecked first, so a big list is covered over several runs.
      const lastChecked = new Map(
        entries.map((entry) => [
          entry.providerMangaId,
          getProviderReleaseState(entry.providerMangaId)?.last_checked_at ?? 0,
        ]),
      );
      entries.sort(
        (a, b) =>
          (lastChecked.get(a.providerMangaId) ?? 0) - (lastChecked.get(b.providerMangaId) ?? 0),
      );

      const deadline = Date.now() + CHECK_BUDGET_MS;
      const updates: ChapterReleaseUpdate[] = [];
      for (let i = 0; i < entries.length; i += MAX_CONCURRENCY) {
        if (Date.now() >= deadline) break;
        const batch = entries.slice(i, i + MAX_CONCURRENCY);
        const results = await Promise.allSettled(
          batch.map((entry) => this.checkEntry(entry, AbortSignal.timeout(ENTRY_TIMEOUT_MS))),
        );
        for (const result of results) {
          if (result.status === 'fulfilled' && result.value) {
            updates.push(result.value);
          }
        }
      }

      this.lastCheckAt = Date.now();
      return updates;
    };

    this.inFlight = run().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }
}
