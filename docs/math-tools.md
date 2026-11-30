# 数学工具安装与边界

参考平台为 Linux、Node 24+、Python 3.11+。Python worker 独立运行，通过受限的结构化输入输出与 TypeScript 宿主交互。

```sh
python3 -m venv .math-venv
.math-venv/bin/python -m pip install --require-hashes -r workers/math/requirements.lock
npm ci
npm run build
node --input-type=module -e 'import {runMath} from "./dist/src/tools/worker.js"; console.log(JSON.stringify((await runMath({operation:"evaluate",expression:{kind:"rational",numerator:"1",denominator:"2"}})).result));'
node --test dist/tests/integration/worker.test.js dist/tests/integration/worker-limits.test.js dist/tests/integration/registry.test.js
```

其他安装位置可通过可信环境变量 `MATH_MACHINE_PYTHON` 指定 Python 可执行文件。它不应由模型或数学输入指定。`requirements.lock` 固定 SymPy 与 mpmath 的版本和发行文件摘要。

| 操作 | 支持范围 | 不代表什么 |
| --- | --- | --- |
| evaluate | 有界 JSON AST 的精确整数／有理数／复数常量 | 不支持任意代码或字符串求值 |
| solve | 有理系数一元多项式／有理式，显式实、复、整数或有理数域；最高 16 次，结果必须能编码为受支持的精确 AST | 无法编码的根返回能力错误，不猜测完整解集 |
| verify_solution | 对原式独立验根，包括未约分的分母 | 合法根不意味着全部根或唯一性 |
| identity | 有理代数恒等式，保留定义域排除条件 | 带分母时不自动覆盖未定义点 |
| finite_check | 显式常量列表或最多 1000 个整数；相等／不等／大小／素性及前提 | 有限样本不证明无限域命题 |

所有输入走白名单 AST 构造；没有 shell、eval、exec、import、属性访问、文件和网络工具。整数最多 1024 位，表达式深度 32、节点 1024、符号 8。文献和证明助理没有配置，调用会明确失败。SymPy 精确计算不是形式化证明内核。

默认墙钟 8 秒、CPU 6 秒、地址空间 512 MiB、文件 1 MiB、描述符 32、输入 256 KiB、输出 1 MiB、全局最多 2 个 worker。宿主强制输入输出、墙钟及进程组清理；Python 在加载数学库之前设置并复核 Linux rlimit。缺失强制限制时拒绝执行。可信宿主可传入更严格的 `limits`，不得把模型参数直接展开为这些选项。

固定程序加资源限制**不是敌意代码安全沙箱**，没有验证容器、网络命名空间或文件隔离，不因机器存在 Docker 而声称具备这些能力。开放任意代码需要单独经过验证的隔离后端。

实际参数、stdout／stderr、退出状态、种子、工具版本、限制和耗时写入内容寻址产物；错误不是成功证据。纯计算仅在问题、分支、假设、参数、版本、资源策略和种子匹配时复用，记录 cache-hit，不再次启动 worker。

## 持续研究的只读工具 `research_read`

schema 2 研究注册表另提供 Pi 原生 `research_read`，版本 1。它不调用数学 worker，不产生数学 Evidence，`verificationMethod=none`，没有网络或任意文件权限。schema 1 有界注册表仍只提供 `math_calculate`；对有界计划指定尚不支持的工具仍明确拒绝。

输入必须含当前 problemId、branchId，以及以下一种 query：`references`（带 kind／id／version／sha256／validityGeneration 的稳定引用），或者 `kind`、`limit` 与可选 `cursor`。分页绑定同一运行、过滤条件和提交水位；引用可以读取可核验的历史修订，但旧版本只作为历史，不提升为当前结论。禁止 path、SQL、任意 run、跨分支／不同假设以及私有会话查询。

| 角色 | 可读公开种类 |
| --- | --- |
| Planner（orchestrator） | problem、branch、task、plan、claim、review、attempt、evidence、route、epoch、note |
| Solver | problem、branch、task、plan、claim、review、evidence、route、note |
| Skeptic／Verifier | problem、branch、task、claim、review、evidence、note |

attempt 只返回执行类别、来源、状态和有限失败诊断，不返回模型消息或完整会话。其他记录也用逐字段白名单，不把任意新增私有字段自动公开。每条返回项包含 reference、current、unavailableReason；笔记递归核对其公开来源。摘要内容不代替原问题或必要证据，也不复活已撤回引理。

持续任务默认可用 `math_calculate` 和 `research_read`，显式 `permissions` 以各角色列表为准；Planner 不能提升下游节点权限。用户可显式关闭只读工具，模型不能借查询自行加权。分页、引用数量受 `context.readLimit`（默认 50）约束；每任务最多 `maxReadsPerTask=16` 次，累计返回字节不超过 `maxBytes=65536`，单次 `readTimeoutMs=5000`。过量或超时失败不返回部分记录；取消前不启动检索，结果返回前再核对控制信号与有效性世代。

每次获准检索先按 `toolExecutions=1` 和有限时间预留，再按实际耗时结算；失败消耗也保留。该额度是受治理工具活动，不是数学 worker 执行计数或新数学进展。已读取的当前 claim／evidence／note 会建立任务依赖，撤回来源可使相关任务失效。

```sh
node --test dist/tests/integration/research-read.test.js dist/tests/integration/research-notes.test.js dist/tests/integration/research-tools.test.js
```

公开入口接通状态见[持续研究](continuous-research.md)；注册表和权限测试不是长期在线研究验收。
