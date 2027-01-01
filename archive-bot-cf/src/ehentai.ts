import type { Env } from './types'

export const GALLERY_URL_RE = /https:\/\/e[-x]hentai\.org\/g\/(\d+)\/([0-9a-f]{10})/i
export const SAMPLE_URL_RE = /https:\/\/e[-x]hentai\.org\/s\/[0-9a-f]{10}\/\d+-\d+/i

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
      res = await fetch(req)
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

export async function resolveSampleToGallery(
  env: Env,
  sampleUrl: string
): Promise<{ galleryUrl: string; gid: string; token: string; thumb: string | null }> {
  const useEx = Boolean(env.EH_COOKIE && env.EH_COOKIE.trim())
  const targetUrl = useEx
    ? sampleUrl.replace('e-hentai.org', 'exhentai.org')
    : sampleUrl.replace('exhentai.org', 'e-hentai.org')

  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
  }
  if (useEx && env.EH_COOKIE) {
    headers.Cookie = env.EH_COOKIE.trim()
  }

  const res = await fetch(targetUrl, { headers, redirect: 'follow' })
  const page = await res.text()
  const match = page.match(GALLERY_URL_RE)
  if (!match) {
    throw new Error('未在 /s/ 页面中找到画廊链接')
  }

  const gid = match[1]
  const token = match[2]
  let thumb: string | null = null
  const photoProxy = (env.PHOTO_PROXY_URL || '').trim()
  if (photoProxy) {
    const imgMatch = page.match(/id="img"[^>]*\ssrc="([^"]+)"/i)
    if (imgMatch?.[1]) {
      thumb = photoProxy + imgMatch[1].replace(/&amp;/g, '&')
    }
  }

  return {
    galleryUrl: `https://e-hentai.org/g/${gid}/${token}/`,
    gid,
    token,
    thumb,
  }
}

export interface GalleryInfo {
  captionHtml: string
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
      const res = await fetch(endpoint, { method: 'POST', headers, body: payload })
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
        throw new Error(meta?.error || '未找到画廊元数据')
      }
      info = meta
      break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!msg.includes('HTTP') && !msg.includes('非 JSON') && !msg.includes('fetch')) {
        throw err
      }
      lastErr = msg
    }
  }

  if (!info) {
    throw new Error(lastErr || '获取画廊元数据失败')
  }

  const filesize = Number(info.filesize || 0)
  const posted = Number(info.posted || 0)
  const nowSec = Math.floor(Date.now() / 1000)
  const userGpCost =
    (Math.floor((filesize / 1e6) * 20) + 1) * (nowSec - posted > 31536000 ? 3 : 1)

  // Group tags by namespace & translate using lightweight cached JSON dicts
  const rawTags: string[] = Array.isArray(info.tags) ? info.tags : []
  const byNs = new Map<string, string[]>()
  for (const t of rawTags) {
    const idx = t.indexOf(':')
    if (idx <= 0) continue
    const ns = t.slice(0, idx)
    const key = t.slice(idx + 1)
    if (!byNs.has(ns)) byNs.set(ns, [])
    byNs.get(ns)!.push(key)
  }

  const namespaces = Array.from(byNs.keys())
  const dicts = await Promise.all(namespaces.map((ns) => loadNamespaceDict(env, ns)))

  const tagLines: string[] = []
  namespaces.forEach((ns, i) => {
    const dict = dicts[i] || {}
    const label = NS_LABELS[ns] || ns
    const translated = byNs
      .get(ns)!
      .slice(0, 18)
      .map((k) => `#${escapeHtml((dict[k] || k).replace(/\s+/g, '_'))}`)
    if (translated.length) {
      tagLines.push(`${label}：${translated.join(' ')}`)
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
  const ratingLine =
    posted < nowSec - 172800 ? `⭐ 评分：${escapeHtml(String(info.rating || '—'))}\n` : ''

  const captionHtml =
    `📌 主标题：${title}\n` +
    ratingLine +
    `<blockquote expandable>📙 副标题：${titleJpn}\n` +
    `📂 类型：${category}\n` +
    `👤 上传者：<a href="https://e-hentai.org/uploader/${encodeURIComponent(info.uploader || '')}">${uploader}</a>\n` +
    `🕒 上传时间：${postedDate}\n` +
    `📄 页数：${info.filecount || 0}\n` +
    (tagLines.length ? `\n${tagLines.join('\n')}\n` : '') +
    `\n💰 预计归档消耗：${userGpCost} GP</blockquote>`

  const thumb = String(info.thumb || '').replace('s.exhentai.org', 'ehgt.org')

  return {
    captionHtml,
    isH: info.category !== 'Non-H',
    thumb,
    title: info.title || '',
  }
}
