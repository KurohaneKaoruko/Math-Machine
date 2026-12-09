# Spec Delta

## Purpose

为结构化数学研究提供一个本地浏览器控制台和等价的 HTTP 接口，让用户能够及时观察持续运行、执行明确的生命周期控制并查看可审计结果，同时保留现有 CLI、公共 API、预算授权和数学验证边界。

## ADDED Requirements

### Requirement: Web 服务提供受支持的结构化研究入口

服务 MUST 提供健康检查、静态 Web UI 和版本化 JSON API；创建运行的请求 MUST 使用当前支持的结构化问题与配置校验，默认创建 `research` continuous 运行，不得把自然语言文本当作通用数学输入。

#### Scenario: 创建一个 Mock 持续研究
- **WHEN** 客户端向 `POST /api/runs` 提交合法的结构化 problem 和未指定 Provider 的配置
- **THEN** 服务返回新的 runId、目录标识和初始快照，异步开始一次 schema 2 continuous 研究且不发送 live Provider 请求

#### Scenario: 拒绝不受支持的创建输入
- **WHEN** 客户端提交非法 JSON、缺少必要 goal/变量结构、未知配置字段或越界预算
- **THEN** 服务返回明确的 4xx 错误，不创建 SQLite 运行，不调用模型或数学 worker

### Requirement: 控制台展示有界且真实的运行进度

客户端 MUST 能读取运行列表、单次快照、分页历史、当前报告和审计结果；快照 MUST 展示生命周期、schema、周期/路线、累计消耗、剩余义务、阻塞原因和数学结果，并明确截断、Mock 来源及导出新鲜度。

#### Scenario: 观察尚未完成的持续研究
- **WHEN** 用户打开运行详情或订阅 `GET /api/runs/{runId}/events`
- **THEN** 页面可看到已提交的进度事件和最新快照，运行中的心跳、耗时或尝试次数不被显示为证明完成百分比

#### Scenario: 读取大型运行历史
- **WHEN** 客户端使用 `GET /api/runs/{runId}/history` 携带 kind、limit 和游标参数
- **THEN** 服务返回不超过上限的一页、稳定的 nextCursor 和对应 stateVersion，不把完整历史一次性装入页面或快照

### Requirement: 控制操作必须复用持久化生命周期语义

API MUST 支持暂停、取消、显式恢复和提交已校验的 ResourceGrant；控制请求 MUST 复用现有独占写锁、累计授权、未知消耗和恢复完整性校验，不得直接改写 SQLite 或隐式扩额。

#### Scenario: 从浏览器暂停并恢复运行
- **WHEN** 用户点击暂停，随后提交同一 runId 和 expectedVersion 正确的资源授权并点击恢复
- **THEN** 运行先持久化为 paused，再以原 runId 和累计消耗恢复；错误版本的授权被拒绝且 stateVersion 不变

#### Scenario: 取消运行后再次控制
- **WHEN** 用户取消运行后再次请求暂停、恢复或提交授权
- **THEN** 服务将其作为终态处理并不派发新模型/worker 工作，原结果和未知费用记录保持不变

### Requirement: 事件流和服务重启可安全续接

事件流 MUST 只发送已提交、脱敏的运行事件并支持断线重连或从 stateVersion/游标继续；服务进程重启后 MUST 从持久化运行目录重新发现运行，检查不自动恢复，用户显式恢复才重新派发工作。

#### Scenario: SSE 客户端断线后重连
- **WHEN** 客户端带上最后收到的提交版本重新连接事件端点
- **THEN** 服务先补发该版本之后的已提交事件，再发送后续事件；重复连接不会创建第二个写者或重复模型请求

#### Scenario: 服务重启后恢复等待中的运行
- **WHEN** 服务重启并发现一个 paused、awaiting_resource 或 waiting_retry 的运行
- **THEN** 运行列表和详情可用，页面显示等待原因；只有用户明确点击恢复或提交授权后才继续执行

### Requirement: 默认访问边界和错误响应保护敏感信息

服务 MUST 默认绑定部署配置指定的本地边界，限制请求体、路径、历史页和并发连接；错误、事件、报告和浏览器响应 MUST 脱敏，不回显 API key、环境变量值、任意文件内容或内部堆栈。

#### Scenario: 请求越过路径或大小限制
- **WHEN** 客户端请求不存在的运行路径、符号链接目录、过大的 JSON 或超过分页上限
- **THEN** 服务返回 4xx 并不读取或创建越界文件，不影响已有运行状态

### Requirement: 控制台明确展示能力与验证边界

Web UI MUST 使用结构化字段或 JSON 编辑器而非宣称自然语言通用解题；结果页 MUST 区分数学结果、验证缺口、Mock/真实来源、未知费用和导出状态，不因角色共识、运行时长或有限实验自动显示为证明完成。

#### Scenario: 研究只得到部分候选结论
- **WHEN** 运行结束或暂停但原目标仍有未覆盖义务
- **THEN** 页面显示 unresolved/partial、剩余义务和可审计来源，并提供报告、历史和恢复入口而不是成功徽章
