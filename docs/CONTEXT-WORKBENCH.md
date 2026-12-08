# 上下文工作台使用

`createDynamiteTools(resolve)` 提供 `ctx_reduce`、`ctx_search`、`ctx_expand`、`ctx_compress`。`createDynamiteTool` 保持兼容，只提供 reduce。直接 Host 在 bootstrap 时安装工具，resolve 返回该 Conversation 的服务；Pocket 宿主可从 `@pakka/dynamite/webui` 调用 `assembleProduct(product, options)`，将返回值交给 `startPocket`。需要已配置的 `runtime.models`；Agent facet 默认作用于 `default` profile，可通过 `options.profiles` 指定。工具必须使用宿主发出的原 invocation。

## Conversation 设置

在已装配 Dynamite 的 Conversation 打开 **⋯ → 上下文与压缩**，也可输入 `/dynamite`。设置只作用于所选 Conversation。

1. 想让 Agent 自己决定移出或替代哪些材料：在「上下文策略」将「普通水位线的应用方式」选为主动管理，点击「保存配置」。是否后台生成摘要单独选择；直接提交替代文本不需要配置压缩模型。
2. 想让后台生成并应用摘要：选择宿主允许的压缩模型，开启自动生成，普通应用模式选自动，保存。要让已有队列提前接受一次普通触发，在「工作状态」点击「应用就绪候选」。受保护的内容可能继续等待；这个操作遵守刚保存的应用模式。
3. 保存显示结果待核对时，点击「核对原保存结果」。遇到版本冲突先对照本地草稿和已保存配置，再决定采用哪份。重开同一 Conversation 后可检查已保存值。

「History Book」页签配置的是自动记史：先保存记史模型与预算，再选「从后续产物启用」。暂停或关闭自动记史会保留已发表的 Book；阅读和编辑走[独立 Book 服务](HISTORY-BOOK.md)。

## 主动变更

```ts
const receipt = await service.submitCompression({
  id: "decision-7", tags: "#12-19", replacementText: "保留修订后的决定、成立条件和必要来源。",
});
await service.flush();
console.log(await service.changes());
```

工具使用同样字段；提供 `instructions` 时走已配置 Compresser 的有限委托。工具只传 `id` 可读回原回执。复用 id 必须保持原内容与目标。`queued` 表示待应用；`applied` 表示变更已生效。若返回 `not-found`，只说明当前没有可见回执。委托结果未知时请让宿主核对原 job/attempt；`recover()` 仅接续它可以确认的固定工作。直接文本提交不运行辅助模型，也不伪造 P2–P4。

跨块选择沿来源编号解释，范围连续且包含完整原生工具交互。部分替代综合摘要会退役被相交的旧表示，未选中来源回到原文，回执列出 residualEntryIds。旧产物仍可检索；迟到候选不能覆盖已采纳的 Agent 范围。来源改版、导航或授权变化拒绝旧结果。

## 生成、应用和 Force

| 配置 | 行为 |
| --- | --- |
| `autoCompress` | 后台生成；既有默认 false。显式委托不受此开关抑制。 |
| `applicationMode: "automatic"` | 普通触发应用 Agent 队列和后台就绪 P1；保持既有默认应用行为。 |
| `applicationMode: "agent"` | 普通触发及 flush 只应用主动压缩和 reduce。 |
| `forceThresholdPercentage` | null 沿用宿主溢出处理；81–99 启用预计请求检查，允许一轮就绪后台 P1，仍超线时拒绝本次请求并说明原因。 |
| `sidekick` | 默认 false；启用上下文整理提示。主动唤起另由宿主显式装配。 |

Force 使用本轮投影文本估计与最近实际输入用量的保守开销；缺少窗口信息时明确拒绝。它不代表 provider 精确 tokenization，也不会临时制造无预算的模型调用。保护区和原生 call/result 完整性继续生效。

## 检索与存储

`service.search({query, mode, limit, maxChars, cursor, includeResident, kinds, role})` 返回命中附近片段、固定版本、来源关系和 UTF-16 回读坐标。`sourceGroups` 按来源关联本页命中；同源产物不作独立事实计数。`service.expand({id, version, offset, limit})` 返回有界正文与 nextOffset。Agent 的 `ctx_search` 公开 `query`、`mode`、`limit`、`maxChars`、`cursor` 和 `includeResident`；`kinds`、`role` 是服务端过滤参数。对 P1–P4 命中，展开 hit 本身会读到派生文字。要核对它的依据，从 `hit.sourceRefs` 选择原文引用，仅将其 `id`、`version` 传入 `ctx_expand`，用原文自己的坐标继续阅读。版本或索引视图变化使旧游标失效时，以原查询重新定位。

每次调用重验当前 scope；索引覆盖 complete 和查询 scanComplete 独立表达。当前默认保留并标记驻留材料；可显式关闭 includeResident。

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

插件 `materialState(target,check)` 读取获准材料，返回 revision、needsAttention、description 和可选 taskComplete。host receipt 后等待 idle 再观察，防止把工具返回误当任务完成。阈值提示与 settled 提示分别持久化；同状态去重，条件解除后可再触发。

阈值提示随请求被动投递；未装配 `materialState` 时不产生 settled 整理提示。settled 提示默认也随下一次请求读取；为它显式装配 `sidekickDelivery(target,check)` 的 `submit(id,text)` 和 `receipt(id)` 才能发起 follow-up。状态先通过 CAS 取得发送资格，未知效果只核对原 id。关闭、撤权和配置变更会中止后续发布。

包附 [dynamite-memory skill](../skills/dynamite-memory/SKILL.md)。消费者按自己的运行时显式加载，根包没有 Pi 自动注册。指南按项目自身的材料管理规范工作。
