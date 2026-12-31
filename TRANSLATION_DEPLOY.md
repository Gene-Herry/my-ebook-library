# 给部署 AI 的选段翻译上线说明

本文适用于当前工作区的 Pages Advanced Mode。先核对实际分支和待部署差异。推送可能触发预览，生产分支 `main` 与 Cloudflare Pages 相连。部署、真实推理和产生费用的操作分别确认授权。不要重新上传书库或重新生成线上索引。

## 无海外信用卡的选择

建议使用现有 Cloudflare 账号的 Workers Free 方案，在 Pages Advanced Mode 的 `public/_worker.js` 中调用 Workers AI 的 `@cf/meta/m2m100-1.2b`。这是 Meta 的翻译模型，译文可能与 Bing 不同。翻译接口同时要求 Cloudflare Access 身份验证和 D1 限流。D1 仅用于计数，阅读进度保留在浏览器。

- [Workers AI 计费规则](https://developers.cloudflare.com/workers-ai/platform/pricing/) 和 [D1 计费规则](https://developers.cloudflare.com/d1/platform/pricing/) 可能调整。先核对账号实际套餐、免费余量、Access 适用人数和超额行为，避免根据旧的价格或配额推算。
- 在控制台核对实际套餐。Workers Paid 会对超额用量收费。若提示绑卡、付费、购买 AI Gateway 点数或升级，停止启用并向所有者说明。不要自动改为其他供应商。
- [模型说明](https://developers.cloudflare.com/workers-ai/models/m2m100-1.2b/)标注零数据留存。[数据政策](https://developers.cloudflare.com/workers-ai/platform/data-usage/)规定普通同步推理只在请求处理所需期间使用内容，另有安全、法律等例外和运行元数据。仅把用户明确提交的选区发给 Cloudflare。禁用正文日志、缓存、批处理和网关日志，不把书名、原文或译文放到 URL、阅读进度、浏览器存储或 R2 中。
- 备选为 [Chrome 内置 Translator API](https://developer.chrome.com/docs/ai/translator-api)，浏览器按需下载语言包，在设备内处理，不用账号或卡。需检测 `Translator.availability()`、设备与语言包。无法保证覆盖 iPhone、Safari 等使用场景。不要静默切换到在线服务。
- 不采用 Bing 网页内部接口。[微软的说明](https://www.microsoft.com/en-us/translator/business/notrace/)将 Translator for Bing 列为会为改进服务记录内容的产品。

## 部署顺序

1. 检查站点的 Workers 套餐、免费余量以及 Cloudflare Pages 项目 `my-ebook-library` 的 Git 配置。生产分支为 `main`，构建命令留空，输出目录为 `public`，保留现有 `EBOOKS_BUCKET` 绑定。不要运行重新生成线上索引的命令。仓库内的旧说明提到的 `functions/` 不适用于当前 Advanced Mode。
2. 检查 [Workers AI 绑定](https://developers.cloudflare.com/pages/functions/bindings/#workers-ai)。项目在 `wrangler.toml` 声明 `[ai]` 和 `binding = "AI"`，在目标预览环境确认实际出现 Workers AI 类型的 `AI`。若站点通过面板管理绑定，按面板配置对应环境，避免配置来源互相覆盖。绑定变更后重新部署才会生效。无需复制 Cloudflare 凭据到前端或仓库。
3. 使用同一个 Access 自托管应用保护阅读器与 `/api/translate`，明确允许登录的用户，覆盖或禁用可绕过规则的预览别名和 pages.dev 入口。分别设置 `ACCESS_TEAM_DOMAIN`（仅团队主机名，如 `team.cloudflareaccess.com`）与 `ACCESS_AUD`（该应用的受众值）。Worker 从团队域获取公钥，验证 Access 断言的签名、签发方、应用受众和有效期。同源检查与可选的边缘限流不能替代此步骤。
4. 经授权为每个环境绑定 D1 数据库 `TRANSLATION_LIMITS`，执行 [scripts/translation-limits.sql](scripts/translation-limits.sql) 初始化表。按项目实际配置来源设置，Wrangler 管理时填写并启用 `wrangler.toml` 中的 D1 示例，检查生产、预览配置互不覆盖。示例默认被注释，不能视作已绑定。每位已验证用户每个 UTC 自然分钟最多 12 次，模型失败也计数。每用户只保留一行主体标识摘要、分钟与计数。禁止向 D1 写入 JWT、选区、译文、书名或阅读进度。
5. 确认保护配置后先部署到获授权的预览环境，核实绑定已生效。缺少配置或 D1 故障时，翻译接口应返回 503，书库和阅读不受影响。在本地模拟限流边界，避免在线批量调用模型。
6. 只在明确获准消耗线上推理额度后测试真实模型。正常登入站点，在预览站点的阅读器控制台运行以下代码。用自写短句，避免把书籍正文粘贴到控制台。应收到 HTTP 200、带 no-store 的缓存头和中文译文。

```js
const res = await fetch('/api/translate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'Today is a sunny day.', from: 'en' })
})
console.log(res.status, res.headers.get("cache-control"), Boolean((await res.json()).translation))
```

## 验收与排错

- 使用 Node 22.13+ 和本地 Chromium，在两个终端分别运行 `npm run dev` 及 `npm run verify:local`、`npm run verify:reader`、`npm run verify:translation`。自动测试使用本地 SQLite 和临时测试身份，模拟上游响应。Node 预览直接请求翻译会返回 405。Wrangler 真实 AI 绑定可能产生线上推理。
- 首版针对可选中文字的 EPUB。选区在同一章内，最多 500 个 UTF-16 代码单元。根据中英文字比例预选方向，可手动改为英译中或中译英。只在点击翻译时发送 `{text, from}`。验证选中后不发送、译文出现、关闭后回到原位、轻点下划线不会误翻页、回看无重复请求、切换滚动和翻页可恢复、刷新或退回书库后清空。单独在真实手机上检查长按选区与系统菜单。PDF 正文仍为画布，未启用翻译。
- `public/_worker.js` 的 `POST /api/translate` 使用 `env.AI.run` 同步调用模型，读取 `translated_text` 并返回 `{translation}`。403 检查同源与 Access 身份、签名、受众和有效期，405 检查 POST 和是否误用 Node 预览，413 检查请求长度，415 检查 JSON 类型，400 检查文本与方向，503 检查 AI、Access 配置、公钥获取和 D1 绑定与表结构，429 检查额度和限流，502 检查模型可用性、返回字段和套餐用量。不要记录请求正文、原始上游错误或译文。
- 验收时同时打开 EPUB 和 PDF，确认 `/r2/` 字节范围、封面、书架及阅读进度未退化。如需回退，在 Pages 恢复上个通过验收的生产部署，并在 Git 回退此次功能提交。回退时保留 D1 表和浏览器进度，不清库。若旧版缺少保护，回退前先在边缘阻断翻译接口或移除 AI 绑定。
