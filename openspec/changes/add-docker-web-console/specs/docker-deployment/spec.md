# Spec Delta

## Purpose

为 Math Machine 提供可重复、可持久化且默认受限于本机访问的容器化运行方式，使用户无需手工拼装 Node、Python 和 SymPy 环境即可运行现有 CLI/API 与 Web 控制台。

## ADDED Requirements

### Requirement: 镜像包含完整且可复现的数学运行时

发布的 Docker 镜像 MUST 包含兼容的 Node 运行时、编译后的 Math Machine、锁定的 npm 依赖和按哈希安装的 Python/SymPy worker 依赖；构建失败不得产生可运行但缺少数学 worker 的镜像。

#### Scenario: 在干净 Docker 主机上构建镜像
- **WHEN** 用户执行项目提供的镜像构建命令
- **THEN** 构建使用锁文件安装依赖并成功生成可启动镜像，容器内的结构化示例求解能够实际调用数学 worker

### Requirement: 运行数据通过持久化目录保存

容器 MUST 将运行 SQLite、报告、结果、事件/历史导出和 worker 所需运行数据写入可挂载的数据目录；容器被替换或重启后，已有运行的 schema、runId 和审计结果 MUST 保持可读取。

#### Scenario: 容器重启后读取已有运行
- **WHEN** 用户停止并重新创建容器而保留数据卷，再请求运行列表或检查某个 runId
- **THEN** 服务返回原运行的生命周期、数学结果和提交版本，不创建同名新运行或清空历史

### Requirement: 默认部署限制网络暴露和模型来源

提供的 Compose 部署 MUST 默认仅把服务端口发布到宿主机回环地址，并使用 Mock Provider；启用 live Provider、非本机监听或额外端口 MUST 由用户显式修改配置，不能由镜像启动隐式开启。

#### Scenario: 使用默认 Compose 配置启动
- **WHEN** 用户未修改 Provider、监听地址和端口发布配置就启动服务
- **THEN** 浏览器可从宿主机本机访问健康检查和 Web UI，外部网络地址不可直接访问，且运行的 live 请求数为零

### Requirement: 容器以非特权方式运行并提供健康检查

容器 MUST 以非 root 用户启动应用，限制运行目录为配置的数据根；部署 MUST 提供不触发研究工作的健康检查端点，依赖服务仅在该端点成功时视为可用。

#### Scenario: 健康检查与目录边界
- **WHEN** 编排器调用健康检查并在容器内查看应用进程身份
- **THEN** 健康检查返回成功且只读取服务状态，应用进程不是 root，运行产物不会写到数据根之外

### Requirement: 容器启动和停止不改变既有运行语义

容器入口 MUST 使用现有 CLI/API 和恢复校验启动服务，优雅停止 MUST 停止新派发并保留可恢复状态；部署失败或回滚 MUST 保留数据卷中的已有运行。

#### Scenario: 服务在研究运行期间停止
- **WHEN** 用户停止容器并随后用兼容镜像重新挂载同一数据卷
- **THEN** 未完成运行仍可检查，并通过显式恢复继续；未知模型请求和累计消耗按原有恢复规则保留
