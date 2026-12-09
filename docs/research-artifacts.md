# 研究文档与导出

工作台文档存储在独立的版本化 SQLite 投影中，不改变旧结构化研究 run store。文档包含标题、正文、作者、会话/工作区关联、版本、证据引用和验证状态。

创建文档后，所有修订都必须提交 `expectedVersion`。版本不匹配会拒绝写入，旧版本仍可读取；系统不会静默覆盖用户内容。默认修订会将验证状态降为未验证，除非调用方明确提交新的可追溯验证状态。

文档保存的是用户可见正文、引用 ID 和证据 ID，不保存 API Key、模型原始隐藏思维链、内部路径或原始敏感配置。关联引用和证据必须存在且属于同一工作区；导出时会再次清理凭据字段、环境信息和绝对路径，并保留版本、引用、输入摘要、工具版本和验证边界。历史版本导出会显示所选版本，而不是把当前版本号误标到旧正文上。

## HTTP API

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` / `POST` | `/api/chat/sessions/{sessionId}/documents` | 列出会话工作区文档；或把会话已保存的用户/助手可见消息创建为草稿（`{title?}`） |
| `GET` / `POST` | `/api/workspaces/{workspaceId}/documents` | 列出文档；或在工作区创建文档 |
| `GET` | `/api/documents/{documentId}?version={n}` | 读取当前或指定历史版本及关联证据/引用 |
| `GET` | `/api/documents/{documentId}/versions` | 列出保留的不可变版本 |
| `POST` | `/api/documents/{documentId}/append` | 追加正文和证据关联；请求必须包含 `expectedVersion` 与非空 `body` |
| `PATCH` | `/api/documents/{documentId}` | 修订文档；请求必须包含 `expectedVersion` |
| `GET` | `/api/documents/{documentId}/export?format=markdown\|json&version={n}` | 下载 Markdown 或结构化 JSON；版本参数可选 |

版本冲突返回 HTTP `409`，不可将旧版本的 append/revise 请求作为静默覆盖。追加关联的计算、文献或 Lean 证据不会把计算提升为形式化证明；输入/工具/环境状态失效后导出会显示需重新验证。

默认存储实行硬上限：单个工作台数据库 512 MiB、单条记录 16 MiB、审计事件 250,000 条、每个工作区最多 1,024 个文档、每个文档最多 1,024 个版本；Markdown/JSON 单次导出最多 8 MiB。消息、工作区、来源、证据、计划和任务也分别受 store 配置及 schema 数量上限保护。达到容量时写入/导出会明确失败，不静默清理或覆盖旧记录。

聊天页的“保存对话为草稿”只使用工作台持久化的用户消息与最终助手文本，不包含凭据、工具原始配置或隐藏思维链；文档卡片可下载两种格式。

离线测试：

```sh
npm run build
node --test dist/tests/unit/research-documents.test.js
node --test dist/tests/unit/research-document-exports.test.js dist/tests/integration/research-documents-flow.test.js
```

端到端用例使用本地 scripted Agent、临时 SQLite 工作区和离线来源/证据 fixture：创建对话草稿、追加证据、导出两种格式、重新读取历史版本并检查过期版本冲突。它不连接真实模型、文献 provider 或 Lean 服务。
