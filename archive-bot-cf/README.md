# Archive-At-Home 归档解析客户端 Bot (`@ArchiveAtHome_bot` · Cloudflare Workers + D1)

纯粹的 E-Hentai / ExHentai 归档解析客户端 Bot，与官方账号中心 Bot（`@ArchiveAtHome_Loginbot`）完全解耦，与任何第三方开发者 Bot **100% 平级**。

## 核心功能
- **双模式登录**：支持 Mini App / 网页一键授权登录，也支持直接发送 `/bind sk-xxx`（自动验证并删除原消息防泄露），方便从 `@ArchiveAtHome_Loginbot` 或官网复制 Token 绑定。
- **画廊 & `/s/` 样本页解析 + EhTag 中文标签翻译**：支持 Inline 内联模式与 NSFW 封面 Spoiler 遮罩。
- **原档 / 重采样 (1280x) 与 日语 / 英文标题即时切换**：解析结果卡片自带切换按钮（不重复扣 GP），`/settings` 支持保存个人默认下载偏好到 Cloudflare D1。
- **账号管理快捷跳转**：`/myinfo` 提供直达 `@ArchiveAtHome_Loginbot` 的入口，用于重置 Key 或助推频道解锁 5x VIP。

## 部署与无感迁移步骤

1. 复制 `wrangler.jsonc.example` 为 `wrangler.jsonc`，在 Cloudflare 创建免费 D1 数据库 `archive-at-home-bot-db`（或绑定共享库），把 `database_id` 填入 `wrangler.jsonc`。
2. 在 Worker 环境变量中配置：
   - `BOT_TOKEN`（Secret）：`@ArchiveAtHome_bot` 的 Token
   - `WEBHOOK_SECRET`（Secret）：自定义随机字符串
   - `EH_API_PROXY_URLS` / `EH_API_PROXY_SECRET`（可选）：E-Hentai `gdata` 元数据反代地址与密钥（避免 Cloudflare 出口 IP 触发限流）
   - `TAG_BASE_URL`（可选）：托管精简标签分片的地址（如 `https://你的官网域名/tags`）
3. （可选）从旧版 Python Bot 迁移老用户绑定表（日志文件 `log.log` 可直接抛弃）：
   ```bash
   node scripts/import-tokens.mjs ../data/user_service_tokens.json ./import-users.sql
   npx wrangler d1 execute archive-at-home-bot-db --remote --file=./import-users.sql
   ```
4. 通知对方停掉旧 Python Bot 进程，部署并打开一次 `/setup` 即可 10 秒完成无缝切换：
   ```bash
   npm install
   npx wrangler deploy
   ```
   浏览器访问 `https://<你的worker域名>/setup?secret=<你的WEBHOOK_SECRET>`。
