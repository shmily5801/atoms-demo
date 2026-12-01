# Atoms-Demo · 通用 AI 应用生成器

用一句话描述需求，由 **Planner → Engineer → QA** 三个 Agent 协作，生成可直接运行的**单文件 HTML** 网页应用，并支持对话式迭代、元素级可视化编辑、版本切换与回滚。无需注册。

详细的实现思路、关键取舍、完成度和扩展优先级见 [docs/说明文档.md](docs/说明文档.md)。

## 截图

| 首页 | 工作区 · 预览 + QA |
|---|---|
| ![首页](docs/screenshots/home.png) | ![工作区预览](docs/screenshots/workspace-preview.png) |

| 生成中（流式） | 只读代码高亮 | 元素级编辑（选择模式） |
|---|---|---|
| ![流式生成](docs/screenshots/workspace-streaming.png) | ![代码视图](docs/screenshots/workspace-code.png) | ![元素拾取](docs/screenshots/workspace-element-pick.png) |

| 选择生成方式 | 头脑风暴（可点选候选答案） | 确认 / 修改需求摘要 |
|---|---|---|
| ![选择](docs/screenshots/workspace-choice.png) | ![头脑风暴](docs/screenshots/workspace-brainstorm.png) | ![需求摘要](docs/screenshots/workspace-summary.png) |

| 流式写码 + 文件树 | 停止生成 | 变更摘要 |
|---|---|---|
| ![流式写码](docs/screenshots/code-streaming.png) | ![停止](docs/screenshots/stopped.png) | ![变更摘要](docs/screenshots/change-summary.png) |

| 设备预览（手机 375px） | 元素检查器 |
|---|---|
| ![手机预览](docs/screenshots/device-phone.png) | ![检查器](docs/screenshots/inspector.png) |

截图由 `scripts/ui_flow.mjs`、`scripts/ui_brainstorm.mjs`、`scripts/ui_green.mjs`、`scripts/ui_stop.mjs`（Playwright）在真实端到端运行中自动截取，未制作 GIF 或录屏。

## 功能

- **首页**：需求输入框（≤500 字）、示例需求芯片、3 个种子示例作品（实时缩略图）、「我的项目」列表、今日剩余额度。
- **工作区**：左侧是 Planner / Engineer / QA 对话流和阶段状态条；右侧可在 iframe 预览和只读代码高亮之间切换。
- **头脑风暴（可选）**：新项目先询问「是否需要智能体和你一起头脑风暴？」，提供「一起头脑风暴」和「直接生成」两个选项。Brainstormer（`deepseek-v4-flash`）以 grill me 的方式每轮追问 1–3 个问题，并给出可点选的候选答案，也可以自由回答；用户可以随时点「够了，开始生成」，智能体也会在信息足够时主动收束，最终输出可编辑的需求摘要，确认后交给 Planner。种子示例、对话修改和元素编辑不会出现这个选择。
- **两段式生成**：先 `/plan`（流式），再 `/codegen`（流式），两次独立的后端调用。
- **对话式修改**：基于当前查看的版本修改，生成新版本。
- **元素级编辑**：开启选择模式后在预览中点选元素，高亮显示并给出 CSS 选择器；只把这个元素交给模型改写，再替换回原页面。
- **不可变版本**：每次生成、修改、元素编辑或回滚都会新增一个版本，可随时切换、回滚，刷新页面不会丢失。
- **QA**：预览加载约 3 秒后，把捕获到的运行时报错和代码一起交给 QA 检查；只给出提示，不自动修复。
- **限流**：按匿名标识和 IP 分别计数每日调用次数并存入数据库；种子示例不消耗额度；失败的调用会退还额度。
- **代码视图 + 文件树**：产物仍是单文件 HTML；代码视图把 `<style>` / `<script>` 拆成 `index.html` / `styles.css` / `script.js` 三个虚拟文件展示（另保留完整的 `app.html`），点击切换，按 HTML/CSS/JS 分别高亮。
- **流式写码**：Engineer 生成时，文件随对应代码块出现而逐个出现、按行追加；视图自动跟随正在写入的文件，高亮当前行并滚动到该行。
- **中途停止**：生成中显示「停止」按钮，前端通过 AbortController 中断请求，同时调用 `/stop` 让后端关闭模型流。**不保存半成品版本**；规划、对话修改、元素编辑停止后退还额度；代码生成停止后保留计划，重新生成代码不再扣额度。
- **设备预览**：桌面（自适应）/ 平板 768px / 手机 375px 三档切换 iframe 宽度。
- **元素检查器**：与元素编辑共用拾取机制，点选后显示 tag、尺寸、文字色/背景色（自身透明时显示继承的背景色）、字体、边距，并可一键复制 selector；只读，不触发修改、不消耗额度，种子示例也可用。
- **变更摘要**：每次对话修改或元素编辑完成后，后端对比新旧版本的 unified diff，用 `deepseek-v4-flash` 生成「本次改了 N 处：…」并附 +/− 行数，写入该版本的消息 meta，刷新后仍可见；模型失败时退化为只统计行数。

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | Vite + React 18 + TypeScript + Tailwind + shadcn/ui |
| 后端 | FastAPI（Atoms Cloud / FuncSea）+ SQLAlchemy Async + PostgreSQL |
| AI | 平台内置 AI 能力：Planner 和 QA 用 `deepseek-v4-flash`，Engineer 用 `deepseek-v4-pro`（流式） |

模型密钥只存在于服务端的运行时环境变量中，前端和代码仓库里不包含任何密钥。

## 目录

```
app/
├── backend/
│   ├── routers/studio.py        # 全部业务接口（SSE 流式 + REST）
│   ├── services/studio.py       # 额度、归属校验、版本、种子数据
│   ├── services/studio_ai.py    # 三个 Agent 的提示词与模型调用
│   ├── seeds/*.html             # 3 个种子示例
│   └── models/                  # projects / messages / versions / usage_counters（MCP 生成）
└── frontend/src/
    ├── pages/Index.tsx          # 首页
    ├── pages/Workspace.tsx      # 工作区 /p/:id
    ├── components/studio/       # 顶栏、阶段条、消息、预览 iframe、代码视图
    └── lib/
        ├── studio.ts            # 匿名 ID、API 封装、SSE 解析、类型
        ├── files.ts             # 单文件 HTML → 虚拟文件（支持流式未闭合块）
        ├── preview.ts           # 注入 iframe 的运行时（报错/拾取/样式信息）+ 元素替换 + 设备档位
        └── highlight.ts         # 零依赖 HTML/CSS/JS 高亮
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/studio/bootstrap` | 额度 + 种子示例 + 我的项目 |
| GET | `/api/v1/studio/quota` | 今日额度 |
| POST | `/api/v1/studio/projects` | 创建项目（状态为待选择生成方式），不消耗额度 |
| POST | `/api/v1/studio/brainstorm` | 头脑风暴一轮：追问或收束为需求摘要（每轮消耗 1 次额度） |
| POST | `/api/v1/studio/plan` | SSE：为已有项目（可附带确认后的需求摘要）或新项目流式输出计划（消耗 1 次额度） |
| POST | `/api/v1/studio/codegen` | SSE：根据计划流式生成 HTML，保存为 v1 |
| POST | `/api/v1/studio/edit` | SSE：对话式修改（消耗 1 次额度） |
| POST | `/api/v1/studio/element-edit` | SSE：只改写所选元素（消耗 1 次额度） |
| POST | `/api/v1/studio/element-commit` | 保存元素替换后的新版本 |
| POST | `/api/v1/studio/qa` | QA 检查（附带运行时报错） |
| POST | `/api/v1/studio/stop` | 按 `run_id` 停止正在进行的 plan / codegen / edit / element-edit，不保存半成品并按规则退还额度 |
| POST | `/api/v1/studio/changes` | 基于新旧版本 diff 生成变更摘要并落库（不消耗额度，已生成则直接返回） |
| POST | `/api/v1/studio/projects/{id}/rollback` | 回滚：以目标版本内容新建一个版本 |
| GET | `/api/v1/studio/projects/{id}` | 项目详情（消息、版本、当前 HTML） |
| GET | `/api/v1/studio/projects/{id}/versions/{vid}` | 指定版本的 HTML |

所有请求都带 `client_id`（浏览器 localStorage 中的 UUID），后端据此校验项目归属。

## 本地开发

```bash
# 前端
cd app/frontend && pnpm i && pnpm run dev
# 全栈（在 app 目录）
./start_app_v2.sh --local
```

可选环境变量：`STUDIO_CLIENT_DAILY_LIMIT`（默认 20）、`STUDIO_IP_DAILY_LIMIT`（默认 60）。

## 发布

在 Atoms 平台上通过 **Publish** 发布；通过 **Share → Export** 推送到 GitHub。
