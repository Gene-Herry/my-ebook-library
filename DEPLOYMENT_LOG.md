# my-ebook-library 部署完整记录

## 项目概述

个人电子书图书馆，部署在 Cloudflare Pages + R2。epub 文件存在 R2，前端纯静态 HTML/CSS/JS（零框架），浏览器内用 epub.js 阅读。

GitHub: https://github.com/Gene-Herry/my-ebook-library
R2 桶: my-ebook-library (公开访问已启用)
自定义域名: books.zhaoer.website → R2, library.zhaoer.website → Pages

---

## 一、原始代码的关键设计

| 层 | 实现 |
|---|---|
| 阅读器引擎 | epub.js@0.3.93，从 jsdelivr CDN 加载 |
| 前端框架 | 无框架，原生 HTML/CSS/JS |
| 构建 | `scripts/build-index.js` 扫描 books/*.epub，提取元数据+封面，生成 public/data/books.json + covers/ |
| 部署 | Cloudflare Pages（静态）+ R2（epub 存储） |
| 进度存储 | 阶段 1：IndexedDB（per-device）；预留 D1/KV 接口 |
| 鉴权 | 无 |

**数据流：**
- **本地开发**：books/*.epub → npm run build → public/data/books.json + covers/ + public/books/ (本地拷贝) → npm run dev → localhost:8788
- **生产**：epub 上传到 R2 → R2_PUBLIC_BASE=https://books.zhaoer.website npm run build → books.json 里 url 指向 R2 → wrangler pages deploy public

**build-index.js 关键逻辑：**
- 通过环境变量 `R2_PUBLIC_BASE` 是否设置，自动切换本地/生产模式
- 设置了 R2_PUBLIC_BASE：epub 的 url 指向 R2
- 未设置：自动复制 epub 到 public/books/，url 指向本地
- 封面提取有三级回退：metadata.cover → metadata.coverid → manifest 第一张图
- 封面用 sharp 压缩到 320x480 JPEG quality 82

---

## 二、部署前发现的代码问题（已修复）

### Bug 1：require 模块名不匹配

**问题：** `scripts/build-index.js` 第 14 行写的是 `const EPub = require('epub')`，但 `package.json` 里安装的依赖是 `epub2`（版本 ^3.0.2），不是 `epub`。

**报错：** `Error: Cannot find module 'epub'`

**修复：** 改为 `const { EPub } = require('epub2')`
（epub2 是 epub 包的兼容替代，API 相同但导出为命名导出）

```diff
-const EPub = require('epub');
+const { EPub } = require('epub2');
```

### Bug 2：.gitignore 排除了 Pages 部署需要的文件

**问题：** .gitignore 中有两行：
```
public/data/covers/
public/data/books.json
```
这些文件是 Pages 部署必须的（epub 不在 Git 中，无法在 CI 里 rebuild）。

**同时：** `*.epub` 规则会意外排除所有 epub，改为只排除 `books/*.epub`

**修复：**
```diff
+ # public/data/covers/ and books.json ARE committed (needed for Pages deployment)
- public/data/covers/
- public/data/books.json
- *.epub
- !books-source/.gitkeep
+ books/*.epub
```

---

## 三、完整部署步骤

### Step 1：复制 epub 到 books/
```bash
cp ~/Downloads/*.epub books/
# 7 本：本巴、长安的荔枝、月亮与六便士、耶路撒冷三千年、
#        你当像鸟飞往你的山、以色列：一个民族的重生、村上春树长篇代表作品集
```

### Step 2：创建 R2 桶
```bash
npx wrangler r2 bucket create my-ebook-library
```

### Step 3：上传 epub 到 R2
```bash
for f in books/*.epub; do
  npx wrangler r2 object put "my-ebook-library/books/$(basename "$f")" --file="$f"
done
```
注意：大文件（13MB 村上春树合集）上传可能超时，单独重试即可。已全部成功。

### Step 4：启用 R2 公开访问
```bash
npx wrangler r2 bucket dev-url enable my-ebook-library
# 公开 URL: pub-6c38fd23b79241b3b01fd629fe0364f5.r2.dev
```

### Step 5：绑定自定义域名到 R2（用户手动完成）
在 Cloudflare Dashboard → R2 → my-ebook-library → Settings → Public Access → Custom Domains
添加 `books.zhaoer.website`

### Step 6：构建索引
```bash
R2_PUBLIC_BASE=https://books.zhaoer.website npm run build
```
生成 public/data/books.json（7 本书，url 全部指向 books.zhaoer.website）和 public/data/covers/（7 张压缩封面）

### Step 7：Git 初始化并推送
```bash
git init
git add -A
git commit -m "Initial commit: ebook library with 7 books, R2-backed"
gh repo create Gene-Herry/my-ebook-library --public --source=. --push
```
epub 文件不在 Git 中（被 .gitignore 排除），只提交了代码+构建产物。

### Step 8：创建 Pages 项目并部署
```bash
npx wrangler pages project create my-ebook-library --production-branch=main
npx wrangler pages deploy public --project-name=my-ebook-library --branch=main
```
部署成功，URL: https://5166a791.my-ebook-library.pages.dev（但 GFW 封锁 pages.dev，需自定义域名）

### Step 9：绑定自定义域名到 Pages（用户手动完成）
在 Cloudflare Dashboard → Workers & Pages → my-ebook-library → 自定义域
添加 `library.zhaoer.website`
注意：wrangler v3 不支持 `pages project domains` 命令，只能通过 Dashboard 操作。

---

## 四、当前状态

| 项目 | 状态 | 详情 |
|---|---|---|
| GitHub | ✅ | https://github.com/Gene-Herry/my-ebook-library |
| R2 桶 | ✅ | my-ebook-library，7 本 epub 已上传 |
| R2 公开访问 | ✅ | 已启用，绑定 books.zhaoer.website |
| 索引构建 | ✅ | books.json + 7 封面已生成 |
| Pages 项目 | ✅ | my-ebook-library，已部署 |
| Pages 自定义域 | 👤 | 用户手动绑定 library.zhaoer.website |
| 功能验证 | ⏳ | 待自定义域名生效后验证 |

---

## 五、项目文件结构

```
/Users/macbook/.minimax/sessions/mvs_ba82164eede1409099b70eaa1dbfc8fb/workspace/my-ebook-library/
├── books/                    # 7 本 epub（不在 Git 中）
├── public/                   # Pages 部署根目录
│   ├── index.html            # 图书馆列表页
│   ├── reader.html           # 阅读器页
│   ├── css/style.css
│   ├── js/
│   │   ├── app.js            # 列表页逻辑
│   │   ├── reader.js         # 阅读器逻辑
│   │   └── progress.js       # IndexedDB 进度存储
│   └── data/
│       ├── books.json        # 构建生成（已提交 Git）
│       └── covers/           # 7 张封面 JPEG（已提交 Git）
├── functions/api/
│   └── progress.js           # 进度同步 API stub（返回 501）
├── scripts/
│   └── build-index.js        # 构建脚本
├── wrangler.toml
├── package.json              # deps: epub2, fast-glob, sharp; devDeps: wrangler@^3.90.0
├── .gitignore
└── README.md
```

---

## 六、给下一个 AI 的注意事项

1. **epub 不在 Git 中**：epub 文件全部在 R2 上（books.zhaoer.website/books/xxx.epub），本地 books/ 目录有 7 本 epub 源文件但被 gitignore 排除。加新书流程：下载 epub → 放 books/ → 上传到 R2 → 本地 rebuild → commit books.json + covers → 重新部署。

2. **部署命令**：`npm run deploy:prod` 等价于 `R2_PUBLIC_BASE=https://books.zhaoer.website npm run build && npx wrangler pages deploy public --project-name=my-ebook-library`

3. **本地开发**：`npm run dev`（不设 R2_PUBLIC_BASE，自动用本地 epub 副本）

4. **epub2 不是 epub**：require 时用 `const { EPub } = require('epub2')`，不是 `require('epub')`

5. **GFW 问题**：pages.dev 和 workers.dev 被墙，必须通过自定义域名访问。API 调用（api.cloudflare.com）间歇性超时。

6. **进度同步**：当前阶段是纯 IndexedDB（per-device）。以后启用跨设备同步只需改 3 个地方：public/js/progress.js（解开 fetch 注释）、functions/api/progress.js（接 D1/KV）、wrangler.toml（解开 KV 绑定注释）。

7. **GitHub Actions 部署（预留）**：`.github/workflows/deploy.yml` 已有但未启用，需要 epub 在 CI 中可用（要么把 epub 也提交 Git，要么改 build 脚本从 R2 拉取）。目前用的是 wrangler CLI 直接部署。

---

## 七、2026-12-27 变更：Pages 改为 GitHub 原生 Git 集成

- Pages 项目 my-ebook-library 原本是 Direct Upload（wrangler pages deploy 上传）。2026-12-27 在 Dashboard「Settings → Build → Git repository → Connect」直接给旧项目接上 GitHub 仓库 Gene-Herry/my-ebook-library，实测成功：source.type = github，生产分支 main，构建命令留空，构建输出目录 public；R2 绑定 EBOOKS_BUCKET 和 compatibility_date=2024-12-01 都保留。
- 之后 push 到 main 会自动部署（部署记录里 commit hash 就是 push 的提交）；手动上传仍可用 wrangler pages deploy。
- 已删除 .github/workflows/deploy.yml：它用的 cloudflare/pages-action 已下架，自 2026-06-06 起每次运行都失败，且现在部署由 Pages Git 集成负责。
- 本地有两份源码：~/Projects/my-ebook-library（旧的部署来源，非 git 仓库）和 ~/Documents/my-ebook-library（git clone）。以后改动请在 git 仓库里做再 push。
- books/*.epub 与 books/*.pdf 都在 .gitignore 里，不入 Git；books.json 的 url 已写死 https://read.zhaoer.asia/r2/...，构建时无需 npm run build。
