# Archive-At-Home Bot (`@ArchiveAtHome_bot`)

Archive-At-Home 官方 E-Hentai / ExHentai 归档解析 Telegram Bot 客户端，完全通过公开 REST API 接入，与官方账号中心（`@ArchiveAtHome_Loginbot`）解耦。

## 目录说明

- **[`archive-bot-cf/`](./archive-bot-cf)** — **Cloudflare Workers + D1 无服务器版（官方线上版本，推荐）**：零服务器维护、支持一键授权回跳、内联画廊解析、原档/重采样 1280x 与日/英标题无损切换及 `/settings` 偏好保存。部署见 [`archive-bot-cf/README.md`](./archive-bot-cf/README.md)。
- 根目录 Python 代码 — 早期 Docker / Python 参考实现（仅保留归档参考）。

## 相关链接

- 官方网站与文档：https://archive-at-home.org
- 第三方 Bot 开发指南：https://archive-at-home.org/docs/guide/bot-dev
- 官方账号中心 Bot：[@ArchiveAtHome_Loginbot](https://t.me/ArchiveAtHome_Loginbot)
