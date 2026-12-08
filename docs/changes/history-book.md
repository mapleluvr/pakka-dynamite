# History Book 形成与实施

## 2026-11-12：Memo 消费适配归位

用户明确各 package 的 provide-as-is 能力边界，并指定先处理 Memo。现有 Book 公开能力足以支持此消费：书库身份、分享策略、Memo 字段及导航由 `@pakka/memo/dynamite` 管理，Dynamite 移除原 `createHistorySourceProvider` 导出、实现和所属适配测试，不新增下游专属接口。原文件与旧构建输出已在本地保全，新的标准构建和归档不含该模块。独立 Book 以及 Memo/实际 Book/MAS 组合消费通过。

state 明确正文、图与已保存引用按对象自身授权，实际回源再检查目标。此前审查中“所有被引用目标均须有读权”的假设不继续作为产品要求；Book 本体的连带授权/可用性实现尚待下一切片修正。本次未改变 Book 核心、Historian 执行或持久化机制，也未将历史 BLOCK 和宿主进程异常改记为通过。

## 2026-11-12：Book 自身授权与发布整改

全仓问题收集确认 A-1 是 Dynamite 自身对象契约缺陷，用户授权整改。普通 Book 正文、图、保存引用和补注现按 Book 自身权限发布；真正回源仍检查目标对象、固定版本和当前权限。来源键摘要与不可变版本根一并保存，查询或移除旧索引不重新访问目标；未装配解析端口时的空快照也保留，后来装配端口不把旧版本重新绑定到目标。原文后续失权或不可用、索引替换、重开和编码预算均有独立回归。

同轮 A-5 补齐 `Historian.status()` 公共层最后一次 await 后的自身读权复查；宿主 `HistoricalWork.lookup()` 由 Agent 修正。此轮没有改写 Historian 执行、退休、原请求核对或存储所有权。既有授权回归按当前对象契约改写：引用元数据可读与实际目标正文被拒绝分别断言，Book 本体失权仍拒绝。固定版本、分页身份与最终发布保护继续保留。

此前“尚待下一切片”描述 Memo 适配迁移时点。此轮 Book 与历史状态整改在跨仓复审中被确认；宿主后续 RSI 局部修正完成八阶段 `4f134eb3`，双方 OK with notes、无分歧。独立 Book 与真实 Compresser→Historian→Book→Patchouli 固定归档消费通过，重开无新增请求；Dynamite 完整 417 项与格式后 31 项分别记录，不能把局部结果替代新全量。固定环境、范围和证据包整体 hash 见[本仓验证摘要](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/docs/verification/REVIEWED-PUBLICATION.md)。产品源码保持审查字节，尚未提交/推送；旧 review 和 Windows 全量失败不改记为通过。

## 2026-11-26：固定宿主集成配对

`pairing.json` 与 npm 锁文件共同固定 `Pakka 7a32904` 的 Agent 归档（Durable `1.4.0-pakka.4`）。先前使用 Durable `1.4.0-pakka.3` 的开发配对原样保存在 `integrations/pakka/0.5.0-history-trial-pairing.json`。两代归档沿用包版本；复现时使用提交及归档摘要区分。`strategy.runtimeSourceCommit` 标识 Book 运行代码的来源，最终打包提交和产物摘要随各自验证结果单列。

## 2026-11-26：集成复审后的材料授权

`createHistorian` 将绑定来源的目标授权接到现有 Book 检查和宿主请求 guard。显式同权仍可使用旧位置格式；分权在回源时核对固定产物与实际 archive entry/version，发送前从原提示识别实际材料，不要求读取仅作为引文的正文。旧计划无需改字段、身份或预算。安装组合与旧短位置的迁移见[使用指南](../HISTORY-BOOK.md)；旧配对证据不代表修订后归档已通过交付复核。

## 2026-11-28：dev 集成配对

[原仓 PR #1 的公开合入记录](https://github.com/mapleluvr/pakka-dynamite/commit/6c95b2e6ec503715fd85440a8aa858e1603504d6) 的独立复审核对了 Book 回源及原生首次、修正请求的材料授权。开发锁仍固定 `7a32904` 的 Agent；[Pakka #19](https://github.com/mapleluvr/pakka/pull/19) 合入当前宿主时另从含 #21 的 `dev` 构建 Agent。两项安装验证按实际归档区分，见仓库内 `docs/verification/HISTORY-BOOK-DEV-INTEGRATION.md`；不更换开发锁或重新归属旧验证结果。

## 2026-12-01：独立安装检查回归领域仓库

配合 Pakka PR #27 退出旧 integrations 工程目录，将独立 Book fixture 与 standalone 检查从固定 Pakka `7f4bd2e` 迁至 `tests/installed`，新增本仓 `smoke:history` 入口。Memo 专属来源与图书馆断言留在 Memo consumer。产品源码、默认插件归档和原开发配对不变；本次独立安装及 73 项集成回归结果见 [验证摘要](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/docs/verification/INSTALLED-HISTORY.md)。

## 原设计与审查形成

2026-11-10 用户批准 Historian/History Book opt-in 方案。用户明确 History Book 属于 Dynamite，普通 Agent 可直接查询、使用和编辑；Memo 的 Patchouli 研究产物并形成图书馆知识。每 Book 串行、每批独立原生 Conversation 与双域原结果核对承接现有 Compresser 机制；新的持久读取避免整体 journal/frame 物化。

当前预期见 [history-book](../state/history-book.md)。完整跨仓形成记录由宿主的归档承接：
[proposal](https://github.com/mapleluvr/pakka/blob/5a5df82b5c16f457bf24c7bf98408c5f79e6b40b/openspec/changes/archive/2026-12-01-add-history-book/proposal.md)、
[design](https://github.com/mapleluvr/pakka/blob/5a5df82b5c16f457bf24c7bf98408c5f79e6b40b/openspec/changes/archive/2026-12-01-add-history-book/design.md)、
[tasks](https://github.com/mapleluvr/pakka/blob/5a5df82b5c16f457bf24c7bf98408c5f79e6b40b/openspec/changes/archive/2026-12-01-add-history-book/tasks.md)、
[delta spec](https://github.com/mapleluvr/pakka/blob/5a5df82b5c16f457bf24c7bf98408c5f79e6b40b/openspec/changes/archive/2026-12-01-add-history-book/specs/history-book/spec.md)。
已有契约见 [persistence](../state/persistence.md) 与 [artifacts](../state/artifacts.md)。

实施基线为成功 fetch 的 e074c14，宿主为 dev cc1cdd8。当时计划位于 docs/.temp；采用的边界现由 state 与宿主归档完整承接，原设计中的 Memo 适配和引用连带授权以本记录后续纠偏为准。过期设计稿退场；独立语义效果评估与 Agentic 扩读仍按[研究说明](https://github.com/mapleluvr/pakka-dynamite/blob/3b2a2a8b205d859a05ef1815b6f758c8e831e955/docs/dynamite-design-notes.md)另行定范围与预算。固定验收与证据身份保留在 verification。两轮独立交叉审查促成退休终态、补注身份与版本范围授权、首次读取停机、来源预算及初始化清理修正；随后将祖先证据读集带到最外层发布点，并为外部来源续页绑定原窗口的有序引用指纹。受控读取屏障、换序与只移除最终复查的局部负对照分别保留独立缺陷检测能力。补查还复现 Book 公共异步包装层及来源目录、实体和搜索结果的发布间隙；共同返回层在末次 await 后授权，元数据页按固定版本收集实体证据并分窗口同步复查。

第三轮已完成的两份首轮意见继续指出：Source 的末次读集遗漏返回子引用，原生工具新增 await 后只检查 invocation 而未保留 Book 自定义权限。真实原生调用在 scope 仍有效时泄露正文和摘要；已提交编辑还会在最终撤权后报告成功。由此将机制收敛为 `checkPublication(result)`：每个 Client 以弱键绑定原冻结结果与原操作的同步权限校验，保留固定引用而不另存正文；Source 和原生工具把它带到最终发布点。Source 只保留终点页与所发布元数据的结果校验，祖先仍检查实际路径；未选中的中间兄弟来源撤权对照保证没有把临时导航页全部纳入叶发布授权。读取拒绝、已提交写入 unknown、原回执核对、对象身份拒绝及最后检查删除负对照各自有独立运行断言。
