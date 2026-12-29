# 部署 AI 交接

## 当前目标

在 Cloudflare Pages 的现有项目 `my-ebook-library` 中上线 EPUB 选段翻译，同时保留现有书架、EPUB、PDF、阅读进度和连续滚动功能。部署前必须确认 Workers AI 绑定、用量保护和站点所有者授权。

## 当前代码状态

- 分支 `feat/reader-translation`
- 当前提交 `3756d35`
- 工作区包含尚未提交的滚动修复和回归测试
- 生产分支 `main` 不应直接修改
- 生产环境不应重新生成线上书库索引

## 本次交接涉及的代码文件

- `public/js/reader.js`
  - EPUB 连续纵向滚动使用 `scrolled-continuous` 和 `continuous` manager
  - `disableContinuousViewTrimming` 保留上方轻量视图壳，避免 epub.js 的 `trim()` 改写 `scrollTop` 造成长距离甩动反向跳跃
  - 翻页模式仍使用普通分页 manager
- `scripts/verify-local.js`
  - 增加长距离滚动回归检查
  - 滚动样本出现超过 8px 的反向跳变时验证失败
- `public/js/translation.js`
  - 处理选区、方向、请求、重试、取消、下划线回看和生命周期清理
- `public/reader.html`
  - 提供翻译操作区、翻译对话框和阅读设置
- `public/css/style.css`
  - 提供翻译面板和下划线样式
- `public/_worker.js`
  - 提供同源 `POST /api/translate`
  - 调用 `@cf/meta/m2m100-1.2b`
- `wrangler.toml`
  - 声明 Workers AI 的 `AI` 绑定

## 已完成的真实验证

在本地预览 `127.0.0.1:8788` 上完成以下验证。

- `npm run verify:local` 通过
  - 25 本书的索引、封面、Range 请求和书架过滤
  - PDF 连续滚动和分页
  - EPUB 连续滚动和分页
  - 长距离滚动没有反向 `scrollTop` 跳变
  - 进度保存、模式切换和存储降级
  - 无页面错误和外部请求
- `node scripts/verify-translation.cjs` 通过
  - Worker 路由、参数、错误状态和 `no-store`
  - 375px 与 1280px 窗口
  - 滚动和翻页模式
  - EPUB 选区、翻译结果、下划线回看、模式切换和刷新清理
- `node --check public/js/reader.js` 通过
- `node --check scripts/verify-local.js` 通过
- `git diff --check` 通过

## 尚未完成的线上验证

- 未调用真实 Workers AI
- 未验证 Cloudflare Pages 目标环境中的实际 `AI` 绑定
- 未在真实 iOS Safari 或 Android 真机上验证长按选区
- 本地 Node 预览不提供 `/api/translate`，直接请求会返回 405

## 部署前检查

1. 确认站点所有者已授权预览部署和真实推理测试。
2. 确认 Pages 项目仍为 `my-ebook-library`，输出目录为 `public`，构建命令保持现状，现有 `EBOOKS_BUCKET` 绑定继续存在。
3. 确认目标环境有 Workers AI 类型的 `AI` 绑定，并重新部署使绑定生效。
4. 确认 Workers 套餐、每日余量和超额行为。出现绑卡、付费、升级或购买点数提示时停止部署并告知站点所有者。
5. 预览环境先启用 Cloudflare Access 或等效访问保护。
6. 为 `/api/translate` 配置适用的速率限制，并保护或关闭可绕过自定义域规则的 `pages.dev` 入口。
7. 生产合并前检查差异，确认没有提交 `books`、`dist`、密钥、凭据、`HANDOFF.md` 或 `PROJECT_MEMORY.md`。

## 线上测试

只有在明确获准消耗线上推理额度后，使用自写短句测试。不要把书籍正文粘贴到控制台。

```js
const res = await fetch('/api/translate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'Today is a sunny day.', from: 'en' })
})
console.log(res.status, res.headers.get('cache-control'), await res.json())
```

预期结果是 HTTP 200、`cache-control` 含 `no-store`，以及中文译文。不要输出或保存用户选区、书名、原文和译文。

## 回退方案

若线上翻译、阅读器或用量保护出现问题，先在 Pages 恢复上一个通过验收的部署。必要时回退本次功能提交和滚动修复。无需迁移或清理数据库。

## 参考文件

- `TRANSLATION_DEPLOY.md` 记录 Workers Free、Workers AI、访问保护和排错细节。
- `HANDOFF.md` 是本地开发交接，只供开发会话继续使用。
- `PROJECT_MEMORY.md` 记录每次改动都要启动本地验证的项目约定。
