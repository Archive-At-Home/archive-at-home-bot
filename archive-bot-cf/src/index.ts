import { ensureSchema } from './db'
import { BOT_COMMANDS, processTelegramUpdate } from './handlers'
import { tgCall } from './telegram'
import type { Env, TgUpdate } from './types'

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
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

    // 一键初始化端点：注册 Telegram Webhook + 命令菜单 + 初始化 D1 表结构
    if (request.method === 'GET' && url.pathname === '/setup') {
      const secret = url.searchParams.get('secret') || ''
      if (env.WEBHOOK_SECRET && secret !== env.WEBHOOK_SECRET) {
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
          ...(env.WEBHOOK_SECRET ? { secret_token: env.WEBHOOK_SECRET } : {}),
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

    // Telegram Webhook 入口
    if (request.method === 'POST' && url.pathname === '/webhook') {
      if (env.WEBHOOK_SECRET) {
        const headerSecret = request.headers.get('x-telegram-bot-api-secret-token') || ''
        if (headerSecret !== env.WEBHOOK_SECRET) {
          return new Response('Unauthorized', { status: 401 })
        }
      }

      let update: TgUpdate
      try {
        update = (await request.json()) as TgUpdate
      } catch {
        return new Response('Bad Request', { status: 400 })
      }

      // 使用 ctx.waitUntil 异步执行解析（支持最长 45 秒归档等待），立即返回 200 给 Telegram 防止超时重试
      ctx.waitUntil(
        processTelegramUpdate(env, update).catch((err) => {
          console.error('[bot] update error:', err)
        })
      )

      return new Response('ok', { status: 200 })
    }

    return new Response('Not Found', { status: 404 })
  },
}
