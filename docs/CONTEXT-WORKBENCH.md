# 上下文工作台使用

编号由 Dynamite 提供。例：`[#7] [prev assistant: #6] 继续` 表示可用 `ctx_expand({"tag":6})` 回读上次答复。工具结果上的 `[call #6/2]` 指向 #6 的第二个调用。按需使用这些地址，答复中无需仿写头尾标记。引用原文中的编号时保留原样。

`createDynamiteTools(resolve)` 提供 `ctx_reduce`、`ctx_search`、`ctx_expand`、`ctx_compress`。`createDynamiteTool` 保持兼容，只提供 reduce。直接 Host 在 bootstrap 时安装工具，resolve 返回该 Conversation 的服务；Pocket 宿主可从 `@pakka/dynamite/webui` 调用 `assembleProduct(product, options)`，将返回值交给 `startPocket`。需要已配置的 `runtime.models`；Agent facet 默认作用于 `default` profile，可通过 `options.profiles` 指定。工具必须使用宿主发出的原 invocation。

接续长任务时先用 `ctx_expand({"view":"resume"})` 查看新近用户输入、回执与现行摘要样本。单独核对 `users`、`receipts`、`failures`、`phases` 时，可将 `nextBefore` 传入下一页的 `before`，每类 `limit` 为 1–16。样本默认使用 2048 token 的整页预算。只把回执当作历史证据；外部结果需用原工作身份核实。已知编号或版本时独立调用原文读取。

## Conversation 设置

在已装配 Dynamite 的 Conversation 打开 **⋯ → 上下文与压缩设置**，也可输入 `/dynamite`。点击状态胶囊后，从检查器选择「在完整工作台中展开」，即可在原对话的「工作状态」核对输入、工具、模型尝试与裁切；具备续行资格时可确认继续原工作。设置只作用于所选 Conversation。

1. 想让 Agent 自己决定移出或替代哪些材料：在「策略与模型」将「普通应用模式」选为 `only-force-push`，保存配置。是否后台生成摘要单独选择；直接提交替代文本不需要配置压缩模型。
2. 想让后台生成并应用摘要：选择宿主允许的压缩模型，开启自动生成，普通应用模式选自动，保存。要让已有队列提前接受一次普通触发，在「工作状态」点击「按当前策略应用」。受保护的内容可能继续等待；这个操作遵守刚保存的应用模式。
3. 保存显示结果待核对时，点击「核对原保存结果」。遇到版本冲突先对照本地草稿和已保存配置，再决定采用哪份。重开同一 Conversation 后可检查已保存值。

「History Book」页签配置的是自动记史：先保存记史模型与预算，再选「从后续产物启用」。暂停或关闭自动记史会保留已发表的 Book；阅读和编辑走[独立 Book 服务](HISTORY-BOOK.md)。

## 如何读材料标签、整理提醒与回执

我们采用一个可验证的工作假设：LLM 对自己前文各块所占的 token 数，判断不够直观，也不够稳定。如果 LLM 自己就能可靠地判断，原本就不必为这些数字付出额外的上下文成本。 判断一段日志是否仍有用，始终由 Agent 结合手头任务决定。

例如，Agent 并行读取两份文件。首次出现时只有体积标签。若几步后两份材料都已离开保护区、仍未处理，后续短回执可能携带建议：

```text
[#12] [text ~9000 tok] ...
[#13] [text ~2000 tok] ...
...
[#37] [review #12,#13: gentle; ~11000 reviewable; est. save ~10992; ctx_reduce spent results; keep needed evidence] ok
```

此时只需随下一次有用的操作提交 `ctx_reduce({"tags":"#12"})`，保留 #13。多个独立目标可合并成 `"#12,15-17"`，摘要块使用 `"Compaction:2"`，`reason` 可省略。无需专门占用一个 Assistant Step 整理上下文。保留当前指令、未解决的失败和仍在使用的依据。

- `queued`：这次新增了目标。`protected, waiting` 是其中仍在保护区的部分，须等移出保护区且有适用的触发。继续看到原文时无需重发。
- `already queued` / `already applied`：已在队列 / 已应用；再次提交不会为这些目标新增排队记录。检查混合请求中单列的 `unparsed`、`rejected`，只修正需要重提的部分。
- `[text 9000 tok]` 是指定本地 Tokenizer 对单条纯文本 Tool Result 正文的计数，多段文本以换行连接。`~` 表示估计。未匹配编码、编码异常或文本超过 262144 个 UTF-16 单元时用长度除以 4 向上取整。仅展示至少 1024 tokens 的正文；图片、混合内容和多消息条目不报单条体积。
- `[step #11 +11200 tok; output 200; results #12,#13 ~11000]` 出现在**下一批** Tool Results 上。#11 是发起调用的 Assistant 条目；增长包含输出，结果是整批余量估计。并行结果不按权重分摊。没有下一批时不额外请求。移出正文后，调用参数和协议标记仍可能占空间；上述数字都不能当作预计节省量。

### 插件只返回一个 ID，大段参数去了哪里？

假设 #21 同时调用了图表插件和目录查询。目录先返回，图表插件接收很长的嵌套 JSON，只返回一个 ID。Tool Results 可以带上这样的提示：

```text
[#22] found
[#24] [args #21/1 ~8500 tok] [assistant #21 output 8700 tok] graph-id
...
[#48] [review group #21-22,#24: gentle; ~8505 reviewable; est. save ~8478; ctx_reduce only if assistant and ALL results are spent] ok
```

- `#21/1` 指 #21 的第一个 Tool Call。序号按声明顺序，提示按调用 ID 和工具名配到对应结果。按每次调用完整 `JSON.stringify(arguments)` 计量，沿用正文的本地编码、估计与 1024 tokens 展示门槛。插件无需约定参数名；数字不含 Tool Call 外层封装。
- `output` 来自可信渠道对 #21 的整次输出计量，达到 1024 tokens 时随本批末条结果给出一次。它可以包含正文、reasoning 及所有调用，和 `args` 有重叠。只看到较大的 output 不足以推荐整理。
- 仍需图表 ID 时只标记用完的 #22。等 #21 的说明、全部参数与两份结果都用完，再提交剩余编号。可以分次标记；`arguments retained` 表示配对结果尚未标齐。若一次提齐，用 `#21-22,#24`，不要连带选择 #23。
- 全组应用后，请求可用一条历史记录表示：`[completed tools #21: 2:catalog -> #22; 1:graph_form -> #24; arguments and results omitted; original in session]`。它只记录工具与来源对应关系，不带参数或返回正文。要核对参数，用工具名或已知内容通过 `ctx_search` 定位原文，再按命中版本 `ctx_expand`；请求替换不会再次执行插件。

只有已完成、连续、唯一配对且结果明确成功的纯文本调用组才可这样移出；Agent 或用户明确标齐整组后，小参数调用也可以折叠。参数体积影响计量和推荐优先级。每项均须离开保护区，且来源仍匹配、没有摘要覆盖。部分标记时，已应用的正文仍按项移出，保留原生配对及完整参数。队列只在全组可移出时才计入参数权重。含 `ctx_reduce` 回执的混合组可手动标齐；`ctx_compress`、`ctx_search`、`ctx_expand` 参与的组沿用各自处理。

### 计量和提醒如何启用

装配 `createDynamite` 或 `assembleProduct` 时可传 `options.feedback`。数字默认开启；`showTokenHints: false` 可隐藏数字，保留编号、排队与独立的提醒策略。`countText(text, {key, provider, model})` 只接本地可信编码器，路由未匹配时返回 `undefined`。`trustUsage({provider, model, api})` 默认未提供，只有返回 true 的计费渠道才显示即时 output 和整步差分。宿主若不能确认请求模板、工具和计量口径可比，应保持关闭。两项都无需额外模型调用。

令 `I = input + cacheRead + cacheWrite`（归一化的非缓存输入加缓存读写），`O = output`。对连续观察到、同一路由且完整配对的纯文本工具批次，`growth = I[t+1] − I[t]`，`results ≈ growth − O[t]`。要求旧投影前缀稳定。遇到替换、额外输入、缺失字段、异常总数、非正余量或明显失配时跳过；增长不足 1024 也省略。模型内部 reasoning 保留、序列化和标签开销仍会引入偏差。Force 预估线以下的余量不够容纳本组额外标记时整组省略，重新建立观测基线。

开启 Conversation 的 `sidekick` 后，体积提示仍随本次结果出现。整理建议借下一批普通纯文本工具回执投递，每份请求至多新增一条；只有本次新增的建议才参与当前判断。重开从当前路径的 artifact 恢复原位置的文字和当时省略提示的决定。调整显示设置只影响后续投递；获准的历史改写可以在受影响后缀内清理旧建议。Agent 可以忽略或只选一部分。模型不调用工具、只返回文本的路径没有这种提醒。

- **日常整理**看当前积压。后续成功的 Assistant Step 给了阅读机会，且已离开保护区的完整交互才参与。已排队、已被替代、不可见、失败的结果与四种上下文工具的回执退出候选。长参数和结果合算一次；整组不适用时仍可单独看合格结果。优先回访较老材料，其他位置按预计收益排序；列至多三个结果或一个完整组。新到的回执可以携带旧材料建议。
- **首版节奏**：待判断材料达到 8192 tokens，或至少 12 个结果合计 2048，进入 gentle。达到 24576 且占驻留材料至少 40% 时升为 firm；49152 且至少 60% 时为 urgent。保护中、待应用的材料仍占空间。同级再提醒需要显著新增积压和至少 3 个成功 Step，升级可提前至 2 步。采纳目标后停止新发相应建议，积压明显下降后重设基线。仅重复调用工具不能续期。
- **水位整理**与日常建议合并。例：`in 5 steps ~162000 / 150000; scheduled 8000; minimum 4000; sweep 54000` 表示目标 150k、预计占用 162k，本轮已安排净省约 8k。最低还差 4k；集中回落至 100k 建议再整理约 54k，包含这 4k。最低需求被覆盖后停止单独催促。缺少可操作的候选时，优先收窄下一次读取。数字是局部估算；提示本身不会提交变更或启动模型。
- **评估目标水位**。当已有可净省的变更、目标仍有上调空间，且接近日常集中应用时，Agent 可在原文仍可见的请求中收到一次预告。例如 `now ~178419 / 200000; ready ~121724; target max 217600`：当前约 178k，约 122k 已就绪且仍计入输入，目标最高可调至 217600。上限仅界定可选范围。日常整理即可继续时无须打扰用户。若不得不反复回读或拆开本应同时比对的依据，Agent 可建议用户调高目标，说明理由、建议值及额外输入成本。由用户决定；设置生效后按新目标重新规划尚未应用的变更。

## 主动变更

```ts
const receipt = await service.submitCompression({
  id: "decision-7", tags: "#12-19", replacementText: "保留修订后的决定、成立条件和必要来源。",
});
await service.flush();
console.log(await service.changes());
```

工具使用同样字段；显式选择原消息并提供 `instructions` 时走已配置 Compresser 的有限委托。工具只传 `id` 可读回原回执。复用 id 必须保持原内容与目标。`queued` 表示待应用；`applied` 表示变更已生效。若返回 `not-found`，只说明当前没有可见回执。委托结果未知时请让宿主核对原 job/attempt；`recover()` 仅接续它可以确认的固定工作。直接文本提交不运行辅助模型，也不伪造 P2–P4。

跨块选择沿来源编号解释，范围连续且包含完整原生工具交互。部分替代综合摘要会退役被相交的旧表示，回执 `residualEntryIds` 列出此前被覆盖、这次未选中而退出旧摘要的来源。一直可见的用户原话不计入这份清单。旧产物仍可检索；迟到候选不能覆盖已采纳的 Agent 范围。来源改版、导航或授权变化拒绝旧结果。

例如 `#4–6` 依次为答复、用户纠偏、答复。用 `tags: "#4-6"` 整理这段工作时，回执 `sourceEntryIds` 包含三条依据，`preservedUserIds` 标明保留的用户来源。下一次请求在原 #4 位置出现摘要，随后仍有 #5 原话，#6 省略。仅选择用户输入会被拒绝。已经被旧摘要覆盖的原文仍随该摘要处理。Anthropic 签名回复沿用原文，需要补号时在后续工具结果查地址。

### 整理已驻留的 P1

见到 `[Compaction:2]` 时，`Compaction:2` 标识整份摘要，`#2` 标识原消息。摘要已用完可提交 `ctx_reduce({"tags":"Compaction:2"})`。若调试已经结束、仍须保留一项约束，可直接提交：

```json
{"id":"keep-boundary","tags":"Compaction:2","replacementText":"重开 Session 时沿用原身份；写入结果未知时先核对原回执。"}
```

整块替代生效后，以回执的 `blockId` 定位新块，可以继续改写。也可用 `Compaction:2-3` 合并两块；区间按块编号展开，先核对实际覆盖的来源。用户纠偏、仍在使用的协作输入会分别保留，成功的纯管理组与已确认折叠的旧工具可跨过。若出现断口，按编号回读业务内容，再选择补齐或分段。遇到宿主摘要边界请分别整理。移出新块后，旧摘要和原文仍可用 `ctx_search` 定位、用 `ctx_expand` 按版本回读。仅为核对一项依据时，直接回读那一页即可。

整理 P1 时由主 Agent 自写 `replacementText` 或使用 `ctx_reduce`。同时提交 `Compaction:N` 与 `instructions` 会在启动辅助任务前被拒绝。需要委托处理原文时，显式选择原消息编号。

### 保留插件给出的 ID，移出脚本

例如 #25 是插件的结果，Call 有 `path`、`source` 等字段，Result 是下一步还要用的 ID。向 `ctx_compress` 传：

```json
{"id":"trim-7","edits":[{"resultTag":25,"mode":"replace","changes":[
  {"key":"/call/path","keep":true},{"key":"/result","keep":true}
]}]}
```

- `replace` 保留选中的当前值，把其余 String 置为 `<dynamite-holder>`。数字、布尔、null、对象键和数组结构保留。只想改一处时用 `patch`，例如 `{"key":"/call/source","value":"已写入 build.ts"}`；未提及的值沿用上次有效投影。Key 是已有值的 JSON Pointer；子树可整体 keep，只有 String 可写入 value。Result 是未附加标记的整段文本，多个文本块按换行连接。
- 同一提交可包含 1–32 个不同结果编号，每个 Pair 最多 128 项不重叠变更。单个 Edit 的 JSON 至多 64 KiB，精简投影至多 128 KiB。格式通过工具校验后，各 Pair 独立排队或拒绝。按原 `id` 查询 `edits`，逐项查看 `queued`（可能仍受保护）、`applied`、`rejected`、`conflict`、`superseded`。服务端使用 `service.editPairs({id, edits})` 和 `service.pairReceipt(id)`。
- 需要完整、连续、唯一配对、明确成功的纯文本结果组。整组 Call 的参数须为 JSON 对象（容器最多嵌套 256 层）；保留的兄弟调用也参与校验。组中含 Dynamite 管理调用、已有移出或相交替代时不能混用。组内可继续编辑其他 Pair；同一 Pair 等前一项应用后再改。历史表示保留 Assistant 正文、未选 Pair 的当前内容、原生身份和编号。原始调用及结果仍在宿主，投影不会执行工具。历史内容按引用资料处理。
- 检查脚本用 `ctx_expand({"tag":25,"key":"/call/source","tokenLimit":512})`；核对原 ID 用同一编号和 `/result`。

## 生成、应用和 Force

### 普通应用调度

每次构造请求，在原材料和同一份授权、保护范围内试算两份投影：保持现状、应用全部兼容就绪项。按材料正文与完整参数的体积差估算净收益，计入占位、替代和恢复原文的开销。占用未知时还可用有效队列权重兜底。普通调度与是否展示提醒相互独立。

1. 目标使用现有 `threshold`（默认 65%，上限 80%；可选绝对 token 数）。已声明的窗口可随同一路由上可信输入下界上调。缺窗口时不会从一次成功输入猜出比例目标。Pakka 用最近 prompt 加已知新增材料估算；未获可信趋势时只看当前。近期可比的相邻请求差分至少两份时，取最近至多五份的较低中位数，向前看 5 步。首次接入、改写、换路由后重新采样。回落目标暂取日常目标的三分之二。
   开启 Sidekick 后，预告比调度多看一步：按原速度再走一步会进入五步预测压力或提前恢复余量时，可与当次整理建议合并。没有增长样本时，只在距目标不超过两倍恢复余量时按接近程度提示。持续高位的小批等待也可在到期前一步预告。沿用普通工具回执和可用提示预算；突发越线、紧急应用、单纯搭车或没有合适回执时，照常调度，无需等人确认。
2. 已知水位、当前及预测都没有压力时，Reduce 与 Compress 持续积攒，直到有兼容改写、压力或显式应用。原文仍占用输入，不必重复排队。合并改写（Reclaim Ride）要求当前请求另有历史改写、候选净省为正、整批最早改动落在已受影响的后缀内。直接使用 `@pakka/dynamite/application-policy` 的宿主如有独立依据判定本次整段前缀失效，可给本次调用传 `prefixInvalidated: true`；仍需通过就绪与正净收益检查。普通追加、重试、计量配置变化、提示变化和猜测缓存过期都不够。
3. 首次达到目标、预计越线或接近窗口 90% 时集中应用。持续高位时，覆盖当前缺口或超过目标且净省至少 2048 即可应用；预计缺口仍按五步报告。距目标不到 1024（至多目标的 1%）时，若能恢复这段余量且净省至少 2048 或已等 3 次成功主请求，可提前应用。持续压力下，覆盖预计缺口、净省达到 `min(8192, queueThresholdTokens)` 或等满 3 次也能触发。
4. 仅在无法判断占用与目标关系时，以有效队列量或净省达到 `queueThresholdTokens`（默认 30000）、或最早就绪项再等 3 次成功主请求兜底。重复投影、状态查询和失败不推进等待。显式应用仍检查就绪、保护和应用模式。等待、趋势与容量下界按当前运行范围观察，重开重新建立；排队与应用记录持久化。

这些是可实验的预设。预测不代表 Provider 的精确计价或实际缓存命中。普通校准不会放宽发送硬限，也不主动探测容量。

### 预览与回执

用 `await service.status({ application: true })` 读取同一帧的 `application`。默认 `status()` 省略这项试算。`artifactVersion` 为字符串；`candidates` 包含就绪的后台摘要、主动摘要、Pair 编辑及全部待移出项（含保护区）；`eligible` 只算普通 Flush 可选的块、移出项及 Pair 编辑。`estimatedNetTokens` 是材料投影前减投影后的估值，正数表示节省。计数按操作分类，同一材料可能参与不同操作，不能相加估算覆盖或收益。

`await service.flush()` 返回 `ok`、`message`、`artifactVersion`、`applied`（分项计数及块 ID）和 `remaining`（按候选口径）。发生提交时为已确认版本和该批次留下的余项，零变化时为检查版本。下一次读取可能已有新工作。存储或授权未知时保留未知，按原操作核对；单次应用回执只说明本次整理。

### 配置与 Force

| 配置 | 行为 |
| --- | --- |
| `autoCompress` | 后台生成；既有默认 false。显式委托不受此开关抑制。 |
| `applicationMode: "automatic"` | 普通触发应用 Agent 队列和后台就绪 P1；关闭新的 `ctx_compress` 提交，仍可查询原回执。 |
| `applicationMode: "only-force-push"` | 默认。普通触发及 flush 只应用主动压缩和 reduce。旧保存值 `agent` 按此模式读取。 |
| `forceThresholdPercentage` | 默认 90；null 关闭额外应用；81–99 在预计请求达到窗口对应比例时，允许再应用一轮就绪后台 P1。 |
| `sidekick` | 默认 false；启用上下文整理提示。主动唤起另由宿主显式装配。 |

Force 优先使用当前请求的可信计量，缺少计量时参考本轮投影估计与最近输入用量。窗口未知时跳过比例比较。超过 Force 线仍可继续，保护区与原生调用完整性检查保持有效。

显式路由输入硬限独立于日常整理。达到硬限仍可发送。超过时先采用可用材料并重新计量。支持最终编码核对的宿主可自动裁切已托管历史，即使没有就绪材料也可移出早期完整交互。看到 `[History Cut]`，按标记和当前指令用 `ctx_search` 定位，按编号或固定版本用 `ctx_expand` 读回需要的部分。标记中的首尾编号之间可能还保留了用户纠偏或其他完整组。

工具成功后若下一步受阻，先回读原结果、检查已采用的摘要和原尝试。已采用的摘要可以与本次拒绝同时成立。只看到通用 blocked 时，核对原操作的原因与发送状态；不要再次提交原输入或重做工具。

`status.occupancy` 取最近一次有效输入用量，`tokensBefore` 在有编码计量的追加应用时取当次读数，其他路径可取上次用量或占位值。判断本次发送以对应尝试为准。普通预览只计材料；默认按字符估重，SDK 可显式设置本地 `feedback.countText`。配置路由硬限不会自动改变预览算法。

使用支持原工作核对的宿主时，先按原投递回执查工作。长列表可能只返回节选；按原 ID 复查。调整容量或切换模型后刷新资格，用原工作的新版本和唯一续行 ID 显式继续。若需授权裁切，确认仅适用于本次继续。响应丢失时只查此次续行 ID。未决、排队、证据不足时保留已核实的结果，不重试原效果。

### 版本切换

升级前保留原版本可恢复的一致冷备份，先在副本核对配置、已采用的摘要、原文和未完成工作。旧记录保留原覆盖范围。分段摘要依赖[新版持久化证明](state/persistence.md#存储与提交)；只理解整段的读者可能需要回到更大的原文投影。回退采用匹配版本与冷备份，保全并单独核对备份之后的新工作及外部效果，避免丢失新进展或重复发送。先以支持分段的版本结清或隔离未完成的分段委托。已有裁切记录时须使用理解该记录的版本；旧版可能拒绝整个产物日志。

## 检索与存储

`service.search({query, mode, limit, maxChars, tokenLimit, cursor, includeResident, kinds, role})` 返回命中附近片段、固定版本、来源关系和 UTF-16 回读坐标。`sourceGroups` 按来源关联本页命中；同源产物不作独立事实计数。`service.expand({id, version, offset, limit, tokenLimit})` 返回有界正文与 nextOffset。Agent 的 `ctx_search` 公开 `query`、`mode`、`limit`、`maxChars`、`tokenLimit`、`cursor` 和 `includeResident`；`kinds`、`role` 是服务端过滤参数。对 P1–P4 命中，展开 hit 本身会读到派生文字。要核对它的依据，从 `hit.sourceRefs` 选择原文引用，仅将其 `id`、`version` 传入 `ctx_expand`，用原文自己的坐标继续阅读。版本或索引视图变化使旧游标失效时，以原查询重新定位。

从 `hit.readHint` 选起点和预算，把 `id`、`version`、`readHint.offset`、`readHint.tokenLimit` 传给 `ctx_expand`。预计终点 `estimatedEnd` 仅用于规划；接着读请改用实际的 `nextOffset`。已知当前编号也可直接按 `tag` 读。`ctx_expand` 按当前可读材料和版本分页，搜索索引尚未覆盖该文档时也可使用。按最终工具 JSON 限制预算，`estimated` 区分估算与当前配置的计数器。工具标记和 Provider 包装另计。详见[渐进式阅读](CONTEXT-RETRIEVAL.md#当前接入)。

每次调用重验当前 scope；索引覆盖 complete 和查询 scanComplete 独立表达。覆盖不完整时，`indexing.remainingDocuments` 说明尚未完成索引的文档数，按 `indexing.action` 去掉游标重新查询可取新视图。当前默认保留并标记驻留材料；可显式关闭 includeResident。

每轮索引最多 128 个重叠片段，每次查询最多扫描 256 个候选；长正文全文分块，后台用 setImmediate 续建。精确查询最长 2048 UTF-16 units，与重叠范围配对以保证跨块匹配。超过 1 MiB 的范围按需分批构建轻量 trigram，未构建片段继续扫描。真实 P1–P4 的来源定位实验支持保留原文主排序、另用派生产物导航；完整语料的类型过滤前移仍为研究原型。

默认索引是服务持有的内存 SQLite，关闭后可重建。需要持久化时，由集成方打开专用 `DatabaseSync` 连接。在 `createDynamite(binding, { index: createContextIndex(db) })` 中传入索引，或从插件的 `contextIndex(target)` 返回对应索引；集成方管理连接关闭和文件回收。绝不使用业务 Session 数据库连接。索引内容与 checkpoint 原子提交，断点可续建。

固定宿主的 StrategyBinding.readFrame 仍物化完整轨迹；当前适配的首次抽取与源码版本核对也遍历该 frame。索引切片有界不意味着首次宿主装载有界。P1–P4 已接入当前 Conversation；Book 保持独立 Book 查询/来源服务，其正文不因引用关系继承原文权限。

## 可编程加工

`prepareCompilation({id,tags})` 返回固定 `source` 和受原来源、生命周期约束的 `submit(text)`。`compileContext(target, compiler, instructions, signal)` 执行集成方的有限加工后提交。`ContextCompiler.run` 可以组合 MAS 等公开能力；自己的调用预算、持久化身份与未知效果恢复由该加工器管理。输出成为普通待采纳的主动候选。

```ts
const target = await service.prepareCompilation({id: "compile-3", tags: "#12-19"});
await compileContext(target, myFiniteCompiler, "保留来源标识和仍有效的约束", signal);
```

`source` 是可分离的数据，submit 闭包持有原检查；序列化 source 不会取得提交权。重开后应重新取得当前授权并核对原处理回执；自动重跑由加工器的恢复契约决定。[MAS 消费用例](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/tests/mas-compiler.test.mjs)演示如何按原工作身份核对结果。

## 提示与指南

插件 `materialState(target,check)` 读取获准材料，返回 revision、needsAttention、description 和可选 taskComplete。host receipt 后等待 idle 再观察，防止把工具返回误当任务完成。settled 提示持久化，同状态去重，条件解除后可再触发。

日常与水位提示由请求投影统一生成，重开时不重放旧提示；未装配 `materialState` 时不产生 settled 整理提示。settled 提示默认也随下一次请求读取；为它显式装配 `sidekickDelivery(target,check)` 的 `submit(id,text)` 和 `receipt(id)` 才能发起 follow-up。状态先通过 CAS 取得发送资格，未知效果只核对原 id。关闭、撤权和配置变更会中止后续发布。

包附 [dynamite-memory skill](../skills/dynamite-memory/SKILL.md)。消费者按自己的运行时显式加载，根包没有 Pi 自动注册。指南按项目自身的材料管理规范工作。
