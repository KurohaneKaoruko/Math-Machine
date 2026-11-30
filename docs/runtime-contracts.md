# Pi 运行与领域契约

应用直接导入 `@earendil-works/pi-agent-core` 1.7.0；`pi-ai` 和 `pi-schema` 同版本，身份来自安装包而非模型自报。`src/agents/runner.ts` 在多角色模式为每项任务创建独立 Agent；单角色对照仅在同一运行中复用一个 Solver Agent，不跨运行或加入其他角色。Pi 负责模型流、参数校验、原生工具分派和工具后的续跑；宿主负责领域任务、结构输出边界、请求治理和生命周期。

最小离线原生循环示例与断言：

```sh
npm ci
npm run build
node --test dist/tests/unit/pi-agent.test.js
```

该测试用官方 `fauxProvider` 的两个脚本响应驱动真实 Pi，一次调用内存工具，等待异步订阅完成，并验证并发角色历史隔离。它不是模型推理质量测试，也不是真实 OpenAI 服务验收。

`liveDriver` 显式注册 `pi-ai/providers/openai` 的 `openaiProvider()`，只接受 SDK 目录中的模型和指定的密钥环境变量。请求由 SDK 传输，固定 `maxRetries=0`；缺认证或未知模型立即报错，不回退 faux。适配器模拟传输测试仍属 Mock，不能证明账户、服务或计费可用。不要在命令行或 JSON 中填写秘密值。

截断、错误、取消、pending 等非完整停止原因不执行其中不完整的提交调用。结构化输出仅做有界修复；每次修复仍通过 Pi。取消调用 `abort()`，清理等待 `waitForIdle()`，持续路径另有默认 10 秒的有限清理期限。已完整提交的公开产物不因后续会话失败而消失；会话失败也不会被改写成新的有效候选。领域工具和可信接受门禁在不同层，模型不能设置可信验证状态。

## 持续路径的共享执行接口

`src/research/execution.ts` 调用同一个 `runRoleTask`／`executeRole`，不是另写模型工具循环。结构化提交方面，Planner 使用 submit_plan，Solver 使用 submit_candidate，Skeptic／Verifier 各用独立 Pi 实例提交 submit_review；计算和只读检索另受各角色工具白名单限制。任务身份绑定 epochId、routeId、planRevision 和 nodeKey；私有会话不跨角色、周期或恢复重用。

`src/research/governed-driver.ts` 仅包裹 Pi 发出的请求：在实际 SDK payload 边界核对来源、费用授权和请求上限，原子保存模型意图及局部／累计预留，然后交回 SDK 传输。SDK 内部重试保持零；宿主最多五次的显式请求重试逐次预留，不能通过额外工具循环偷偷增加轮次。角色输出修复、Planner、两个审查角色和失败请求使用同一本累计账本。

每次请求和工具派发重新检查生命周期、任务／问题身份、输入证据与有效性世代；单请求超时、角色 turn limit、周期额度和累计授权分开。跨撤回屏障的旧请求结果不能复活依赖。实际 worker、模型请求和 Mock 零收费分别记账；缺失的真实 Provider usage 保留未知 token／费用预留，不把 SDK 零占位当实际账单。

第三方流即使忽略 abort，持续请求包装层也对流建立、迭代和最终结果等待响应取消，释放本地并发名额；这不保证远端停止计算或计费。完整运行控制、冷却、显式恢复和公共持续默认入口已接通，分别由内部边界及外部 API／CLI 测试覆盖；离线测试不等于真实模型或完整 30 分钟墙钟验收。

```sh
npm run build
node --test dist/tests/integration/research-execution.test.js dist/tests/integration/research-tools.test.js dist/tests/unit/domain-repository.test.js
```

这些测试覆盖四角色独立实例、真实 Pi 生命周期、截断／turn limit、跨周期纯计算缓存、版本冲突与忽略 abort 的流。模型是 faux 脚本；数学计算使用真实独立 worker，不据此声称在线模型推理或长期研究质量已经验证。

## 版本化记录

`src/domain/schemas.ts` 定义八种记录及互相独立的执行、数学结果、性质、审查、验证方法与当前性状态。`npm run build` 将 JSON Schema Draft 2020-12 导出到 `schemas/`；未知字段、未知版本、非 JSON 数据和越界 ID 被拒绝。引用校验检查运行、分支与问题版本；更深的依赖、语义与验证门禁在领域层检查，单独通过 schema 不代表数学正确。

正式验证需实际证明内核记录；本版本尚无该后端，模型共识、SymPy 执行成功或有限样本均不能冒充一般性证明。
