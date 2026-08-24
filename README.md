# CJL (CogniJet Lume) — 个人知识库与文献智能平台

> **把记忆交给工具，把思考留给自己。**
> 文献库替你记住，知识库替你寻找，AI 替你起草；理解、判断与决策始终掌握在你自己手中。

CJL 是一套**前后端完整 + 桌面端打包**的知识管理产品：支持文献（PDF）的导入、解析、阅读批注、分片建库与检索问答，并提供 **Web 模式**（浏览器访问）与 **桌面应用**（Electron 单机版）两种使用形态。结合自身科研经历的理解在部分过程中加入了一些个人的思考。

用户自己在阅读论文的过程中自主地完成细致的文档内容分块、打标签（章节所属、核心信息凝练）等过程，对齐知识库与个人的理解；知识图谱方便定位信息命中情况和是否准确；提纲式的分段写作和逐段的知识库和上下文关联希望节约上下文token并获得更好的整体连贯性，也更好主动把握全局避免失控。

<p align="center">
  <img src="apps/web/public/icons/login.png" alt="CJL 平台示意图" width="720" />
</p>

## 界面一览（首页扉页）

> **学习不止于记忆，思考不限于检索。** 广泛学习、深度思考、构建自己的知识框架——这是任何工具都无法替代的事。文献库替你记住，知识库替你寻找，AI 替你起草；而理解、判断与决策，始终掌握在你自己手中。

### 从阅读到写作，全流程深度参与

从基础的文献管理、深度阅读与文本分块标记，到知识库的图谱化建模、检索问答，再到大纲式的长文本写作管理与逐段材料溯源，贯穿全程，而每一处细节都由你亲手把握。

| 步骤 | 模块 | 说明 |
|---|---|---|
| 01 | **文献管理** | 收藏一切值得记住的资料，自动解析归档；记不住的，随时回来取用 |
| 02 | **阅读与分块标记** | 沉浸式阅读，深度参与文本块的分块与标记，让资料长出可用的结构 |
| 03 | **知识图谱建模** | 把分散的资料结构化为知识图谱，在关系中构建你自己的知识框架 |
| 04 | **知识库检索问答** | 在知识库中检索、追问、对话，把一个个疑问变成真正的理解 |
| 05 | **大纲式长文写作** | AI 辅助起草，大纲式管理长文本写作，方向、取舍与打磨由你掌控 |
| 06 | **逐段溯源与关联** | 逐段材料溯源、段落间关联控制，让每一处表达都有据可依 |

#### 功能界面截图

<div align="center">

| 01 文献管理 | 02 阅读与分块标记 |
|:---:|:---:|
| ![文献管理](apps/web/public/icons/文献库功能.png) | ![阅读与分块标记](apps/web/public/icons/阅读分块.png) |

| 03 知识图谱建模 | 04 知识库检索问答 |
|:---:|:---:|
| ![知识图谱建模](apps/web/public/icons/图谱建模.png) | ![知识库检索问答](apps/web/public/icons/问答功能.png) |

| 05 大纲式长文写作 | 06 逐段溯源与关联 |
|:---:|:---:|
| ![大纲式长文写作](apps/web/public/icons/写作功能.png) | ![逐段溯源与关联](apps/web/public/icons/逐段的溯源管理.png) |

</div>

### 核心功能

| 功能 | 说明 | 入口 |
|---|---|---|
| **文献库** | 收藏一切值得记住的资料，自动解析归档 | `/library` |
| **智能问答** | 找不到的答案，与你的资料对话；在连续追问中深化理解、搭建框架 | `/chat` |
| **长文写作** | 初稿交给 AI，方向、取舍与打磨由你掌控，写作过程本身就是思考 | `/write` |

### AI 可以代劳，思考不能外包

CJL 把记忆、检索与起草交给工具，把你从繁琐中解放出来，把精力留给真正重要的部分——发现问题、提出问题、串联知识、形成自己的判断。

- 记不住的交给文献库，随时取用
- 找不到的交给知识库，精准检索
- 不想写的交给 AI，快速成稿
- 但理解、判断与决策，始终由你完成
- 广泛涉猎、深度思考、构建自己的知识框架

## 功能特性

- **系统首页（扉页）**：登录后进入软件首页，概览平台功能与设计理念（学习不止于记忆、思考不限于检索）
- **文献管理**：文献库（树形集合）、多格式上传（PDF / DOCX / DOC / MD / TXT / PPTX / XLSX / HTML）、Zotero 风格元信息（标题/作者/期刊/DOI，研究方向/数据集/标签支持复数独立 tag）
- **解析**：MinerU 官方 API（异步任务式）解析为 Markdown，支持**批量解析**（自动过滤已解析/解析中，并受 MinerU 单文件 200MB 上限约束）；无 key 时本地 MarkItDown 回退
- **阅读标注**：PDF 页级高亮 / 批注 / 笔记，划词悬浮按钮快速创建，公式与表格渲染
- **分片打标签**：手动圈选 + 按章节自动预分块 + 树形标签；分块支持「所属（section）/ 备注（remark）」可编辑属性与双向定位（块 ↔ 论文）
- **知识库问答**：Embedding 向量化 + 检索 + LLM 流式回答 + 引用溯源；Rerank 精排**始终复用 Embedding Key**（阿里云百炼同一 Key）
- **AI 能力全部走官方 API Key**：DeepSeek（LLM）/ 阿里云百炼（Embedding / Rerank）/ MinerU（解析），三者独立配置、独立降级


## 技术栈

| 端 | 技术 |
|---|---|
| 后端 | Python ≥3.11 · FastAPI · SQLAlchemy 2.0 async · SQLite(默认)/PostgreSQL · PyJWT |
| 前端 | Next.js 15 · React 19 · TypeScript · Tailwind CSS · react-pdf |
| 桌面端 | Electron 33 · electron-builder · PyInstaller（后端 sidecar 打包）|
| 任务 | 进程内 asyncio 队列（断点续传、崩溃恢复、指数退避重试）|

## 目录结构

```
pdf-kb/
├── apps/
│   ├── api/                    # FastAPI 后端
│   │   ├── zot_api/
│   │   │   ├── main.py         # 入口（lifespan 装配：建表 → 加载设置 → 启动任务队列）
│   │   │   ├── core/           # config / db / security / crypto / settings_store
│   │   │   ├── db/models.py    # 完整数据模型（文献/标注/分片/标签/任务/设置）
│   │   │   ├── api/v1/         # auth / libraries / documents / chunks / settings / system
│   │   │   ├── chunking/       # 分块（按章节标题拆分、token 估算）
│   │   │   ├── parsing/        # MinerU 官方 API 客户端 + 解析编排
│   │   │   └── jobs/           # 进程内任务队列 + PROCESS_DOCUMENT
│   │   ├── packaging/          # PyInstaller 打包配置（zot-api.spec）
│   │   └── .env.example        # 环境变量模板（复制为 .env 使用）
│   ├── web/                    # Next.js 前端（首页/登录/文献库/阅读器/分块管理/AI 设置）
│   └── desktop/                # Electron 桌面壳（内嵌 Next.js 前端与 FastAPI 后端）
│       ├── src/                # Electron 主进程（窗口 / 后端 sidecar 生命周期）
│       ├── scripts/            # 打包/开发脚本（build-web / build-backend / prepare-resources）
│       ├── assets/             # 图标（icon.ico / icon.icns / icon.png）与启动画面 splash.html
│       └── electron-builder.config.cjs
└── README.md
```

## 快速开始（Web 模式）

### 前置要求

- **后端**：Python **≥ 3.11**（`python --version` 确认）
- **前端**：Node.js **≥ 18**（推荐 20/22）、npm
- 可选：三家 AI 服务的 API Key（DeepSeek / 阿里云百炼 / MinerU）

### 1. 启动后端（FastAPI，端口 8000）

```bash
# ① 进入后端目录
cd apps/api

# ② 创建并激活虚拟环境（只需一次）
python -m venv .venv
.venv\Scripts\activate          # Windows (PowerShell / CMD)
# source .venv/bin/activate    # macOS / Linux

# ③ 安装依赖（-e . 会读取 pyproject.toml 一次性装齐）
pip install -e .

# ④ 生成环境变量文件（只需一次，之后按需修改）
copy .env.example .env          # Windows
# cp .env.example .env         # macOS / Linux
```

编辑 `apps/api/.env`：

| 变量 | 必填 | 说明 |
|---|---|---|
| `ZOT_SECRET_KEY` | 是 | JWT 签名密钥，改成一段随机长字符串 |
| `ZOT_DATABASE_URL` | 否 | 默认 `sqlite+aiosqlite:///./.data/zot.db`，零依赖直接可用 |
| `MINERU_API_KEY` | 否 | 填了用 MinerU 精准解析，没填自动降级为本地 MarkItDown |
| `LLM_API_KEY` | 否 | DeepSeek，用于问答/总结 |
| `EMBEDDING_API_KEY` | 否 | 阿里云百炼，用于知识库嵌入与 Rerank 精排（复用同一 Key） |

> 三个 API Key 也可以在登录后到 **AI 设置页** 运行期填写（加密入库、立即生效，优先级高于 `.env`）。

```bash
# ⑤ 启动（lifespan 会自动建表/补列，无需手动迁移）
uvicorn zot_api.main:app --port 8000
```

启动成功看到类似日志：`INFO: Application startup complete.`

- API 文档：http://localhost:8000/docs
- 健康检查：`GET /api/v1/system/health` → `{"status": "ok"}`

### 2. 启动前端（Next.js，端口 3000）

```bash
cd apps/web
npm install
npm run dev                    # 等价于 next dev -p 3000 --turbopack
```

浏览器访问 http://localhost:3000 ，**首次使用先注册账号**（第一个注册的账号自动成为管理员）。

> 前端默认请求 `http://localhost:8000`（见 `lib/api.ts`）。若后端改了端口，可在 `apps/web` 下建 `.env.local` 覆盖：
>
> ```
> NEXT_PUBLIC_API_BASE=http://localhost:8000
> ```
>
> 修改后需重启前端生效。

### 3. 停止 / 重启

- 前端、后端终端里按 `Ctrl + C` 即可正常停止。
- 若进程残留（端口被占），Windows 下按端口强制结束：

```powershell
netstat -ano | findstr :8000    # 找到监听 8000 的 PID
taskkill /PID <PID> /F          # 结束对应进程（3000 同理）
```

- 改过后端代码（Python）需重启后端；前端 `next dev` 热更新，一般无需重启，但改 `NEXT_PUBLIC_*` 环境变量后需要。

### 常见问题

| 现象 | 处理 |
|---|---|
| 后端 422 / 字段不存在报错 | 后端进程加载的是旧代码，重启后端（旧库缺列会自动 `ALTER TABLE` 补上） |
| 端口被占用 | 换端口：后端 `uvicorn zot_api.main:app --port 8001`；前端 `npm run dev -- -p 3001`，并同步改 `NEXT_PUBLIC_API_BASE` |
| 数据存哪 | SQLite 库与上传文件都在 `apps/api/.data/`（`zot.db`、`uploads/`）；删除该目录即重置数据 |
| 重新装依赖 | 后端 `pip install -e .`；前端 `npm install`（或删 `node_modules` 后重装） |

## AI 能力配置（三家官方 API）

| 能力 | 官方 | 环境变量 |
|---|---|---|
| LLM | DeepSeek | `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`（如 `deepseek-v4-flash`、`deepseek-reasoner`）|
| Embedding | 阿里云百炼 | `EMBEDDING_BASE_URL`（compatible-mode）/ `EMBEDDING_API_KEY` / `EMBEDDING_MODEL` / `EMBEDDING_DIMENSIONS` |
| 解析 | MinerU | `MINERU_BASE_URL` / `MINERU_API_KEY` / `MINERU_MODEL_VERSION`（`vlm` 推荐）|
| Rerank | 阿里云百炼 | 复用 Embedding 的 Key 与 Base URL，无独立配置 |

也可以在 **AI 设置页** 运行期维护 key（Fernet 加密入库、立即生效），优先级高于 `.env`。设置页卡片附有各平台的 API Key 申请入口链接。

降级策略：无 MinerU key → 本地 MarkItDown；无 Embedding key → 知识库功能禁用；无 LLM key → 问答禁用。

## API 一览（v1）

| 模块 | 端点 |
|---|---|
| Auth | `POST /auth/login` `POST /auth/register` |
| Libraries | `GET/POST /libraries` `PATCH/DELETE /libraries/{id}` |
| Documents | `POST /documents`（上传）`GET /documents` `GET/PATCH/DELETE /documents/{id}` `GET /documents/{id}/file` `GET /documents/{id}/parsed` `POST /documents/batch-parse`（批量解析）`POST /documents/{id}/parse` |
| Chunks | `GET/POST /documents/{doc_id}/chunks` `POST /documents/{doc_id}/chunks/auto` `PATCH/DELETE /chunks/{chunk_id}` `GET /chunks/search?q=&doc_id=&limit=` |
| Settings | `GET /settings/status` `PUT/DELETE /settings/keys/{key}` |
| System | `GET /system/health` |

## 桌面应用（Electron 单机版）

桌面端是一个 Electron 壳：内置 **Next.js standalone 前端** 与 **PyInstaller 打包的 FastAPI 后端 sidecar**，启动时自动拉起后端子进程并加载前端，用户无需安装 Python / Node 环境。

### 开发模式（热更新调试）

```bash
cd apps/desktop
npm install

npm run dev
```

`npm run dev` 会并行启动：
1. 后端 `uvicorn zot_api.main:app`（127.0.0.1:8000）
2. 前端 `next dev`（127.0.0.1:3000，自动注入 `NEXT_PUBLIC_API_BASE`）
3. Electron 壳窗口（加载 http://localhost:3000）

常用环境变量：
- `ZOT_DESKTOP_PYTHON`：指定 Python 解释器（默认 `python` / `python3`）
- `ZOT_DESKTOP_DEV_WEB_URL`：覆盖前端地址（默认 `http://localhost:3000`）

### 打包发布（生成安装包）

```bash
cd apps/desktop
npm install          # 首次（Electron 二进制下载较慢，可配置镜像加速）
npm run build        # 完整打包
```

`npm run build` 依次执行（也可按需单独跑）：

| 步骤 | 命令 | 说明 |
|---|---|---|
| 1. 清理 | `npm run clean` | 清空历史打包产物（`desktop/dist`、`desktop/release`、`api/dist` 等） |
| 2. 构建前端 | `npm run build:web` | `next build` 产出 `.next/standalone`（含精简 `node_modules`），并注入 API 地址 `http://localhost:8000` |
| 3. 构建后端 | `npm run build:backend` | 自动 `pip install pyinstaller` + `pip install -e .`，再按 `packaging/zot-api.spec` 用 PyInstaller 打包为 sidecar（目录模式） |
| 4. 校验资源 | `npm run prepare:resources` | 检查 standalone 与 sidecar 是否齐全，生成 `runtime-manifest.json` |
| 5. 编译主进程 | `tsc -p tsconfig.json` | 编译 Electron 主进程 TS → `desktop/dist` |
| 6. 生成安装包 | `electron-builder` | 按 `electron-builder.config.cjs` 产出安装包 |

**产物位置**：`apps/desktop/release/`

| 平台 | 产物 | 说明 |
|---|---|---|
| Windows | `Zot-Setup-<version>.exe` | NSIS 安装程序（可选安装目录、桌面快捷方式） |
| macOS | `Zot-<version>-<arch>.dmg` | 支持 arm64 / x64 |
| Linux | `Zot-<version>-<arch>.AppImage` | x64 |

> 当前 Windows 配置了 `signAndEditExecutable: false`（无签名证书，避免 winCodeSign 下载失败）。

### 只打包不产安装包（调试用）

```bash
npm run pack:dir    # 产出 release/win-unpacked 等目录，可直接运行，用于快速验证
```


### 桌面版注意事项

- **端口占用**：桌面版后端固定监听 127.0.0.1:8000，与 Web 开发模式后端冲突时需先停掉一个
- **数据目录**：桌面版数据仍存于 `apps/api/.data/`（开发模式）；打包后的 sidecar 数据目录由 Electron 主进程指定（`app.getPath("userData")`），不同安装位置互不干扰
- **版本更新**：`desktop/package.json` 的 `version` 即安装包版本号，升级时修改后重新打包

## 数据模型（已建表，按阶段开放 API）

- 文献层：`libraries` `documents` `annotations` `notes`
- 知识库层：`chunks`（含 `section` 所属 / `remark` 备注）`tags` `chunk_tags` `knowledge_bases` `knowledge_base_chunks`
- 系统层：`users` `settings` `jobs`（断点续传状态机）

## 路线图

- [x] P0 骨架：认证 / 文献库 / 上传 / MinerU 异步解析 + 断点续传 / API key 运行期管理
- [x] P1 元信息：研究方向 / 数据集 / 作者 / 标签复数 tag 维护与检索
- [x] P2 阅读标注：React-PDF 阅读器 + 划词悬浮按钮（高亮/批注/笔记）+ 公式/表格渲染
- [x] P3 分片标签：手动圈选分片 + 按章节自动分块 + section/remark 属性 + 双向定位 + 关键词搜索
- [x] P4 知识库：DashScope 嵌入 + 向量检索 + SSE 流式问答 + 引用溯源 + Rerank 精排
- [x] P5 桌面端：Electron 壳 + 后端 sidecar 打包 + 安装包产出
- [x] P6 增强：DOCX/DOC 原文阅读与批注（LibreOffice 转 PDF）、MCP / OpenAI 兼容对外接口、知识图谱
