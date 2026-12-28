# 给部署 AI 的选段翻译上线说明

分支为 `feat/reader-translation`，基于 `3baf074`。当前只授权推送这个分支。生产分支 `main` 与 Cloudflare Pages 的 Git 集成相连，合并前需要获得站点所有者的上线授权。不要创建新的 Pages 项目、开通付费服务或重新上传书库。

## 无海外信用卡的选择

建议使用现有 Cloudflare 账号的 Workers Free 方案，在 Pages Advanced Mode 的 `public/_worker.js` 中调用 Workers AI 的 `@cf/meta/m2m100-1.2b`。这是 Meta 的翻译模型，译文可能与 Bing 不同。无需 Azure 订阅、海外信用卡、外部 API 密钥或数据库。

- [Cloudflare 官方产品页](https://www.cloudflare.com/products/workers-ai/)说明可免信用卡开始使用。[计费规则](https://developers.cloudflare.com/workers-ai/platform/pricing/)列出部分模型要求付费方式，核对时 M2M100 不在其中。Workers Free 每个账号每天共享 10,000 Neurons，UTC 零时重置，超出额度请求失败。该额度不等于 10,000 次翻译。当前模型每百万输入和每百万输出 token 各用 31,050 Neurons，若全部额度用于此模型，每天约有 32.2 万输入加输出 token。以面板实际用量为准。
- 在控制台核对实际套餐。Workers Paid 会对超额用量收费。若提示绑卡、付费、购买 AI Gateway 点数或升级，停止启用并向所有者说明。不要自动改为其他供应商。
- [模型说明](https://developers.cloudflare.com/workers-ai/models/m2m100-1.2b/)标注零数据留存。[数据政策](https://developers.cloudflare.com/workers-ai/platform/data-usage/)规定普通同步推理只在请求处理所需期间使用内容，另有安全、法律等例外和运行元数据。仅把用户明确提交的选区发给 Cloudflare。禁用正文日志、缓存、批处理和网关日志，不把书名、原文或译文放到 URL、阅读进度、浏览器存储或 R2 中。
- 备选为 [Chrome 内置 Translator API](https://developer.chrome.com/docs/ai/translator-api)，浏览器按需下载语言包，在设备内处理，不用账号或卡。需检测 `Translator.availability()`、设备与语言包。无法保证覆盖 iPhone、Safari 等使用场景。不要静默切换到在线服务。
- 不采用 Bing 网页内部接口。[微软的说明](https://www.microsoft.com/en-us/translator/business/notrace/)将 Translator for Bing 列为会为改进服务记录内容的产品。

## 部署顺序

1. 检查站点的 Workers 套餐、免费余量以及 Cloudflare Pages 项目 `my-ebook-library` 的 Git 配置。生产分支为 `main`，构建命令留空，输出目录为 `public`，保留现有 `EBOOKS_BUCKET` 绑定。不要运行重新生成线上索引的命令。仓库内的旧说明提到的 `functions/` 不适用于当前 Advanced Mode。
2. 检查 [Workers AI 绑定](https://developers.cloudflare.com/pages/functions/bindings/#workers-ai)。本分支在 `wrangler.toml` 新增 `[ai]` 和 `binding = "AI"`，在目标预览环境确认实际出现 Workers AI 类型的 `AI`。若站点通过面板管理绑定，按面板配置对应环境，避免配置来源互相覆盖。绑定变更后重新部署才会生效。无需复制 Cloudflare 凭据到前端或仓库。
3. 先保护预览环境。访问受限的个人书库可使用 Cloudflare Access。若对外开放，在站点为路径 `/api/translate` 单独配置按 IP 的速率限制并确认套餐支持，避免免费额度被耗尽，同时保护或关闭可绕开自定义域规则的 pages.dev 入口。同源检查只能约束浏览器，不能代替身份验证和限流。没有确认用量保护前不要开放给公众。
4. 经授权后先部署预览，用下述自写句子测试。默认 Git 推送可能产生 [Pages 预览](https://developers.cloudflare.com/pages/configuration/preview-deployments/)。本次交付使用跳过构建的提交前缀，不要把分支推送成功当成已完成部署。生产合并前核对差异，审批通过后使用不带跳过构建前缀的合并提交触发部署。
5. 只在明确获准消耗线上推理额度后测试真实模型。正常登入站点，在预览站点的阅读器控制台运行以下代码。用自写短句，避免把书籍正文粘贴到控制台。应收到 HTTP 200、带 no-store 的缓存头和中文译文。

```js
const res = await fetch('/api/translate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'Today is a sunny day.', from: 'en' })
})
console.log(res.status, res.headers.get('cache-control'), await res.json())
```

## 验收与排错

- 本地在两个终端分别运行 `npm run dev` 及 `npm run verify:local`、`node scripts/verify-translation.cjs`。测试使用本地索引中较小的英文 EPUB 的第 8 个 spine 项，可通过 `CHROME_BIN` 指定已有的 Chromium。Node 预览只服务静态文件，直接点击翻译会提示本地未连接。自动测试模拟 AI 和 HTTP 响应，不会触发远程推理。不要把 Wrangler 本地 AI 绑定当成离线模拟。
- 首版针对可选中文字的 EPUB。选区在同一章内，最多 500 个 UTF-16 代码单元。根据中英文字比例预选方向，可手动改为英译中或中译英。只在点击翻译时发送 `{text, from}`。验证选中后不发送、译文出现、关闭后回到原位、轻点下划线不会误翻页、回看无重复请求、切换滚动和翻页可恢复、刷新或退回书库后清空。单独在真实手机上检查长按选区与系统菜单。PDF 正文仍为画布，未启用翻译。
- `public/_worker.js` 的 `POST /api/translate` 使用 `env.AI.run` 同步调用模型，读取 `translated_text` 并返回 `{translation}`。403 检查同源，405 检查 POST 和是否误用 Node 预览，413 检查请求长度，415 检查 JSON 类型，400 检查文本与方向，503 检查 AI 绑定，429 检查额度和限流，502 检查模型可用性、返回字段和套餐用量。不要记录请求正文、原始上游错误或译文。
- 验收时同时打开 EPUB 和 PDF，确认 `/r2/` 字节范围、封面、书架及阅读进度未退化。如需回退，在 Pages 恢复上个通过验收的生产部署，并在 Git 回退此次功能提交。无需迁移或清理数据库。
