import type { DownloadPrefs, InlineKeyboardMarkup, UserRecord } from './types'

let schemaReady = false

export async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS bot_users (
        tg_user_id TEXT PRIMARY KEY,
        api_key TEXT,
        prefer_resampled INTEGER NOT NULL DEFAULT 0,
        prefer_jp_title INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS bot_archive_links (
        tg_user_id TEXT NOT NULL,
        gid TEXT NOT NULL,
        token TEXT NOT NULL,
        archive_url TEXT NOT NULL,
        cached INTEGER NOT NULL DEFAULT 0,
        gp_cost INTEGER,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tg_user_id, gid, token)
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS bot_inline_spoilers (
        result_id TEXT PRIMARY KEY,
        photo_url TEXT NOT NULL,
        caption TEXT NOT NULL,
        reply_markup_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS bot_gallery_cards (
        chat_id TEXT NOT NULL,
        message_id INTEGER NOT NULL,
        photo_url TEXT NOT NULL,
        has_spoiler INTEGER NOT NULL DEFAULT 0,
        rich_body_html TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, message_id)
      )
    `),
  ])
  schemaReady = true
}

export async function getUser(db: D1Database, tgUserId: number): Promise<UserRecord | null> {
  await ensureSchema(db)
  return await db
    .prepare('SELECT * FROM bot_users WHERE tg_user_id = ?')
    .bind(String(tgUserId))
    .first<UserRecord>()
}

export async function getUserApiKey(db: D1Database, tgUserId: number): Promise<string | null> {
  const row = await getUser(db, tgUserId)
  if (row?.api_key) return row.api_key

  // 无缝兼容：与 aah-server 共享 archive-at-home-db，直接回退读取已迁移的 users 表
  try {
    const shared = await db
      .prepare("SELECT api_key FROM users WHERE telegram_id = ? AND status = 'active' LIMIT 1")
      .bind(tgUserId)
      .first<{ api_key: string | null }>()
    if (shared?.api_key) {
      return shared.api_key
    }
  } catch {
    // 独立部署无 users 表时静默忽略
  }
  return null
}

export async function getUserPrefs(db: D1Database, tgUserId: number): Promise<DownloadPrefs> {
  const row = await getUser(db, tgUserId)
  if (!row) {
    return { resampled: false, jpTitle: true }
  }
  return {
    resampled: row.prefer_resampled === 1,
    jpTitle: row.prefer_jp_title === 1,
  }
}

export async function setUserApiKey(
  db: D1Database,
  tgUserId: number,
  apiKey: string
): Promise<void> {
  await ensureSchema(db)
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT INTO bot_users (tg_user_id, api_key, prefer_resampled, prefer_jp_title, updated_at)
       VALUES (?, ?, 0, 1, ?)
       ON CONFLICT(tg_user_id)
       DO UPDATE SET api_key = excluded.api_key, updated_at = excluded.updated_at`
    )
    .bind(String(tgUserId), apiKey.trim(), now)
    .run()
}

export async function setUserPrefs(
  db: D1Database,
  tgUserId: number,
  prefs: DownloadPrefs
): Promise<void> {
  await ensureSchema(db)
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT INTO bot_users (tg_user_id, api_key, prefer_resampled, prefer_jp_title, updated_at)
       VALUES (?, NULL, ?, ?, ?)
       ON CONFLICT(tg_user_id)
       DO UPDATE SET
         prefer_resampled = excluded.prefer_resampled,
         prefer_jp_title = excluded.prefer_jp_title,
         updated_at = excluded.updated_at`
    )
    .bind(String(tgUserId), prefs.resampled ? 1 : 0, prefs.jpTitle ? 1 : 0, now)
    .run()
}

export async function saveArchiveLink(
  db: D1Database,
  tgUserId: number,
  gid: string,
  token: string,
  archiveUrl: string,
  cached: boolean,
  gpCost?: number
): Promise<void> {
  await ensureSchema(db)
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT INTO bot_archive_links (tg_user_id, gid, token, archive_url, cached, gp_cost, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tg_user_id, gid, token)
       DO UPDATE SET
         archive_url = excluded.archive_url,
         cached = excluded.cached,
         gp_cost = excluded.gp_cost,
         updated_at = excluded.updated_at`
    )
    .bind(
      String(tgUserId),
      gid,
      token,
      archiveUrl,
      cached ? 1 : 0,
      typeof gpCost === 'number' ? gpCost : null,
      now
    )
    .run()
}

export async function getSavedArchiveLink(
  db: D1Database,
  tgUserId: number,
  gid: string,
  token: string
): Promise<{ archive_url: string; cached: number; gp_cost: number | null } | null> {
  await ensureSchema(db)
  return await db
    .prepare(
      'SELECT archive_url, cached, gp_cost FROM bot_archive_links WHERE tg_user_id = ? AND gid = ? AND token = ?'
    )
    .bind(String(tgUserId), gid, token)
    .first()
}

export interface InlinePendingUpdate {
  photoUrl: string
  caption: string
  replyMarkup: InlineKeyboardMarkup
  isH: boolean
  sampleUrl?: string | null
}

export async function saveInlineSpoiler(
  db: D1Database,
  resultId: string,
  photoUrl: string,
  caption: string,
  replyMarkup: InlineKeyboardMarkup,
  isH = true,
  sampleUrl?: string | null
): Promise<void> {
  await ensureSchema(db)
  const now = Math.floor(Date.now() / 1000)
  const payload = JSON.stringify({
    __v: 2,
    replyMarkup,
    isH,
    sampleUrl: sampleUrl || null,
  })
  await db
    .prepare(
      `INSERT OR REPLACE INTO bot_inline_spoilers (result_id, photo_url, caption, reply_markup_json, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(resultId, photoUrl, caption, payload, now)
    .run()
}

export async function popInlineSpoiler(
  db: D1Database,
  resultId: string
): Promise<InlinePendingUpdate | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT photo_url, caption, reply_markup_json FROM bot_inline_spoilers WHERE result_id = ?')
    .bind(resultId)
    .first<{ photo_url: string; caption: string; reply_markup_json: string }>()
  if (!row) return null

  await db
    .prepare('DELETE FROM bot_inline_spoilers WHERE result_id = ? OR created_at < ?')
    .bind(resultId, Math.floor(Date.now() / 1000) - 3600)
    .run()

  const parsed = JSON.parse(row.reply_markup_json) as
    | ({ __v: 2; replyMarkup: InlineKeyboardMarkup; isH?: boolean; sampleUrl?: string | null })
    | InlineKeyboardMarkup

  if ('__v' in parsed && parsed.__v === 2) {
    return {
      photoUrl: row.photo_url,
      caption: row.caption,
      replyMarkup: parsed.replyMarkup,
      isH: parsed.isH !== false,
      sampleUrl: parsed.sampleUrl || null,
    }
  }

  return {
    photoUrl: row.photo_url,
    caption: row.caption,
    replyMarkup: parsed as InlineKeyboardMarkup,
    isH: true,
    sampleUrl: null,
  }
}

export interface GalleryCardRecord {
  photoUrl: string
  hasSpoiler: boolean
  richBodyHtml: string
}

export async function saveGalleryCard(
  db: D1Database,
  chatId: number,
  messageId: number,
  card: GalleryCardRecord
): Promise<void> {
  await ensureSchema(db)
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT OR REPLACE INTO bot_gallery_cards (chat_id, message_id, photo_url, has_spoiler, rich_body_html, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(String(chatId), messageId, card.photoUrl, card.hasSpoiler ? 1 : 0, card.richBodyHtml, now)
    .run()
}

export async function getGalleryCard(
  db: D1Database,
  chatId: number,
  messageId: number
): Promise<GalleryCardRecord | null> {
  await ensureSchema(db)
  const row = await db
    .prepare(
      'SELECT photo_url, has_spoiler, rich_body_html FROM bot_gallery_cards WHERE chat_id = ? AND message_id = ?'
    )
    .bind(String(chatId), messageId)
    .first<{ photo_url: string; has_spoiler: number; rich_body_html: string }>()
  if (!row) return null
  return {
    photoUrl: row.photo_url,
    hasSpoiler: row.has_spoiler === 1,
    richBodyHtml: row.rich_body_html,
  }
}

export async function updateGalleryCardPhoto(
  db: D1Database,
  chatId: number,
  messageId: number,
  photoUrl: string
): Promise<void> {
  await ensureSchema(db)
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      'UPDATE bot_gallery_cards SET photo_url = ?, updated_at = ? WHERE chat_id = ? AND message_id = ?'
    )
    .bind(photoUrl, now, String(chatId), messageId)
    .run()
}
