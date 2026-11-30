# 存储与一致性

每个运行使用独立目录的 `run.sqlite`，SQLite 是唯一状态真源。两种存储格式以 `PRAGMA user_version` 区分，不能互相覆写或静默迁移；短同步事务禁止异步回调，失败回滚，WAL 与 FULL synchronous 用于提交持久性。

## 两种格式

- **schema 1**：既有有界路径使用 `state` 保存领域快照，`events` 保存同事务的序号、全状态摘要与前项哈希。现有读取及有界行为保留。
- **schema 2**：持续研究仓库使用 `run_head` 保存有界身份、生命周期、游标、摘要和计数；`records` 是按 kind／id 的当前索引，`record_versions` 追加每次变化的不可变修订。`relations`、`reservations`、`usage_totals` 和 `unique_actions` 提供关系、账本与动作幂等索引；周期、议程和笔记可按作用域读取。研究控制器及公共入口的接通进度见[持续研究](continuous-research.md)。

schema 2 事务只序列化变更记录，`commits` 绑定前项哈希、变更记录版本与摘要、head 摘要及动作键。不重建全部历史快照；不能把裁剪后的工作集当作完整状态写回。当前记录读取核对索引字段、修订和对应提交承诺，账本聚合与预留在同事务更新，未知消耗保守保留。

## 只读检查、分页与完整审计

schema 2 普通检查在活动库的一致性只读 WAL 事务内读取 head 和有界页，不复制数据库／WAL，不遍历全部事件。`history` 读取不可变历史修订；每页默认 50 条、最多 128 条。游标绑定运行、过滤条件和固定提交水位，同一记录后续修改不会使旧页漏项或重复。分页包含修订而非只有当前版本，新的完整查询才能纳入水位之后的提交。

完整 `audit` 是显式的全历史操作，恢复前使用；它检查提交链、历史修订、当前 heads、关系、动作、账本重算与产物摘要，可报告进度并响应中止。成本随历史增长，不应混入每次派发、心跳或普通 inspect。哈希链防意外损坏，**不抗拥有本机完整写权限、能同时重写数据库及产物的攻击者**。

## 容量与写失败

schema 2 提供可选 `maxStorageBytes` 和默认 **64MiB** 的 `minFreeBytes` 写入安全余量；派发前、事务写入和大产物写入前检查。配置容量和实际可用空间任一不足都阻止新外部工作。启动核对已有文件；运行中的单写者必须经仓库的计量文件写接口生成新产物，不能绕过它写入对象或导出。热检查只读取文件系统余量与 SQLite 文件大小，不扫描全部历史文件。

周期安全边界才维护 WAL，不持有等待模型或 worker 的事务。自动检查点有页面阈值；手动维护不等待长读者，对超出配置工作量边界的 WAL 返回跳过诊断，不删除 WAL 或证据来腾空间。

余量检查是预防，不保证并发系统占盘之后不会发生 ENOSPC。实际 SQLite FULL／I/O 或文件系统写失败会锁止后续派发与写入，报告**最后可靠提交**的版本和哈希；本次请求的变更不被宣称已保存。空间尚足够时可用受限余量保存资源等待检查点；连检查点都不能写时只报告失败与可靠边界，不伪称等待已持久化。恢复必须重新打开并校验，不能清除错误后直接重试外部调用。

`writer.lock` 包含主机、PID 与随机 owner。没有 TTL 抢占：只能确认同主机进程不存在后回收。回收使用独占 `writer.reclaim` 防止两进程删除新锁；中断留下的 reclaim 需人工确认后处理，不冒险自动抢占。只读检查不需要写锁，也不运行模型或工具。

`objects/<sha256>.json` 是内容寻址证据，先临时写、fsync、同目录 rename，再提交引用。路径必须在运行目录内，拒绝遍历与符号链接。恢复先检查 SQLite、事件链和每个已提交产物的字节数与摘要；损坏时停止，不重新生成“相同证据”。孤立未引用对象不是已提交证据。

报告、结果与 manifest 是可重建视图，必须带相同 `stateVersion`；导出落后时展示诊断，不把旧视图当当前结论。schema 2 分片、检查与审计实现如下，公共入口接线另见[持续研究](continuous-research.md)。

### schema 2 有界摘要与追加分片

- 公开快照完整保留不可变 `originalProblem`；可选工作集总计最多 128 条／64KiB。路线、任务、当前结论、当前来源笔记和阻塞各有更小限额。`remainingObligations`／`coverageTruncated`／`validityPending` 说明缺口与投影边界，不展示完成百分比。完整历史不能从快照数组长度推断。
- `counts.revisions`／`history.count` 是全部不可变修订数，随提交增量更新；`counts.records` 是当前记录数。心跳不制造修订或实质进展。默认进度 5000ms，检查点 30000ms；暂停／等待／终态立即请求检查点。
- `result.json`、`checkpoint.json`、`report.md` 只含有界摘要，manifest 最后发布并绑定同一提交版本／提交根。schema 1 保留原来的完整 `events.jsonl`；schema 2 使用 `history/page-<sha>.json` 和 `events/page-<sha>.json` 的最多 128 条追加页，不每次重写旧历史。
- `history/index-<sha>.json` 与 `events/index-<sha>.json` 各自指向本页及前一索引；manifest 仅保存链头、页数、记录数和提交水位，不持有无界页名数组。分页内容有摘要，旧页和证据不因压缩被删除。中断可能留下孤立页；仅被已发布 manifest 引用的页属于该导出版本。
- 普通导出新鲜度检查验证有界摘要与索引头，**不是全链审计**。显式 `auditResearchExports` 逐页核对数据库修订／提交，旧页损坏可被发现；`rebuildResearchExports` 先完整审计数据库，在独占锁下流式重建视图，不执行模型／worker 或修改领域提交。活动写者存在时拒绝第二写者重建。
- `scripts/audit-run.mjs <目录>` 自动识别 schema 1／2，核验真源与导出，输出含 `schemaVersion` 的收据。未知版本、过期视图或摘要损坏失败关闭，不猜测旧格式、清账或回退 Mock。

创建与只读检查的可执行临时目录例子：

```sh
npm run build
node --test dist/tests/unit/storage.test.js dist/tests/unit/lock.test.js dist/tests/unit/artifacts.test.js dist/tests/unit/redaction.test.js
node --test dist/tests/unit/research-store.test.js dist/tests/unit/research-integrity.test.js dist/tests/unit/research-ledger.test.js dist/tests/unit/research-history.test.js dist/tests/unit/research-storage-capacity.test.js
```

例子仅操作新临时目录，执行真实 SQLite 和双进程锁竞争，不接触 `runs/` 或历史产物。禁止以删除旧运行修复格式错误。统一脱敏在持久化之前处理配置的秘密、凭据模式和私有 thinking；公开数学推导保留。若原问题含秘密，持久化的是脱敏原文和原文摘要，不能声称可从公开产物完整还原秘密。
