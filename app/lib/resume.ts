import { api } from './api';
import { Providers, isProviderSource } from './providers';
import { parseChapterNumber } from '../pages/home/utils';
import type { ContinueItem } from '../pages/home/types';
import type { View } from './navigation';

type Navigate = (view: View, data?: unknown) => void;

export function openSeries(item: ContinueItem, navigate: Navigate): void {
  const anilistId = item.anilistId || (/^\d+$/.test(item.id) ? item.id : undefined);
  navigate(
    'details',
    anilistId || (isProviderSource(item.source) ? { id: item.id, source: item.source } : item.id),
  );
}

/** Opens the reader where the reader left off, or the series page when that cannot be worked out. */
export async function resumeReading(item: ContinueItem, navigate: Navigate): Promise<void> {
  const anilistId = item.anilistId || (/^\d+$/.test(item.id) ? item.id : undefined);
  try {
    const provider = isProviderSource(item.source) ? item.source : Providers.AsuraScans;
    let details = null;
    if (item.providerSeriesId) {
      details = await api.getSeriesDetails(item.providerSeriesId, provider);
    } else if (!anilistId && isProviderSource(item.source)) {
      details = await api.getSeriesDetails(item.id, provider);
    } else if (anilistId) {
      details = await api.getMappedProviderDetails(anilistId, provider);
    }
    if (!details) return openSeries(item, navigate);

    let chapterId = item.chapterId;
    let number = item.chapterNumber;
    const wanted = parseChapterNumber(item.chapterNumber);
    if (!chapterId && wanted !== null) {
      const match = details.chapters.find((chapter) => {
        const value = parseChapterNumber(chapter.number);
        return value !== null && Math.abs(value - wanted) < 0.01;
      });
      if (match) {
        chapterId = match.id;
        number = match.number;
      }
    }
    if (!chapterId) return openSeries(item, navigate);

    navigate('reader', {
      chapterId,
      seriesId: anilistId || item.id,
      anilistId,
      providerSeriesId: details.id,
      providerMangaId: details.providerMangaId,
      chapterNumber: parseChapterNumber(number) ?? undefined,
      chapters: details.chapters,
      seriesTitle: item.title,
      seriesImage: item.image,
      source: details.source || item.source,
      seriesStatus: details.status,
    });
  } catch (error) {
    console.warn('Failed to resume reading, opening the series instead', error);
    openSeries(item, navigate);
  }
}
