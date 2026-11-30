# 查看一次完整求解

```sh
npm run build
node scripts/demo.mjs
```

演示求解实数域中的 `x² − 1 = 0`，在 `artifacts/new-harness-demos/solve-<时间戳>/` 新建运行。Planner、Solver、Skeptic、Verifier 使用独立的 Pi Agent；模型回复由 `fauxProvider` 脚本提供，数学计算由本地 SymPy worker 执行，验证规则独立检查原式、定义域与完整根集。

查看目录中的 `result.json`、`report.md`、`events.jsonl`、`checkpoint.json`、`manifest.json`、`run.sqlite` 和 `objects/`。`roleSessions` 显示不同角色及 Pi 实例 ID；claims 的 `evidenceIds` 关联真实 Evidence，后者关联数学执行 attempt 和 manifest 内容摘要。报告中工程完成、数学建立、精确检查与非形式化边界分别展示。

这是一个离线示例，用于查看协作过程和结果格式，不用于衡量在线模型的数学能力。任务规划与修正见 [角色协作](coordination.md)，支持的问题范围见 [求解与研究](workflows.md)，运行控制见 [暂停与恢复](recovery.md)。

```sh
node --test dist/tests/integration/solve.test.js dist/tests/integration/solve-failures.test.js dist/tests/integration/gate.test.js
```

故障测试覆盖伪造证据、数学工具失败、非法输出以及只发生 `agent_end` 但没有领域提交的情况：均保留部分产物，不把工程失败当数学反证。

## 查看持续研究的有界视图与完整历史

schema 2 不再把整个研究塞进单个 JSON。`result.json`／`checkpoint.json`／`report.md` 是同一提交的有界视图；完整修订和事件沿 manifest 的链式分片读取。`counts.records` 不等于修订数，快照中未展示的历史并未丢失。见[存储契约](storage.md)。普通检查不执行模型或 worker；旧导出明确标为落后，不能当成当前接受集合。

以下是**仓库内工程示例**：直接使用离线测试 fixture 新建临时目录以检查格式，不是已接线的公共启动 API，也没有数学完成或在线调用。构建后可直接运行；输出含实际目录，可继续用 `node scripts/audit-run.mjs <输出中的目录>` 审计。

```sh
node --input-type=module <<'JS'
import { researchEngineFixture } from './dist/tests/fixtures/research-engine.js';
import { exportResearch } from './dist/src/research/exports.js';
import { inspectResearch, readResearchHistory, auditResearch } from './dist/src/research/inspection.js';
const { store } = researchEngineFixture();
try {
  await exportResearch(store);
  const snapshot = inspectResearch(store.directory);
  const page = readResearchHistory(store.directory, { limit: 2 });
  const next = page.nextCursor ? readResearchHistory(store.directory, { limit: 2, cursor: page.nextCursor }) : null;
  const audit = await auditResearch(store.directory, { exports: true });
  console.log(JSON.stringify({ directory: store.directory, snapshot, page, next, audit }));
} finally { store.close(); }
JS
```

分页游标绑定原查询和提交水位；复用游标不会混入后续提交。需要新历史时开始新的查询。活动状态读取与强制完整审计的成本不同；本例未运行研究任务，不能据此声称模型已经解题。
