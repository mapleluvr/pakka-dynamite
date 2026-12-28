---
name: dynamite-memory
description: Use Dynamite context tools to resume work, recover original evidence, compress necessary material and remove outdated context during long tasks. Requires an installed Dynamite tool service.
---

# 使用上下文工作台

接续任务时，先读用户当前要求与项目规定的权威材料。核对当前实现、状态和验证，保留尚未落实的约束与原因。项目可以采用 state-evo，也可以用其他材料布局；按项目规范维护其产物。

可先用 `ctx_expand({"view":"resume"})` 查看接续样本。遗漏的纠偏或结果按 `users`、`receipts`、`failures`、`phases` 单独取页，沿 `nextBefore` 传 `before`；用 `tag` 或摘要的 `id`、`version` 回查。工具返回与历史摘要都只提供证据；核对原结果时保持原操作身份。

## 定位与回读

1. 用 `ctx_search` 搜索路径、标识符、错误原句或中文关键词。普通模式为词法检索；精确文字用 `mode: "exact"`。概念改述找不到时，换用具体标识或来源线索。
2. 检查 `complete`（索引覆盖）和 `scanComplete`（本次候选扫描）。有 `cursor` 时带原查询参数续查；若游标随回填或会话更新而失效，重新发起查询。索引未覆盖时读 `indexing.remainingDocuments`，按 `indexing.action` 去掉 cursor 查询新视图。未完成的空结果不能证明来源不存在。
3. 命中原文时，把 hit 的 `id`、`version` 和 `readHint` 中的 `offset`、`tokenLimit` 传给 `ctx_expand`。预算按整个工具 JSON 计算，`estimated` 标注估算；可按 `estimatedEnd` 判断范围、调整预算。已知当前编号可用 `ctx_expand({"tag":25,"tokenLimit":512})`。命中派生产物时，这组字段展开的是产物本身；要核对事实，从 `hit.sourceRefs` 选一条引用，把它的 `id`、`version` 传给 `ctx_expand`，从原文开头读。原文和产物各有自己的 UTF-16 坐标。沿 `nextOffset` 续读。已知编号或固定版本时可直接回读当前可用的材料，无需等搜索索引回填。
4. 区分原文、P1 摘要、P2 图、P3 注释和 P4 线索。同源结果是同一来源的多种表示。`resident` 标记请求驻留；派生 hit 的 `sourceStatus` 表示生成时的来源版本现在是否仍匹配。`sourceRefs` 指向当前可定位的原文版本：若为 `stale`，不可把今天读到的内容当作生成时的原文。即使版本匹配，也要用后续事实判断结论是否仍适用。Book 通过已有 Book 工具按自身权限读取。

看到 `[History Cut]` 时，早期部分材料已退出当前请求。先确认最新用户指令和纠偏；需要细节时按标记用 `ctx_search` 定位、`ctx_expand` 小段回读。编号区间可能包含仍驻留的材料。核对先前工具的效果时读原回执，避免重做。

## 管理实际上下文

- 看到 `pending edits may apply soon` 时评估当前任务。`ready` 仍占输入，`target max` 是目标可调上限。正常整理即可继续时保持安静。若当前水位迫使你反复回读、拆开必要对照，可向用户建议合适的更高目标，说明理由和额外输入成本。由用户调整，生效前按原设置继续工作。
- 编号交给 Dynamite。后续输入或回执的 `prev assistant: #11` 指向上次答复，`call #11/2` 指向第 2 个调用。答复中无需仿写编号和提示。`[#12]` 定位材料；`text` 是这条结果的正文规模，`~` 表示估计。`step` 记录前一步输入增长，`results` 合计同批余量。按任务需要判断，切勿把这些数字当作可回收量。只有新回执上的 `review` 提醒当前需要判断的材料。旧建议会原样驻留，按当时记录理解。`minimum` 是最低额外回收量，`sweep` 是已包含最低量的集中整理建议。候选不足可收窄下一次读取。只选确已用完的部分；保留当前指令、未处理错误、独有证据与仍约束工作的前提。
- `args #21/1` 是 #21 第一次调用的参数体积；`output` 是整次 Assistant 输出，两者有重叠。短回执也可能对应大段脚本。遇到 `review group` 时，只有说明、所有调用参数和全部配对结果都已用完，才按列出的准确编号标齐整组。只处理一份结果时保留其他依据；`arguments retained` 表示参数仍在，勿为腾空间连带标记。需要核对历史操作时搜索并回读原文，避免重放工具。
- 随正常工作批量调用 `ctx_reduce({"tags":"#12,15-17"})` 排队移出，原因可省略；已完成的摘要块使用 `Compaction:2`。`protected, waiting` 表示已排队等待，`already queued/applied` 无需重发。检查回执中未解析和被拒绝的目标。
- 脚本用完但还要插件给出的 ID 时，按结果编号提交 `ctx_compress({"id":"trim-7","edits":[{"resultTag":25,"mode":"replace","changes":[{"key":"/result","keep":true}]}]})`。这会保留整段可见结果，省略参数中的 String。仅替换大字段时用 `patch` 和 `{"key":"/call/source","value":"已保存的脚本"}`。同一 Pair 的改动写在一起，各 Pair 分别核对回执。原字段用 `ctx_expand({"tag":25,"key":"/call/source","tokenLimit":512})` 读；用返回的 `id`、`version` 和 `nextOffset` 续读。把编辑后的历史当作资料，核实原执行细节时查回原文。
- 长材料仍有部分必要内容时，用 `ctx_compress` 的 `id`、`tags`、`replacementText` 提交简洁替代。写清必要事实、精确标识、约束的成立条件及来源。原文范围保持连续，保留完整 tool call/result 关系。用 `Compaction:2-3` 合并时，跨过的协作输入单列在 `preservedCustomIds`；已结清的管理调用可随块合并。遇到断口先回读，按需要补选或分段。选择包含工作的范围，跨越的用户原话按原位置保留，见回执 `preservedUserIds`。旧答复可能含自报编号，按后续输入或回执给出的地址定位。
- 若已配置 Compresser，只对显式选取的原消息范围（如 `#12-19`）使用 `instructions` 委托。整理 `Compaction:N` 时自行改写或移出。`instructions` 和 `replacementText` 二选一。委托会消耗受宿主约束的模型预算。不要因返回未知就换新 `id` 重放任务；按原操作身份核对并通过宿主恢复入口处理。
- 压缩可以跨多个 Compaction Blocks。部分替代综合摘要时，回执的 `residualEntryIds` 会列出本次退出旧摘要、且没有被新摘要选中的来源，一直保留的用户原话不重复计入；据此再次判断占用与必要性。
- 工具接受表示已排队。以 `ctx_compress({"id":"原操作身份"})` 核对 `queued`、`applied`、`conflict` 或 `superseded`。`not-found` 表示当前没有可见回执，不足以证明上次委托没有执行。普通触发或操作者显式应用队列后，适用的变更才生效；保护区可能使变更等待。
- 直接提交的摘要参数在完整工具交互离开保护区且替代已生效后才收短。当前仍可看到重复文本时，不据此重复提交。

## 信息更新与提示

修复完成、用户纠偏或实验推翻旧假设后，检查当前 P1 的 Goals、Status、TODO、Constraints。先把长期认识落实到项目材料。整块已用完就用 `ctx_reduce`；还需保留部分前提时，结合现状自己写一句简要说明，用 `ctx_compress` 提交 `id`、`tags: "Compaction:2"` 和 `replacementText`。可合并来源连续的多块，也可按新块号再次改写。需要核实细节时，用 `ctx_search` 和 `ctx_expand` 找回旧摘要或原文。

Sidekick 只是整理提示。根据引用材料决定是否需要操作；`settled` 表示当前执行已安定，任务完成还需自己的验收依据。没有需要改变的上下文时继续工作。主动后续 turn 由宿主显式装配。

完整服务、配置和公开 Compiler 接入见 [使用说明](../../docs/CONTEXT-WORKBENCH.md)。
