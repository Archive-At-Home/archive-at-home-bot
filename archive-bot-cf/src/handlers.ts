import {
  ServiceApiError,
  buildArchiveVariantUrl,
  formatPrefsLabel,
  getLoginUrl,
  getMe,
  isHathArchiveUrl,
  parseGallery,
  resetApiKey,
} from './aah-api'
import {
  getGalleryCard,
  getSavedArchiveLink,
  getUserApiKey,
  getUserPrefs,
  popInlineSpoiler,
  saveArchiveLink,
  saveGalleryCard,
  saveInlineSpoiler,
  setUserApiKey,
  setUserPrefs,
  updateGalleryCardPhoto,
} from './db'
import {
  EhRelayDegradedError,
  GALLERY_URL_RE,
  SAMPLE_URL_RE,
  escapeHtml,
  getGalleryInfo,
  normalizeEhUrl,
  resolveSampleToGallery,
  resolveSampleTokenViaGToken,
} from './ehentai'
import {
  TelegramApiError,
  answerCallbackQuery,
  deleteMessage,
  editMessageCaption,
  editMessageText,
  editRichMessage,
  getBotIdentity,
  sendMessage,
  sendPhoto,
  sendRichMessage,
  tgCall,
} from './telegram'
import type {
  DownloadPrefs,
  Env,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  TgCallbackQuery,
  TgChosenInlineResult,
  TgInlineQuery,
  TgMessage,
  TgUpdate,
} from './types'

export const BOT_COMMANDS = [
  { command: 'start', description: '开始使用' },
  { command: 'login', description: '一键授权登录' },
  { command: 'bind', description: '粘贴 API Key 绑定（/bind sk-xxx）' },
  { command: 'myinfo', description: '查看余额与账号状态' },
  { command: 'settings', description: '下载偏好设置（原档 / 重采样）' },
  { command: 'help', description: '帮助文档' },
]

function getAccountBotUsername(env: Env): string {
  return (env.ACCOUNT_BOT_USERNAME || 'ArchiveAtHome_Loginbot').replace(/^@/, '')
}

function buildLoginMarkup(env: Env, botUsername: string, botId: number): InlineKeyboardMarkup {
  const accountBot = getAccountBotUsername(env)
  return {
    inline_keyboard: [
      [
        {
          text: `🔑 通过 @${accountBot} 一键授权（推荐）`,
          url: `https://t.me/${accountBot}?start=auth_${botUsername}`,
        },
      ],
      [
        {
          text: '⚡ Mini App 直接登录',
          web_app: { url: getLoginUrl(env, botUsername, botId) },
        },
        {
          text: '🔗 网页登录',
          url: getLoginUrl(env, botUsername),
        },
      ],
    ],
  }
}

function buildSettingsRichHtml(prefs: DownloadPrefs): string {
  return (
    `<h3>⚙️ 下载偏好设置</h3>\n` +
    `<table bordered striped compact>` +
    `<tr><td>默认画质</td><td><b>${prefs.resampled ? '重采样 (1280x)' : '原档 (Original)'}</b></td></tr>` +
    `<tr><td>压缩包标题</td><td><b>${prefs.jpTitle ? '日语标题' : '英文 / 默认标题'}</b></td></tr>` +
    `</table>\n` +
    `<details><summary>💡 什么是原档 / 重采样无损切换？</summary>` +
    `<p>服务端固定解锁原档，已解锁的链接可免费无损切换 1280x 重采样与英 / 日标题，不会额外消耗 GP。</p>` +
    `</details>`
  )
}

function buildSettingsText(prefs: DownloadPrefs): string {
  return (
    `⚙️ <b>下载偏好设置</b>\n\n` +
    `• 默认画质：<b>${prefs.resampled ? '重采样 (1280x)' : '原档 (Original)'}</b>\n` +
    `• 压缩包标题：<b>${prefs.jpTitle ? '日语标题' : '英文 / 默认标题'}</b>\n\n` +
    `<i>说明：服务端固定解锁原档，已解锁的链接可免费无损切换重采样与标题语言，不会额外消耗 GP。</i>`
  )
}

function buildGalleryRichHtml(
  photoUrl: string,
  richBodyHtml: string,
  opts: {
    hasSpoiler?: boolean
    figCaption?: string
    bannerText?: string
    footerHtml?: string
  } = {}
): string {
  const safePhoto = escapeHtml(photoUrl)
  const spoilerAttr = opts.hasSpoiler ? ' tg-spoiler' : ''
  const figCap = opts.figCaption ? `<figcaption>${opts.figCaption}</figcaption>` : ''
  const parts: string[] = [
    `<figure><img src="${safePhoto}"${spoilerAttr}/>${figCap}</figure>`,
  ]
  if (opts.bannerText) {
    parts.push(`<blockquote>${escapeHtml(opts.bannerText)}</blockquote>`)
  }
  parts.push(richBodyHtml)
  if (opts.footerHtml) {
    parts.push(`<hr/>`, opts.footerHtml)
  }
  return parts.join('\n')
}

function buildSettingsMarkup(prefs: DownloadPrefs): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: `${!prefs.resampled ? '✅ ' : ''}原档 (Original)`,
          callback_data: `pref|0|${prefs.jpTitle ? 1 : 0}`,
        },
        {
          text: `${prefs.resampled ? '✅ ' : ''}重采样 (1280x)`,
          callback_data: `pref|1|${prefs.jpTitle ? 1 : 0}`,
        },
      ],
      [
        {
          text: `${prefs.jpTitle ? '✅ ' : ''}日语标题`,
          callback_data: `pref|${prefs.resampled ? 1 : 0}|1`,
        },
        {
          text: `${!prefs.jpTitle ? '✅ ' : ''}英文 / 默认标题`,
          callback_data: `pref|${prefs.resampled ? 1 : 0}|0`,
        },
      ],
    ],
  }
}

function buildDownloadResultMarkup(
  gid: string,
  token: string,
  rawUrl: string,
  prefs: DownloadPrefs
): InlineKeyboardMarkup {
  const finalUrl = buildArchiveVariantUrl(rawUrl, prefs)
  const rows: InlineKeyboardButton[][] = [
    [
      { text: '🔗 复制下载链接', copy_text: { text: finalUrl } },
      { text: '📥 跳转下载', url: finalUrl },
    ],
  ]

  if (isHathArchiveUrl(rawUrl)) {
    rows.push([
      {
        text: prefs.resampled ? '📐 切换为原档' : '🗜 切换重采样 1280x',
        callback_data: `var|${gid}|${token}|${prefs.resampled ? 0 : 1}|${prefs.jpTitle ? 1 : 0}`,
      },
      {
        text: prefs.jpTitle ? '🇬🇧 切英文标题' : '🇯🇵 切日语标题',
        callback_data: `var|${gid}|${token}|${prefs.resampled ? 1 : 0}|${prefs.jpTitle ? 0 : 1}`,
      },
    ])
  }

  rows.push([
    { text: '🌐 跳转画廊', url: `https://e-hentai.org/g/${gid}/${token}/` },
    { text: '🔄 强制重新解析', callback_data: `dl|${gid}|${token}|force` },
  ])

  return { inline_keyboard: rows }
}

function stripStatusFooter(caption: string): string {
  return caption.replace(
    /\n\n(?:⏳ 正在下载详情图片\.\.\.|⏳ 正在获取下载链接，请稍等\.\.\.|✅ 下载链接获取成功[\s\S]*|❌ 下载链接获取失败：[\s\S]*)$/,
    ''
  )
}

async function replyNeedLogin(
  env: Env,
  chatId: number,
  chatType: string,
  text: string,
  replyToMessageId?: number
) {
  const bot = await getBotIdentity(env)
  if (chatType !== 'private') {
    await sendMessage(
      env,
      chatId,
      `${text}\n\n请私聊机器人完成注册登录：@${bot.username}`,
      { replyToMessageId }
    )
    return
  }
  await sendMessage(env, chatId, text, {
    replyToMessageId,
    replyMarkup: buildLoginMarkup(env, bot.username, bot.id),
    parseMode: 'HTML',
  })
}

const DEGRADED_BANNER = '⚠️ A@H解析业务降级，暂不支持解析详情图片'

function buildGalleryKeyboard(
  env: Env,
  botUsername: string,
  chatType: string,
  galleryUrl: string,
  gid: string,
  token: string
): InlineKeyboardMarkup {
  const keyboard: InlineKeyboardButton[][] = [
    [{ text: '🌐 跳转画廊', url: galleryUrl }],
  ]
  if (chatType === 'private') {
    keyboard[0].push({
      text: '📦 归档下载',
      callback_data: `dl|${gid}|${token}`,
    })
    if (env.AD_TEXT && env.AD_URL) {
      keyboard.push([{ text: env.AD_TEXT, url: env.AD_URL }])
    }
  } else {
    keyboard[0].push({
      text: '🤖 在 Bot 中打开',
      url: `https://t.me/${botUsername}?start=${gid}_${token}`,
    })
  }
  return { inline_keyboard: keyboard }
}

function buildDegradedGalleryText(galleryUrl: string, gid: string, extraNote?: string): string {
  return (
    `${DEGRADED_BANNER}\n\n` +
    `🆔 画廊 ID：<code>${escapeHtml(gid)}</code>\n` +
    `🔗 画廊链接：${escapeHtml(galleryUrl)}` +
    (extraNote ? `\n${extraNote}` : '') +
    `\n\n💡 归档解析核心业务仍可正常使用，点击下方按钮即可直接获取归档链接。`
  )
}

async function replyGalleryInfo(
  env: Env,
  chatId: number,
  chatType: string,
  galleryUrl: string,
  gid: string,
  token: string,
  replyToMessageId?: number,
  thumbOverride?: string | null,
  thumbDegraded = false,
  sampleUpgradePromise?: Promise<{
    thumb: string | null
    thumbDegraded: boolean
  } | null>
) {
  const waitMsg = await sendMessage(env, chatId, '🔍 正在解析画廊信息...', {
    replyToMessageId,
  })

  try {
    const bot = await getBotIdentity(env)
    const replyMarkup = buildGalleryKeyboard(env, bot.username, chatType, galleryUrl, gid, token)

    let info
    try {
      info = await getGalleryInfo(env, gid, token)
    } catch (err) {
      if (err instanceof EhRelayDegradedError && err.degraded) {
        await editMessageText(
          env,
          chatId,
          waitMsg.message_id,
          buildDegradedGalleryText(galleryUrl, gid),
          { parseMode: 'HTML', replyMarkup, disablePreview: true }
        )
        return
      }
      throw err
    }

    const hasSpoiler = chatType === 'private' ? false : info.isH
    const photo = thumbOverride || info.thumb
    const photoProxy = (env.PHOTO_PROXY_URL || '').trim()
    const baseCaption = thumbDegraded
      ? `${DEGRADED_BANNER}（已回退画廊封面）\n\n${info.captionHtml}`
      : info.captionHtml
    const initialCaption = sampleUpgradePromise
      ? `${baseCaption}\n\n⏳ 正在下载详情图片...`
      : baseCaption

    let sentPhotoMsg: { message_id: number } | null = null
    let usedRichCard = false

    // 优先使用 Bot API 10.1+ 文章模式（内嵌图 + 紧凑表格 + 双折叠块，突破 1024 字符上限）
    const initialRichHtml = buildGalleryRichHtml(photo, info.richBodyHtml, {
      hasSpoiler,
      figCaption: sampleUpgradePromise ? '⏳ 正在下载详情图片...' : undefined,
      bannerText: thumbDegraded ? `${DEGRADED_BANNER}（已回退画廊封面）` : undefined,
    })
    try {
      const richRes = await sendRichMessage(env, chatId, initialRichHtml, {
        replyToMessageId,
        replyMarkup,
      })
      sentPhotoMsg = { message_id: richRes.message_id }
      usedRichCard = true
      await saveGalleryCard(env.BOT_DB, chatId, richRes.message_id, {
        photoUrl: photo,
        hasSpoiler,
        richBodyHtml: info.richBodyHtml,
      }).catch(() => {})
    } catch {
      // 文章模式失败时自动平滑降级到传统 sendPhoto
      try {
        sentPhotoMsg = await sendPhoto(env, chatId, photo, {
          caption: initialCaption,
          replyMarkup,
          hasSpoiler,
          parseMode: 'HTML',
          replyToMessageId,
        })
      } catch (err) {
        if (
          err instanceof TelegramApiError &&
          thumbOverride &&
          photo !== info.thumb &&
          /wrong type of the web page content|failed to get http url content/i.test(err.description)
        ) {
          sentPhotoMsg = await sendPhoto(env, chatId, info.thumb, {
            caption: `${DEGRADED_BANNER}（已回退画廊封面）\n\n${info.captionHtml}`,
            replyMarkup,
            hasSpoiler,
            parseMode: 'HTML',
            replyToMessageId,
          })
        } else if (
          err instanceof TelegramApiError &&
          photoProxy &&
          !photo.startsWith(photoProxy) &&
          /wrong type of the web page content|failed to get http url content/i.test(err.description)
        ) {
          sentPhotoMsg = await sendPhoto(env, chatId, photoProxy + photo, {
            caption: initialCaption,
            replyMarkup,
            hasSpoiler,
            parseMode: 'HTML',
            replyToMessageId,
          })
        } else {
          // 图片发送仍失败时降级为纯文本卡片，确保归档按钮始终可用
          await editMessageText(
            env,
            chatId,
            waitMsg.message_id,
            `${DEGRADED_BANNER}\n\n${info.captionHtml}`,
            { parseMode: 'HTML', replyMarkup, disablePreview: true }
          )
          return
        }
      }
    }

    await deleteMessage(env, chatId, waitMsg.message_id)

    // 阶段 2（/s/ 详情链接）：封面已秒出后，等待并行拉取的指定页详情图并原地替换
    if (sampleUpgradePromise && sentPhotoMsg?.message_id) {
      const upgraded = await sampleUpgradePromise.catch(() => null)
      if (usedRichCard) {
        if (upgraded?.thumb) {
          const upgradedRichHtml = buildGalleryRichHtml(upgraded.thumb, info.richBodyHtml, {
            hasSpoiler,
          })
          try {
            await editRichMessage(env, chatId, sentPhotoMsg.message_id, upgradedRichHtml, {
              replyMarkup,
            })
            await updateGalleryCardPhoto(
              env.BOT_DB,
              chatId,
              sentPhotoMsg.message_id,
              upgraded.thumb
            ).catch(() => {})
            return
          } catch {
            // 详情图替换失败时回退保留封面并移除加载提示
          }
        }
        const fallbackRichHtml = buildGalleryRichHtml(photo, info.richBodyHtml, {
          hasSpoiler,
          bannerText:
            upgraded?.thumbDegraded || !upgraded?.thumb
              ? `${DEGRADED_BANNER}（已回退画廊封面）`
              : undefined,
        })
        try {
          await editRichMessage(env, chatId, sentPhotoMsg.message_id, fallbackRichHtml, {
            replyMarkup,
          })
        } catch {
          // ignore if already edited
        }
        return
      }

      if (upgraded?.thumb) {
        try {
          await tgCall(env, 'editMessageMedia', {
            chat_id: chatId,
            message_id: sentPhotoMsg.message_id,
            media: {
              type: 'photo',
              media: upgraded.thumb,
              caption: info.captionHtml,
              parse_mode: 'HTML',
              ...(hasSpoiler ? { has_spoiler: true } : {}),
            },
            reply_markup: replyMarkup,
          })
          return
        } catch {
          // 详情图替换失败时回退保留封面并移除加载提示
        }
      }
      const fallbackCaption =
        upgraded?.thumbDegraded || !upgraded?.thumb
          ? `${DEGRADED_BANNER}（已回退画廊封面）\n\n${info.captionHtml}`
          : info.captionHtml
      try {
        await editMessageCaption(env, chatId, sentPhotoMsg.message_id, fallbackCaption, {
          parseMode: 'HTML',
          replyMarkup,
        })
      } catch {
        // ignore if message was already edited (e.g. user clicked download)
      }
    }
  } catch (err) {
    const isNotFound = err instanceof EhRelayDegradedError && !err.degraded
    await editMessageText(
      env,
      chatId,
      waitMsg.message_id,
      isNotFound
        ? '❌ 画廊不存在或链接 Token 有误，请检查后重试'
        : `${DEGRADED_BANNER}\n请稍后再试，或直接发送画廊链接发起归档解析。`
    )
  }
}

function extractSearchableUrlText(msg: TgMessage): string {
  const parts: string[] = []
  if (msg.text) parts.push(msg.text)
  if (msg.caption) parts.push(msg.caption)
  for (const ent of [...(msg.entities || []), ...(msg.caption_entities || [])]) {
    if (ent?.url) parts.push(ent.url)
  }
  return parts.join('\n').trim()
}

async function handleMessage(env: Env, msg: TgMessage, workerOrigin?: string) {
  if (!msg.from) return
  // 忽略用户通过内联模式在本 Bot 私聊发出的结果卡片，避免重复触发解析
  if (msg.via_bot) return

  const text = (msg.text || '').trim()
  const searchableText = extractSearchableUrlText(msg)
  if (!searchableText) return

  const chatId = msg.chat.id
  const chatType = msg.chat.type
  const userId = msg.from.id
  const bot = await getBotIdentity(env)

  // Command parsing
  if (text.startsWith('/')) {
    const [cmdRaw, ...rest] = text.split(/\s+/)
    const [cmdName, cmdTarget] = cmdRaw.slice(1).split('@')
    if (cmdTarget && cmdTarget.toLowerCase() !== bot.username.toLowerCase()) {
      return
    }
    const arg = rest[0] || ''

    switch (cmdName.toLowerCase()) {
      case 'start': {
        if (chatType !== 'private' && !cmdTarget) return
        if (arg.startsWith('sk-')) {
          try {
            const data = await getMe(env, arg)
            await setUserApiKey(env.BOT_DB, userId, arg)
            await sendMessage(
              env,
              chatId,
              `✅ 授权绑定成功！\n👤 账号：${escapeHtml(data.user?.nickname || data.user?.id || '—')}\n💰 剩余 GP：${data.balance ?? 0}\n\n现在直接发送 E-Hentai / ExHentai 画廊链接即可解析，发送 /settings 可设置原档或重采样偏好。`,
              { replyToMessageId: msg.message_id }
            )
          } catch {
            await sendMessage(
              env,
              chatId,
              '❌ 授权 Token 无效或已过期，请点击 /login 重新授权。',
              { replyToMessageId: msg.message_id }
            )
          }
          return
        }
        if (arg.includes('_')) {
          const [gid, token] = arg.split('_', 2)
          if (/^\d+$/.test(gid) && /^[0-9a-f]{10}$/i.test(token)) {
            await replyGalleryInfo(
              env,
              chatId,
              chatType,
              `https://e-hentai.org/g/${gid}/${token}/`,
              gid,
              token,
              msg.message_id
            )
            return
          }
        }
        const existingKey = await getUserApiKey(env.BOT_DB, userId)
        if (!existingKey) {
          await replyNeedLogin(
            env,
            chatId,
            chatType,
            '请先点击下方按钮完成登录授权，随后即可发送画廊链接获取归档下载。',
            msg.message_id
          )
          return
        }
        await sendMessage(
          env,
          chatId,
          '✅ 已就绪，直接发送画廊链接即可解析。\n• /myinfo 查看余额与 API Key\n• /settings 设置默认下载画质（原档 / 重采样 1280x）',
          { replyToMessageId: msg.message_id }
        )
        return
      }

      case 'login': {
        await replyNeedLogin(
          env,
          chatId,
          chatType,
          '点击下方按钮一键登录，或在私聊发送 <code>/bind sk-你的APIKey</code>（可从官方账号中心 Bot 或官网复制）：',
          msg.message_id
        )
        return
      }

      case 'bind': {
        if (chatType !== 'private') {
          await deleteMessage(env, chatId, msg.message_id)
          await sendMessage(
            env,
            chatId,
            `⚠️ 为了保护你的 API Key，请私聊机器人执行绑定：@${bot.username}`
          )
          return
        }
        const keyCandidate = arg.trim()
        if (!keyCandidate || !keyCandidate.startsWith('sk-')) {
          await sendMessage(
            env,
            chatId,
            `请按格式发送：<code>/bind sk-xxxxxxxxxxxx</code>\n\n可在 @${getAccountBotUsername(env)} 或官网控制台获取你的 API Key。`,
            { replyToMessageId: msg.message_id, parseMode: 'HTML' }
          )
          return
        }
        // 删除包含明文 Key 的用户消息以防泄露
        await deleteMessage(env, chatId, msg.message_id)
        try {
          const data = await getMe(env, keyCandidate)
          await setUserApiKey(env.BOT_DB, userId, keyCandidate)
          await sendMessage(
            env,
            chatId,
            `✅ API Key 验证并绑定成功！\n👤 账号：${escapeHtml(data.user?.nickname || data.user?.id || '—')}\n💰 剩余 GP：${data.balance ?? 0}\n\n现在直接发送 E-Hentai / ExHentai 画廊链接即可解析。`
          )
        } catch (err) {
          await sendMessage(
            env,
            chatId,
            `❌ API Key 无效或验证失败：${err instanceof Error ? err.message : '请检查后重试'}`
          )
        }
        return
      }

      case 'settings': {
        if (chatType !== 'private') {
          await sendMessage(env, chatId, `请私聊机器人配置个人下载偏好：@${bot.username}`, {
            replyToMessageId: msg.message_id,
          })
          return
        }
        const prefs = await getUserPrefs(env.BOT_DB, userId)
        await sendRichMessage(env, chatId, buildSettingsRichHtml(prefs), {
          replyToMessageId: msg.message_id,
          replyMarkup: buildSettingsMarkup(prefs),
          fallbackHtml: buildSettingsText(prefs),
        })
        return
      }

      case 'myinfo': {
        const apiKey = await getUserApiKey(env.BOT_DB, userId)
        if (!apiKey) {
          await replyNeedLogin(env, chatId, chatType, '请先登录后再查看账户信息。', msg.message_id)
          return
        }
        try {
          const data = await getMe(env, apiKey)
          const p = data.user || {}
          const prefs = await getUserPrefs(env.BOT_DB, userId)
          const balStr = Number(data.balance ?? 0).toLocaleString('en-US')
          const statusBadge = p.status === 'active' ? '🟢 active' : escapeHtml(p.status || '—')
          const fallbackReply =
            `🆔 用户 ID：${escapeHtml(p.id || '—')}\n` +
            `👤 昵称：${escapeHtml(p.nickname || '—')}\n` +
            `🔐 登录方式：${escapeHtml(p.provider || '—')}\n` +
            `📦 账号状态：${escapeHtml(p.status || '—')}\n` +
            `💰 剩余 GP：${balStr}\n` +
            `⚙️ 下载偏好：${formatPrefsLabel(prefs)}`

          const richReply =
            `<h3>👤 Archive-At-Home 账户信息</h3>\n` +
            `<table bordered striped compact>` +
            `<tr><td>昵称</td><td><b>${escapeHtml(p.nickname || '—')}</b></td></tr>` +
            `<tr><td>剩余 GP</td><td><code>${balStr}</code></td></tr>` +
            `<tr><td>下载偏好</td><td>${escapeHtml(formatPrefsLabel(prefs))}</td></tr>` +
            `<tr><td>账号状态</td><td>${statusBadge}</td></tr>` +
            `</table>\n` +
            `<details><summary>🪪 账号标识与登录方式</summary>` +
            `<ul>` +
            `<li><b>用户 ID：</b><code>${escapeHtml(p.id || '—')}</code></li>` +
            `<li><b>登录方式：</b>${escapeHtml(p.provider || '—')}</li>` +
            (p.email ? `<li><b>邮箱：</b>${escapeHtml(p.email)}</li>` : '') +
            `</ul></details>\n` +
            `<details><summary>💡 什么是原档 / 重采样无损切换？</summary>` +
            `<p>服务端固定解锁原档，已解锁链接可免费切换 1280x 重采样与英 / 日标题，不会额外消耗 GP。</p>` +
            `</details>`

          if (chatType === 'private') {
            const accountBot = getAccountBotUsername(env)
            await sendRichMessage(env, chatId, richReply, {
              replyToMessageId: msg.message_id,
              fallbackHtml: fallbackReply,
              replyMarkup: {
                inline_keyboard: [
                  [
                    { text: '⚙️ 下载偏好', callback_data: 'open_settings' },
                    { text: '🔄 切换 / 重新登录', callback_data: 'open_login' },
                  ],
                  [
                    {
                      text: '🚀 账号管理 / 助推解锁 VIP',
                      url: `https://t.me/${accountBot}`,
                    },
                  ],
                ],
              },
            })
          } else {
            await sendRichMessage(env, chatId, richReply, {
              replyToMessageId: msg.message_id,
              fallbackHtml: fallbackReply,
            })
          }
        } catch (err) {
          if (err instanceof ServiceApiError && err.status === 401) {
            await sendMessage(env, chatId, '登录已失效，请重新使用 /login 授权。', {
              replyToMessageId: msg.message_id,
            })
            return
          }
          await sendMessage(
            env,
            chatId,
            `❌ 获取账户信息失败：${err instanceof Error ? err.message : '未知错误'}`,
            { replyToMessageId: msg.message_id }
          )
        }
        return
      }

      case 'help': {
        const docsUrl = env.DOCS_URL || 'https://archive-at-home.org/docs/guide/overview'
        await sendMessage(env, chatId, `📖 点击查看使用指南与下载说明：\n${docsUrl}`, {
          replyToMessageId: msg.message_id,
        })
        return
      }
    }
    return
  }

  // Gallery URL detection (支持 text、caption 及 text_link 实体，兼容 http:// 与无协议头)
  const galleryMatch = searchableText.match(GALLERY_URL_RE)
  if (galleryMatch) {
    await replyGalleryInfo(
      env,
      chatId,
      chatType,
      normalizeEhUrl(galleryMatch[0]),
      galleryMatch[1],
      galleryMatch[2],
      msg.message_id
    )
    return
  }

  // Sample URL (/s/...) detection: 两阶段极速响应（先 gtoken 拿封面秒出，同时并行拉取指定页详情图原地替换）
  const sampleMatch = searchableText.match(SAMPLE_URL_RE)
  if (sampleMatch) {
    const normalizedSample = normalizeEhUrl(sampleMatch[0])
    try {
      const gt = await resolveSampleTokenViaGToken(env, normalizedSample)
      if (gt.ok) {
        const upgradePromise = resolveSampleToGallery(env, normalizedSample, workerOrigin).catch(
          () => null
        )
        await replyGalleryInfo(
          env,
          chatId,
          chatType,
          gt.galleryUrl,
          gt.gid,
          gt.token,
          msg.message_id,
          null,
          false,
          upgradePromise
        )
        return
      }
      if (gt.invalidPage && !(env.EH_COOKIE || '').trim()) {
        throw new EhRelayDegradedError('invalid_sample_or_ex_only', false)
      }

      const resolved = await resolveSampleToGallery(env, normalizedSample, workerOrigin)
      await replyGalleryInfo(
        env,
        chatId,
        chatType,
        resolved.galleryUrl,
        resolved.gid,
        resolved.token,
        msg.message_id,
        resolved.thumb,
        resolved.thumbDegraded
      )
    } catch (err) {
      const isDegraded = err instanceof EhRelayDegradedError && err.degraded
      await sendMessage(
        env,
        chatId,
        isDegraded
          ? `${DEGRADED_BANNER}\n请改发画廊主页链接（/g/...）直接发起归档解析。`
          : '❌ 无法从表站解析该单页链接（可能为里站专属画廊或页面无效）。\n请直接发送该画廊主页链接（/g/...）即可正常预览和归档下载。',
        { replyToMessageId: msg.message_id }
      )
    }
    return
  }

  if (chatType === 'private') {
    console.log('[bot] ignored private msg', {
      hasText: Boolean(msg.text),
      hasCaption: Boolean(msg.caption),
      entitiesCount: (msg.entities?.length || 0) + (msg.caption_entities?.length || 0),
    })
  }
}

async function handleCallbackQuery(env: Env, query: TgCallbackQuery) {
  const data = query.data || ''
  const msg = query.message
  const userId = query.from.id
  if (!msg) {
    await answerCallbackQuery(env, query.id)
    return
  }

  const chatId = msg.chat.id
  const messageId = msg.message_id

  if (data === 'open_login') {
    await answerCallbackQuery(env, query.id)
    const bot = await getBotIdentity(env)
    await editMessageText(env, chatId, messageId, '点击下方按钮完成登录：', {
      replyMarkup: buildLoginMarkup(env, bot.username, bot.id),
    })
    return
  }

  if (data === 'open_settings') {
    await answerCallbackQuery(env, query.id)
    const prefs = await getUserPrefs(env.BOT_DB, userId)
    await editRichMessage(env, chatId, messageId, buildSettingsRichHtml(prefs), {
      replyMarkup: buildSettingsMarkup(prefs),
      fallbackHtml: buildSettingsText(prefs),
    })
    return
  }

  if (data.startsWith('pref|')) {
    const [, rStr, jpStr] = data.split('|')
    const prefs: DownloadPrefs = {
      resampled: rStr === '1',
      jpTitle: jpStr === '1',
    }
    await setUserPrefs(env.BOT_DB, userId, prefs)
    await answerCallbackQuery(env, query.id, `已保存：${formatPrefsLabel(prefs)}`)
    await editRichMessage(env, chatId, messageId, buildSettingsRichHtml(prefs), {
      replyMarkup: buildSettingsMarkup(prefs),
      fallbackHtml: buildSettingsText(prefs),
    })
    return
  }

  if (data === 'reset_apikey') {
    await answerCallbackQuery(env, query.id)
    const currentKey = await getUserApiKey(env.BOT_DB, userId)
    if (!currentKey) {
      await editMessageText(env, chatId, messageId, '请先使用 /login 授权后再重置 API Key')
      return
    }
    try {
      const res = await resetApiKey(env, currentKey)
      if (!res.api_key) throw new Error('服务端未返回新 API Key')
      await setUserApiKey(env.BOT_DB, userId, res.api_key)
      await editMessageText(
        env,
        chatId,
        messageId,
        `✅ 重置成功\n🔑 新 API Key：<code>${escapeHtml(res.api_key)}</code>`,
        { parseMode: 'HTML' }
      )
    } catch (err) {
      await editMessageText(
        env,
        chatId,
        messageId,
        `❌ 重置失败：${err instanceof Error ? err.message : '未知错误'}`
      )
    }
    return
  }

  // Instant Original / Resampled & JP / EN variant switch (zero GP cost!)
  if (data.startsWith('var|')) {
    const [, gid, token, rStr, jpStr] = data.split('|')
    const saved = await getSavedArchiveLink(env.BOT_DB, userId, gid, token)
    if (!saved?.archive_url) {
      await answerCallbackQuery(env, query.id, '链接记录已过期，请点击重新解析')
      return
    }
    const prefs: DownloadPrefs = {
      resampled: rStr === '1',
      jpTitle: jpStr === '1',
    }
    await answerCallbackQuery(env, query.id, `已切换：${formatPrefsLabel(prefs)}`)
    const cacheTag = saved.cached ? '（缓存）' : ''
    const gpTag =
      !saved.cached && typeof saved.gp_cost === 'number' ? ` · 消耗 ${saved.gp_cost} GP` : ''
    const nextMarkup = buildDownloadResultMarkup(gid, token, saved.archive_url, prefs)

    const richCard = await getGalleryCard(env.BOT_DB, chatId, messageId).catch(() => null)
    if (richCard) {
      const footerHtml =
        `<p>✅ <b>下载链接获取成功${cacheTag}${gpTag}</b><br/>` +
        `📦 当前版本：<b>${escapeHtml(formatPrefsLabel(prefs))}</b></p>`
      const nextRichHtml = buildGalleryRichHtml(richCard.photoUrl, richCard.richBodyHtml, {
        hasSpoiler: richCard.hasSpoiler,
        footerHtml,
      })
      await editRichMessage(env, chatId, messageId, nextRichHtml, { replyMarkup: nextMarkup })
      return
    }

    const baseCaption = stripStatusFooter(msg.caption || '')
    const nextCaption =
      `${baseCaption}\n\n✅ 下载链接获取成功${cacheTag}${gpTag}\n` +
      `📦 当前版本：<b>${formatPrefsLabel(prefs)}</b>`

    await editMessageCaption(env, chatId, messageId, nextCaption, {
      parseMode: 'HTML',
      replyMarkup: nextMarkup,
    })
    return
  }

  // Download parse request
  if (data.startsWith('dl|') || data.startsWith('download|')) {
    await answerCallbackQuery(env, query.id)
    const parts = data.split('|')
    const gid = parts[1]
    const token = parts[2]
    const force = parts[3] === 'force'

    const apiKey = await getUserApiKey(env.BOT_DB, userId)
    if (!apiKey) {
      await replyNeedLogin(env, chatId, msg.chat.type, '⚠️ 请先登录后再获取下载链接')
      return
    }

    const richCard = await getGalleryCard(env.BOT_DB, chatId, messageId).catch(() => null)
    const baseCaption = stripStatusFooter(msg.caption || '')

    if (richCard) {
      const loadingRichHtml = buildGalleryRichHtml(richCard.photoUrl, richCard.richBodyHtml, {
        hasSpoiler: richCard.hasSpoiler,
        footerHtml: `<p>⏳ 正在获取下载链接，请稍等...</p>`,
      })
      await editRichMessage(env, chatId, messageId, loadingRichHtml).catch(() => {})
    } else {
      await editMessageCaption(
        env,
        chatId,
        messageId,
        `${baseCaption}\n\n⏳ 正在获取下载链接，请稍等...`,
        { parseMode: 'HTML' }
      )
    }

    try {
      const result = await parseGallery(env, apiKey, gid, token, force)
      if (!result.archive_url) {
        throw new Error(result.error || '服务端未返回下载链接')
      }

      const prefs = await getUserPrefs(env.BOT_DB, userId)
      await saveArchiveLink(
        env.BOT_DB,
        userId,
        gid,
        token,
        result.archive_url,
        Boolean(result.cached),
        result.gp_cost
      )

      const cacheTag = result.cached ? '（缓存）' : ''
      const gpTag =
        !result.cached && typeof result.gp_cost === 'number' ? ` · 消耗 ${result.gp_cost} GP` : ''
      const nextMarkup = buildDownloadResultMarkup(gid, token, result.archive_url, prefs)

      if (richCard) {
        const latestCard = (await getGalleryCard(env.BOT_DB, chatId, messageId).catch(() => null)) || richCard
        const doneRichHtml = buildGalleryRichHtml(latestCard.photoUrl, latestCard.richBodyHtml, {
          hasSpoiler: latestCard.hasSpoiler,
          footerHtml:
            `<p>✅ <b>下载链接获取成功${cacheTag}${gpTag}</b><br/>` +
            `📦 当前版本：<b>${escapeHtml(formatPrefsLabel(prefs))}</b></p>`,
        })
        await editRichMessage(env, chatId, messageId, doneRichHtml, { replyMarkup: nextMarkup })
      } else {
        const nextCaption =
          `${baseCaption}\n\n✅ 下载链接获取成功${cacheTag}${gpTag}\n` +
          `📦 当前版本：<b>${formatPrefsLabel(prefs)}</b>`

        await editMessageCaption(env, chatId, messageId, nextCaption, {
          parseMode: 'HTML',
          replyMarkup: nextMarkup,
        })
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : '解析失败'
      const retryMarkup: InlineKeyboardMarkup = {
        inline_keyboard: [
          [
            { text: '🌐 跳转画廊', url: `https://e-hentai.org/g/${gid}/${token}/` },
            { text: '🔄 重试下载', callback_data: `dl|${gid}|${token}` },
          ],
        ],
      }
      if (richCard) {
        const errRichHtml = buildGalleryRichHtml(richCard.photoUrl, richCard.richBodyHtml, {
          hasSpoiler: richCard.hasSpoiler,
          footerHtml: `<p>❌ 下载链接获取失败：${escapeHtml(errText)}</p>`,
        })
        await editRichMessage(env, chatId, messageId, errRichHtml, { replyMarkup: retryMarkup })
      } else {
        await editMessageCaption(
          env,
          chatId,
          messageId,
          `${baseCaption}\n\n❌ 下载链接获取失败：${escapeHtml(errText)}`,
          { parseMode: 'HTML', replyMarkup: retryMarkup }
        )
      }
    }
  }
}

async function handleInlineQuery(env: Env, iq: TgInlineQuery, workerOrigin?: string) {
  const query = (iq.query || '').trim()
  const bot = await getBotIdentity(env)

  if (!query) {
    await tgCall(env, 'answerInlineQuery', {
      inline_query_id: iq.id,
      button: { text: '到 Bot 查看更多信息', start_parameter: 'start' },
      results: [
        {
          type: 'article',
          id: crypto.randomUUID(),
          title: '请输入 eh/ex 画廊链接以获取预览',
          input_message_content: { message_text: '请输入 E-Hentai / ExHentai 画廊链接' },
        },
      ],
    })
    return
  }

  const galleryMatch = query.replace(/\/+$/, '').match(GALLERY_URL_RE)
  const sampleMatch = query.replace(/\/+$/, '').match(SAMPLE_URL_RE)
  if (!galleryMatch && !sampleMatch) {
    await tgCall(env, 'answerInlineQuery', {
      inline_query_id: iq.id,
      results: [
        {
          type: 'article',
          id: crypto.randomUUID(),
          title: '链接格式错误',
          input_message_content: { message_text: '请输入合法的 /g/ 或 /s/ 页面链接' },
        },
      ],
    })
    return
  }

  try {
    let gid = ''
    let token = ''
    let galleryUrl = normalizeEhUrl(query)
    let sampleUrlForUpgrade: string | null = null
    let thumbDegraded = false

    if (galleryMatch) {
      gid = galleryMatch[1]
      token = galleryMatch[2]
      galleryUrl = normalizeEhUrl(galleryMatch[0])
    } else if (sampleMatch) {
      const normalizedSample = normalizeEhUrl(sampleMatch[0])
      // 两阶段极速内联：先用 gtoken (~80ms) 拿 gid/token 并立即返回画廊封面，
      // 用户点击发送后再于 chosen_inline_result 异步替换为 /s/ 详情页原图（零内联等待！）
      const gt = await resolveSampleTokenViaGToken(env, normalizedSample)
      if (gt.ok) {
        gid = gt.gid
        token = gt.token
        galleryUrl = gt.galleryUrl
        sampleUrlForUpgrade = normalizedSample
      } else if (gt.invalidPage && !(env.EH_COOKIE || '').trim()) {
        throw new EhRelayDegradedError('invalid_sample_or_ex_only', false)
      } else {
        // gtoken 不可用或配置了里站 Cookie 时回退完整样本解析
        const resolved = await resolveSampleToGallery(env, normalizedSample, workerOrigin)
        gid = resolved.gid
        token = resolved.token
        galleryUrl = resolved.galleryUrl
        sampleUrlForUpgrade = resolved.thumb ? normalizedSample : null
        thumbDegraded = resolved.thumbDegraded
      }
    }

    const replyMarkup: InlineKeyboardMarkup = {
      inline_keyboard: [
        [
          { text: '🌐 跳转画廊', url: galleryUrl },
          { text: '🤖 在 Bot 中打开', url: `https://t.me/${bot.username}?start=${gid}_${token}` },
        ],
      ],
    }

    let info
    try {
      info = await getGalleryInfo(env, gid, token)
    } catch (err) {
      if (err instanceof EhRelayDegradedError && err.degraded) {
        await tgCall(env, 'answerInlineQuery', {
          inline_query_id: iq.id,
          cache_time: 0,
          results: [
            {
              type: 'article',
              id: crypto.randomUUID(),
              title: DEGRADED_BANNER,
              description: `画廊 #${gid} · 点击发送直达解析入口`,
              reply_markup: replyMarkup,
              input_message_content: {
                message_text: buildDegradedGalleryText(galleryUrl, gid),
                parse_mode: 'HTML',
                disable_web_page_preview: true,
              },
            },
          ],
        })
        return
      }
      throw err
    }

    // 阶段 1 固定立即返回轻快的画廊封面图，彻底避免 Telegram 内联卡在拉取 H@H 大图上
    const coverUrl = info.thumb
    const captionHtml = thumbDegraded
      ? `${DEGRADED_BANNER}（已回退画廊封面）\n\n${info.captionHtml}`
      : info.captionHtml
    const resultId = crypto.randomUUID()

    if (info.isH || sampleUrlForUpgrade) {
      await saveInlineSpoiler(
        env.BOT_DB,
        resultId,
        coverUrl,
        captionHtml,
        replyMarkup,
        info.isH,
        sampleUrlForUpgrade
      )
    }

    await tgCall(env, 'answerInlineQuery', {
      inline_query_id: iq.id,
      cache_time: 0,
      results: [
        {
          type: 'photo',
          id: resultId,
          photo_url: coverUrl,
          thumbnail_url: coverUrl,
          title: info.title || '画廊预览',
          caption: captionHtml,
          reply_markup: replyMarkup,
          parse_mode: 'HTML',
        },
      ],
    })
  } catch (err) {
    const isDegraded = err instanceof EhRelayDegradedError && err.degraded
    const isExOnly =
      err instanceof EhRelayDegradedError && !err.degraded && err.message === 'invalid_sample_or_ex_only'
    await tgCall(env, 'answerInlineQuery', {
      inline_query_id: iq.id,
      cache_time: 0,
      results: [
        {
          type: 'article',
          id: crypto.randomUUID(),
          title: isDegraded
            ? DEGRADED_BANNER
            : isExOnly
              ? '无法从表站解析该单页（里站画廊请发 /g/ 链接）'
              : '获取画廊信息失败',
          description: isDegraded
            ? '请改发画廊主页链接（/g/...）直接发起归档解析'
            : isExOnly
              ? '单页链接 /s/ 仅支持表站，请直接粘贴画廊主页 /g/ 链接'
              : '请检查链接或稍后再试',
          input_message_content: {
            message_text: isDegraded
              ? `${DEGRADED_BANNER}\n请改发画廊主页链接（/g/...）直接发起归档解析。`
              : isExOnly
                ? '❌ 无法从表站解析该单页链接（可能为里站专属画廊或页面无效），请改发画廊主页链接（/g/...）。'
                : '获取画廊信息失败，请检查链接或稍后再试',
          },
        },
      ],
    })
  }
}

async function handleChosenInlineResult(
  env: Env,
  chosen: TgChosenInlineResult,
  workerOrigin?: string
) {
  if (!chosen.inline_message_id) return
  const data = await popInlineSpoiler(env.BOT_DB, chosen.result_id)
  if (!data) return

  // 阶段 2：若为 /s/ 单页链接，异步调用节点 + 小鸡反代将已发出的封面替换为对应页详情图（并按需叠加剧透遮罩）
  if (data.sampleUrl) {
    let detailThumb: string | null = null
    try {
      const resolved = await resolveSampleToGallery(env, data.sampleUrl, workerOrigin)
      detailThumb = resolved.thumb
    } catch {
      detailThumb = null
    }

    if (detailThumb) {
      try {
        await tgCall(env, 'editMessageMedia', {
          inline_message_id: chosen.inline_message_id,
          media: {
            type: 'photo',
            media: detailThumb,
            caption: data.caption,
            parse_mode: 'HTML',
            ...(data.isH ? { has_spoiler: true } : {}),
          },
          reply_markup: data.replyMarkup,
        })
        return
      } catch {
        // 详情图拉取/替换失败时静默回退到封面（若为 H 仍补打剧透遮罩）
      }
    }
  }

  if (data.isH) {
    try {
      await tgCall(env, 'editMessageMedia', {
        inline_message_id: chosen.inline_message_id,
        media: {
          type: 'photo',
          media: data.photoUrl,
          caption: data.caption,
          parse_mode: 'HTML',
          has_spoiler: true,
        },
        reply_markup: data.replyMarkup,
      })
    } catch {
      // ignore if message cannot be edited
    }
  }
}

export async function processTelegramUpdate(
  env: Env,
  update: TgUpdate,
  workerOrigin?: string
): Promise<void> {
  if (update.message) {
    await handleMessage(env, update.message, workerOrigin)
  } else if (update.callback_query) {
    await handleCallbackQuery(env, update.callback_query)
  } else if (update.inline_query) {
    await handleInlineQuery(env, update.inline_query, workerOrigin)
  } else if (update.chosen_inline_result) {
    await handleChosenInlineResult(env, update.chosen_inline_result, workerOrigin)
  }
}
