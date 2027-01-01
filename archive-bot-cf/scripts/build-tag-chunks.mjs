/**
 * 从 EhTagTranslation/Database 下载最新 db.text.json，
 * 精简掉所有介绍/外链，仅保留 `tag -> 中文名`，按命名空间拆分成超小静态 JSON。
 *
 * 用法：
 *   node scripts/build-tag-chunks.mjs [输出目录]
 * 例如输出到官网静态目录，利用 Cloudflare Pages 免费 CDN 托管：
 *   node scripts/build-tag-chunks.mjs ../../ArchiveAtHome-Web/public/tags
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const SOURCE_URL =
  'https://github.com/EhTagTranslation/Database/releases/latest/download/db.text.json'

async function main() {
  const outDir = path.resolve(process.argv[2] || './dist-tags')
  console.log('Downloading EhTagTranslation db.text.json ...')
  const res = await fetch(SOURCE_URL, { redirect: 'follow' })
  if (!res.ok) {
    throw new Error(`Failed to fetch EhTag db: HTTP ${res.status}`)
  }
  const db = await res.json()
  await fs.mkdir(outDir, { recursive: true })

  let totalTags = 0
  let totalFiles = 0

  for (const entry of (db.data || []).slice(2)) {
    const ns = entry.namespace
    if (!ns || !entry.data) continue
    const slim = {}
    for (const [k, v] of Object.entries(entry.data)) {
      if (v && typeof v.name === 'string' && v.name.trim()) {
        slim[k] = v.name.trim()
        totalTags++
      }
    }
    const outPath = path.join(outDir, `${ns}.json`)
    await fs.writeFile(outPath, JSON.stringify(slim), 'utf-8')
    totalFiles++
  }

  console.log(`Done! Generated ${totalFiles} namespace files (${totalTags} tags) in ${outDir}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
