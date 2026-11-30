# 持续数学研究

## 实现状态

公共 `research`／`startResearch` 已默认接通持续控制器，API／CLI 支持观察、暂停、取消、同源恢复及显式资源补充。schema 2 索引仓库连接累计授权、议程、四角色 DAG、公开记忆、完整请求容量、全局完成门禁与增量导出；双策略及外部消费者回归已通过。长期耐久与可选在线验收单独分层记录，公共入口接通不代表真实模型研究质量已验证。

## 研究目标与边界

持续研究围绕同一个不可变原问题组织多个有界研究周期。一个 Agent 回答结束、一条路线失败或一个周期到达上限，不代表整个问题研究结束；后续应依据公开成果与具体失败诊断修复、换路或继续探索。

原目标只有经独立数学检查和完整验证覆盖才能报告已解决。引理、条件性结果、有限实验、模型一致意见、运行时长及心跳都不等于原问题的证明。开放探索没有默认的“成果足够多”完成阈值。

输入仍是结构化数学 JSON，不提供任意自然语言题目的通用解析。现有精确代数与有限检验之外的一般证明可以保存公开草稿和缺口，但没有接入新的形式化证明后端。持续研究不保证任意数学问题最终可解。

内部跨周期流程、全局完成条件、状态矩阵与显式恢复边界见[工作流及流程图](workflows.md#持续控制器与全局门禁)。没有就绪路线时的节流刷新只启动新的 Planner 诊断，不直接重放已冷却的 Solver。

## 策略与配置

策略解析的默认值是：`research` 采用 `continuous`，`solve` 和固定预算 `evaluate` 采用 `bounded`；`research` 可以显式选择 `bounded`。对 `solve` 指定 `continuous` 会被策略解析拒绝，应使用研究入口。运行一旦创建，恢复必须使用其持久化策略，而不是重新应用新默认值。

以下为不启用收费请求的持续策略配置；可运行版本见 `configs/harness.continuous.mock.json`：

```json
{
  "schemaVersion": 1,
  "runRoot": "../runs/continuous",
  "provider": { "mode": "mock" },
  "execution": {
    "mode": "continuous",
    "epoch": {
      "planningRounds": 2,
      "modelRequests": 48,
      "toolExecutions": 24,
      "activeTimeLimitMs": 120000,
      "maxRoleTurns": 12,
      "maxOutputRepairs": 1
    },
    "context": { "maxBytes": 65536, "maxRecords": 128 },
    "storage": { "maxStorageBytes": null, "minFreeBytes": 67108864 }
  }
}
```

上述额度属于单个研究周期，不是研究生命周期上限。请求输出、请求超时、角色轮次和并发始终有限；周期完成不能清零累计账本。`maxPlanningRounds` 在持续策略中表示单周期规划上限，`stagnationLimit` 是路线停滞阈值而不是整个研究的结束条件。

未配置 `budget` 时，持续策略的累计规划、请求、工具、token、调用时间和费用上限为 `null`，不继承有界策略的默认累计上限。用户显式设置的 `budget.global`／`budget.branch`、累计 `activeTimeLimitMs` 和绝对 `deadline` 仍然生效。特别是原 `configs/harness.mock.json` 的 `activeTimeLimitMs: 120000` 是显式累计限制，不会被持续模式自动取消。

可显式保留有限研究，供短时脚本和回归使用：

```json
{
  "schemaVersion": 1,
  "runRoot": "../runs/bounded-research",
  "provider": { "mode": "mock" },
  "execution": { "mode": "bounded" }
}
```

## 费用授权与等待

选择持续研究不代表同意无限收费。在线研究必须提供可信完整价格下的有限累计硬费用上限，或明确设置 `execution.allowUnboundedSpend: true`；无授权时不得发起首个收费请求。硬上限所需价格缺失、过期或请求上界无法保证时也必须阻塞，不能自动回退成 Mock。

累计预算、期限、上下文或存储不足应进入可恢复资源等待，而不是报告问题完成。资源补充需要用户明确提交带版本与唯一标识的授权修订；新的额度仍是累计上限，不是对已用费用清零。模型无权扩额、更换 Provider 或增加工具权限。

暂时服务故障使用有限重试和可取消冷却；冷却后自动继续，不要求用户每轮手动恢复。永久认证／权限错误、缺少必要输入或具体缺失的能力应明确报告等待原因。数据完整性或持久化故障不能伪装为数学成功。

## 版本与控制契约

新持续运行使用 SQLite 格式 2 和 `schemaVersion: 2` 的研究结果封装，既有数学领域记录继续使用各自的版本。旧格式的只读检查保留；不支持的写恢复必须在写入前拒绝，不提供静默迁移或预算重置。

持续结果将通过有界公开快照与分页历史提供，而不是无限增长的数组。公开研究笔记带来源及当前性；私有 thinking 和完整私有会话不是共享记忆或恢复所必需的数据。

暂停可恢复，取消与已完成是终态。进程运行期间主循环自行推进；本变更不提供守护服务，进程崩溃后仍需显式 `resume`，或者由用户配置的进程管理器调用它。远端取消不能保证服务商不再计费，未知请求保留未知状态和预算预留。

## 验证来源

Mock 长程测试证明的是调度、记忆、控制与恢复的工程性质，实际数学 worker 验证证明的是受支持范围内的证书。真实在线模型研究质量必须由显式启用并获授权的独立在线验收证明；缺少凭据时记录未执行，不把离线成功冒充在线验证。

## 公开记忆与来源当前性

公开笔记只从指定字段生成确定性摘要，保存问题、语义分支、周期、任务和 sourceRefs（kind／id／修订版本／sha256／validityGeneration）。公开推导、计算结果、失败类别、审查缺口可成为来源；模型私有 thinking、完整 transcript 和 Provider 私有会话不作为共享笔记，也不用于恢复。摘要是来源索引，不是证明，不提升 established 等数学等级。失败笔记可按分支和类别检索。

笔记和嵌套摘要通过依赖索引参与分批失效。撤回引理先提交有效性世代屏障，旧上下文立即不可派发；笔记检索和投影递归核对来源版本、摘要、作用域及当前性。依赖失效或旧世代时标记 `current=false` 并显示 unavailableReason，而不是照抄旧结论作为可用事实。正文、来源和历史修订仍保留，可按原引用审计；新周期不能用该摘要复活已撤回候选。递归核对也有容量上限，超限只会标记不可用，不会假称校验通过。

## 有界上下文与完整请求

默认 `context.maxBytes=65536`、`maxRecords=128`。投影顺序为：完整不可变原问题及当前解释／分支假设 → 当前任务和目标候选 → 必要验证闭包及有效证据 → 有关失败笔记、议程和其他限额历史。Verifier 不继承 Solver 的私有会话或本分支全历史。无关历史增长不扩大必要记录读取或请求输入。

字节上限还会依据驱动声明的模型窗口进一步收紧，并保守预留输出和协议空间。治理检查的是**实际完整 payload**：system prompt、工具 schema、初始公开输入、累积消息和工具结果；真实 HTTP 在 SDK 的 onPayload 边界检查，费用预留和派发发生在检查之后。不能只检查第一条公开 JSON。

若最小必要语义或完整初始请求放不下，记录 `context_capacity` 阻塞，在请求前停止；原条件、量词、定义域和验证义务绝不静默截断。若只有本次私有会话累积过大，结束该角色容量、保存已提交公开候选和真实工具证据，用新任务身份、新 Pi Agent 和有界公开输入接续；不要求用户仅为清空私有会话扩额。后续任务保留累计账本，仍受周期及累计授权限制；不会恢复旧 transcript，也不会由宿主接管 Pi 的工具循环。

`research_read` 的返回记录也计入同次完整请求，并另受每任务累计返回字节限额；默认每页最多 50 条、每任务最多 16 次、单次检索超时 5000ms。工具权限和角色可读种类见[数学与只读工具](math-tools.md)。

```sh
npm run build
node --test dist/tests/unit/research-context.test.js dist/tests/integration/research-capacity.test.js dist/tests/integration/research-read.test.js dist/tests/integration/research-notes.test.js
```

这些是内部治理接口的确定性验收，角色使用明确标记的脚本化模型；HTTP 拒绝测试只访问本地回环假服务，数学证据测试运行实际 worker。公共入口与真实子进程控制另外由 research-api／research-cli／research-resume 测试覆盖；上述测试均不代表付费模型的研究质量。
