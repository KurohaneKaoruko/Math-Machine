# Docker 单机部署

镜像包含 Node 24、编译后的 Math Machine、Web 静态资源和 Python 3.11/SymPy worker。构建阶段使用 `npm ci` 和 `pip install --require-hashes`；任一步失败都不会产出可用镜像。

## 构建与启动

```sh
docker build -t math-machine:0.1.0 .
docker compose config
docker compose up -d --build
curl -fsS http://127.0.0.1:8787/healthz
```

Compose 默认只将容器端口发布到宿主机 `127.0.0.1`，使用 named volume `math-machine-data:/data`，并以非 root 的 UID 1000 运行。容器内服务监听 `0.0.0.0:8787` 只用于容器网络；外部可见边界由 Compose 的回环端口发布控制。默认 Web 创建请求使用 Mock Provider，不发送 live 请求。

运行数据、SQLite WAL、报告、历史/事件导出和 worker 运行所需文件都在 `/data`。`read_only` 根文件系统只额外提供 `/tmp` 临时空间；不要把 Docker socket 或宿主机网络交给容器。

聊天工作目录通过 `/workspace` 映射到宿主机目录，默认是 Compose 项目目录。可在 `.env` 中设置 `MATH_MACHINE_WORKSPACE_PATH=/path/to/project` 后重建服务。每个对话可选 `/workspace` 下的目录；默认只读，只有明确打开“允许修改文件”后 Agent 才能创建或更新普通文本文件。应用拒绝目录穿越、符号链接和凭据文件名；代码验证只做 JavaScript/Python 语法解析，论文 Markdown/TeX 做结构检查，不执行项目代码或编译论文。挂载权限仍受宿主机用户和文件系统权限控制。

## 数据备份与回滚

停止写入后备份 named volume：

```sh
docker compose stop
docker run --rm -v math-machine-data:/data -v "$PWD/backups:/backup" alpine \
  tar czf /backup/math-machine-data-$(date +%Y%m%d%H%M%S).tgz -C /data .
```

恢复或回滚时保留 volume，只替换镜像/容器：

```sh
docker compose down
docker compose up -d --no-build
curl -fsS http://127.0.0.1:8787/healthz
```

服务重启后只发现磁盘上的运行，不自动 resume。通过 Web 的显式 `/resume` 或 `/resource-grant`、或原 CLI 恢复同一 `runId`；不会隐式迁移 schema、清空 SQLite 或删除报告/历史/审计。

## 配置与 live Provider

Web 请求中的 `config` 仍由现有 `parseConfig` 校验，但服务强制把运行目录映射到 `/data/{runId}`，客户端不能传任意路径。配置挂载应使用只读文件或显式复制到受控位置，不要把密钥写入镜像、Git 或导出的报告。

live Provider 不会由镜像或 Compose 默认开启。只有用户显式提交 live provider/model/apiKeyEnv、在容器环境中提供对应凭据，并设置有限费用/时间预算后才会发生请求。需要启用时使用外部 secret 管理或显式环境变量，不把 secret 纳入 `docker-compose.yml`：

```sh
OPENAI_API_KEY=... docker compose up -d
```

这只提供凭据；仍须通过 Web 配置显式选择 live，不能把缺少凭据的 live 配置降级为 Mock。

数学聊天模型凭据由聊天设置通过 HTTPS 配置，并只保留在当前 Node 进程的短期会话内存中；它不会写入容器环境、Compose 文件或 `/data`。工作区计划必须由用户在页面编辑并批准，容器重启不会自动续跑子 Agent。文献 provider 和 Lean 项目默认未配置，因此对应工具明确返回不可用，不合成来源或证明结果。部署不自动发起模型、文献或付费请求。

## 反向代理、认证与 TLS

默认部署只适合本机。若必须由其他机器访问，前面应放置反向代理，提供认证、TLS、请求体/SSE 超时限制和审计；不要直接把 Compose 端口改成公网发布，也不要把服务当作多租户账户系统。代理须转发 `Last-Event-ID`，并保持 `/api/runs/{id}/events` 的长连接。

健康检查只访问 `/healthz`，不会触发研究、模型或 worker。失败构建、升级回滚或进程停止均不应删除 named volume；保留原 volume 即可用兼容镜像和显式恢复流程继续检查。
