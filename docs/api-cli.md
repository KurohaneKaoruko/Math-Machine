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

`solve(options)`／`research(options)`／`resume(options)` 也可直接 await 快照；`startSolve`／`startResearch`／`startResume` 返回异步 handle。订阅只观察已提交、脱敏的后续事件，不传私有 thinking；`inspectEvents(directory)` 读取持久事件。监听器不能获得可写存储对象。`requestControl(directory, action)` 用于跨进程控制；`rebuildExports(directory)` 只重建视图，不运行模型或工具。

`parseConfig` 校验版本化 JSON；`parseProblemInput` 校验显式域、量词、目标和 AST；`configuredOptions(config, directory, problem)` 接通共同用例层。真实模型用 `liveDriver` 或配置选择，必须显式 provider/model/apiKeyEnv，无离线回退。仅凭函数成功返回不说明数学成立，要检查 `mathematicalOutcome`、结论的 `validityStatus`、`coverage`、`verificationMethod`。

## 命令

安装包后将下列 `math-machine` 换成 `./node_modules/.bin/math-machine`；仓库开发时使用 `node dist/src/cli/main.js`。

```sh
math-machine solve --problem-file examples/new-harness/equation.json --config configs/harness.mock.json --json
math-machine research --problem-file examples/new-harness/equation.json --config configs/harness.mock.json --json
math-machine inspect <run-id或目录> --config configs/harness.mock.json --json
math-machine resume <run-id或目录> --answers <回答JSON文件> --json
math-machine inspect <目录> --control pause --json
math-machine inspect <目录> --rebuild-exports --json
```

solve／research 支持 `--directory <空目录>` 和 `--unattended`；省略目录则在 `runRoot` 创建 run-id 同名目录。配置相对路径按配置文件位置解释。resume 不接受新预算，缺省使用运行中已保存配置；传 `--config` 必须与保存版本一致。终态拒绝 resume。inspect 默认严格只读；`--control` 和 `--rebuild-exports` 是互斥的显式写操作。SIGINT 请求暂停，而不是宣称数学反证。

第五类命令为 `math-machine evaluate --suite core --config <json> [--directory <空目录>] [--compare-baseline] [--live] [--json]`，API 为 `evaluate(options)`。输出固定新题集、独立 oracle、显式分母和可选同预算单 Agent 对照，见 `evaluation.md`。live 必须额外显式选择且满足硬费用／时间预算。

退出码：0 工程操作成功（**不代表命题被证明**）；2 输入／配置错误；3 等待澄清或暂停；4 预算／时间终止；5 执行故障；130 显式取消。`--json` 输出单个机器对象，包含 lifecycle、mathematicalOutcome、terminationReason；错误不回显凭据。

## JSON 配置

可执行离线示例是 `configs/harness.mock.json`，schema 为 `schemas/HarnessConfig.schema.json`，`schemaVersion` 必须是 1，拒绝未知字段。配置文件使用 JSON，可设置总／分支预算（各指标均显式，null 表示无硬限）、roles/models/workers 并发、重试、绝对 deadline、activeTimeLimitMs、各角色工具允许列表，以及 `redactEnvNames`。默认只允许固定 `math_calculate`，没有 shell／文献／形式化证明权限。

真实配置将 provider 改成 `{ "mode":"live", "provider":"openai", "model":"账户实际可用的模型ID", "apiKeyEnv":"OPENAI_API_KEY", "maxOutputTokens":2048, "timeoutMs":30000 }`。该模型 ID 不是可直接执行的默认值；部署者必须从锁定 SDK 和账户可用模型中选择。硬 USD 预算还需要完整、有效、由部署者确认的价格上界，见 `budgets.md`，不内置过期“最新报价”。

运行 `node scripts/check-package.mjs` 会在独立临时目录 npm pack／安装，并逐条执行公共导入及当前可用命令。该检查真实执行数学 worker，模型响应仍明确是 Mock；不会读取历史成绩。
