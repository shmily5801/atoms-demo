---
last_updated: 2026-11-30T12:30:00Z
status: active
---

# Project Context

## Project Overview
Atoms-Demo：通用 AI 应用生成器。一句话需求 → Planner/Engineer/QA → 单文件 HTML；支持对话式迭代、元素级编辑、不可变版本与回滚，免注册（匿名 UUID），每日额度落库。设计规范见 /workspace/DESIGN.md（暖白纸面、墨色、朱红强调、硬投影）。

## Key Decisions
| Date | Decision | By | Rationale |
|------|----------|-----|-----------|
| 2026-11-30 | 后端使用 FuncSea（Atoms Cloud），使用平台内置 AI，不收集 DEEPSEEK_API_KEY | Alex | 平台内置能力可用，密钥仅在服务端 |
| 2026-11-30 | Planner/QA=deepseek-v4-flash，Engineer=deepseek-v4-pro，关闭 thinking | Alex | 按需求指定，降低首字延迟 |
| 2026-11-30 | 删除自动生成的实体 CRUD 路由，统一走 /api/v1/studio/* | Alex | 匿名场景下的安全性 |
| 2026-11-30 | HTML 硬上限 48KB，提示词目标 15–20KB | Alex | 控制体积 |
| 2026-11-30 | 额度：cid 每日 20、ip 每日 60；plan/edit/element-edit 计数，失败退还；种子示例不计 | Alex | 防滥用且对用户公平 |

## Constraints
- iframe sandbox 只允许 allow-scripts allow-forms，禁止 allow-same-origin。
- 任何文件不得包含原始题目文本或密钥。
- QA 只提示，不自愈。
- 发布（Publish）和导出到 GitHub（Share→Export）由用户在平台上操作。
