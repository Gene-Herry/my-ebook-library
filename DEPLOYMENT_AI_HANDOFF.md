# 书库阅读器部署交接

## 目标与范围

在现有 Cloudflare Pages 项目 `my-ebook-library` 上更新目录、阅读进度、书籍 ID 和翻译保护。交接时改动位于本地工作区，尚未发布。发布前核对实际分支、待部署提交和差异。不要把旧的翻译分支或提交号作为本次发布依据。

- `public/js/contents.js`、`public/reader.html` 和 `public/css/style.css` 提供阅读器目录、跳转、主题适配和灰色章内进度。首次打开目录时在浏览器内解析当前书。保留原书，禁止单独上传目录数据。
- `public/js/reader.js`、`public/js/progress.js` 和 `public/index.html` 负责滚动停止保存、退出备份、模式切换回滚和按书恢复。每本书只在最后读到的章节旁显示“上次读到本章 xx%”。点击标题仍跳到章节开头，重新打开书则恢复原阅读位置。
- `scripts/book-ids.js` 和 `scripts/build-index.js` 复用已发布书目的唯一 ID。新书依据完整文件名和扩展名生成 ID。本次更新无需重建线上索引、上传封面或改动原书。
- `public/_worker.js`、`public/js/translation.js`、`wrangler.toml` 和 `scripts/translation-limits.sql` 实现同源选段翻译、Access 验签、D1 限流和通用 R2 故障响应。
- `package.json`、`scripts/verify-reader.cjs`、`scripts/verify-translation.cjs` 提供本地回归入口。阅读器当前依赖的 JS、CSS、HTML 必须作为同一版本发布，尤其要包含新增的 `public/js/contents.js`。

## 发布前置条件

1. 获得对应的部署授权。确认 Pages 仍以 `public` 为输出目录，沿用现有 Git 集成与构建配置。仅更新静态代码时不要使用会重建生产索引的部署脚本。确认差异中没有书籍、`dist/`、本地交接、凭据或无关改动。
2. 保留私有 R2 的 `EBOOKS_BUCKET`。启用翻译前确认 Workers AI 的 `AI` 绑定、套餐及额度。不要自动开通付费项目。真实推理测试另需授权。
3. 用同一个 Cloudflare Access 自托管应用保护阅读器及 `/api/translate`，仅允许指定用户。保护或禁用预览和 pages.dev 备用入口。按环境配置 `ACCESS_TEAM_DOMAIN` 和 `ACCESS_AUD`。
4. 将 D1 绑定为 `TRANSLATION_LIMITS`，在目标库执行 [建表 SQL](scripts/translation-limits.sql)。仓库的 D1 配置仅为注释示例。按实际配置来源完成绑定并重新部署，核对预览和生产环境。每位已验证用户每个 UTC 自然分钟最多请求 12 次。缺少配置时翻译返回 503，不影响阅读。详见 [翻译上线说明](TRANSLATION_DEPLOY.md)。
5. 阅读进度只保存在当前浏览器与站点来源下。IndexedDB 仍为版本 1，每本书一条记录，兼容旧 CFI、PDF 页码和页内偏移。可选的 `chapter` 字段只含当前目录行序号和整数百分比。旧记录或尚未展开目录时可从精确阅读位置重新计算。退出时以 localStorage 暂存，事务提交后清除备份。无需清库或上传进度。切换域名或协议会使用另一套浏览器存储。

## 本地验证与预览验收

本地使用 Node 22.13+、Chromium、PyMuPDF 和 `npm run dev`。以下检查均已在本地通过。

| 命令 | 覆盖内容 |
| --- | --- |
| `npm run verify:local` | 25 本书的索引、封面、Range、书架、连续滚动、翻页、PDF 进度与存储降级 |
| `npm run verify:reader` | 同名 ID、内存样书的正文内链和标准目录、同文件锚点、灰色提示唯一性与转移、退出备份恢复、切换失败回滚和重试 |
| `npm run verify:translation` | 模拟 Access 签名与 AI、SQLite 限流、本地 R2 故障模拟、选段翻译与下划线回看 |

本地 22 本 EPUB 和 2 本 PDF 识别到可用目录，每本抽查一条跳转。《逆向分析实战》这本 285 页 PDF 未识别到可用目录，预期显示空状态。未验证真实云端绑定、真实推理或手机真机。

获授权后先部署预览，逐项核对以下内容。

- 从书中间点「目录」或按 T，选择章节后滚动至章内，再打开目录。确认仅最后读到的一项带灰色百分比，章节起点按 0% 计算，章内百分比与全书进度独立。切换章节、模式和主题后复查。刷新、返回书架再进入，确认仍恢复准确阅读位置。无目录时保留原有进度功能。
- 验证书架、封面、PDF 字节范围和 EPUB 连续滚动。检查不同屏宽下长标题与灰色文字不会遮挡，真机测试选区和触控。
- 未授权请求应由 Access 拦截，或由 Worker 返回 403。缺少必需绑定应拒绝推理。用本地模拟验证第 13 次请求返回 429，避免在线批量测试。只有明确获准后才以自写短句测试真实模型，检查响应为 200 且包含 `no-store`。本地静态预览的翻译接口返回 405 属预期。

## 回退

先阻断翻译入口或撤下 AI 绑定，避免旧版本只靠同源检查。恢复上一个已验收的 Pages 部署及其配套资源，保留 Access 策略、D1 表、R2 原书和浏览器进度。复查书架与阅读后，再决定何时重新启用翻译。书内导航修订遵循 [补目录规范](BOOK_TOC_SPEC.md)。
