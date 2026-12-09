# Proposal

## Why

Math Machine 目前需要用户自行准备 Node、Python/SymPy 环境并通过 CLI 或公共 API 操作，首次部署和持续观察研究运行的门槛较高。现在增加可复现的 Docker 单机部署与本地 Web 控制台，让用户能够在不改变现有持久化、预算和数学验证边界的前提下创建、观察、控制和审计研究。

## What Changes

- 增加包含 Node 运行时、编译产物和锁定 Python/SymPy worker 依赖的 Docker 镜像及 Compose 示例。
- 增加 Web 服务入口，提供结构化问题和配置的校验、创建 `research` 运行、运行列表、快照、历史、审计、报告和控制操作。
- 增加浏览器控制台：填写受支持的结构化数学 JSON，启动研究，查看事件/进度，暂停、取消、恢复及提交资源授权。
- 通过持久化卷保留 SQLite、导出物和数学 worker 运行所需数据；容器重启后可检查并恢复已有运行。
- 默认仅监听本机，关闭真实模型请求；不把 Web 控制台扩展为通用自然语言解题器或多租户服务。
- 为 HTTP API、SSE 事件流、Docker 启动、浏览器流程和重启恢复增加离线测试与使用文档。

## Capabilities

### New Capabilities

- `docker-deployment`: 提供可复现、带持久化数据目录和明确安全边界的 Docker/Compose 单机部署。
- `web-console`: 提供结构化数学研究的浏览器控制台与等价 HTTP API，包括启动、观察、控制、恢复和审计。

### Modified Capabilities

- 无。现有 CLI、公共 API、schema 1 有界运行和 schema 2 持续研究的既有契约保持不变。

## Impact

- 影响 `src/cli`、`src/api`、运行控制和研究检查接口，新增 HTTP 服务及静态前端资源。
- 新增 Dockerfile、Compose 配置、容器入口、健康检查和部署文档；npm 包保持当前 CLI/API 兼容，是否包含 Web 资源需通过发布打包测试确认。
- 运行目录成为 Web 服务的持久化数据根；服务必须复用现有独占写锁、SQLite 权威状态、脱敏事件、预算授权和恢复校验，不直接修改数据库。
- 默认部署使用 Mock Provider，不发起付费模型请求；真实 Provider 只能由用户提供并挂载兼容配置及凭据后显式启用。
