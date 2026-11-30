# 公共 API 与 CLI 契约

需要 Linux、Node 24+、独立的 Python 3.11+／锁定 SymPy 环境，详见 `math-tools.md`。ESM 包通过公共入口提供求解、研究、恢复与运行控制。

```js
import { startSolve, startResume, inspect, demoDriverFactory } from "math-machine";
const run = startSolve({ directory: "./new-run", problem, driverFactory: demoDriverFactory, seed: 1 });
const off = run.subscribe(event => console.log(event.sequence, event.type));
// run.pause() 可恢复；run.cancel() 为终态。snapshot() 是冻结的已提交副本。
const result = await run.result;
off();
console.log(result.lifecycle, result.mathematicalOutcome, inspect("./new-run").exportStatus);
if (result.lifecycle === "awaiting_input") {
  await startResume({ directory: "./new-run", answers: { domains: { x: { kind: "real" } } }, driverFactory: demoDriverFactory }).result;
}
```

`solve(options)`／`research(options)`／`resume(options)` 也可直接 await 快照；`startSolve`／`startResearch`／`startResume` 返回异步 handle。`research` 默认 continuous，显式 `execution: { mode: "bounded" }` 保留有界策略；solve／single baseline 固定有界，solve 拒绝 continuous。evaluate 总是生成同预算 bounded 配置，保存实际配置与 requested-config.json。

返回类型 `RunSnapshot` 是 `schemaVersion` 判别联合：1 为有界 `Snapshot`（含 attempts 等有限数组），2 为持续 `ResearchSnapshot`（含 epochNumber、usage、blockers、remainingObligations、validityPending 等有界摘要）。必须先判断版本再使用特有字段；schema 2 的完整历史通过 `readHistory(directory, { kind, cursor, limit })` 分页，limit 最高 128。游标固定提交水位，不能与不同筛选条件混用。

订阅只观察脱敏公共事件，不传私有 thinking：schema 2 提交事件及默认每 5 秒的 progress 心跳，心跳不新增持久事件或数学进展。监听器异常隔离，不能获得可写存储对象；`snapshot()` 返回冻结副本，启动前可以为 null。`inspectEvents(directory, {after, limit})` 读取 schema 2 有界持久事件页，schema 1 保留有限事件数组。`await requestControl(directory, action)` 用于跨进程控制；`await rebuildExports(directory)` 只重建视图；`await audit(directory, {exports:true})` 显式遍历完整历史、产物与导出，均不执行模型或 worker。

持续运行的 `result` 在 completed／cancelled／failed、paused 或 awaiting_input／awaiting_resource／awaiting_capability 时返回；`waiting_retry` 是自动冷却，保持 pending。进程退出后需显式 resume，不提供自动拉起服务。资源补充只能用 `resume({ directory, driverFactory, resourceGrant })` 或对应 CLI；新额度是保留消耗后的累计新上限，不能清零账本、改问题／来源／权限。schema 2 不接受 `answers.domains` 覆盖封存的语义选择；凭据修复与资源补充不改基础配置摘要。可直接执行 `node examples/new-harness/continuous.mjs`，它在真实短计时后暂停，随后恢复并取消。

`parseConfig` 校验版本化 JSON；`parseProblemInput` 校验显式域、量词、目标和 AST；`configuredOptions(config, directory, problem)` 接通共同用例层。真实模型用 `liveDriver` 或配置选择，必须显式 provider/model/apiKeyEnv，无离线回退。仅凭函数成功返回不说明数学成立，要检查 `mathematicalOutcome`、结论的 `validityStatus`、`coverage`、`verificationMethod`。

## 命令

安装包后将下列 `math-machine` 换成 `./node_modules/.bin/math-machine`；仓库开发时使用 `node dist/src/cli/main.js`。

```sh
math-machine solve --problem-file examples/new-harness/equation.json --config configs/harness.mock.json --json
math-machine research --problem-file examples/new-harness/equation.json --config configs/harness.mock.json --json
math-machine research --problem-file examples/new-harness/equation.json --config configs/harness.mock.json --execution bounded --json
math-machine research --problem-file examples/new-harness/exploration.json --config configs/harness.continuous.mock.json --directory <空目录> --events-file <运行目录外的新JSONL文件> --json
math-machine inspect <run-id或目录> --config configs/harness.mock.json --json
math-machine resume <run-id或目录> --answers <回答JSON文件> --json
math-machine inspect <目录> --control pause --json
math-machine inspect <目录> --rebuild-exports --json
math-machine inspect <目录> --history-kind task --limit 2 --json
math-machine inspect <目录> --history-kind task --limit 2 --cursor <上页nextCursor> --json
math-machine inspect <目录> --audit --json
math-machine resume <目录> --resource-grant <授权JSON文件> --json
```

solve／research 支持 `--directory <空目录>` 和 `--unattended`；省略目录则在 `runRoot` 创建 run-id 同名目录。配置相对路径按配置文件位置解释。resume 缺省使用封存配置；传 `--config` 必须与保存版本一致，不能借此扩额。只有 schema 2 接受显式、版本匹配的 `--resource-grant`，样例见[预算与授权](budgets.md)。终态拒绝 resume。inspect 默认只读；`--control`、`--rebuild-exports`、`--audit`、历史分页四种操作互斥。活动控制只排队，不启动第二个写者；inactive 控制在独占锁下提交。SIGINT 请求暂停，而不是宣称数学反证。

`--events-file` 只用于 solve／research／resume，使用运行目录外不存在的新文件，避免覆盖权威数据或旧事件。脱敏过程事件写入独立 JSONL；写入失败在 stderr 诊断，SQLite 仍是唯一真源，最终结果不因此丢失。`--json` 标准输出始终只有一个最终 JSON，不混入进度日志。

第五类命令为 `math-machine evaluate --suite core --config <json> [--directory <空目录>] [--compare-baseline] [--live] [--json]`，API 为 `evaluate(options)`。输出固定新题集、独立 oracle、显式分母和可选同预算单 Agent 对照，见 `evaluation.md`。live 必须额外显式选择且满足硬费用／时间预算。

退出码：0 数学完成或有界策略正常结束（**不代表命题被证明**，须看 mathematicalOutcome）；2 输入／配置错误；3 paused／awaiting_input／awaiting_capability；4 累计预算／期限／容量资源等待或旧有界预算结束；5 执行或持久化故障；130 显式取消。普通 inspect 成功始终为 0，不继承被检查运行的等待码。运行结果分别展示 lifecycle、mathematicalOutcome、suspensionReason、terminationReason；错误不回显凭据。

## JSON 配置

可执行短时离线配置是 `configs/harness.mock.json`，其中显式 120000ms 是累计活动时间，持续模式也不取消它。长程离线配置为 `configs/harness.continuous.mock.json`，不设累计限制但有有限周期额度。schema 为 `schemas/HarnessConfig.schema.json`，配置 `schemaVersion` 仍为 1（不同于运行结果版本），拒绝未知字段。配置文件使用 JSON，可设置总／分支累计预算（各指标均显式，null 表示无硬限）、roles/models/workers 并发、重试、绝对 deadline、activeTimeLimitMs、各角色工具允许列表，以及 `redactEnvNames`。有界默认只允许固定 `math_calculate`；持续模式增加受限只读 `research_read`，没有 shell／文献／形式化证明权限。

真实配置将 provider 改成 `{ "mode":"live", "provider":"openai", "model":"账户实际可用的模型ID", "apiKeyEnv":"OPENAI_API_KEY", "maxOutputTokens":2048, "timeoutMs":30000 }`。该模型 ID 不是可直接执行的默认值；部署者必须从锁定 SDK 和账户可用模型中选择。硬 USD 预算还需要完整、有效、由部署者确认的价格上界，见 `budgets.md`，不内置过期“最新报价”。

运行 `node scripts/check-package.mjs` 会在独立临时目录 npm pack／安装，并逐条执行公共导入及当前可用命令。该检查真实执行数学 worker，模型响应仍明确是 Mock；不会读取历史成绩。
