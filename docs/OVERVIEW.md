# Pakka Dynamite

Pakka Dynamite 是由宿主授权的上下文策略，负责编号、reduce、compression，以及带固定来源的 P1/P2/P3/P4 产物。

## 当前工作入口

当前前沿是 SQLite 持久化模式：固定工作计划、原子采纳、封存结果恢复、有限预算和增量历史读取。

- 预期声明：[持久化](state/persistence.md)、[产物与 Compresser](state/artifacts.md)。
- 接口与安装：[ENGINE-PORTS](ENGINE-PORTS.md)、[README](../README.md)、[开发配对](../integrations/pakka/pairing.json)。
- 形成与执行：[SQLite 形成记录](changes/sqlite-persistence.md)、[宿主 tasks](../../pakka/openspec/changes/adopt-dynamite-sqlite-persistence/tasks.md)。

## 形成记录

[Tool Calling 初始记录](changes/tool-calling-artifacts.md)、[Conversation 独立策略](changes/compressor-repair-session.md)及其固定配对保留各自的版本意义。完整宿主变更由 OpenSpec 承接；本地执行材料在 `docs/.temp/`。
