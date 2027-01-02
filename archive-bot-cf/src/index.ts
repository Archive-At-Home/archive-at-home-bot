import { ensureSchema } from './db'
import { fetchProxiedImage, verifySignedProxyImg } from './ehentai'
import { BOT_COMMANDS, processTelegramUpdate } from './handlers'
import { tgCall } from './telegram'
import type { Env, TgUpdate } from './types'

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const ab = enc.encode(a)
  const bb = enc.encode(b)
  if (ab.length !== bb.length) return false
  let diff = 0
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i]
  return diff === 0
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)

    // 健康检查
    if (request.method === 'GET' && url.pathname === '/') {
      return new Response(
        JSON.stringify({ ok: true, service: 'archive-at-home-bot (Cloudflare Workers)' }),
        { status: 200, headers: JSON_HEADERS }
      )
    }

    // 签名缩略图反代入口（443 HTTPS 供 Telegram 拉取指定 /s/ 页 H@H 缩略图，HMAC 防盗刷 + CF 边缘缓存）
    if (request.method === 'GET' && url.pathname === '/img') {
      const targetUrl = (url.searchParams.get('u') || '').trim()
      const exp = (url.searchParams.get('exp') || '').trim()
      const sig = (url.searchParams.get('sig') || '').trim()
      const valid = await verifySignedProxyImg(env, targetUrl, exp, sig)
      if (!valid) {
        return new Response('Forbidden', { status: 403 })
      }

      const cache = (caches as unknown as { default?: Cache }).default
      const cacheKey = new Request(url.toString(), { method: 'GET' })
      if (cache) {
        const hit = await cache.match(cacheKey)
        if (hit) return hit
      }

      const imgRes = await fetchProxiedImage(env, targetUrl)
      if (!imgRes) {
        return new Response('Bad Gateway', { status: 502 })
      }
      if (cache) {
        ctx.waitUntil(cache.put(cacheKey, imgRes.clone()))
      }
      return imgRes
    }

    // 一键初始化端点：注册 Telegram Webhook + 命令菜单 + 初始化 D1 表结构
    if (request.method === 'GET' && url.pathname === '/setup') {
      const expectedSecret = String(env.WEBHOOK_SECRET || '').trim()
      if (!expectedSecret) {
        return new Response(
          JSON.stringify({ ok: false, error: 'WEBHOOK_SECRET not configured' }),
          { status: 503, headers: JSON_HEADERS }
        )
      }
      const secret = url.searchParams.get('secret') || ''
      if (!constantTimeEqual(secret, expectedSecret)) {
        return new Response(JSON.stringify({ ok: false, error: 'Invalid secret' }), {
          status: 403,
          headers: JSON_HEADERS,
        })
      }

      try {
        await ensureSchema(env.BOT_DB)
        const webhookUrl = `${url.origin}/webhook`
        await tgCall(env, 'setWebhook', {
          url: webhookUrl,
          secret_token: expectedSecret,
          allowed_updates: [
            'message',
            'callback_query',
            'inline_query',
            'chosen_inline_result',
          ],
        })
        await tgCall(env, 'setMyCommands', { commands: BOT_COMMANDS })

        return new Response(
          JSON.stringify({
            ok: true,
            webhookUrl,
            commands: BOT_COMMANDS.map((c) => `/${c.command}`),
            webhookSecretEnforced: true,
          }),
          { status: 200, headers: JSON_HEADERS }
        )
      } catch (err) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : 'Setup failed',
          }),
          { status: 500, headers: JSON_HEADERS }
        )
      }
    }

    // Telegram Webhook 入口（强制校验 secret_token，未配置时 fail-closed）
    if (request.method === 'POST' && url.pathname === '/webhook') {
      const expectedSecret = String(env.WEBHOOK_SECRET || '').trim()
      if (!expectedSecret) {
        return new Response('Webhook secret not configured', { status: 503 })
      }
      const headerSecret = request.headers.get('x-telegram-bot-api-secret-token') || ''
      if (!constantTimeEqual(headerSecret, expectedSecret)) {
        return new Response('Unauthorized', { status: 401 })
      }

      let update: TgUpdate
      try {
        update = (await request.json()) as TgUpdate
      } catch {
        return new Response('Bad Request', { status: 400 })
      }

      // 使用 ctx.waitUntil 异步执行解析（支持最长 45 秒归档等待），立即返回 200 给 Telegram 防止超时重试
      ctx.waitUntil(
        processTelegramUpdate(env, update, url.origin).catch((err) => {
          console.error('[bot] update error:', err)
        })
      )

      return new Response('ok', { status: 200 })
    }

    return new Response('Not Found', { status: 404 })
  },
}
