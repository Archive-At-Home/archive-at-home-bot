import type { DownloadPrefs, Env } from './types'

export class ServiceApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface AahMeResponse {
  user: {
    id: string
    email?: string | null
    nickname?: string
    provider?: string
    telegram_id?: number | null
    api_key?: string
    status?: string
    level?: number
  }
  balance: number
}

export interface AahParseResponse {
  cached?: boolean
  gp_cost?: number
  archive_url?: string
  error?: string
}

const HATH_ARCHIVE_RE = /^(https?:\/\/[^/]+\/archive\/[^/]+\/[^/]+\/[^/]+)\/(\d+)(\?.*)?$/i

export function isHathArchiveUrl(url?: string | null): boolean {
  return Boolean(url && HATH_ARCHIVE_RE.test(url.trim()))
}

export function buildArchiveVariantUrl(rawUrl: string, prefs: DownloadPrefs): string {
  const trimmed = (rawUrl || '').trim()
  const match = trimmed.match(HATH_ARCHIVE_RE)
  if (!match) return trimmed
  const flag = (prefs.resampled ? 1 : 0) + (prefs.jpTitle ? 2 : 0)
  return `${match[1]}/${flag}?start=1`
}

export function formatPrefsLabel(prefs: DownloadPrefs): string {
  const q = prefs.resampled ? '重采样 1280x' : '原档'
  const t = prefs.jpTitle ? '日语标题' : '英文标题'
  return `${q} · ${t}`
}

export function getApiBase(env: Env): string {
  return (env.API_BASE || 'https://api.archive-at-home.org').replace(/\/+$/, '')
}

export function getLoginUrl(env: Env, botUsername: string, botId?: number): string {
  const url = new URL('/auth/telegram/login', getApiBase(env))
  url.searchParams.set('redirect_url', `https://t.me/${botUsername}`)
  if (botId !== undefined) {
    url.searchParams.set('botId', String(botId))
  }
  return url.toString()
}

async function callApi<T>(
  env: Env,
  method: 'GET' | 'POST',
  path: string,
  apiKey: string,
  body?: Record<string, unknown>
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'X-Client': env.API_CLIENT || 'bot/tg-official',
  }
  if (body) {
    headers['Content-Type'] = 'application/json'
  }

  const res = await fetch(`${getApiBase(env)}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })

  const text = await res.text()
  let json: any = {}
  try {
    json = text ? JSON.parse(text) : {}
  } catch {
    json = { error: text || `HTTP ${res.status}` }
  }

  if (!res.ok) {
    throw new ServiceApiError(res.status, json?.error || json?.message || `HTTP ${res.status}`)
  }
  return json as T
}

export async function getMe(env: Env, apiKey: string): Promise<AahMeResponse> {
  return await callApi<AahMeResponse>(env, 'GET', '/api/v1/me', apiKey)
}

export async function resetApiKey(env: Env, apiKey: string): Promise<{ api_key: string }> {
  return await callApi<{ api_key: string }>(env, 'POST', '/api/v1/me/reset-key', apiKey)
}

export async function parseGallery(
  env: Env,
  apiKey: string,
  gid: string,
  token: string,
  force = false
): Promise<AahParseResponse> {
  return await callApi<AahParseResponse>(env, 'POST', '/api/v1/parse', apiKey, {
    gallery_id: gid,
    gallery_key: token,
    force,
  })
}
