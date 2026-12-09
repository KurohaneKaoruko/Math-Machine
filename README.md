# Math Machine

Math Machine 是一个基于 Pi Agent 的数学求解与研究框架。它将问题规划、求解、质疑和验证组织成多角色协作流程，保留每一步的候选结论、计算证据和审查记录。

项目面向数学 Agent 应用开发和协作策略实验，使用 TypeScript 构建，通过独立的 Python / SymPy worker 执行数学计算。你可以使用浏览器研究工作台、命令行，或通过 JavaScript / TypeScript API 将它接入自己的应用。

## 主要功能

- **多角色协作**：Planner 制定计划，Solver 提出解答，Skeptic 寻找漏洞与反例，Verifier 审查结论和证据。审查反馈可以触发修正与重新规划。
- **精确数学计算**：支持一定范围内的一元多项式与有理式求解、原式验根、代数恒等式检查和有限集合检验。
- **可追溯的结果**：记录问题条件、分支、候选版本、工具调用与验证覆盖，便于检查结论的依据和仍未解决的部分。
- **可恢复的运行**：支持等待澄清、暂停、取消与中断恢复，并对并发、重试、时间和资源预算进行控制。
- **持续研究**：同一问题跨有限周期推进，保存公开记忆与失败经验；停滞换路，累计额度不足等待显式授权，只有原目标经独立核验才正常完成。
- **浏览器工作台**：自然语言对话、多服务商与逐项模型管理、历史与会话草稿、消息内工具记录，以及 Markdown／公式阅读；支持 Docker 持久化部署。
- **研究证据与文档**：审批后受限委派子任务，保留来源、冲突和版本化研究草稿；文献检索与 Lean 校验需显式配置，不伪造缺失能力的结果。
- **可比较的实验**：提供固定题集评估和同预算的单 Agent 对照，用于研究不同协作策略的表现。

## 快速开始

环境要求：Linux、Node.js 24+、Python 3.11+。

在项目根目录安装依赖并构建：

```sh
npm ci
python3 -m venv .math-venv
.math-venv/bin/python -m pip install --require-hashes -r workers/math/requirements.lock
npm run build
```

运行示例问题：在实数域求 `x² − 1 = 0` 的全部解。

```sh
node dist/src/cli/main.js solve \
  --problem-file examples/new-harness/equation.json \
  --config configs/harness.mock.json \
  --directory runs/new-harness/quick-solve \
  --json
```

这个示例使用 Mock 模型回复，无需 API Key；Agent 流程和本地 SymPy 计算仍会实际执行。若要接入在线模型，目前提供 OpenAI 接口集成，模型、凭据和预算的配置方式见 [API 与命令行文档](docs/api-cli.md#json-配置)。

运行记录保存在指定目录中，`report.md` 提供可读报告，`result.json` 提供结构化结果。也可以通过命令查看运行状态：

```sh
node dist/src/cli/main.js inspect runs/new-harness/quick-solve --json
```

每次新运行需要使用空目录，重复执行时请换一个目录名。如果数学环境安装在其他位置，可通过 `MATH_MACHINE_PYTHON` 指定 Python 可执行文件。

### 浏览器研究工作台

完成上述安装和构建后启动：

```sh
node dist/src/cli/main.js web
```

打开 `http://127.0.0.1:8787`，在独立设置中保存服务商连接并添加模型，再发送问题。没有配置模型也可以编写草稿；首页示例只填入输入框，不会自动发送。API Key 只保存在服务进程内存中，重启后需重填；对话、研究证据和文档可持久化。真实模型请求可能计费，打开页面或选择示例不会发起推理。

Docker 部署入口为 `docker compose up -d --build`，默认仅发布本机端口，使用持久化卷、非 root 用户和只读根文件系统。备份、配置、安全边界和回滚见 [Docker 部署](docs/docker.md)；对外访问前必须配置认证和 TLS。

工作台操作见 [数学研究工作台](docs/math-agent-workbench.md)，接口与配置见 [Web 控制台](docs/web-console.md)。

## 工作方式

结构化 CLI/API 以 JSON 描述数学问题，包括变量、定义域、假设和目标，[示例问题](examples/new-harness/equation.json) 展示了输入格式。浏览器工作台提供自然语言 Agent 对话，但不把任意自然语言回复自动转成已经验证的结构化数学结论。

一次求解围绕四个角色展开：

1. **Planner** 根据问题和已有证据制定任务计划，拆分依赖与求解路线。
2. **Solver** 执行计划，调用数学工具并提交候选解答。
3. **Skeptic** 检查候选中的遗漏条件、推导漏洞和可能的反例。
4. **Verifier** 审查验证义务与证据，支持对候选结论的独立核验。

各角色使用独立的 Pi Agent，由 Pi 管理模型交互和工具循环。TypeScript 宿主负责调度、权限、预算和持久化；数学计算交给受限的 Python worker。SQLite 保存运行状态，报告和 JSON 文件从持久化状态导出。

候选结论需要结合数学工具与验证规则检查，不能只凭多个角色意见一致就视为成立。未完成的验证、失败的路线和修正前的候选也会保留在运行记录中。

## 使用方式

### 命令行

仓库开发时使用 `node dist/src/cli/main.js <命令>`；安装打包产物后可使用 `math-machine <命令>`。

| 命令 | 用途 |
| --- | --- |
| `solve` | 针对给定数学目标运行求解流程 |
| `research` | 默认持续研究；`--execution bounded` 保留有限探索 |
| `resume` | 补充澄清信息，或恢复可继续的运行 |
| `inspect` | 查看运行状态、结论与记录 |
| `evaluate` | 运行题集评估，可加入单 Agent 对照 |
| `web` | 启动浏览器研究工作台与本机 HTTP API |

完整参数、配置和退出码见 [API 与命令行文档](docs/api-cli.md)。

### 持续离线示例

```sh
# 有真实计时上限的公共 API 示例：暂停、检查、显式恢复、取消
node examples/new-harness/continuous.mjs

# 可决定的目标通常很快经数学门禁完成；结果使用 schemaVersion: 2
node dist/src/cli/main.js research \
  --problem-file examples/new-harness/equation.json \
  --config configs/harness.continuous.mock.json --json

# 显式保留旧有界策略；结果使用 schemaVersion: 1
node dist/src/cli/main.js research \
  --problem-file examples/new-harness/equation.json \
  --config configs/harness.mock.json --execution bounded --json
```

长程 Mock 配置不设累计时长，但每个请求、角色和周期仍有上限；开放探索不会自动“成果足够即完成”，需要用户暂停／取消。原 `configs/harness.mock.json` 的显式 **120000ms 累计活动时间**原样保留。自动冷却不兑现 `handle.result`；暂停、外部输入／资源／能力等待及终态才返回。schema 2 的有界快照与 `readHistory` 分页取代无限数组，详情见[持续研究](docs/continuous-research.md)。这些离线示例不验证真实模型研究质量。

### JavaScript / TypeScript

公共 API 提供求解、研究、恢复、事件订阅和运行控制。下面使用与快速开始相同的离线示例：

```js
import { readFile } from "node:fs/promises";
import { solve, demoDriverFactory } from "math-machine";

const problem = JSON.parse(
  await readFile("examples/new-harness/equation.json", "utf8"),
);

const result = await solve({
  directory: "runs/new-harness/api-solve",
  problem,
  driverFactory: demoDriverFactory,
});

console.log(result.mathematicalOutcome);
```

需要监听过程事件或控制运行时，可以使用 `startSolve`、`startResearch` 和 `startResume` 返回的异步运行句柄，详见 [API 文档](docs/api-cli.md)。

## 当前范围

目前的数学工具主要面向有界的精确代数与有限检验。一般文字证明作为草稿和待验证结论记录；工作台可在显式配置的固定 Lean 项目中运行受限校验，未配置时明确显示不可用。SymPy 计算、数值样本、工具执行完成和公式排版都不等同于一般数学证明。

运行结束不一定表示问题已经解决。使用结果时，应同时查看 `mathematicalOutcome`、验证覆盖和适用条件。具体支持范围见 [数学工具](docs/math-tools.md) 与 [验证机制](docs/verification.md)。

## 开发

```sh
npm run build         # 构建项目
npm test              # 单元、Mock 与集成测试
npm run test:package  # 检查打包产物与外部调用
npm run test:browser:chat  # Chromium 离线工作台交互检查，需本机安装 Chromium
```

在线模型测试需要单独配置和显式启用，见 [评估与在线模型](docs/evaluation.md)。

## 文档

- [数学研究工作台](docs/math-agent-workbench.md) · [Web API 与配置](docs/web-console.md) · [Docker 部署](docs/docker.md)
- [研究计划与编排](docs/research-orchestration.md) · [文献检索](docs/literature-research.md) · [Lean 校验](docs/formal-math-verification.md) · [研究文档与导出](docs/research-artifacts.md)
- [API 与命令行](docs/api-cli.md)
- [数学工具](docs/math-tools.md) · [验证机制](docs/verification.md)
- [角色协作](docs/coordination.md) · [预算控制](docs/budgets.md)
- [存储与运行记录](docs/storage.md) · [暂停与恢复](docs/recovery.md)
- [评估与在线模型](docs/evaluation.md)
