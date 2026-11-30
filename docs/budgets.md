# 预算、费用来源与保证边界

每次真实请求／工具执行前，同一 SQLite 事务检查全局与分支额度并写入 attempt／预留。轮次、模型请求、纯计算执行、token、累计操作时间和 USD 分开；规划、两个审查角色、结构化输出修复、失败请求和显式重试都计入。缓存复用不虚增执行次数。有界默认上限见 `defaultBudget()`；`null` 表示该指标不设置硬上限，不表示零消耗。

## 持续与有界策略

底层策略、预算和授权契约已经实现；持续控制器及公共恢复入口仍在接通，状态见[持续研究](continuous-research.md)。本节不代表完整长期执行已经验收。

| 指标 | 有界模式默认 | 持续模式默认 |
| --- | --- | --- |
| 累计规划／请求／工具 | 全局 16／128／64，分支 4／48／24 | 未显式提供 budget 时均不限累计总量 |
| 累计 token／调用时长 | 4000000 token／600000ms | 未显式提供 budget 时为 null |
| 周期规划／请求／工具 | 采用有界工作流 | 每周期 2／48／24 |
| 周期活动时间 | 不适用 | 每周期 120000ms |
| 单角色 | 有限轮次与输出修复 | 12 turns、一次输出修复 |
| 累计活动时间／绝对期限 | 显式配置仍有效 | 显式配置仍有效，换周期不重置 |
| 费用授权 | 有限费用上限要求完整价格 | 有限累计全局硬费用，或显式无上限同意 |

`budget.global` 和 `budget.branch` 始终是累计授权；`execution.epoch` 是局部额度。局部耗尽结束当前有界工作、安排后续周期，累计耗尽则等待明确资源补充。更换方法路线不是新语义分支，更不是清零账本的理由。固定预算 evaluate 和单 Agent 对照保持 bounded。

累计 `timeMs` 是各次调用时长之和，不等于运行活动墙钟时间；多个调用并发时前者可能更大。运行和周期各自保存活动时钟，冷却、暂停及外部等待停止计时；绝对 deadline 在等待期间仍经过。崩溃时尚未关闭的活动区间在恢复时保守累计，不假装中断期间消耗为零。长绝对期限定时器分段重算，不因平台单次计时长度而提前到期。

以下是仅供离线运行的完整配置样例，费用上限仅用于展示累计契约，不代表 Mock 收费：

```json
{
  "schemaVersion": 1,
  "runRoot": "../runs/budget-example",
  "provider": { "mode": "mock" },
  "execution": { "mode": "continuous" },
  "budget": {
    "global": { "planningRounds": null, "modelRequests": 2000, "toolExecutions": 1000, "tokens": 1000000, "timeMs": null, "costUsd": 5 },
    "branch": { "planningRounds": null, "modelRequests": 2000, "toolExecutions": 1000, "tokens": 1000000, "timeMs": null, "costUsd": 5 }
  }
}
```

## 显式补充累计授权

`ResourceGrant` 带 runId、唯一 grantId 与旧授权 expectedVersion。新上限必须不低于旧上限并覆盖保留的真实及未知消耗，**不是额外可花数量**。例如已消耗 2 美元，将上限改为 10 后只剩最多 8 美元，而不是重新获得 10 美元。原配置摘要不变，授权形成独立摘要链。

下例对应前一配置，假设运行身份为 `run-budget-example`、当前授权版本为 0，且运行已暂停或在外部等待；实际使用时必须替换为被检查运行的真实身份及授权版本：

```json
{
  "schemaVersion": 1,
  "grantId": "budget-extension-1",
  "runId": "run-budget-example",
  "expectedVersion": 0,
  "budget": {
    "global": { "planningRounds": null, "modelRequests": 3000, "toolExecutions": 1500, "tokens": 2000000, "timeMs": null, "costUsd": 10 },
    "branch": { "planningRounds": null, "modelRequests": 3000, "toolExecutions": 1500, "tokens": 2000000, "timeMs": null, "costUsd": 10 }
  }
}
```

重复相同 grantId 与载荷幂等，异载荷或旧版本拒绝。补充不自动恢复工作，不复活 completed／cancelled，也不能更换 Provider／model、工具权限、问题或清空未知预留。同模型的有效价格、延长后的绝对期限、累计活动时间和上下文／存储容量可以单独补充；不能借费用上限改为 null 推断原本没有的无限收费同意。

```sh
npm run build
node scripts/demo-budget.mjs
```

该样例只允许 4 次 Mock 模型响应：已持久候选保留，后续独立审查被预算阻断，工程运行结束而数学目标未解决。输出实际目录、部分候选、账本与 `budget_exhausted`，不是伪造成功。Mock 的费用明确为模拟零收费；不能据此推断真实模型成本。

## 真实 Provider

选择 continuous 不代表授权无限费用：必须给出有限 `budget.global.costUsd`，或在基础配置中显式设置 `execution.allowUnboundedSpend: true`。后者不取消请求输出、超时、工具和并发边界；若仍保留任何硬费用上限，完整有效价格仍然必须存在。缺少授权、价格或可计算请求上界时，首个收费请求之前即阻塞，绝不自动换成 Mock。

只支持锁定 SDK 的 OpenAI Responses 文本／函数工具 HTTP 契约；通过公开 `onPayload` 检查**实际序列化工具 schema 和完整上下文**，强制 `max_output_tokens`，不手写传输或工具循环。大载荷、隐含远程上下文、图像／文件、内置付费工具和不明服务等级均拒绝此保证。输入预留整个配置模型 `contextWindow`，不是把字符估计假装成 tokenizer；输出上限同时涵盖推理与可见答案。SDK 重试固定为零，应用层仅对 408／409／429／5xx／明确网络断流作有限退避，每次重新预留。

硬费用上限要求部署者提供并确认 `pricing`：provider/model、来源、核对时间、有效期，以及每百万 token 的 input/cacheRead/cacheWrite/output/reasoning 全部保守费率。系统不内置“最新价格”，不把 SDK 零价格占位当账单。预留取输入各项最高费率、输出／推理最高费率；过期、缺项或无法约束的请求在 HTTP 前拒绝。保证以所确认费率和服务商遵守请求上限为条件，不保证服务商错误计费。

真实完整 usage 标为 `provider_reported`；按确认费率估计的费用标为 `estimated_from_attested_rates`，并非实付账单。`costUsd/billedCostUsd=null` 表示未知，保留 `reservedCostUsd`。失败、断流、缺失或非法 usage 不用 SDK 零占位结算；账本 `status=unknown` 保留 token／费用预留。结算幂等，恢复不得重置限额或重复扣款。模型、角色、worker 使用独立并发闸门；等待队列不重复预留。active time 跨运行段累加、暂停不累计，绝对 deadline 不随暂停顺延。
