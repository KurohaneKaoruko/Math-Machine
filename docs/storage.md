# 存储与一致性

每个运行使用独立目录的 `run.sqlite`（SQLite schema 1）。SQLite 为唯一状态真源；`state` 保存版本化领域快照，`events` 保存同事务的单调序号、状态摘要和前项哈希。短同步事务禁止异步回调，失败回滚状态与事件。WAL 与 FULL synchronous 用于提交持久性。

`writer.lock` 包含主机、PID 与随机 owner。没有 TTL 抢占：只能确认同主机进程不存在后回收。回收使用独占 `writer.reclaim` 防止两进程删除新锁；中断留下的 reclaim 需人工确认后处理，不冒险自动抢占。只读检查不需要写锁，也不运行模型或工具。

`objects/<sha256>.json` 是内容寻址证据，先临时写、fsync、同目录 rename，再提交引用。路径必须在运行目录内，拒绝遍历与符号链接。恢复先检查 SQLite、事件链和每个已提交产物的字节数与摘要；损坏时停止，不重新生成“相同证据”。孤立未引用对象不是已提交证据。

报告、结果与 manifest 是可重建视图，必须带相同 `stateVersion`；导出落后时展示诊断，不把旧视图当当前结论。哈希链防意外损坏，**不抗拥有本机完整写权限、能同时重写数据库及产物的攻击者**。

创建与只读检查的可执行临时目录例子：

```sh
npm run build
node --test dist/tests/unit/storage.test.js dist/tests/unit/lock.test.js dist/tests/unit/artifacts.test.js dist/tests/unit/redaction.test.js
```

例子仅操作新临时目录，执行真实 SQLite 和双进程锁竞争，不接触 `runs/` 或历史产物。禁止以删除旧运行修复格式错误。统一脱敏在持久化之前处理配置的秘密、凭据模式和私有 thinking；公开数学推导保留。若原问题含秘密，持久化的是脱敏原文和原文摘要，不能声称可从公开产物完整还原秘密。
