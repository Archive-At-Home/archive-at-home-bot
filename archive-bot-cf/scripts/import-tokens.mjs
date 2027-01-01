/**
 * 将旧版 Python Bot 的 data/user_service_tokens.json 转换为 D1 SQL 导入文件，
 * 实现老用户 100% 无感迁移（无需重新登录）。
 *
 * 用法：
 *   node scripts/import-tokens.mjs ../data/user_service_tokens.json ./import-users.sql
 *   npx wrangler d1 execute archive-at-home-bot-db --remote --file=./import-users.sql
 */
import fs from 'node:fs/promises'
import path from 'node:path'

function sqlEscape(str) {
  return String(str).replace(/'/g, "''")
}

async function main() {
  const inputPath = path.resolve(process.argv[2] || '../data/user_service_tokens.json')
  const outputPath = path.resolve(process.argv[3] || './import-users.sql')

  const raw = await fs.readFile(inputPath, 'utf-8')
  const map = JSON.parse(raw)
  const now = Math.floor(Date.now() / 1000)

  const lines = [
    `CREATE TABLE IF NOT EXISTS bot_users (`,
    `  tg_user_id TEXT PRIMARY KEY,`,
    `  api_key TEXT,`,
    `  prefer_resampled INTEGER NOT NULL DEFAULT 0,`,
    `  prefer_jp_title INTEGER NOT NULL DEFAULT 1,`,
    `  updated_at INTEGER NOT NULL`,
    `);`,
  ]

  let count = 0
  for (const [tgId, apiKey] of Object.entries(map)) {
    if (!tgId || !apiKey) continue
    lines.push(
      `INSERT INTO bot_users (tg_user_id, api_key, prefer_resampled, prefer_jp_title, updated_at) ` +
        `VALUES ('${sqlEscape(tgId)}', '${sqlEscape(apiKey)}', 0, 1, ${now}) ` +
        `ON CONFLICT(tg_user_id) DO UPDATE SET api_key = excluded.api_key, updated_at = excluded.updated_at;`
    )
    count++
  }

  await fs.writeFile(outputPath, lines.join('\n') + '\n', 'utf-8')
  console.log(`Generated ${outputPath} with ${count} users.`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
