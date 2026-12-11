# Web 控制台与 HTTP API

首页是数学研究工作台，提供 Pi Agent 多轮对话；旧的结构化研究控制台仍通过高级 `/api/runs` API 保留。未配置模型时，聊天不会生成 Mock 回复。默认结构化研究配置仍是本地 Mock Provider，健康检查、列表、SSE、报告和审计不会自动恢复运行，也不会发送 live Provider 请求。

## 启动

开发仓库在构建后运行：

```sh
npm run build
node dist/src/cli/main.js web --host 127.0.0.1 --port 8787 --data-root ./runs/web
```

安装包后使用 `math-machine web`。默认值也可由环境变量覆盖：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MATH_MACHINE_WEB_HOST` | `127.0.0.1` | 监听地址；不要直接改为公网地址 |
| `MATH_MACHINE_WEB_PORT` | `8787` | HTTP 端口，`0` 可用于测试随机端口 |
| `MATH_MACHINE_DATA_ROOT` | `runs/web` | 运行目录根；服务只将 `runId` 拼接到此目录 |
| `MATH_MACHINE_WEB_MAX_BODY_BYTES` | `1048576` | JSON 请求体上限 |
| `MATH_MACHINE_WEB_MAX_SSE` | `32` | SSE 并发连接上限 |

使用 Compose 时，数据根是 `/data`，服务端口默认只发布到宿主机回环地址。停止服务不会自动恢复运行；暂停或等待中的运行须通过显式恢复请求继续。

## API

成功响应是 JSON；错误响应为 `{ "error": { "code", "message" } }`。错误消息经过脱敏，不包含堆栈、环境变量值、API key 或任意文件内容。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/healthz` | 只读取服务状态，不启动研究 |
| `GET` | `/` | 静态控制台 |
| `POST` | `/api/runs` | 创建研究；请求为 `{problem, config?, runId?}`，缺省 config 为 Mock continuous |
| `GET` | `/api/runs` | 从数据根发现已有运行 |
| `GET` | `/api/runs/{id}` | 读取脱敏快照；不会恢复运行 |
| `GET` | `/api/runs/{id}/events` | SSE；支持 `after`、`cursor` 或 `Last-Event-ID`，只发送已提交事件 |
| `GET` | `/api/runs/{id}/history?kind=&limit=&cursor=` | schema 2 历史分页；schema 1 返回有限提交事件页 |
| `GET` | `/api/runs/{id}/report` | 读取当前导出报告和新鲜度 |
| `GET` | `/api/runs/{id}/audit` | 显式完整审计；不会执行模型或 worker |
| `POST` | `/api/runs/{id}/control` | `{action:"pause"|"cancel", expectedVersion?}` |
| `POST` | `/api/runs/{id}/resume` | 显式恢复；可提交 schema 1 的 `answers` |
| `POST` | `/api/runs/{id}/resource-grant` | `{resourceGrant}`，先校验累计授权，再显式继续 schema 2 运行 |

### 数学研究会话

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `POST` | `/api/chat/sessions` | 创建聊天会话；请求为 `{baseUrl, model, apiKey, maxOutputTokens?}` |
| `GET` | `/api/chat/sessions/{id}` | 读取当前会话或已保存的可恢复摘要；重启后不会返回凭据，需重新配置 |
| `POST` | `/api/chat/sessions/{id}/restore` | 使用 `{providerId, model}` 重新连接保存的会话并恢复可见用户/助手历史；旧版直接配置也继续支持 |
| `POST` | `/api/chat/sessions/{id}/model` | 使用 `{providerId, model}` 在空闲会话中切换模型并保留可见对话 |
| `DELETE` | `/api/chat/sessions/{id}` | 删除会话、消息摘要和工具摘要，并中止活动 Agent |
| `POST` | `/api/chat/sessions/{id}/messages` | 发送 `{text}`，返回 SSE；事件包括 `progress`、`token`、`tool`、`citation`、`done` 和 `error` |
| `POST` | `/api/chat/sessions/{id}/stop` | 中止当前 Agent、模型请求和受限工具调用 |
| `GET` / `POST` | `/api/chat/providers` | 列出或添加提供商；创建体包含 `name`、`api`、`baseUrl`、`apiKey`、`models?`、`requiresKey?` 和 `maxOutputTokens?` |
| `PATCH` / `DELETE` | `/api/chat/providers/{id}` | 修改连接、模型目录、默认模型、凭据或移除提供商 |
| `POST` | `/api/chat/providers/{id}/discover` | `{preview:true}` 只读返回模型列表，不写目录；省略或传 `false` 保留原有发现并加入行为，均不调用推理接口 |
| `GET` / `POST` | `/api/chat/sessions/{id}/documents` | 列出工作区文档；或将可见对话保存为草稿（`{title?}`） |
| `GET` | `/api/chat/sessions/{id}/plans` | 列出本会话工作区的研究计划 |
| `GET` | `/api/chat/workspace-directories?path=.` | 浏览管理员配置的项目根下可用目录 |
| `GET` / `PATCH` | `/api/chat/sessions/{id}/workspace-directory` | 读取或设置会话目录；PATCH `{path, allowWorkspaceWrites}` |
| `PATCH` | `/api/chat/sessions/{id}/plans/{planId}/edit` | 按 `expectedVersion` 修改目标、子问题、成功标准、未知项或预算 |
| `POST` | `/api/chat/sessions/{id}/plans/{planId}/approve` | 用户明确批准当前草稿版本；批准前不能启动子 Agent |
| `POST` | `/api/chat/sessions/{id}/plans/{planId}/cancel` | 取消计划并中止当前活动委派 |

### 研究文档

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` / `POST` | `/api/workspaces/{workspaceId}/documents` | 列出文档或创建文档 |
| `GET` | `/api/documents/{documentId}?version={n}` | 读取当前或历史版本及来源关联 |
| `GET` | `/api/documents/{documentId}/versions` | 列出版本历史 |
| `POST` | `/api/documents/{documentId}/append` | 按 `expectedVersion` 追加正文/证据/引用 |
| `PATCH` | `/api/documents/{documentId}` | 按 `expectedVersion` 创建修订版本 |
| `GET` | `/api/documents/{documentId}/export?format=markdown\|json&version={n}` | 下载经脱敏的 Markdown 或 JSON |

工作台首页提供“保存对话为草稿”和文档下载链接。导出在 API Key/环境变量字段清理之外，还会移除隐藏推理字段并清理绝对内部路径。版本冲突返回 `409`。

### 多提供商与模型管理

提供商配置保存在工作台 SQLite 中，包括协议、API 根地址、模型目录、默认模型与输出上限；API Key **只保存在服务进程内存**，不写入数据库或浏览器存储。服务重启后连接状态会显示为需要重新填写 API Key，但提供商和模型目录仍保留。

支持 `openai-responses`、`openai-completions`、`anthropic-messages`、`google-generative-ai` 和 `mistral-conversations`。常见兼容网关及 Ollama、LM Studio 可使用 OpenAI 兼容协议；UI 先保存提供商连接，再逐项添加模型，或显式获取目录预览后勾选添加，不要求输入多行模型文本。模型发现限制为最多 8 页、2048 个模型、每页 1 MiB 和 12 秒，不跟随重定向；不会自动探测或发送模型推理请求。预览期间连接变更时拒绝过期结果，取消预览不保存目录。页面顶栏用于选择当前模型，选择其他提供商或模型会在闲置会话中切换，并保留用户/助手可见文本；历史工具调用记录不会伪装成新模型已执行的操作。

SSE 的 `tool` 事件新增可选 `callId`，以区分同名工具的不同调用。已保存助手消息通过可选 `activity`、`activityTruncated`、`incomplete` 返回有界执行记录与未完成状态；旧消息可不含这些字段。UI 每条回复最多展示 64 项调用，后端最多保留 128 个工具开始/结束事件，不返回原始工具参数或隐藏推理。完成、失败、不可用和中断分别展示，点击停止后需等结束事件，不因 HTTP 停止请求失败而假报已停止。

助手消息的 `text`、SSE `token`/`done.text` 和文档保存继续使用原始可见文本，接口不返回排版 HTML。浏览器通过本地 `/message-format.js` 和 `/vendor/` 中锁定的 Marked、KaTeX、样式及字体展示 Markdown/公式；重新打开历史时由原文重新排版，不更改持久化记录。复制整条回答使用原始 Markdown/TeX，代码块只复制其正文。原始 HTML 不执行、图片不自动请求、链接仅允许无凭据的 HTTP(S)，TeX 采用非信任模式和独立的有界宏环境；无效或超限时回退原文而非截断。字体资源提供正确的 `font/woff2`、`font/woff`、`font/ttf` MIME，均保留 `nosniff`；部署时应运行完整构建以携带 `/vendor/` 资源，不从 CDN 补载。

会话/列表读取和页面审批确认使用 15 秒客户端超时，不自动重新提交可能产生费用或写入的操作。历史列表失败保留既有条目；刷新后的会话读取失败保留会话 ID 与标签页草稿，发送和模型切换保持禁用，用户可明确重试读取或新建。启动时较晚返回的请求不能覆盖用户已选择/新建的对话。审批确认期间禁止切换会话/模型或另行发送，回执失败不自动执行；刷新发现计划为 `approved` 时提供显式“开始已批准计划”，跳过重复审批但仍走原有消息与受限执行路径。客户端超时不保证服务器回滚，版本与授权校验仍以后端保存状态为准。首页示例只编辑本地草稿，不自动建会话、打开设置或请求推理；既有草稿追加保留，超限不改动。上述行为不增加 API、权限或预算。

本机无 Key 的连接只适用于 OpenAI 兼容协议；为满足 Pi SDK 的认证接口形状，服务会发送固定的非凭据标记 `math-machine-local-no-auth`，因此应只用于明确允许免认证请求的本地服务。Anthropic、Gemini 和 Mistral 连接必须配置 API Key。标准 API 根地址示例：OpenAI `https://api.openai.com/v1`、Anthropic `https://api.anthropic.com`、Gemini `https://generativelanguage.googleapis.com/v1beta`、Mistral `https://api.mistral.ai`。自定义兼容服务应填写其实际 API 根路径。

```sh
curl -sS -X POST http://127.0.0.1:8787/api/chat/providers \
  -H 'content-type: application/json' \
  --data '{"name":"研究模型网关","api":"openai-completions","baseUrl":"https://model.example/v1","apiKey":"<仅本次服务进程使用>","models":["math-model-a","math-model-b"],"maxOutputTokens":2048}'
curl -sS -X POST http://127.0.0.1:8787/api/chat/sessions \
  -H 'content-type: application/json' --data '{"providerId":"<provider-id>","model":"math-model-a"}'
```

工作台 SQLite 有固定的记录数、单记录大小、审计事件数和数据库总大小上限；超过容量时请求返回有界错误，不自动删除旧的研究记录。文档导出限制为每份 8 MiB；工具输入/输出、文学 provider 响应及 Lean 进程输出各自执行独立上限。

聊天 SSE 使用与研究 SSE 相同的 `MATH_MACHINE_WEB_MAX_SSE` 并发上限。客户端断开连接后，服务端通过 `AbortSignal` 调用 Pi Agent 的 `abort()`，不会继续产生新的模型或工具调用。异常路径仍发送 `error` 事件并结束响应；客户端应将未收到 `done` 的回复显示为未完成或已停止。

示例：

```sh
curl -sS -X POST http://127.0.0.1:8787/api/chat/sessions \
  -H 'content-type: application/json' \
  --data '{"baseUrl":"https://model.example/v1","model":"math-model","apiKey":"<仅本次进程使用>","maxOutputTokens":2048}'
curl -N -sS -X POST http://127.0.0.1:8787/api/chat/sessions/<session-id>/messages \
  -H 'content-type: application/json' --data '{"text":"解释一个数学问题"}'
```

## 会话安全与生命周期

- `apiKey` 只保存在活动 Node 进程的短期会话/提供商内存中；不会写入 SQLite 工作台库、会话消息、研究文档、导出、SSE、错误消息或日志。重启后恢复会话必须在已保存的提供商配置中重新提交凭据。
- 工作台只保存用户可见的用户消息、最终助手文本、工具状态摘要和引用关联，不保存隐藏思维链或原始模型敏感配置。响应和错误统一经过 redactor。
- 会话有并发发送限制、空闲 TTL、消息大小上限和输出 Token 上限。创建新会话不会读取旧会话上下文；恢复操作只读取该会话自己的可见历史。
- 活跃会话凭据除按会话脱敏外，也通过当前进程内的动态凭据登记清理工具输出、错误、SSE、持久化数据和导出；流式文本清理会保留跨 delta 的凭据前缀/重叠片段，再增量发出安全内容。
- 每次 Agent 活动默认受 16 次模型请求、64 次工具调用、10 分钟活动时间与 96 KiB 上下文限制；上下文仅丢弃完整旧对话轮次，不能容纳当前问题时会明确失败。子任务另受批准计划的任务数、并发、轮次和时间预算限制。
- 研究计划创建后为 `draft`，页面列出子问题、依赖、成功标准、未知项和预算；仅用户批准操作可改为 `approved`。计划、文档和工具都按会话工作区校验归属，不能通过猜测资源 ID 跨会话访问。
- 输入 `/` 可查看 `/workspace`、`/help` 命令。项目目录根由服务管理员配置；文件写入默认关闭，聊天工具不执行项目代码。
- `baseUrl` 必须是 HTTP(S) 地址；非本机 HTTP 地址被拒绝，生产部署应使用 HTTPS。服务默认只监听回环地址；如需远程访问，应在前置代理中提供认证、TLS 和超时控制。
- 文献、Lean、委派和其他研究能力未配置时返回明确的不可用状态，不以 Mock 结果伪装成功。数学 worker 的计算结果也不自动等同于形式化证明。

旧 `/api/runs`、历史、控制、恢复、ResourceGrant、报告和审计接口保持原有结构化契约；聊天工作台不改变已有 run 数据卷或研究记录格式。

创建示例（问题结构与 `examples/new-harness/equation.json` 相同）：

```sh
curl -sS http://127.0.0.1:8787/healthz
curl -sS -X POST http://127.0.0.1:8787/api/runs \
  -H 'content-type: application/json' \
  --data '{"problem":{"original":"在实数域求 x²−1=0 的全部解。","variables":{"x":{"kind":"real"}},"quantifiers":[],"assumptions":[],"degeneracies":[],"ambiguities":[],"goal":{"kind":"all","statement":"求全部实根","obligations":[]},"operation":"equation","expression":{"kind":"operation","op":"add","args":[{"kind":"operation","op":"power","args":[{"kind":"symbol","name":"x"},{"kind":"integer","value":"2"}]},{"kind":"integer","value":"-1"}]}}}'
curl -sS http://127.0.0.1:8787/api/runs
curl -sS -X POST http://127.0.0.1:8787/api/runs/<run-id>/control \
  -H 'content-type: application/json' --data '{"action":"pause"}'
```

`runId` 只能使用 `run-` 开头的受限标识符；客户端不能传入任意目录。分页上限为 128，SSE 断线后应使用最后的 stateVersion/id 重新连接。终态控制返回冲突，不会重复派发模型或 worker。

## 能力边界

快照中的 `lifecycle` 是工程状态，`mathematicalOutcome` 是当前验证覆盖下的数学结果。`unresolved`、`partial`、剩余义务、`coverageTruncated`、未知费用和过期导出必须继续显示；Mock 只证明离线工作流和数学 worker 的工程接通，不代表真实模型质量。live Provider 只能在用户显式提交完整配置和凭据后启用。
