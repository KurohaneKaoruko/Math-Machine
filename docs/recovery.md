# 暂停、取消与恢复

运行状态、数学结果和验证覆盖互不替代。`paused` 可以恢复；`cancelled` 和 `completed` 是终态，不能通过 resume 追加探索，必须新建运行。schema 1 的 bounded 路径可能在预算耗尽后工程 `completed`、数学 `unresolved`；schema 2 持续研究则进入 `awaiting_resource`，不冒充完成。普通 inspect 不调度任何工作。

## 可执行中断恢复样例

```sh
npm run build
node scripts/demo-recovery.mjs
```

样例使用真实 Pi Agent、明确标记的脚本化角色和实际 SymPy worker。子进程在工具结果已提交但 Solver 尚未提交候选时遭到真实 SIGKILL，父进程显式 resume；输出真实目录及 `recovery-comparison.json`。断言恢复前后的求解 worker 执行数不变、原产物摘要仍在、候选只有一份；后续审查与验证有各自的新消耗。这不是收费模型测试。测试故障点只有同时设置 `NODE_ENV=test` 与 `MATH_MACHINE_TEST_FAULT` 才启用，生产勿设置。

## 控制与恢复规则

- API 的 `RunControl.request("pause"|"cancel")` 向 run→branch→task→attempt 传播 abort；CLI 的 SIGINT 请求可恢复暂停，显式取消产生终态。
- 外部控制使用 `math-machine inspect <运行目录> --control pause|cancel --json`。活动写者接收有界信号并持久化；无活动写者时控制者先拿同一独占锁。不会启动模型或隐式恢复。
- `resume` 必须显式调用；schema 1 等待澄清时给出结构化 `answers.domains`，不能覆盖已经明确的域，回答创建不可变解释版本。schema 2 的语义选择必须在创建时以结构化输入／interpretations 提供，不接受恢复时改写封存的原问题；凭据修复和资源补充另有明确入口。
- 先取得独占写锁，在只读连接完整审计，再打开写连接复查，最后分批对账和调度。核对 SQLite／提交链、schema、身份、工具版本、不可变配置、授权链、周期／任务游标、笔记来源当前性与产物。版本不兼容需显式迁移或新运行；摘要损坏／缺失文件需恢复原文件，不能绕过验证。
- 只回收已经确认退出的本机进程锁；跨主机或身份不明的锁要求人工检查。不要删除仍活动的 `writer.lock`。
- 当前有效的已完成任务直接复用；纯数学操作按不可变输入、问题／分支、工具版本、资源权限和 seed 命中已持久结果，不重复启动 worker。旧证据不能复活。
- 未知模型请求保留原 attempt 和预留，重试建立新身份；不承诺远程网络恰好一次。未知 `replay=never` 副作用拒绝自动恢复，必须人工对账，不能把“未收到结果”当“没有执行”。
- 不恢复中断网络流或私有 thinking。每个重排任务创建新 Pi Agent，以原问题、公开任务与当前证据重新 prompt，不在 assistant 尾部误用 continue。
- 恢复不重置预算；active time 暂停不累计，绝对 deadline 仍可过期。中断时尚未完成的时间段保守累计至恢复检查，不声称知道崩溃的精确时刻。
- SQLite 是真源；导出中断可单独重建 result／report／manifest 等视图，不能将过期报告当作当前结论。重建不执行模型和数学工具。

集成测试 `recovery`、`crash-matrix`、`control-channel`、`worker-limits` 分别验证幂等、六类真实崩溃边界、双进程控制和实际子进程清理；它们不能证明真实服务商已响应 abort 或不再计费。

## schema 2 持续研究的恢复边界

公共研究已切换持续默认值，见 [continuous-research.md](continuous-research.md)。以下内部边界测试和外部 research-api／research-cli／research-resume 验收分别记录，不将内部接口测试冒充公共 CLI 证据。

| 状态／诊断 | 当前行为与明确解除方式 |
| --- | --- |
| `waiting_retry/provider_cooldown` | 进程存活时自动等待，不兑现研究结果。保留连续故障次数、有限批次计数、`nextWakeAt` 和合法 Retry-After 的最早时间；不占角色、模型或 worker 令牌。退出后显式恢复仍先等原时间，不能靠重启紧密探测。 |
| `awaiting_input/provider_authentication`／权限／配置 | 不自动收费重试。修复同一 Provider／model 的凭据或配置后显式恢复；检查 origin，不能改源或回退 Mock。 |
| `awaiting_resource` | 保留已用量和未知预留；提交有唯一 `grantId`、旧授权版本及新累计上限的 ResourceGrant 后显式恢复。授权提交本身不启动研究，重复同载荷幂等、异载荷拒绝。普通 resume 不自行扩额。 |
| `paused` | 显式恢复同一 run 和原问题；新任务／会话接续公开工作，已提交结果可复用。 |
| `failed`／完整性不匹配 | 禁止普通恢复；报告最后可靠提交，保留库与产物以便人工诊断。不能跳过损坏、清账或重建周期以洗白。 |
| `completed`／`cancelled` | 只读检查、分页与导出；不重新激活。 |

内部显式恢复边界是 `withRecoveredResearch` → `activateRecoveredResearch` → `runResearchEngine`；同源凭据修复还须 `resumeResearchAfterProviderFix`。调用方必须持独占锁；公共 API／CLI 接线另有独立验收。schema 1 不隐式迁移到 schema 2，也不将旧接受集合导入新研究。

控制文件由第二进程通知现有写者，最终验证／授权／控制以实际提交次序裁决。控制先提交则无新派发或迟到接受，完成先提交则不再变为活动状态。SIGINT 是 pause；取消是显式终态。默认清理期限 10000ms，忽略 abort 的远端流不会无限拖住宿主；本地 worker 终止进程组，费用仍可能未知。强杀后的活动时间按最后未闭合区间保守核算。

## 本组可执行离线验收

在仓库根执行；仅测试目录使用新临时运行，不访问收费模型。Node 子进程、真实 SIGKILL 和真实 SymPy worker 与虚拟退避时间分别标注：

```sh
npm run build
node --test dist/tests/integration/research-provider.test.js dist/tests/integration/research-permanent.test.js
node --test dist/tests/integration/research-control.test.js dist/tests/integration/research-lifecycle.test.js
node --test dist/tests/integration/research-recovery.test.js dist/tests/integration/research-race.test.js dist/tests/integration/research-crash.test.js
```

- 第一条测试组：连续 429／5xx 的冷却／自动唤醒／重建写者使用**虚拟时钟**；认证修复测试使用离线传输，零真实 HTTP，不证明服务商行为。
- 第二组：实际子进程 SIGINT、实际 worker 清理、冷却控制文件、检索／检查点／分页导出取消，以及资源等待矩阵。
- 第三组：真实双进程控制竞争、8 类实际 SIGKILL、独占锁及损坏拒绝。已提交计算按 key 复用，新的独立核验可产生不同计算；未知模型预留不按零结算。合成 live 未知费用另由 recovery 测试验证，不声称真实收费。

验收收据应保存在 `/tmp/opencode/` 下的新目录，列出 Node 版本、源码摘要、执行命令、原始日志和退出码。测试点仅在 `NODE_ENV=test` 与 `MATH_MACHINE_TEST_FAULT=<point>` 同时设置时强杀；勿在生产启用。通过离线矩阵只证明工程恢复边界，不证明真实模型发现能力、远端恰好一次或停止计费。
