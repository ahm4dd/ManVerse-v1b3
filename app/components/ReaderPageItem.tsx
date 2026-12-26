import React, { useCallback, useEffect, useState } from 'react';
import type { ChapterPage } from '../types';

interface ReaderPageItemProps {
  page: ChapterPage;
  index: number;
  dataIndex: number;
  measureRef: (node: HTMLElement | null) => void;
  onMeasured?: (node: HTMLElement | null) => void;
}

const MAX_LOADED_SRC_CACHE = 200;
const loadedSrcCache = new Set<string>();
const aspectRatioCache = new Map<string, number>();

function markSrcLoaded(src: string): void {
  if (loadedSrcCache.has(src)) {
    loadedSrcCache.delete(src);
  } else if (loadedSrcCache.size >= MAX_LOADED_SRC_CACHE) {
    const oldest = loadedSrcCache.values().next().value;
    if (oldest !== undefined) loadedSrcCache.delete(oldest);
  }
  loadedSrcCache.add(src);
}

function cacheAspectRatio(src: string, width: number, height: number): number | null {
  if (width <= 0 || height <= 0) return null;
  const ratio = width / height;
  if (aspectRatioCache.has(src)) {
    aspectRatioCache.delete(src);
  } else if (aspectRatioCache.size >= MAX_LOADED_SRC_CACHE) {
    const oldest = aspectRatioCache.keys().next().value;
    if (oldest !== undefined) aspectRatioCache.delete(oldest);
  }
  aspectRatioCache.set(src, ratio);
  return ratio;
}

function withRetryParam(src: string, retryCount: number): string {
  if (retryCount <= 0) return src;
  const separator = src.includes('?') ? '&' : '?';
  return `${src}${separator}retry=${retryCount}`;
}

export const ReaderPageItem: React.FC<ReaderPageItemProps> = React.memo(({
  page,
  index,
  dataIndex,
  measureRef,
  onMeasured,
}) => {
  const [retryCount, setRetryCount] = useState(0);
  const resolvedSrc = withRetryParam(page.src, retryCount);
  const [loaded, setLoaded] = useState(() => loadedSrcCache.has(resolvedSrc));
  const [failed, setFailed] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<number | null>(
    () => aspectRatioCache.get(resolvedSrc) ?? null,
  );
  const wrapperRef = React.useRef<HTMLDivElement | null>(null);
  const imgElRef = React.useRef<HTMLImageElement | null>(null);
  const prevSrcRef = React.useRef(page.src);

  useEffect(() => {
    if (prevSrcRef.current === page.src) return;
    prevSrcRef.current = page.src;
    setRetryCount(0);
    setFailed(false);
    setLoaded(loadedSrcCache.has(page.src));
    setAspectRatio(aspectRatioCache.get(page.src) ?? null);
  }, [page.src]);

  const handleRef = useCallback(
    (node: HTMLDivElement | null) => {
      wrapperRef.current = node;
      measureRef(node);
    },
    [measureRef],
  );

  const imgStateRef = React.useRef({ index, loaded, failed, resolvedSrc, onMeasured });
  imgStateRef.current = { index, loaded, failed, resolvedSrc, onMeasured };

  const imgRef = useCallback((el: HTMLImageElement | null) => {
    imgElRef.current = el;
    if (!el) return;
    const state = imgStateRef.current;
    if ('fetchPriority' in el) {
      (el as HTMLImageElement & { fetchPriority: string }).fetchPriority =
        state.index < 3 ? 'high' : 'auto';
    }
    if (!state.loaded && !state.failed && el.complete && el.naturalWidth > 0) {
      markSrcLoaded(state.resolvedSrc);
      const ratio = cacheAspectRatio(state.resolvedSrc, el.naturalWidth, el.naturalHeight);
      if (ratio !== null) setAspectRatio(ratio);
      setLoaded(true);
      state.onMeasured?.(wrapperRef.current);
    }
  }, []);

  useEffect(() => {
    const el = imgElRef.current;
    if (el && 'fetchPriority' in el) {
      (el as HTMLImageElement & { fetchPriority: string }).fetchPriority =
        index < 3 ? 'high' : 'auto';
    }
  }, [index, resolvedSrc]);

  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const el = e.currentTarget;
    markSrcLoaded(resolvedSrc);
    const ratio = cacheAspectRatio(resolvedSrc, el.naturalWidth, el.naturalHeight);
    if (ratio !== null) setAspectRatio(ratio);
    setLoaded(true);
    setFailed(false);
    onMeasured?.(wrapperRef.current);
  };

  const handleError = () => {
    loadedSrcCache.delete(resolvedSrc);
    aspectRatioCache.delete(resolvedSrc);
    setAspectRatio(null);
    setLoaded(false);
    setFailed(true);
    onMeasured?.(wrapperRef.current);
  };

  const handleRetry = (e: React.MouseEvent) => {
    e.stopPropagation();
    loadedSrcCache.delete(resolvedSrc);
    aspectRatioCache.delete(resolvedSrc);
    setAspectRatio(null);
    setFailed(false);
    setLoaded(false);
    setRetryCount((prev) => prev + 1);
  };

  return (
    <div
      ref={handleRef}
      data-index={dataIndex}
      data-page={page.page}
      className="w-full relative"
      style={!failed && aspectRatio ? { aspectRatio: String(aspectRatio) } : undefined}
    >
      {!loaded && !failed && (
        <div
          className="skeleton w-full flex items-center justify-center"
          style={aspectRatio ? { aspectRatio: String(aspectRatio) } : { minHeight: '420px' }}
          aria-label={`Loading page ${page.page}`}
        >
          <span className="text-xs font-medium text-gray-500">Page {page.page}</span>
        </div>
      )}

      {failed ? (
        <div className="w-full min-h-[240px] bg-surfaceHighlight/30 border border-white/10 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="text-sm font-semibold text-gray-200">
            Failed to load page {page.page}
          </div>
          <button
            type="button"
            onClick={handleRetry}
            className="px-4 py-2 rounded-lg bg-primary text-onPrimary text-xs font-bold hover:opacity-90 transition"
          >
            Retry page
          </button>
        </div>
      ) : (
        <img
          ref={imgRef}
          src={resolvedSrc}
          alt={`Page ${page.page}`}
          data-page={page.page}
          loading={index < 3 ? 'eager' : 'lazy'}
          decoding="async"
          onLoad={handleLoad}
          onError={handleError}
          className={`w-full h-auto block select-none bg-transparent ${
            loaded ? 'opacity-100' : 'opacity-0 absolute inset-0 pointer-events-none'
          }`}
        />
      )}
    </div>
  );
});
ReaderPageItem.displayName = 'ReaderPageItem';

export default ReaderPageItem;
