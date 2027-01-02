import type { Env, InlineKeyboardMarkup } from './types'

export interface BotIdentity {
  id: number
  username: string
}

let cachedBotIdentity: BotIdentity | null = null

export class TelegramApiError extends Error {
  status: number
  description: string
  constructor(status: number, description: string) {
    super(description)
    this.status = status
    this.description = description
  }
}

export async function tgCall<T = any>(
  env: Env,
  method: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = (await res.json()) as { ok: boolean; result?: T; description?: string }
  if (!res.ok || !data.ok) {
    throw new TelegramApiError(res.status, data.description || `Telegram HTTP ${res.status}`)
  }
  return data.result as T
}

export async function getBotIdentity(env: Env): Promise<BotIdentity> {
  if (env.BOT_USERNAME && env.BOT_ID) {
    return { id: Number(env.BOT_ID), username: env.BOT_USERNAME.replace(/^@/, '') }
  }
  if (cachedBotIdentity) return cachedBotIdentity
  const me = await tgCall<{ id: number; username: string }>(env, 'getMe')
  cachedBotIdentity = { id: me.id, username: me.username }
  return cachedBotIdentity
}

export async function sendMessage(
  env: Env,
  chatId: number,
  text: string,
  opts: {
    replyToMessageId?: number
    replyMarkup?: InlineKeyboardMarkup
    parseMode?: 'HTML'
    disableWebPagePreview?: boolean
  } = {}
) {
  return await tgCall<{ message_id: number }>(env, 'sendMessage', {
    chat_id: chatId,
    text,
    ...(opts.replyToMessageId ? { reply_to_message_id: opts.replyToMessageId } : {}),
    ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
    ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
    ...(opts.disableWebPagePreview ? { disable_web_page_preview: true } : {}),
  })
}

export async function sendPhoto(
  env: Env,
  chatId: number,
  photo: string,
  opts: {
    caption?: string
    replyMarkup?: InlineKeyboardMarkup
    hasSpoiler?: boolean
    parseMode?: 'HTML'
    replyToMessageId?: number
  } = {}
) {
  return await tgCall<{ message_id: number }>(env, 'sendPhoto', {
    chat_id: chatId,
    photo,
    ...(opts.caption ? { caption: opts.caption } : {}),
    ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
    ...(opts.hasSpoiler !== undefined ? { has_spoiler: opts.hasSpoiler } : {}),
    ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
    ...(opts.replyToMessageId ? { reply_to_message_id: opts.replyToMessageId } : {}),
  })
}

export async function editMessageText(
  env: Env,
  chatId: number,
  messageId: number,
  text: string,
  opts: { replyMarkup?: InlineKeyboardMarkup; parseMode?: 'HTML'; disablePreview?: boolean } = {}
) {
  return await tgCall(env, 'editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
    ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
    ...(opts.disablePreview ? { disable_web_page_preview: true } : {}),
  })
}

export async function editMessageCaption(
  env: Env,
  chatId: number,
  messageId: number,
  caption: string,
  opts: { replyMarkup?: InlineKeyboardMarkup; parseMode?: 'HTML' } = {}
) {
  return await tgCall(env, 'editMessageCaption', {
    chat_id: chatId,
    message_id: messageId,
    caption,
    ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
    ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
  })
}

export async function sendRichMessage(
  env: Env,
  chatId: number,
  richHtml: string,
  opts: {
    replyToMessageId?: number
    replyMarkup?: InlineKeyboardMarkup
    fallbackHtml?: string
  } = {}
): Promise<{ message_id: number; usedRich: boolean }> {
  try {
    const res = await tgCall<{ message_id: number }>(env, 'sendRichMessage', {
      chat_id: chatId,
      rich_message: { html: richHtml },
      ...(opts.replyToMessageId ? { reply_to_message_id: opts.replyToMessageId } : {}),
      ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
    })
    return { message_id: res.message_id, usedRich: true }
  } catch (err) {
    if (opts.fallbackHtml) {
      console.warn('[telegram] sendRichMessage failed, falling back to sendMessage:', err)
      const res = await sendMessage(env, chatId, opts.fallbackHtml, {
        parseMode: 'HTML',
        disableWebPagePreview: true,
        replyToMessageId: opts.replyToMessageId,
        replyMarkup: opts.replyMarkup,
      })
      return { message_id: res.message_id, usedRich: false }
    }
    throw err
  }
}

export async function editRichMessage(
  env: Env,
  chatId: number,
  messageId: number,
  richHtml: string,
  opts: {
    replyMarkup?: InlineKeyboardMarkup
    fallbackHtml?: string
  } = {}
): Promise<boolean> {
  try {
    await tgCall(env, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      rich_message: { html: richHtml },
      ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
    })
    return true
  } catch (err) {
    if (err instanceof TelegramApiError && /message is not modified/i.test(err.description)) {
      return true
    }
    if (opts.fallbackHtml) {
      console.warn('[telegram] editRichMessage failed, falling back to editMessageText:', err)
      await editMessageText(env, chatId, messageId, opts.fallbackHtml, {
        parseMode: 'HTML',
        disablePreview: true,
        replyMarkup: opts.replyMarkup,
      })
      return false
    }
    throw err
  }
}

export async function deleteMessage(env: Env, chatId: number, messageId: number) {
  try {
    await tgCall(env, 'deleteMessage', { chat_id: chatId, message_id: messageId })
  } catch {
    // ignore deletion failures
  }
}

export async function answerCallbackQuery(
  env: Env,
  callbackQueryId: string,
  text?: string
) {
  try {
    await tgCall(env, 'answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    })
  } catch {
    // ignore expired callback queries
  }
}
