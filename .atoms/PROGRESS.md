---
last_updated: 2026-11-30T12:30:00Z
---

# Requirements & Progress

## Requirements Overview
匿名 AI 应用生成器：首页（输入框、示例芯片、种子示例、我的项目）、工作区（三 Agent 对话流 + 阶段状态 + 预览/代码切换）、两段式流式生成、对话修改、元素级编辑、不可变版本/回滚、每日限流、错误/空/超额度/超时文案、README 与说明文档。

## User Stories
- 作为访客，我输入一句话，就能看到计划和代码实时生成，并得到可运行的预览。
- 作为访客，我可以继续对话修改，或者点选某个元素只修改它。
- 作为访客，我可以切换和回滚版本，刷新后项目仍在「我的项目」中。
- 作为访客，我可以免费查看种子示例；超出额度时会看到明确提示。

## Task Breakdown
| ID | Task | Assignee | Status | Deps |
|----|------|----------|--------|------|
| 1 | FuncSea 初始化 + 4 张表 | Alex | done | - |
| 2 | 后端 studio 服务/接口/种子 | Alex | done | 1 |
| 3 | 前端首页 + 工作区 + 预览运行时 + 高亮 | Alex | done | 2 |
| 4 | README + 说明文档 | Alex | done | 3 |
| 5 | 验证：tsc/lint/build + pycheck | Alex | done | 3 |
| 6 | 验证：预览 UI 检查 | Alex | done | 5 |
| 7 | T15 端到端联调与性能实测 | Alex | done | 6 |
| 8 | T18 文档截图 | Alex | done | 7 |
| 9 | 头脑风暴：后端 /projects、/brainstorm，plan 支持 project_id 与摘要 | Alex | done | 8 |
| 10 | 头脑风暴：前端选择卡片、答题面板、摘要确认、阶段 0 | Alex | done | 9 |
| 11 | 验证：两条路径 Preview 实测 + 文档 | Alex | done | 10 |
| 12 | 绿区六项：后端 /stop（run_id、可中断流、退额度）与 /changes（diff + flash 摘要落库） | Alex | done | 11 |
| 13 | 绿区六项：前端文件树/流式写码/停止/设备切换/检查器/变更摘要 | Alex | done | 12 |
| 14 | 验证：六项 Preview 实测 + 文档 | Alex | done | 13 |

## Progress Log
- 2026-11-30 FuncSea READY；建表 projects/messages/versions/usage_counters；删除自动生成的实体路由。
- 2026-11-30 后端 studio 接口与 3 个种子示例完成，pycheck 通过。
- 2026-11-30 前端完成，tsc、lint、build 均通过；README 与说明文档已写入。
- 2026-11-30 T15 接口实测：plan 首字 2.75s（超标）/后续 1.70、1.79s；codegen 首字 1.43s、总 23.65s、19.7KB；edit 首字 2.34s（超标）/26.56s；element 2.15s；整页约 28.5s。页面实测（BMI）：23.2s 预览渲染，28.5s QA 完成，12.3KB；元素编辑 4.1s；刷新后版本保留。
- 2026-11-30 Playwright 首页截图证实种子缩略图正常渲染（CheckUI 显示空白，原因未证实）。截图放在 docs/screenshots，README 已引用。
- 2026-11-30 头脑风暴上线；pycheck、tsc、lint、build 通过。Playwright 实测：直接生成 30.3s 完成（16.3KB）；头脑风暴 3 轮（4.9/7.0/5.4s）→ 刷新后摘要恢复 → 确认后 51.2s 完成，产物 28.6KB（超出 15–20KB 目标），QA 有提示；种子示例不弹选择卡片。
- 2026-12-01 绿区六项上线；pycheck、tsc、lint、build 通过。实测：设备 375/768/1020px；检查器信息与复制正确、不扣额度；流式 5.4s 起、文件逐个出现、17.6s 预览；变更摘要 14.0s（4 处，+22/−7），刷新仍在；停止 1.6s 提示、版本不变、额度退还（只实测了对话修改）。
