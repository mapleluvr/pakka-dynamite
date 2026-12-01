# Pakka Dynamite

Pakka Dynamite 是由宿主授权的上下文策略，负责编号、reduce、compression，以及带固定来源的 P1/P2/P3/P4 产物。

## 当前工作入口

[WebUI 配置插件](state/webui.md)提供按 Conversation 的策略、模型、History Book 与工作状态；版本化保存及原请求核对由本仓服务处理。[形成记录](changes/webui.md)说明独立 package 和宿主通用能力边界。

当前前沿是 [History Book 与 opt-in Historian](state/history-book.md)：独立 Agent 查询和编辑、版本化史料、异步合并、原结果恢复及 Memo 上层复用。形成与执行见 [History Book 记录](changes/history-book.md)。已有 SQLite 固定工作、原子采纳、封存恢复与预算契约继续适用。

- 预期声明：[持久化](state/persistence.md)、[产物与 Compresser](state/artifacts.md)。
- Book 使用：[独立 Book、Historian 与 Memo 来源](HISTORY-BOOK.md)。
- 接口与安装：[ENGINE-PORTS](ENGINE-PORTS.md)、[README](../README.md)、[开发配对](../integrations/pakka/pairing.json)。
- 形成与执行：[SQLite 形成记录](changes/sqlite-persistence.md)、[宿主 tasks](../../pakka/openspec/changes/archive/2026-11-02-adopt-dynamite-sqlite-persistence/tasks.md)。

## 形成记录

[配对领域仓库迁出](changes/domain-extraction.md)记录 Memo 组合消费入口及通用宿主开发配对的切换。

[Tool Calling 初始记录](changes/tool-calling-artifacts.md)、[Conversation 独立策略](changes/compressor-repair-session.md)及其固定配对保留各自的版本意义。完整宿主变更由 OpenSpec 承接；本地执行材料在 `docs/.temp/`。
