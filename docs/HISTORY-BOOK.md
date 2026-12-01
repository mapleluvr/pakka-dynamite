# History Book：独立使用与自动记史

History Book 属于 Dynamite。普通 Agent 可以直接检索、读取、展开和修订它，服务不需要安装 Memo，也不需要启动 Historian。Memo 将它作为一个外部知识来源；Patchouli 的研究发表仍进入独立图书馆。

## 独立 Book

安装回归从本仓运行 `npm run smoke:history -- <agent.tgz> <dynamite.tgz>`；它在仓外只安装这两个公开包，验证生产、读取、编辑、补注与原 Session 重开，断言未安装 Memo。组合适配由 Memo 自身的 consumer/history 维护。

安装固定配对的 `@pakka/agent` 和 `@pakka/dynamite` 后运行 `node node_modules/@pakka/dynamite/examples/history-book.mjs`。示例使用一次性目录，只验证编辑、补注、旧版本和原 Session 重开，不提交模型输入。

宿主在原业务 Runtime 上装配服务：

```ts
import { createHistoryBookService } from "@pakka/dynamite";

const book = createHistoryBookService({
  records: runtime.records({ namespace: "history-books" }),
  source: {
    sessionId: source.sessionId,
    conversationId: source.conversationId,
    namespace: strategyId,
  },
  check: (actorId, action, source) =>
    checkCurrentBookPermission(actorId, action, source),
  // Validate new citations at admission; check actual target reads when resolving source().
  // Reading already saved Book content does not call these ports.
  checkEvidence: (actorId, ref) => checkCurrentEvidencePermission(actorId, ref),
  validateEvidence: (actorId, ref) => resolveExactEvidence(actorId, ref),
});
const client = book.connect({ id: actorId, check: checkCurrentActor });
const first = await client.list({ limit: 16 }); // 空 Book 返回 revision: 0, items: []
```

`source` 是 Book 的持久身份；宿主为它选择固定业务 namespace。Actor 的 `check` 与服务授权一起运行，不能把外部请求中的角色字段当作授权。只有未创建的 Book 返回 revision 0；读取已发布旧版本必须传明确的正整数修订。

| 操作                                           | 语义                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------- |
| `open(revision?)`、`observe()`                 | 小型 Book 头；补注有独立变化水位                                     |
| `list`、`search`、`related`                    | 固定版本的有界目录、字面检索、来源重叠候选                           |
| `read({revision,id})`、`expand`                | 按需实体与立即关联节点；展开继续分页                                 |
| `source({ref,offset,limit})`                   | 固定来源的 JSON 文本范围及后续来源引用；offset 按 Unicode code point |
| `checkPublication(result)`                     | 在最终同步发布点复查同一 Client 原冻结结果；按实际对象核验原操作权限 |
| `checkEvidence(refs)`                          | 最多 64 个已解析引用的同步发布授权复查；不读取或写入正文             |
| `edit({requestId,baseRevision,title,changes})` | 原子发布新根、修订事实和原请求回执                                   |
| `annotate`、`annotations`                      | 绑定某个原版本的后来补注；不推进 Book 修订                           |
| `history`、`receipt(requestId)`                | 固定上界的修订史、当前 Actor 的原写入结果                            |

Book 的正文、目录、检索、展开、已保存引用和补注只核验 Book 自身权限，引用目标后来撤权或不可用不会阻断这些产物读取。统一返回包装层在最后一次 await 后同步复查实际对象，并将校验绑定到原冻结结果。真正调用 `source` 读取目标正文时，才核验该目标、固定版本及当前权限；响应中的子引用只是目标已保存的元数据，不授予子目标读权，也不以子目标撤权拒绝父对象。下游沿路径读取过的祖先和终点分别保留实际对象授权；未读取的兄弟与子目标不加入读集。来源适配器和原生工具在自己的最后一次 await 后调用原结果的 `checkPublication`。

继续使用返回的 cursor，空页也可能仍有 cursor。游标绑定 Book、Actor、版本和查询；不要改写游标或把当前版本代入旧页。`related` 使用每版不可变来源倒排索引。发布时将引用的来源键摘要一并保存到 Book；未装配可选 `evidenceKeys` 的空键快照同样保存，后来增加端口不会重新解释旧索引。对已有引用的查询及移除旧引用无需重新访问目标资料；索引元数据只保存有界摘要，不保存大段来源键正文。新查询若确实需要解析尚未保存的来源键，才按实际解析对象授权。跨来源键可重复出现同一实体，调用方按 ID 去重；材料重叠不证明节点同一、因果或任务完成。

`edit` 使用 `put` 完整替换指定实体，保留其他实体。每个实体有 `id/kind/title/text/sources/links`；kind 可为 chapter、node、edge、note、clue、unresolved。链接必须指向本版存在的实体。后来的补注绑定指定 Book 版本，已保存正文和引用按 Book 自身授权；新增引用仍按提交时的引用准入契约验证。`conflict` 表示基版或请求参数冲突；`unknown` 需要按原 requestId 查回结果，不应换 ID 自动重试。

`createHistoryTools({resolve})` 生成 `history_*` 原生工具。`resolve` 使用 `bindHistoryInvocation({runtime,source,service,actor},scope)` 绑定当前原生调用；scope 过期或被伪造时拒绝。不要把未受当前 invocation 限制的服务直接暴露给模型。

## 显式 Historian

宿主配置允许的 `inference.models/policies` 后，可以创建一个长期服务控制器：

```ts
import { createHistorianSession } from "@pakka/agent";
import { createHistorian } from "@pakka/dynamite";

let native;
const historian = createHistorian({
  runtime,
  source,
  strategyId,
  namespace: "history-books",
  actor: { id: "historian", check: checkCurrentHistorian },
  check: (actorId, action) => checkCurrentHistoryPermission(actorId, action),
  checkEvidence(actorId, target) {
    if (target.kind === "artifact") {
      requireArtifactRead(actorId, source, strategyId, target.artifactId, target.version);
    } else {
      requireArchivedEntryRead(actorId, source, target.entryId, target.contentVersion);
    }
  },
  modelKey: "history",
  maxCalls: 3,
  maxAttempts: 100,
  openSession: async () =>
    (native ??= await createHistorianSession({
      storageDir: historianDirectory,
      toolCallingTolerance: 2,
      unresolvedErrorTolerance: 2,
    })),
});
// Construction/status/Book access do not create native execution resources.
await historian.enable({ from: "future" });
historian.start(); // Explicitly begin periodic bounded processing.
// Or explicitly process at most one finite batch: await historian.pump().
await historian.stop();
await historian.close();
await native?.close(); // Bootstrap owns the shared native container.
```

同一个 Book 在同一 Runtime 上只能有一个控制器。它的 `book` 就是上面的独立 Book 服务，停止自动执行后仍可获准读取与编辑。多个不同 Book 可共享同一个独立 Historian Session，但每个有限工作使用自己的原生 Conversation；不要混用 Compresser Session。

`check` 管 Book 和控制器的当前操作；`checkEvidence` 对绑定来源中的实际材料另外作同步决定：成功不返回值，拒绝则抛错。artifact 以 Book 使用的 `artifactId/version` 定位，可带 `locator`；archive-entry 使用固定 `entryId/contentVersion`。读取原文同时需要其定位产物与实际 archive 版本的许可。普通章节和已保存引文不触发这些目标检查。省略 `checkEvidence` 不授予材料读权，仍可操作无须解析材料的 Book 内容。

**整来源同权部署**可显式设 `checkEvidence: "source-read"`，让每个目标继续使用当前 `check(actorId,"read")`。旧的 uniform-only Dynamite 归档没有目标回调，不能通过向它传入新字段获得分权保证；分权部署须固定包含新实现的 Dynamite 归档。Agent 不需升级。原同权宿主升级 Dynamite 时应显式选择同权，而不是让省略选项默许读取。

分权部署在返回的原文 locator 中同时固定位置及 archive 身份，实际读取时再与固定产物中的位置核对；这样最终同步复查不查库、不缓存正文。旧短位置在显式同权模式保持原样。由同权切换为分权时，Book 中的旧引文仍按原样可读，但不能仅凭旧短位置批准某条原文：从同一固定父产物的来源页重新取带身份的位置，按需重取下游导航地址；不要把原存储或既有回执迁成新版本。

启用方式必须明确选择：

- `future`：从当前产物水位之后处理；已停用区间不隐式回填。
- `catch-up`：保留输入位置和原未完成工作，按原身份继续核对。
- `backfill`：同时指定 `afterVersion/through`，只处理固定区间；已确认消费的同一 bundle 不重复生成。

`pause()` 保留进度，`disable()` 结束自动执行区间。每次执行在首次异步状态读取前建立取消信号；此时调用暂停或停止也能阻止新请求。普通重开只恢复可读数据；重新执行仍需 `pump/start` 和当前权限。控制器按持久产物流补扫，不依赖通知必达。P1-only 输入区间被记录并跳过，只有真实的 verified 结构化 P2/P3/P4 bundle 进入模型读取集。

每批保存精确产物引用、Book 基版、候选读取集、提示和输出 schema，再以 CAS 取得执行资格。每次新请求（含原 child 的有限修正）通过宿主的请求 guard 复查执行许可、Book 读权和提示中实际展开的每个产物。仅在既有章节中作引文的原文不因此成为模型读集。重开从原固定提示的 `batch` 核对发送材料，无新增 plan 字段或重新生成；缺少可核对材料时不发送。默认每批最多 8 个产物，先查来源重叠，再补充少量导航上下文，总计最多 16 个既有实体。模型给出完整变更候选；确定性代码检查 schema、来源、命名空间、图链接及预算。它不把字面相同当作语义校验。

Book 新版本、输入 checkpoint、工作完成、原结果采纳回执和已消费 bundle 指纹同事务确认。Agent 编辑抢先提交时，旧候选保留并返回 blocked。管理者可通过 `resolve({requestId,workId,action:"rebase",reason,acknowledgeUnknown:false})` 退休已知候选，再按新基版形成新有限工作。原结果未知时不能 rebase；先查原 child，仍不可确认时只能保留阻塞，或用 `action:"skip",acknowledgeUnknown:true` 明确记录缺口。跳过不退款、不删除旧执行史；业务确认与原生活跃目录清理通过稳定身份恢复。

`maxAttempts` 是显式授权的累计请求额度，重开不归零。完成工作退出活跃索引，累计 Book/历史数量没有寿命上限。单个数据、响应、事务、读取集及未完成工作的预算仍有效。

## 回源与下游消费

自动记史生成的 `sources` 保留固定 artifact 版本，`source` 可先展开局部图，再获得原 entry/contentVersion 的范围引用。原 archive 保存的消息可在当前投影编辑后读回；无法恢复的 effective 版本或超过单对象读取预算的内容返回 unavailable，不能用当前文本冒充旧版本。普通读取不会运行两个生产者。

Dynamite 原样提供 Book、固定版本、来源引用与获准回源能力，不拥有图书馆身份、分享策略或 Memo 格式。Memo 的来源适配位于其自身的 `@pakka/memo/dynamite` 入口；宿主传入公开 Book 服务，再在 Memo 中配置书库与来源。其他下游也通过这些通用能力自行适配，不需要访问内部状态。

自定义异步消费端应保留原 Book 结果，在最终同步发布前调用 `client.checkPublication(result)`；调用后若再次 await，发布前必须重查。它只接受同一 Client 产生的原冻结对象，复制、序列化后重建或其他 Client 的对象返回 `invalid`。空回执 `null` 使用本 Client 已取得的回执查询授权。校验只保留固定引用与权限检查，不另存正文、不读取 SQL、不提交事务，也不授予执行资格。读权丢失返回 `denied`；已经提交的编辑或补注丢失发布权限返回 `unknown`，继续用原 requestId 查回回执。

`client.checkEvidence(resolvedRefs)` 供已经解析的有界路径单独复查当前读权，每次至多 64 个引用；它不替代原 Book 结果的操作授权与读集校验。原生工具在 dispatch 和 Promise.race 之后，同时检查当前 invocation 和原结果，随后同步序列化。

Patchouli 要改 Book 时调用 Dynamite 工具，要发表研究知识时调用 Memo 工具；两次操作分别检查授权并分别保存回执。宿主仓库的 `packages/memo/consumer/history/history-library.mjs` 使用真实 Compresser/Historian/MAS/工具协议演示这条链，确定性本地模型仅用于验证机械消费，不代表自由语义质量评估。

## 资源边界

Book 单次编辑至多 16 个实体、变更正文编码合计 256 KiB，单实体 96 KiB；普通页至多 64 项、256 KiB。来源索引每次实体解析至多 512 个唯一键，查询每页有界扫描，过大读取集显式拒绝。Historian 默认输入材料预算 64 KiB，完整编码后的原生计划最多 96 KiB，并预留结果记录容量；局部内容过大时应降低批量或缩小显式工作范围。

原 entry 读取先查 archive header，单对象上限 1 MiB，返回每页至多 16,384 个 code point。文档和原文缓存按操作释放；内存测量必须让出事件循环，不能把 WeakRef 在同一任务里的暂时存活误判为长期驻留，也不能把 GC 后 heap 等同于 RSS。

状态契约见 [History Book state](state/history-book.md)，执行与固定验证见 [变更记录](changes/history-book.md)。
