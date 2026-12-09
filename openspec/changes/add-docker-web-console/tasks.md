# Tasks

## 1. HTTP 服务与研究 API

- [x] 1.1 新增 `src/web` 服务配置、受限 runId/data-root 映射、请求体/连接限制、统一 JSON 错误和脱敏响应，并增加路由校验单元测试；通过 `npm run build` 与对应 `node --test` 测试验证非法路径、超大输入和未知字段不会创建运行。
- [x] 1.2 实现健康检查、静态资源入口、`POST /api/runs`、运行列表/详情、报告、历史和审计端点，全部委托现有公共 API；增加 Mock continuous 创建与 schema 1/2 读取测试，验证请求不会触发隐式恢复或 live 请求。
- [x] 1.3 实现暂停、取消、显式恢复、ResourceGrant 提交和 SSE 事件端点，支持 stateVersion/游标补发并只发送已提交脱敏事件；增加控制竞争、错误授权、断线重连和终态控制测试，验证独占锁与累计消耗语义保持不变。
- [x] 1.4 增加 `math-machine web` 启动入口、环境变量/默认配置说明和 HTTP API 文档；使用文档中的本地 Mock 命令启动服务并成功执行 `/healthz`、创建运行、检查和暂停流程。

## 2. 浏览器控制台

- [x] 2.1 添加无额外前端构建依赖的 HTML/CSS/JavaScript 资源，提供结构化 problem JSON、配置/预算编辑和创建研究表单；增加静态资源契约测试，验证页面不宣称自然语言通用解题且可从干净构建产物加载。
- [x] 2.2 实现运行列表、快照卡片、SSE 实时进度、剩余义务、路线/历史分页、报告和审计展示；增加浏览器无头或 HTTP 驱动的页面流程测试，验证 unresolved/partial、Mock 来源、导出新鲜度和截断状态被明确呈现。
- [x] 2.3 添加暂停、取消、恢复、ResourceGrant 和服务重启后继续观察的交互；增加服务重启/重连集成测试，验证等待中的运行不会自动恢复，显式操作沿用原 runId 且不会重复派发工作，并补充 `docs/web-console.md`。

## 3. Docker 单机部署

- [x] 3.1 编写多阶段或等效的 `Dockerfile`，使用 Node 24 与 Python 3.11 兼容运行时，按 npm/pip 锁文件安装依赖、编译项目并保留 Web、schemas、worker 和文档资源；用干净环境执行 `docker build` 和容器内结构化示例求解，验证 SymPy worker 实际可用。
- [x] 3.2 编写 `docker-compose.yml`、容器入口和健康检查，配置 `/data` 持久化卷、回环地址端口发布、Mock 默认 Provider、非 root 用户和优雅停止；增加 Compose 配置检查与 `/healthz` 测试，验证默认配置不产生 live 请求且进程不以 root 运行。
- [x] 3.3 增加容器重启、同一数据卷重新挂载、运行列表发现和显式恢复的集成测试；验证 SQLite/报告/历史/审计保留、schema 不被隐式迁移，失败构建或回滚不会删除已有数据。
- [x] 3.4 编写 `docs/docker.md`，说明构建、启动、端口、数据备份、配置挂载、live Provider 的显式启用、反向代理认证/TLS 和回滚；在文档示例中执行 `docker compose config` 与健康检查命令。

## 4. 兼容性与交付验收

- [x] 4.1 更新 `package.json`、构建/打包脚本和包验收，使 Web 资源、启动入口和部署所需文件按预期进入发布产物，同时保持现有 CLI/API 导出不变；通过 `npm run build`、`npm test` 和 `npm run test:package` 验证。
- [x] 4.2 执行完整 Web API、UI、Docker、持久化恢复和安全边界验收，并检查既有 schema 1 有界运行、schema 2 持续研究、CLI 控制、Mock/live 零请求声明及敏感信息扫描；记录可复现实验命令和未执行的真实模型限制，作为交付报告。
