import { getDatabase } from './db.ts';

export interface DownloadedChapterRecord {
  id: number;
  provider_manga_id: number;
  chapter_number: string;
  file_path: string;
  file_size: number | null;
  pages_dir: string | null;
  user_id: string;
  downloaded_at: number;
}

export interface DownloadedSeriesSummary {
  provider_manga_id: number;
  provider: string;
  provider_id: string;
  title: string;
  image: string | null;
  anilist_id: number | null;
  chapters_downloaded: number;
  total_size: number;
  last_downloaded: number | null;
  has_local_pages: boolean;
  hasLocalPages: boolean;
}

export interface DownloadedChapterInput {
  providerMangaId: number;
  chapterNumber: string;
  filePath: string;
  fileSize?: number | null;
  pagesDir?: string | null;
  userId?: string | null;
}

export function recordDownloadedChapter(input: DownloadedChapterInput): DownloadedChapterRecord {
  const db = getDatabase();
  const hasPagesDir = input.pagesDir !== undefined ? 1 : 0;
  const row = db
    .query(
      `INSERT INTO downloaded_chapters (
        provider_manga_id,
        chapter_number,
        file_path,
        file_size,
        pages_dir,
        user_id,
        downloaded_at
      ) VALUES (
        $provider_manga_id,
        $chapter_number,
        $file_path,
        $file_size,
        $pages_dir,
        $user_id,
        unixepoch()
      )
      ON CONFLICT(provider_manga_id, chapter_number, user_id) DO UPDATE SET
        file_path = excluded.file_path,
        file_size = excluded.file_size,
        pages_dir = CASE WHEN $has_pages_dir = 1 THEN excluded.pages_dir ELSE downloaded_chapters.pages_dir END,
        downloaded_at = unixepoch()
      RETURNING *`,
    )
    .get<DownloadedChapterRecord>({
      $provider_manga_id: input.providerMangaId,
      $chapter_number: input.chapterNumber,
      $file_path: input.filePath,
      $file_size: input.fileSize ?? null,
      $pages_dir: input.pagesDir ?? null,
      $user_id: input.userId ?? '',
      $has_pages_dir: hasPagesDir,
    });

  return row as DownloadedChapterRecord;
}

export const upsertDownloadedChapter = recordDownloadedChapter;

export function getDownloadedChapter(
  providerMangaId: number,
  chapterNumber: string,
  userId?: string,
): DownloadedChapterRecord | null {
  const db = getDatabase();
  if (userId !== undefined) {
    const row = db
      .query(
        'SELECT * FROM downloaded_chapters WHERE provider_manga_id = ? AND chapter_number = ? AND user_id = ?',
      )
      .get<DownloadedChapterRecord>(providerMangaId, chapterNumber, userId);
    return row ?? null;
  }

  const row = db
    .query(
      'SELECT * FROM downloaded_chapters WHERE provider_manga_id = ? AND chapter_number = ? ORDER BY downloaded_at DESC LIMIT 1',
    )
    .get<DownloadedChapterRecord>(providerMangaId, chapterNumber);
  return row ?? null;
}

export function getDownloadedChapterById(id: number): DownloadedChapterRecord | null {
  const db = getDatabase();
  const row = db
    .query('SELECT * FROM downloaded_chapters WHERE id = ?')
    .get<DownloadedChapterRecord>(id);
  return row ?? null;
}

export function listDownloadedChapters(
  providerMangaId?: number,
  userId?: string,
): DownloadedChapterRecord[] {
  const db = getDatabase();

  if (providerMangaId !== undefined && userId !== undefined) {
    return db
      .query(
        'SELECT * FROM downloaded_chapters WHERE provider_manga_id = ? AND user_id = ? ORDER BY downloaded_at DESC',
      )
      .all<DownloadedChapterRecord>(providerMangaId, userId);
  }
  if (providerMangaId !== undefined) {
    return db
      .query(
        'SELECT * FROM downloaded_chapters WHERE provider_manga_id = ? ORDER BY downloaded_at DESC',
      )
      .all<DownloadedChapterRecord>(providerMangaId);
  }
  if (userId !== undefined) {
    return db
      .query('SELECT * FROM downloaded_chapters WHERE user_id = ? ORDER BY downloaded_at DESC')
      .all<DownloadedChapterRecord>(userId);
  }
  return db
    .query('SELECT * FROM downloaded_chapters ORDER BY downloaded_at DESC')
    .all<DownloadedChapterRecord>();
}

export function getDownloadedSizeForSeries(providerMangaId: number, userId?: string): number {
  const db = getDatabase();
  if (userId !== undefined) {
    const row = db
      .query(
        'SELECT COALESCE(SUM(file_size), 0) as total_size FROM downloaded_chapters WHERE provider_manga_id = ? AND user_id = ?',
      )
      .get<{ total_size?: number }>(providerMangaId, userId);
    return row?.total_size ?? 0;
  }

  const row = db
    .query(
      'SELECT COALESCE(SUM(file_size), 0) as total_size FROM downloaded_chapters WHERE provider_manga_id = ?',
    )
    .get<{ total_size?: number }>(providerMangaId);
  return row?.total_size ?? 0;
}

export function listDownloadedSeries(userId?: string): DownloadedSeriesSummary[] {
  const db = getDatabase();
  const sql = `
    SELECT
      pm.id as provider_manga_id,
      pm.provider as provider,
      pm.provider_id as provider_id,
      pm.title as title,
      pm.image as image,
      (
        SELECT mm.anilist_id
        FROM manga_mappings mm
        WHERE mm.provider_manga_id = pm.id AND mm.is_active = 1
        ORDER BY mm.updated_at DESC
        LIMIT 1
      ) as anilist_id,
      COUNT(dc.id) as chapters_downloaded,
      COALESCE(SUM(dc.file_size), 0) as total_size,
      MAX(dc.downloaded_at) as last_downloaded,
      MAX(CASE WHEN dc.pages_dir IS NOT NULL AND dc.pages_dir != '' THEN 1 ELSE 0 END) as has_local_pages
    FROM downloaded_chapters dc
    JOIN provider_manga pm ON pm.id = dc.provider_manga_id
    ${userId !== undefined ? 'WHERE dc.user_id = ?' : ''}
    GROUP BY pm.id
    ORDER BY last_downloaded DESC
  `;
  const rows =
    userId !== undefined
      ? db.query(sql).all<
          Omit<DownloadedSeriesSummary, 'has_local_pages' | 'hasLocalPages'> & {
            has_local_pages: number;
          }
        >(userId)
      : db.query(sql).all<
          Omit<DownloadedSeriesSummary, 'has_local_pages' | 'hasLocalPages'> & {
            has_local_pages: number;
          }
        >();

  return rows.map((row) => {
    const hasLocalPages = Boolean(row.has_local_pages);
    return {
      provider_manga_id: row.provider_manga_id,
      provider: row.provider,
      provider_id: row.provider_id,
      title: row.title,
      image: row.image ?? null,
      anilist_id: row.anilist_id ?? null,
      chapters_downloaded: row.chapters_downloaded,
      total_size: row.total_size,
      last_downloaded: row.last_downloaded ?? null,
      has_local_pages: hasLocalPages,
      hasLocalPages,
    };
  });
}

export function deleteDownloadedChapter(
  id: number,
  userId?: string,
): DownloadedChapterRecord | null {
  const db = getDatabase();
  if (userId !== undefined) {
    const row = db
      .query('DELETE FROM downloaded_chapters WHERE id = ? AND user_id = ? RETURNING *')
      .get<DownloadedChapterRecord>(id, userId);
    return row ?? null;
  }
  const row = db
    .query('DELETE FROM downloaded_chapters WHERE id = ? RETURNING *')
    .get<DownloadedChapterRecord>(id);
  return row ?? null;
}

export function deleteDownloadedSeries(
  providerMangaId: number,
  userId?: string,
): DownloadedChapterRecord[] {
  const db = getDatabase();
  if (userId !== undefined) {
    return db
      .query('DELETE FROM downloaded_chapters WHERE provider_manga_id = ? AND user_id = ? RETURNING *')
      .all<DownloadedChapterRecord>(providerMangaId, userId);
  }
  return db
    .query('DELETE FROM downloaded_chapters WHERE provider_manga_id = ? RETURNING *')
    .all<DownloadedChapterRecord>(providerMangaId);
}

export function countFileReferences(filePath: string): number {
  const db = getDatabase();
  const row = db
    .query('SELECT COUNT(*) as count FROM downloaded_chapters WHERE file_path = ?')
    .get<{ count: number }>(filePath);
  return Number(row?.count ?? 0);
}

export function countPagesDirReferences(pagesDir: string): number {
  const db = getDatabase();
  const row = db
    .query('SELECT COUNT(*) as count FROM downloaded_chapters WHERE pages_dir = ?')
    .get<{ count: number }>(pagesDir);
  return Number(row?.count ?? 0);
}
