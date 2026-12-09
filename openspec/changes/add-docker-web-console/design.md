# Design

## Context

项目当前提供 TypeScript ESM 公共 API、CLI、schema 1 有界运行和 schema 2 持续研究。`startResearch`/`startResume` 返回异步句柄，`inspect`、`readHistory`、`requestControl` 和 `audit` 已经是持久化状态的公共读取/控制边界；SQLite、导出文件、独占写锁和 Python worker 分别承担权威状态、报告、并发安全和数学计算。当前没有 HTTP 服务器、静态前端或容器运行时配置。

## Goals / Non-Goals

**Goals:**

- 让一个单容器实例在持久化数据目录上安全提供 Web UI、JSON API 和 SSE 观察能力。
- 复用现有 API 和恢复流程，使浏览器控制与 CLI/API 具有相同的 schema、预算、锁和审计语义。
- 让干净环境通过锁定依赖构建并实际执行 SymPy worker，默认不产生 live Provider 请求。
- 使容器重启、断线重连和部署回滚不丢失运行记录，并在 UI 中清楚区分工程状态与数学结论。

**Non-Goals:**

- 不实现自然语言题目解析、账号系统、团队/多租户隔离、远程分布式 worker 或新证明后端。
- 不把 Web 请求转换为绕过授权的自动续跑、自动扩额、Provider 切换或数据库直写。
- 不改变已有 CLI/API 的参数、schema 1/2 兼容边界、数学工具限制或真实模型授权要求。

## Decisions

### 1. 使用 Node 内置 HTTP 服务，不引入 Web 框架

新增 `src/web` 适配层，以 Node `http` 提供静态资源、JSON 路由和 SSE。这样可以避免新增运行时依赖、保持 npm 锁文件稳定，并让 Docker 镜像只需当前 Node 运行时。Express/Fastify 等框架会简化路由，但会扩大依赖、打包和安全审计范围；本项目端点数量有限，使用显式路由和统一响应函数更容易限制路径、请求体和错误回显。

### 2. Web 层只调用公共运行边界

HTTP handler 负责输入解析、路径映射、响应格式和连接生命周期；创建、检查、历史、控制、恢复和审计分别委托 `src/api` 已有入口。运行目录由服务配置的 data root 加上受限 runId 计算，禁止客户端传入任意路径。活动进程保留 `RunHandle` 以转发已提交事件；重启后只从磁盘发现并展示运行，恢复仍需调用现有 `startResume` 并通过完整校验。

### 3. API 采用固定版本路径和明确资源操作

提供 `/healthz`、`/api/runs`、`/api/runs/{id}`、`/api/runs/{id}/events`、`/api/runs/{id}/history`、`/api/runs/{id}/report`、`/api/runs/{id}/audit` 及控制/恢复动作端点。成功响应使用结构化 JSON；输入错误、未知 runId、终态控制、锁冲突和资源授权冲突分别映射到可识别的 4xx/409。SSE 只传递脱敏提交事件和有界快照更新，使用版本/游标补发，连接保活不触发研究工作。

### 4. 前端使用无构建依赖的静态资源

控制台采用随服务发布的 HTML、CSS 和原生 JavaScript。问题编辑器使用结构化 JSON 示例/校验，配置界面展示 Mock、预算和执行模式；详情页以卡片和表格呈现快照、剩余义务、历史、报告、审计、事件和控制按钮。选择原生前端而非引入 SPA 构建链，是为了让 `npm run build`、包验收和 Docker 构建保持可重复；未来可在不改变 API 契约的情况下替换 UI。

### 5. Docker 镜像与 Compose 采用最小单机边界

镜像基于支持 Node 24 和 Python 3.11 的 Debian slim 运行时，构建阶段执行 `npm ci`、TypeScript build 和 `pip install --require-hashes`；运行阶段只保留 dist、Web 资源、worker、schemas/configs/docs 和必要依赖。应用以非 root 用户运行，`/data` 为唯一可写数据根。Compose 将宿主机回环地址映射到容器端口，挂载 named volume 到 `/data`，默认使用 Mock 配置并提供 `healthcheck`。不用 host network 或 Docker socket；实时 Provider 凭据只通过用户显式环境变量/配置提供，不写入镜像或数据卷导出。

### 6. 默认关闭 live 请求并显式处理配置

Web 创建请求没有配置时使用可验证的 Mock continuous 默认；若用户提交 live 配置，沿用 `parseConfig`、现有 Provider 身份/价格/预算检查和环境变量读取，缺少凭据或硬费用上限时在首个请求前返回等待/配置错误。服务不把 live 配置自动降级为 Mock，也不在健康检查、列表、SSE 或审计时触发模型/数学 worker。

## Risks / Trade-offs

- [单进程内存中的活动句柄在崩溃时消失] → SQLite 仍是权威状态；重启后只展示持久化运行，显式恢复重新建立句柄并由现有恢复流程处理未知执行。
- [单机 Web 服务默认没有用户账户系统] → Compose 只发布到宿主机回环地址，文档明确禁止直接公网暴露；非本机部署需在外部反向代理增加认证和 TLS。
- [SSE 长连接和大历史可能消耗资源] → 限制连接数、请求体、分页大小和事件快照大小，使用游标补发与心跳，不在内存保存完整历史。
- [Docker 构建依赖 Python 包下载和平台资源] → 使用锁定哈希、Linux 运行约束和构建期验收；构建失败即不生成可发布镜像。
- [现有运行目录可能包含不同 schema 或损坏数据] → 列表/详情调用现有格式识别和审计，返回明确错误；不隐式迁移、不修复或删除用户数据。

## Migration Plan

1. 先在代码库中加入 HTTP/API、静态资源和 Docker 文件，运行既有全量回归与新增 Web/容器测试。
2. 首次部署执行 `docker compose build` 与 `docker compose up -d`，确认 `/healthz` 后通过浏览器创建 Mock 研究；把持久化卷备份纳入用户运维流程。
3. 现有本地运行可将其父目录只读/读写挂载到数据根下，再由列表接口发现；服务不改写 schema，原 CLI 仍可直接读取。
4. 回滚时停止并删除容器或切回旧镜像，保留 named volume；使用原 CLI/API 访问同一运行目录。若新增 API 版本不兼容，只停止 Web 层，不删除或迁移 SQLite。
