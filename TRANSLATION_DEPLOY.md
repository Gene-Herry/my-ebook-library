# 选段翻译：现状与部署说明

本文适用于当前工作区的 Pages Advanced Mode。先核对实际分支和待部署差异。推送可能触发预览，生产分支 `main` 与 Cloudflare Pages 相连。部署、真实推理和产生费用的操作分别确认授权。不要重新上传书库或重新生成线上索引。

## 当前模型：公开接口 + D1 全局限流

`/api/translate` 不需要 Cloudflare Access，也不需要口令：任何同源页面都能调用。
唯一的闸门是 D1 里的一个全局计数行——全站所有读者合计、每个 UTC 自然分钟最多 12 次
（`public/_worker.js` 的 `GLOBAL_LIMIT_PER_MINUTE`）。上游报错也计一次。
计数只存一行（固定 key、分钟、次数），不写选区、译文、书名或任何身份信息。

- 绑定：`wrangler.toml` 已声明 `[ai]`（`AI`）和 `[[d1_databases]]`（`TRANSLATION_LIMITS`，
  库 `translation-limits`）。项目以 wrangler.toml 为配置源，Git 构建会把它带到预览/生产。
- 建表：`scripts/translation-limits.sql` 已在 `translation-limits` 执行过。
- 缺少 `AI` 或 `TRANSLATION_LIMITS` 时接口返回 503，阅读与进度不受影响。

### 无海外信用卡的选择

使用 Workers Free 方案，在 Pages Advanced Mode 的 `public/_worker.js` 中调用 Workers AI 的
`@cf/meta/m2m100-1.2b`（Meta 翻译模型，译文可能与 Bing 不同）。

- [Workers AI 计费规则](https://developers.cloudflare.com/workers-ai/platform/pricing/) 和
  [D1 计费规则](https://developers.cloudflare.com/d1/platform/pricing/) 可能调整；先核对账号
  实际套餐、免费余量（免费账户每天共享的 Neurons）和超额行为。Workers Paid 超额会收费；
  若提示绑卡、付费、购买 AI Gateway 点数或升级，停止启用并向所有者说明，不要自动换供应商。
- [模型说明](https://developers.cloudflare.com/workers-ai/models/m2m100-1.2b/) 标注零数据留存；
  [数据政策](https://developers.cloudflare.com/workers-ai/platform/data-usage/) 另有安全、法律
  例外和运行元数据。只把用户明确提交的选区发给 Cloudflare；禁正文日志、缓存、批处理和网关日志，
  不把书名、原文或译文放进 URL、阅读进度、浏览器存储或 R2。
- 备选为 [Chrome 内置 Translator API](https://developer.chrome.com/docs/ai/translator-api)（设备内处理，
  不用账号或卡；要检测 `Translator.availability()` 与语言包；盖不住 iPhone/Safari）；
  不采用 Bing 网页内部接口（会记录内容）。

## 部署顺序

1. 核对站点套餐、免费余量、Pages 项目 `my-ebook-library` 的 Git 配置（生产分支 `main`、
   构建命令留空、输出目录 `public`、保留 `EBOOKS_BUCKET`）。不要运行重建生产索引的命令。
2. 确认 `wrangler.toml` 的 `[ai]`、`[[d1_databases]]` 与目标环境一致；Pages 里预览环境的
   `AI`、`TRANSLATION_LIMITS`、`EBOOKS_BUCKET` 三个绑定都存在。绑定变更后需要重新部署。
3. 确认 D1 库 `translation-limits` 已有 `translation_limits` 表（未执行就重跑
   `scripts/translation-limits.sql`）。
4. 推到分支触发预览部署，确认绑定在预览生效。
5. 只在明确获准消耗线上推理额度后测试真实模型。正常打开预览站点，在阅读器控制台运行下面代码
   （用自写短句，不要贴书籍正文）。应得到 HTTP 200、`cache-control: no-store` 和中文译文：

```js
const res = await fetch('/api/translate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'Today is a sunny day.', from: 'en' })
})
console.log(res.status, res.headers.get('cache-control'), Boolean((await res.json()).translation))
```

## 验收与排错

- 本地用 Node 22.13+ 和 Chromium，两个终端分别运行 `npm run dev` 与
  `npm run verify:local`、`npm run verify:reader`、`npm run verify:translation`。
  自动测试用本地 SQLite 和模拟上游响应，不调在线模型。Node 预览直接请求翻译返回 405。
- 首版针对可选中文字的 EPUB。选区在同一章内，最多 500 个 UTF-16 码元；按中英文字比例预选方向，
  可手动改为英译中或中译英；只在点击翻译时发送 `{text, from}`。验证选中后不发送、译文出现、
  关闭后回到原位、轻点下划线不会误翻页、回看无重复请求、切换滚动和翻页可恢复、
  刷新或退回书库后清空。真机检查长按选区与系统菜单。PDF 正文是画布，未启用翻译。
- `public/_worker.js` 的 `POST /api/translate`：同源检查不通过返回 403；非 POST 返回 405；
  请求过长 413；非 JSON 415；文本/方向不合法 400；缺 `AI`/`TRANSLATION_LIMITS` 或 D1 故障 503；
  超出全局每分钟 12 次或上游限速 429；模型不可用/字段异常 502；成功 200 且 `no-store`。
  不要记录请求正文、原始上游错误或译文。

## 回退

在 Pages 恢复上一个通过验收的部署，并在 Git 回退对应提交；或先移除 `AI` 绑定让接口返回 503。
保留 D1 表（计数在表里）、R2 原书和浏览器进度，不清库。若想收紧权限，可先恢复 Access 或加
边缘 WAF 限流规则。
