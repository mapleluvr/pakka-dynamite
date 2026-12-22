# SQLite 持久化模式

## 2026-12-22：出站历史边界

同一轮可试算多个边界，实际派发前还可能撤权或换路由。以宿主最终核验过的[增量](../state/persistence.md#历史裁切)保存来源与预算；标记按有效路径重建，原始 Entry 与历史编号保留。重开后可独立核对原工作和早期原文。见[连续裁切与重开](../../tests/history-cut.test.mjs)。

## 采用与基线

用户确认采用 SQLite，并按内部开发阶段的新建存储布局推进。宿主基线为 `ec173fd0deae487ae7664a1575c1f76de27e0913`，Pi Durable 为 `1.4.0-pakka.1`。库在取得发布的 0.5.0 源码后，以包含独立窗口并发修正的 `5ec402f3d84a539163ca932b5f98bcd0253de7f8` 开始实施。

## 形成的关系

参考 Pi 的 immutable entries、版本化 document、确认后发布的 commit 和 task checkpoint，宿主建立 SourceWork document/index/proof。原生 Compresser 执行沿用 Pi 的任务调度；领域续行通过当前授权的恢复命令读取固定计划和 checkpoint。

异步端口使库在 commit 确认后才报告接受。run/block、P1–P4 bundle、采纳回执和 checkpoint 进入业务 SQLite 的同一提交。Compresser 与业务库分别保存确认事实，以固定请求与候选身份衔接。未知请求保留预约，已经封存的结果只继续本地处理。

固定配置、窗口和重试位置由 `src/work.ts` 编解码并严格核对；正常编号保持当前可见原生历史，分页负责减少重复存储扫描。库仍由宿主安装和授权。

## 完整变更材料

完整采用、设计和任务由宿主已归档的 OpenSpec change `adopt-dynamite-sqlite-persistence` 承接：

- [proposal](https://github.com/mapleluvr/pakka/blob/d740f619c9c8a7f07dbe16510dcab8702310b09f/openspec/changes/archive/2026-11-02-adopt-dynamite-sqlite-persistence/proposal.md)
- [design](https://github.com/mapleluvr/pakka/blob/d740f619c9c8a7f07dbe16510dcab8702310b09f/openspec/changes/archive/2026-11-02-adopt-dynamite-sqlite-persistence/design.md)
- [tasks 与实际检查](https://github.com/mapleluvr/pakka/blob/d740f619c9c8a7f07dbe16510dcab8702310b09f/openspec/changes/archive/2026-11-02-adopt-dynamite-sqlite-persistence/tasks.md)
- [Dynamite persistence delta](https://github.com/mapleluvr/pakka/blob/d740f619c9c8a7f07dbe16510dcab8702310b09f/openspec/changes/archive/2026-11-02-adopt-dynamite-sqlite-persistence/specs/dynamite-persistence/spec.md)
- [Conversation runtime delta](https://github.com/mapleluvr/pakka/blob/d740f619c9c8a7f07dbe16510dcab8702310b09f/openspec/changes/archive/2026-11-02-adopt-dynamite-sqlite-persistence/specs/conversation-runtime/spec.md)

当前声明在 [state/persistence](../state/persistence.md)，结构接口在 [ENGINE-PORTS](../ENGINE-PORTS.md)。[开发配对](../../integrations/pakka/pairing.json)固定所用宿主归档，[0.5.0 原 Conversation 配对](../../integrations/pakka/0.5.0-conversation-pairing.json)保留原身份；检查结论以实际版本和范围记在 tasks。
