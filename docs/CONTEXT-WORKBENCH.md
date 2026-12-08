# 上下文工作台使用

`createDynamiteTools(resolve)` 提供 `ctx_reduce`、`ctx_search`、`ctx_expand`、`ctx_compress`。`createDynamiteTool` 保持兼容，只提供 reduce。直接 Host 在 bootstrap 时安装工具，resolve 返回该 Conversation 的服务；产品使用 `assembleProduct` 自动装配按调用 scope 选择服务的 Agent facet。工具必须使用宿主发出的原 invocation。

## 主动变更

```ts
const receipt = await service.submitCompression({
  id: "decision-7", tags: "#12-19", replacementText: "保留修订后的决定、成立条件和必要来源。",
});
await service.flush();
console.log(await service.changes());
```

工具使用同样字段；提供 `instructions` 时走已配置 Compresser 的有限委托。工具只传 `id` 可读回原回执。复用 id 必须保持原内容与目标；取消或未知结果经原 job/attempt 核对与 `recover()` 恢复。直接文本提交不运行辅助模型，也不伪造 P2–P4。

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

`service.search({query, mode, limit, maxChars, cursor, includeResident, kinds, role})` 返回命中附近片段、固定版本、来源关系和 UTF-16 回读坐标。`sourceGroups` 按来源关联本页命中；同源产物不作独立事实计数。`service.expand({id, version, offset, limit})` 返回有界正文与 nextOffset。每次调用重验当前 scope；索引覆盖 complete 和查询 scanComplete 独立表达。当前默认保留并标记驻留材料；可显式关闭 includeResident。

每轮索引最多 128 个重叠片段，每次查询最多扫描 256 个候选；长正文全文分块，后台用 setImmediate 续建。精确查询最长 2048 UTF-16 units，与重叠范围配对以保证跨块匹配。超过 1 MiB 的范围按需分批构建轻量 trigram，未构建片段继续扫描。真实 P1–P4 的来源定位实验支持保留原文主排序、另用派生产物导航；完整语料的类型过滤前移仍为研究原型。

默认索引是服务持有的内存 SQLite，关闭后可重建。持久化时由集成方提供专用 `DatabaseSync` 并调用 `createContextIndex(db)`，传入 `createDynamite({index})` 或插件 `contextIndex(target)`；集成方管理连接关闭和文件回收。绝不使用业务 Session 数据库连接。索引内容与 checkpoint 原子提交，断点可续建。

固定宿主的 StrategyBinding.readFrame 仍物化完整轨迹；当前适配的首次抽取与源码版本核对也遍历该 frame。索引切片有界不意味着首次宿主装载有界。P1–P4 已接入当前 Conversation；Book 保持独立 Book 查询/来源服务，其正文不因引用关系继承原文权限。

## 可编程加工

`prepareCompilation({id,tags})` 返回固定 `source` 和受原来源、生命周期约束的 `submit(text)`。`compileContext(target, compiler, instructions, signal)` 执行集成方的有限加工后提交。`ContextCompiler.run` 可以组合 MAS 等公开能力；自己的调用预算、持久化身份与未知效果恢复由该加工器管理。输出成为普通待采纳的主动候选。

```ts
const target = await service.prepareCompilation({id: "compile-3", tags: "#12-19"});
await compileContext(target, myFiniteCompiler, "保留来源标识和仍有效的约束", signal);
```

`source` 是可分离的数据，submit 闭包持有原检查；序列化 source 不会取得提交权。重开后应重新取得当前授权并核对原处理回执；自动重跑由加工器的恢复契约决定。独立消费示例见 `tests/mas-compiler.test.mjs`。

## 提示与指南

插件 `materialState(target,check)` 读取获准材料，返回 revision、needsAttention、description 和可选 taskComplete。host receipt 后等待 idle 再观察，防止把工具返回误当任务完成。阈值提示与 settled 提示分别持久化；同状态去重，条件解除后可再触发。

默认提示进入下一次请求；`sidekickDelivery(target,check)` 可提供 `submit(id,text)` 和 `receipt(id)`，显式接入 follow-up。状态先通过 CAS 取得发送资格，未知效果只核对原 id。关闭、撤权和配置变更会中止后续发布。

包附 [dynamite-memory skill](../skills/dynamite-memory/SKILL.md)。消费者按自己的运行时显式加载，根包没有 Pi 自动注册。指南按项目自身的材料管理规范工作。
