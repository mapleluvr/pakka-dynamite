---
name: dynamite-memory
description: Use Dynamite context tools to resume work, recover original evidence, compress necessary material and remove outdated context during long tasks. Requires an installed Dynamite tool service.
---

# 使用上下文工作台

接续任务时，先读用户当前要求与项目规定的权威材料。核对当前实现、状态和验证，保留尚未落实的约束与原因。项目可以采用 state-evo，也可以用其他材料布局；按项目规范维护其产物。

## 定位与回读

1. 用 `ctx_search` 搜索路径、标识符、错误原句或中文关键词。普通模式为词法检索；精确文字用 `mode: "exact"`。概念改述找不到时，换用具体标识或来源线索。
2. 检查 `complete`（索引覆盖）和 `scanComplete`（本次候选扫描）。有 `cursor` 时续查；覆盖未完成时允许后台回填后重新查询。未完成的空结果不能证明来源不存在。
3. 用命中的 `id`、`version`、`offset` 调用 `ctx_expand`，沿 `nextOffset` 读必要后文。坐标是 UTF-16 units；版本变化须重新定位。
4. 区分原文、P1 摘要、P2 图、P3 注释和 P4 线索。同源结果是同一来源的多种表示。`resident` 只说明该表示是否在当前请求；来源仍可回读、摘要仍有效和结论仍符合现在分别判断。Book 通过已有 Book 工具按自身权限读取。

## 管理实际上下文

- 已用完且无需继续保留的材料，调用 `ctx_reduce` 排队移出。给出简短原因。保留用户当前指令、未处理错误、独有证据与仍约束工作的前提。
- 长材料仍有部分必要内容时，用 `ctx_compress` 的 `id`、`tags`、`replacementText` 提交简洁替代。写清必要事实、精确标识、约束的成立条件及来源。目标必须连续，并保留完整 tool call/result 关系。
- 若已配置 Compresser，可以提供 `instructions` 委托处理同一范围；`instructions` 和 `replacementText` 二选一。委托会消耗受宿主约束的模型预算。不要因返回未知就换新 `id` 重放任务；按原操作身份核对并通过宿主恢复入口处理。
- 压缩可以跨多个 Compaction Blocks。部分替代综合摘要时，未选中的残余来源恢复为原文，回执的 `residualEntryIds` 会列出它们；据此再次判断占用与必要性。
- 工具接受表示已排队。以 `ctx_compress({"id":"原操作身份"})` 核对 `queued`、`applied`、`conflict` 或 `superseded`。普通水位线与应用模式决定生效时机，保护区可能使变更等待。
- 直接提交的摘要参数在完整工具交互离开保护区且替代已生效后才收短。当前仍可看到重复文本时，不据此重复提交。

## 信息更新与提示

修复完成、用户纠偏或实验推翻旧假设后，重新检查历史摘要中的 Goals、Status、TODO、Constraints。先把需要长期维护的认识落实到相应项目材料；将仍必要且尚未承接的前提保留，再移出过期内容。旧判断的原文保留作为解释与回源依据。

Sidekick 只是整理提示。根据引用材料决定是否需要操作；`settled` 表示当前执行已安定，任务完成还需自己的验收依据。没有需要改变的上下文时继续工作。主动后续 turn 由宿主显式装配。

完整服务、配置和公开 Compiler 接入见 [使用说明](../../docs/CONTEXT-WORKBENCH.md)。
