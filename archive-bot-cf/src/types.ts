export interface Env {
  BOT_DB: D1Database
  BOT_TOKEN: string
  WEBHOOK_SECRET?: string
  BOT_USERNAME?: string
  BOT_ID?: string
  API_BASE?: string
  API_CLIENT?: string
  ADMIN_TOKEN?: string
  ACCOUNT_BOT_USERNAME?: string
  DOCS_URL?: string
  TAG_BASE_URL?: string
  PHOTO_PROXY_URL?: string
  EH_COOKIE?: string
  EH_API_PROXY_URLS?: string
  EH_API_PROXY_SECRET?: string
  AD_TEXT?: string
  AD_URL?: string
}

export interface UserRecord {
  tg_user_id: string
  api_key: string | null
  prefer_resampled: number // 0 = original, 1 = resampled 1280x
  prefer_jp_title: number  // 0 = english/default, 1 = japanese
  updated_at: number
}

export interface DownloadPrefs {
  resampled: boolean
  jpTitle: boolean
}

export interface TgUser {
  id: number
  is_bot?: boolean
  first_name?: string
  last_name?: string
  username?: string
}

export interface TgChat {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel'
}

export interface TgMessageEntity {
  type: string
  offset: number
  length: number
  url?: string
}

export interface TgMessage {
  message_id: number
  from?: TgUser
  chat: TgChat
  text?: string
  entities?: TgMessageEntity[]
  caption?: string
  caption_entities?: TgMessageEntity[]
  via_bot?: TgUser
}

export interface TgCallbackQuery {
  id: string
  from: TgUser
  message?: TgMessage
  data?: string
}

export interface TgInlineQuery {
  id: string
  from: TgUser
  query: string
}

export interface TgChosenInlineResult {
  result_id: string
  from: TgUser
  inline_message_id?: string
  query: string
}

export interface TgUpdate {
  update_id: number
  message?: TgMessage
  callback_query?: TgCallbackQuery
  inline_query?: TgInlineQuery
  chosen_inline_result?: TgChosenInlineResult
}

export interface InlineKeyboardButton {
  text: string
  url?: string
  callback_data?: string
  web_app?: { url: string }
  copy_text?: { text: string }
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][]
}
