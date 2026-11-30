# 预算、费用来源与保证边界

每次真实请求／工具执行前，同一 SQLite 事务检查全局与分支额度并写入 attempt／预留。轮次、模型请求、纯计算执行、token、累计操作时间和 USD 分开；规划、两个审查角色、结构化输出修复、失败请求和显式重试都计入。缓存复用不虚增执行次数。默认上限见 `defaultBudget()`；`null` 表示该指标不设置硬上限，不表示零消耗。

```sh
npm run build
node scripts/demo-budget.mjs
```

该样例只允许 4 次 Mock 模型响应：已持久候选保留，后续独立审查被预算阻断，工程运行结束而数学目标未解决。输出实际目录、部分候选、账本与 `budget_exhausted`，不是伪造成功。Mock 的费用明确为模拟零收费；不能据此推断真实模型成本。

## 真实 Provider

只支持锁定 SDK 的 OpenAI Responses 文本／函数工具 HTTP 契约；通过公开 `onPayload` 检查**实际序列化工具 schema 和完整上下文**，强制 `max_output_tokens`，不手写传输或工具循环。大载荷、隐含远程上下文、图像／文件、内置付费工具和不明服务等级均拒绝此保证。输入预留整个配置模型 `contextWindow`，不是把字符估计假装成 tokenizer；输出上限同时涵盖推理与可见答案。SDK 重试固定为零，应用层仅对 408／409／429／5xx／明确网络断流作有限退避，每次重新预留。

硬费用上限要求部署者提供并确认 `pricing`：provider/model、来源、核对时间、有效期，以及每百万 token 的 input/cacheRead/cacheWrite/output/reasoning 全部保守费率。系统不内置“最新价格”，不把 SDK 零价格占位当账单。预留取输入各项最高费率、输出／推理最高费率；过期、缺项或无法约束的请求在 HTTP 前拒绝。保证以所确认费率和服务商遵守请求上限为条件，不保证服务商错误计费。

真实完整 usage 标为 `provider_reported`；按确认费率估计的费用标为 `estimated_from_attested_rates`，并非实付账单。`costUsd/billedCostUsd=null` 表示未知，保留 `reservedCostUsd`。失败、断流、缺失或非法 usage 不用 SDK 零占位结算；账本 `status=unknown` 保留 token／费用预留。结算幂等，恢复不得重置限额或重复扣款。模型、角色、worker 使用独立并发闸门；等待队列不重复预留。active time 跨运行段累加、暂停不累计，绝对 deadline 不随暂停顺延。
