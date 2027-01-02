import type { Env } from './types'

export const GALLERY_URL_RE = /(?:https?:\/\/)?(?:www\.)?e[-x]hentai\.org\/g\/(\d+)\/([0-9a-f]{10})/i
export const SAMPLE_URL_RE = /(?:https?:\/\/)?(?:www\.)?e[-x]hentai\.org\/s\/([0-9a-f]{10})\/(\d+)-(\d+)/i

export function normalizeEhUrl(raw: string): string {
  const cleaned = String(raw || '').trim()
  if (!cleaned) return cleaned
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`
  return withScheme.replace(/^http:\/\//i, 'https://').replace(/^(https:\/\/)www\./i, '$1')
}

const NS_LABELS: Record<string, string> = {
  language: '语言',
  parody: '原作',
  character: '角色',
  group: '社团',
  artist: '作者',
  cosplayer: 'Coser',
  male: '男性',
  female: '女性',
  mixed: '混合',
  other: '其他',
  reclass: '重新分类',
}

// 内存缓存单个 Worker isolate 的命名空间翻译字典（极低延迟、零 D1 消耗）
const nsMemoryCache = new Map<string, { exp: number; data: Record<string, string> }>()
const NS_CACHE_TTL_MS = 6 * 60 * 60 * 1000

export function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

async function loadNamespaceDict(
  env: Env,
  namespace: string
): Promise<Record<string, string>> {
  const baseUrl = (env.TAG_BASE_URL || '').trim().replace(/\/+$/, '')
  if (!baseUrl) return {}

  const cached = nsMemoryCache.get(namespace)
  if (cached && cached.exp > Date.now()) {
    return cached.data
  }

  const url = `${baseUrl}/${encodeURIComponent(namespace)}.json`
  try {
    const cache = (caches as unknown as { default?: Cache }).default
    const req = new Request(url, { method: 'GET' })
    let res = cache ? await cache.match(req) : undefined

    if (!res) {
      res = await fetchWithTimeout(url, { method: 'GET' }, 4000)
      if (!res.ok) return {}
      if (cache) {
        const clone = new Response(res.clone().body, {
          status: res.status,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=21600',
          },
        })
        await cache.put(req, clone)
      }
    }

    const dict = (await res.json()) as Record<string, string>
    nsMemoryCache.set(namespace, { exp: Date.now() + NS_CACHE_TTL_MS, data: dict })
    return dict
  } catch {
    return {}
  }
}

async function translateTagsViaRelay(
  env: Env,
  rawTags: string[]
): Promise<{ labels: Record<string, string>; translated: Record<string, string> } | null> {
  if (!rawTags.length) return { labels: {}, translated: {} }
  const relayOrigins = parseRelayOrigins(env)
  const proxySecret = (env.EH_API_PROXY_SECRET || '').trim()

  for (const origin of relayOrigins) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (proxySecret) headers['X-Proxy-Secret'] = proxySecret
    try {
      const res = await fetchWithTimeout(
        `${origin}/tags/translate`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ tags: rawTags.slice(0, 200) }),
        },
        2500
      )
      if (!res.ok) continue
      const data = (await res.json()) as {
        ok?: boolean
        labels?: Record<string, string>
        translated?: Record<string, string>
      }
      if (data?.ok && data.translated) {
        return {
          labels: data.labels || {},
          translated: data.translated || {},
        }
      }
    } catch {
      // 小鸡离线或超时，无缝降级到 CF Pages 静态分片字典
    }
  }
  return null
}

function parseRelayOrigins(env: Env): string[] {
  return String(env.EH_API_PROXY_URLS || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s))
    .map((s) => {
      try {
        return new URL(s).origin
      } catch {
        return ''
      }
    })
    .filter(Boolean)
}

function getImgSignSecret(env: Env): string {
  return String(env.EH_API_PROXY_SECRET || env.WEBHOOK_SECRET || env.BOT_TOKEN || '').trim()
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function buildSignedProxyImgUrl(
  env: Env,
  workerOrigin: string,
  imgUrl: string,
  ttlSec = 7200
): Promise<string | null> {
  const secret = getImgSignSecret(env)
  if (!secret || !workerOrigin || !imgUrl) return null
  const exp = Math.floor(Date.now() / 1000) + ttlSec
  const sig = await hmacSha256Hex(secret, `${exp}|${imgUrl}`)
  const out = new URL('/img', workerOrigin)
  out.searchParams.set('u', imgUrl)
  out.searchParams.set('exp', String(exp))
  out.searchParams.set('sig', sig)
  return out.toString()
}

export async function verifySignedProxyImg(
  env: Env,
  imgUrl: string,
  expStr: string,
  sigHex: string
): Promise<boolean> {
  const secret = getImgSignSecret(env)
  if (!secret || !imgUrl || !expStr || !sigHex) return false
  const exp = Number.parseInt(expStr, 10)
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false
  const expected = await hmacSha256Hex(secret, `${exp}|${imgUrl}`)
  return constantTimeEq(sigHex.toLowerCase(), expected)
}

export class EhRelayDegradedError extends Error {
  readonly degraded: boolean
  constructor(message: string, degraded = true) {
    super(message)
    this.name = 'EhRelayDegradedError'
    this.degraded = degraded
  }
}

function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  return fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  })
}

export async function fetchProxiedImage(env: Env, imgUrl: string): Promise<Response | null> {
  const relayOrigins = parseRelayOrigins(env)
  const proxySecret = (env.EH_API_PROXY_SECRET || '').trim()

  for (const origin of relayOrigins) {
    const relayUrl = new URL('/img', origin)
    relayUrl.searchParams.set('url', imgUrl)
    const headers: Record<string, string> = {}
    if (proxySecret) headers['X-Proxy-Secret'] = proxySecret
    try {
      const res = await fetchWithTimeout(relayUrl.toString(), { method: 'GET', headers }, 8000)
      if (res.ok && (res.headers.get('content-type') || '').toLowerCase().startsWith('image/')) {
        return new Response(res.body, {
          status: 200,
          headers: {
            'Content-Type': res.headers.get('content-type') || 'image/jpeg',
            'Cache-Control': 'public, max-age=3600',
          },
        })
      }
    } catch {
      // try next relay
    }
  }
  return null
}

async function checkAnyRelayHealthy(env: Env, relayOrigins: string[]): Promise<boolean> {
  if (!relayOrigins.length) return false
  const proxySecret = (env.EH_API_PROXY_SECRET || '').trim()
  for (const origin of relayOrigins) {
    const headers: Record<string, string> = {}
    if (proxySecret) headers['X-Proxy-Secret'] = proxySecret
    try {
      const res = await fetchWithTimeout(`${origin}/`, { method: 'GET', headers }, 2500)
      const ctype = (res.headers.get('content-type') || '').toLowerCase()
      if (res.ok && ctype.includes('application/json')) {
        return true
      }
    } catch {
      // try next relay
    }
  }
  return false
}

function extractSampleImgUrl(page: string): string | null {
  const tagMatch = page.match(/<img\b[^>]*\bid=["']img["'][^>]*>/i)
  if (!tagMatch) return null
  const srcMatch = tagMatch[0].match(/\bsrc=["']([^"']+)["']/i)
  return srcMatch?.[1] ? srcMatch[1].replace(/&amp;/g, '&').trim() : null
}

async function wrapSampleThumb(
  env: Env,
  rawImgUrl: string | null,
  workerOrigin?: string,
  relayReachable = true
): Promise<string | null> {
  if (!rawImgUrl) return null
  const photoProxy = (env.PHOTO_PROXY_URL || '').trim()
  if (photoProxy) {
    return photoProxy + rawImgUrl
  }
  if (relayReachable && workerOrigin && parseRelayOrigins(env).length > 0) {
    return await buildSignedProxyImgUrl(env, workerOrigin, rawImgUrl)
  }
  return null
}

export async function resolveSampleTokenViaGToken(
  env: Env,
  sampleUrl: string
): Promise<
  | { ok: true; gid: string; token: string; galleryUrl: string }
  | { ok: false; invalidPage: boolean; error: string }
> {
  const normalized = normalizeEhUrl(sampleUrl)
  const m = normalized.match(SAMPLE_URL_RE)
  if (!m) {
    return { ok: false, invalidPage: true, error: 'invalid sample url' }
  }
  const ptoken = m[1]
  const gid = m[2]
  const page = Number.parseInt(m[3], 10)
  if (!Number.isFinite(page) || page <= 0) {
    return { ok: false, invalidPage: true, error: 'invalid sample page number' }
  }

  const payload = JSON.stringify({
    method: 'gtoken',
    pagelist: [[Number(gid), ptoken, page]],
  })

  const proxyUrls = String(env.EH_API_PROXY_URLS || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s))
  const endpoints = [...proxyUrls, 'https://api.e-hentai.org/api.php']
  const proxySecret = (env.EH_API_PROXY_SECRET || '').trim()

  let lastErr = 'gtoken unreachable'
  for (const endpoint of endpoints) {
    const isProxy = endpoint !== 'https://api.e-hentai.org/api.php'
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (isProxy && proxySecret) headers['X-Proxy-Secret'] = proxySecret
    try {
      const res = await fetchWithTimeout(
        endpoint,
        { method: 'POST', headers, body: payload },
        isProxy ? 3500 : 4000
      )
      if (!res.ok) {
        lastErr = `gtoken HTTP ${res.status}`
        continue
      }
      const text = await res.text()
      let json: { tokenlist?: Array<{ gid?: number; token?: string; error?: string }>; error?: string }
      try {
        json = JSON.parse(text)
      } catch {
        lastErr = 'gtoken non-JSON response'
        continue
      }
      if (json.error) {
        lastErr = json.error
        continue
      }
      const item = json.tokenlist?.[0]
      if (item?.token) {
        return {
          ok: true,
          gid,
          token: item.token,
          galleryUrl: `https://e-hentai.org/g/${gid}/${item.token}/`,
        }
      }
      if (item?.error) {
        return { ok: false, invalidPage: true, error: item.error }
      }
      lastErr = 'empty tokenlist'
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
    }
  }

  return { ok: false, invalidPage: false, error: lastErr }
}

export async function resolveSampleToGallery(
  env: Env,
  rawSampleUrl: string,
  workerOrigin?: string
): Promise<{
  galleryUrl: string
  gid: string
  token: string
  thumb: string | null
  thumbDegraded: boolean
}> {
  const sampleUrl = normalizeEhUrl(rawSampleUrl)
  const cookie = (env.EH_COOKIE || '').trim()
  const relayOrigins = parseRelayOrigins(env)
  const proxySecret = (env.EH_API_PROXY_SECRET || '').trim()

  let anyRelayResponded = false
  let explicitInvalidPage = false

  // 1. 优先并行：借道主控在线节点 WebSocket 代抓 ~4 KB /s/ HTML + 轻量探测小鸡 /img 存活
  //    （省去英国小鸡必 451 的串行等待，且节点绝不拉图，图仍由小鸡 /img 拉取转码）
  const apiBase = (env.API_BASE || '').trim().replace(/\/+$/, '')
  const adminToken = (env.ADMIN_TOKEN || '').trim()
  if (apiBase && adminToken) {
    try {
      const [nodeRes, relayHealthy] = await Promise.all([
        fetchWithTimeout(
          `${apiBase}/api/v1/admin/sample-query`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({ url: sampleUrl }),
          },
          7500
        ).catch(() => null),
        relayOrigins.length > 0 && !env.PHOTO_PROXY_URL?.trim()
          ? checkAnyRelayHealthy(env, relayOrigins)
          : Promise.resolve(false),
      ])

      if (relayHealthy) {
        anyRelayResponded = true
      }

      if (nodeRes) {
        const data = (await nodeRes.json().catch(() => null)) as {
          ok?: boolean
          node_id?: string
          gallery_url?: string
          gid?: string
          token?: string
          img_url?: string | null
          error?: string
        } | null

        if (nodeRes.ok && data?.ok && data.gid && data.token) {
          const thumb = await wrapSampleThumb(env, data.img_url || null, workerOrigin, relayHealthy)
          console.log('[sample] resolved via node', {
            nodeId: data.node_id || 'unknown',
            hasImg: Boolean(data.img_url),
            relayReachable: relayHealthy,
            thumbWrapped: Boolean(thumb),
          })
          return {
            galleryUrl: data.gallery_url || `https://e-hentai.org/g/${data.gid}/${data.token}/`,
            gid: data.gid,
            token: data.token,
            thumb,
            thumbDegraded: Boolean(data.img_url && !thumb),
          }
        }

        if (data?.error && /invalid page|invalid sample url/i.test(data.error)) {
          explicitInvalidPage = true
        }
      }
    } catch {
      // fall through
    }
  }

  // 2. 故障转移：通过自建小鸡反代池抓取 /s/ 页面（非英国反代或配置了 EH_COOKIE 时可直接成功）
  if (!explicitInvalidPage || Boolean(cookie)) {
    for (const origin of relayOrigins) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (proxySecret) headers['X-Proxy-Secret'] = proxySecret
      try {
        const res = await fetchWithTimeout(
          `${origin}/sample`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ url: sampleUrl, ...(cookie ? { cookie } : {}) }),
          },
          4000
        )
        const ctype = (res.headers.get('content-type') || '').toLowerCase()
        if (ctype.includes('application/json')) {
          anyRelayResponded = true
        }
        if (!res.ok) continue
        const data = (await res.json()) as {
          ok?: boolean
          gallery_url?: string
          gid?: string
          token?: string
          img_url?: string | null
        }
        if (data?.ok && data.gid && data.token) {
          const thumb = await wrapSampleThumb(env, data.img_url || null, workerOrigin, true)
          return {
            galleryUrl: data.gallery_url || `https://e-hentai.org/g/${data.gid}/${data.token}/`,
            gid: data.gid,
            token: data.token,
            thumb,
            thumbDegraded: Boolean(data.img_url && !thumb),
          }
        }
      } catch {
        // try next relay
      }
    }
  }

  // 3. 封面保底：即使所有节点离线或小鸡地区受限，仍通过 gtoken API 解析画廊 gid/token，确保能返回封面 + 归档入口
  if (!explicitInvalidPage) {
    const gt = await resolveSampleTokenViaGToken(env, sampleUrl)
    if (gt.ok) {
      console.log('[sample] fallback via gtoken (cover only)', { gid: gt.gid })
      return {
        galleryUrl: gt.galleryUrl,
        gid: gt.gid,
        token: gt.token,
        thumb: null,
        thumbDegraded: true,
      }
    }
    if (gt.invalidPage) {
      explicitInvalidPage = true
    }
  }

  // 若表站节点与 gtoken 均明确返回 Invalid page（常见于里站专属画廊或无效链接），直接给出准确提示，绝不误报“业务降级”
  if (explicitInvalidPage) {
    throw new EhRelayDegradedError('invalid_sample_or_ex_only', false)
  }

  const relayReachable = relayOrigins.length === 0 ? false : anyRelayResponded

  // 4. 兜底直连（CF 边缘节点尝试抓取 /s/ 页面）
  const useEx = Boolean(cookie)
  const targetUrl = useEx
    ? sampleUrl.replace('e-hentai.org', 'exhentai.org')
    : sampleUrl.replace('exhentai.org', 'e-hentai.org')

  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
  }
  if (useEx) {
    headers.Cookie = cookie
  }

  let page = ''
  try {
    const res = await fetchWithTimeout(targetUrl, { headers, redirect: 'follow' }, 5000)
    if (!res.ok) {
      throw new EhRelayDegradedError(`sample page HTTP ${res.status}`, true)
    }
    page = await res.text()
  } catch (err) {
    if (err instanceof EhRelayDegradedError) throw err
    throw new EhRelayDegradedError(
      err instanceof Error ? err.message : 'sample page unreachable',
      true
    )
  }

  const match = page.match(GALLERY_URL_RE)
  if (!match) {
    const isInvalidPage = /invalid page/i.test(page)
    throw new EhRelayDegradedError(
      isInvalidPage ? '无效的单页链接' : '未在 /s/ 页面中找到画廊链接',
      !isInvalidPage || !relayReachable
    )
  }

  const gid = match[1]
  const token = match[2]
  const rawImgUrl = extractSampleImgUrl(page)
  const finalRelayReachable =
    relayReachable ||
    (Boolean(rawImgUrl) && relayOrigins.length > 0 && !env.PHOTO_PROXY_URL?.trim()
      ? await checkAnyRelayHealthy(env, relayOrigins)
      : false)
  const thumb = await wrapSampleThumb(env, rawImgUrl, workerOrigin, finalRelayReachable)

  return {
    galleryUrl: `https://e-hentai.org/g/${gid}/${token}/`,
    gid,
    token,
    thumb,
    thumbDegraded: !finalRelayReachable && !env.PHOTO_PROXY_URL?.trim(),
  }
}

export interface GalleryInfo {
  captionHtml: string
  richBodyHtml: string
  isH: boolean
  thumb: string
  title: string
}

export async function getGalleryInfo(
  env: Env,
  gid: string,
  token: string
): Promise<GalleryInfo> {
  const payload = JSON.stringify({
    method: 'gdata',
    gidlist: [[Number(gid), token]],
    namespace: 1,
  })

  const proxyUrls = String(env.EH_API_PROXY_URLS || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s))
  const endpoints = [...proxyUrls, 'https://api.e-hentai.org/api.php']
  const proxySecret = (env.EH_API_PROXY_SECRET || '').trim()

  let info: any = null
  let lastErr = ''

  for (const endpoint of endpoints) {
    const isProxy = endpoint !== 'https://api.e-hentai.org/api.php'
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (isProxy && proxySecret) {
      headers['X-Proxy-Secret'] = proxySecret
    }
    try {
      const res = await fetchWithTimeout(
        endpoint,
        { method: 'POST', headers, body: payload },
        isProxy ? 4500 : 5000
      )
      if (!res.ok) {
        lastErr = `E-Hentai API HTTP ${res.status}`
        continue
      }
      const text = await res.text()
      let json: { gmetadata?: any[]; error?: string }
      try {
        json = JSON.parse(text)
      } catch {
        lastErr = `E-Hentai 返回非 JSON（可能 IP 受限）`
        continue
      }
      if (json.error) {
        lastErr = json.error
        continue
      }
      const meta = json.gmetadata?.[0]
      if (!meta || meta.error) {
        throw new EhRelayDegradedError(meta?.error || '未找到画廊元数据', false)
      }
      info = meta
      break
    } catch (err) {
      if (err instanceof EhRelayDegradedError) {
        throw err
      }
      const msg = err instanceof Error ? err.message : String(err)
      lastErr = msg
    }
  }

  if (!info) {
    throw new EhRelayDegradedError(lastErr || '获取画廊元数据失败', true)
  }

  const filesize = Number(info.filesize || 0)
  const posted = Number(info.posted || 0)
  const nowSec = Math.floor(Date.now() / 1000)
  const userGpCost =
    (Math.floor((filesize / 1e6) * 20) + 1) * (nowSec - posted > 31536000 ? 3 : 1)

  // Group tags by namespace & translate:
  // 1) Primary: 小鸡 gdata-relay /tags/translate（实时同步 EhTagTranslation，极小载荷 <1KB）
  // 2) Fallback: Cloudflare Pages 静态分片字典 TAG_BASE_URL（小鸡离线时无缝降级兜底）
  const rawTags: string[] = Array.isArray(info.tags) ? info.tags : []
  const byNs = new Map<string, string[]>()
  for (const t of rawTags) {
    const idx = t.indexOf(':')
    if (idx <= 0) continue
    const ns = t.slice(0, idx).toLowerCase()
    const key = t.slice(idx + 1)
    if (!byNs.has(ns)) byNs.set(ns, [])
    byNs.get(ns)!.push(key)
  }

  const namespaces = Array.from(byNs.keys())
  const relayTrans = await translateTagsViaRelay(env, rawTags)
  const fallbackDicts = relayTrans
    ? null
    : await Promise.all(namespaces.map((ns) => loadNamespaceDict(env, ns)))

  const tagLines: string[] = []
  const richTagItems: string[] = []
  let totalTagCount = 0
  namespaces.forEach((ns, i) => {
    const dict = fallbackDicts ? fallbackDicts[i] || {} : null
    const label =
      (relayTrans?.labels && relayTrans.labels[ns]) || NS_LABELS[ns] || ns
    const nsKeys = byNs.get(ns)!
    totalTagCount += nsKeys.length
    const translated = nsKeys
      .slice(0, 18)
      .map((k) => {
        const zh = relayTrans
          ? relayTrans.translated[`${ns}:${k}`]
          : dict?.[k]
        return `#${escapeHtml((zh || k).replace(/\s+/g, '_'))}`
      })
    if (translated.length) {
      tagLines.push(`${label}：${translated.join(' ')}`)
      richTagItems.push(`<li><b>${escapeHtml(label)}：</b>${translated.join(' ')}</li>`)
    }
  })

  const postedDate = new Date((posted + 8 * 3600) * 1000)
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ')

  const title = escapeHtml(info.title || '')
  const titleJpn = escapeHtml(info.title_jpn || '—')
  const category = escapeHtml(info.category || '—')
  const uploader = escapeHtml(info.uploader || '—')
  const uploaderUrl = `https://e-hentai.org/uploader/${encodeURIComponent(info.uploader || '')}`
  const showRating = posted < nowSec - 172800
  const ratingStr = escapeHtml(String(info.rating || '—'))
  const filecount = Number(info.filecount || 0)
  const ratingLine = showRating ? `⭐ 评分：${ratingStr}\n` : ''

  // 经典 caption（用于内联模式与 sendPhoto 降级兜底；控制长度避免触发 Telegram 1024 字符上限）
  const baseHeader = `📌 <b>${title}</b>\n${ratingLine}`
  const baseMeta =
    `📙 副标题：${titleJpn}\n` +
    `📂 类型：${category} · 📄 ${filecount} 页\n` +
    `👤 上传者：<a href="${uploaderUrl}">${uploader}</a>\n` +
    `🕒 上传时间：${postedDate}\n`
  const baseFooter = `\n💰 预计归档消耗：${userGpCost} GP`
  let fittedTags = ''
  if (tagLines.length) {
    const budget = Math.max(0, 900 - baseHeader.length - baseMeta.length - baseFooter.length)
    const kept: string[] = []
    let used = 0
    for (const line of tagLines) {
      if (used + line.length + 1 > budget) break
      kept.push(line)
      used += line.length + 1
    }
    if (kept.length) {
      fittedTags = `\n${kept.join('\n')}\n`
    }
  }
  const captionHtml =
    `${baseHeader}<blockquote expandable>${baseMeta}${fittedTags}${baseFooter}</blockquote>`

  // 文章模式主体（Bot API 10.1+ Rich Message：紧凑表格 + 双折叠块）
  const ratingAndCost = showRating
    ? `⭐ ${ratingStr} · 💰 <code>${userGpCost} GP</code>`
    : `💰 <code>${userGpCost} GP</code>`
  const richParts: string[] = [
    `<h3>📌 ${title}</h3>`,
    `<table bordered striped compact>` +
      `<tr><td>类型 / 页数</td><td><b>${category}</b> · ${filecount} 页</td></tr>` +
      `<tr><td>评分 / 消耗</td><td>${ratingAndCost}</td></tr>` +
      `</table>`,
    `<details><summary>📄 画廊详情（副标题 / 上传者 / 时间）</summary>` +
      `<ul>` +
      `<li><b>副标题：</b>${titleJpn}</li>` +
      `<li><b>上传者：</b><a href="${uploaderUrl}">${uploader}</a></li>` +
      `<li><b>上传时间：</b>${postedDate}</li>` +
      `</ul></details>`,
  ]
  if (richTagItems.length) {
    richParts.push(
      `<details><summary>🏷 标签一览（共 ${totalTagCount} 项）</summary>` +
        `<ul>${richTagItems.join('')}</ul></details>`
    )
  }
  const richBodyHtml = richParts.join('\n')

  const thumb = String(info.thumb || '').replace('s.exhentai.org', 'ehgt.org')

  return {
    captionHtml,
    richBodyHtml,
    isH: info.category !== 'Non-H',
    thumb,
    title: info.title || '',
  }
}
