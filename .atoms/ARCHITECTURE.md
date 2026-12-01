---
last_updated: 2026-11-30T12:30:00Z
---

# Architecture Design

## System Overview
Atoms-Demo：匿名 AI 应用生成器。前端 React SPA 通过 web-sdk `client.apiCall.invoke` 调用 FastAPI `/api/v1/studio/*`；后端调用平台 AIHubService（Planner/QA 用 deepseek-v4-flash，Engineer 用 deepseek-v4-pro），以 SSE 流式返回；产物是单文件 HTML，存为不可变版本，在 sandbox iframe（allow-scripts allow-forms）中预览。

## Tech Stack
- 前端：Vite + React 18 + TS + Tailwind + shadcn/ui + lucide + sonner + date-fns
- 后端：FastAPI + SQLAlchemy Async + PostgreSQL（FuncSea MCP 生成 models 和迁移）
- AI：services/aihub.AIHubService（gentxt_stream / gentxt，enable_thinking=false）

## Module Design
| Module | Responsibility | Key Files |
|--------|---------------|-----------|
| Studio API | plan/codegen/edit/element-edit（SSE）、element-commit、qa、rollback、bootstrap、project、version、quota | app/backend/routers/studio.py |
| Studio domain | 额度（cid+ip 按日计数，失败退还）、归属校验、版本创建（48KB 上限）、HTML 提取、种子数据 | app/backend/services/studio.py |
| Agents | 三个 Agent 的提示词与模型调用 | app/backend/services/studio_ai.py |
| Seeds | 3 个种子示例 HTML，首次 bootstrap 时写入 | app/backend/seeds/*.html |
| Client lib | 匿名 UUID、REST 封装、SSE 解析（空闲/总超时）、类型 | app/frontend/src/lib/studio.ts |
| Preview runtime | 注入 iframe 的报错/拾取脚本，静态 HTML 元素定位与替换 | app/frontend/src/lib/preview.ts |
| Pages | 首页、工作区 | src/pages/Index.tsx, src/pages/Workspace.tsx |
| Components | 顶栏+额度、阶段条、消息、预览 iframe/缩略图、代码视图 | src/components/studio/* |

## Tech Decisions
| Decision | Choice | Rationale |
|----------|--------|-----------|
| 身份 | localStorage UUID 作为 client_id | 免注册 |
| 实体 CRUD 路由 | 删除 MCP 生成的 routers/{projects,messages,versions,usage_counters}.py | 防止匿名用户直接读写他人数据或篡改计数 |
| 流式 | 自定义 SSE（StreamingResponse）+ fetch reader | plan 与 codegen 拆分，并携带 meta/done 业务数据 |
| 回滚 | 以目标版本内容新建版本 | 版本不可变 |
| 元素编辑 | 在静态 HTML 中按选择器定位，只改写单个节点 | 修改结果可持久化 |
| 高亮 | 自研正则高亮 | 零依赖 |

## File Tree Plan
见 /workspace/README.md「目录」一节。

## Implementation Guide
- 新增接口：放在 routers/studio.py，归属校验统一走 services.studio.get_project。
- 修改表结构：只能新增可为空的列（MCP create_tables）；先 get_table_names，修改已有表前需征得确认。
- 校验命令：`cd app/frontend && pnpm exec tsc -p tsconfig.app.json --noEmit && pnpm run lint && pnpm run build`；后端用 `mgx-pycheck <files>`。
