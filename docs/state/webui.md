# Dynamite WebUI 插件

Dynamite 在自身 package 的 `@pakka/dynamite/webui` 入口提供 Backend、React 页面、manifest 和可信产品装配。宿主通过通用 Conversation 生命周期、模型目录和 RuntimeRecords 提供能力；配置、运行策略、记史装配与页面都由本仓维护。

WebUI 声明采用 UI API 2（`react19-astryx0.7.15`），填写用途、发布方、声明来源、交互说明与能力用途；提供对话内常驻状态胶囊（`residents: indicator`）、由宿主承载的上下文检查器（`pane`，`slot: "panel"`，`scope: "conversation"`，支持一键展开至完整工作台并预选该 Conversation）、应用级 6 分区完整工作台（`workbench`，`slot: "page"`，`scope: "app"`，带按当前 actor 授权过滤的 Conversation 选择器，涵盖总览与驻留、工作状态、检索与回读、产物 P1–P4、History Book、策略与模型）以及对话级设置页（`configuration`，`slot: "settings"`，继续响应 `/dynamite` 命令）。显式向 Conversation 三点菜单登记「上下文检查器」「上下文工作台」「上下文与压缩设置」，向左侧工作台栏登记「Dynamite 上下文工作台」。页面、服务、策略与 History Book 装配由本包维护；实例级插件管理只介绍能力并引导选择原对话。

胶囊默认放在单行输入区上方。点按或键盘激活打开对应 Conversation 的检查器；拖动只调整本地显示位置，取消拖动可回到原位。聚焦后方向键微调，Home 归位。窗口缩小或显示内容变宽时胶囊保持可取回。位置属于当前视图，独立于原对话的策略与操作回执。

配置绑定原 Session 和 Conversation，采用版本条件保存。服务授权使用宿主 `people.resourceId(target)` 返回的完整资源身份，读写、回执与工作操作均保持原 Session 范围；不同 Session 中相同的原生 Conversation ID 不共享权限。页面读取和原回执查询不执行压缩或记史；保存后的运行时应用按版本串行化，旧回执不能恢复旧配置。应用失败保留原保存身份，通过显式 reconcile 应用当前已保存版本。确定的字段错误、模型不可用与版本冲突允许继续编辑；未知结果先核对。

每个新建、重开或配置变更后的 Conversation 在接纳输入前恢复策略。同一 Host 上复用插件的 principal 连接；配置切换释放旧策略与服务后，按新的 incarnation 重新绑定，旧页面绑定拒绝继续使用，原配置与请求回执仍按持久身份读取。默认关闭后台摘要生成和 Historian 自动记史，默认 `applicationMode: "only-force-push"`、`forceThresholdPercentage: 90`；用户可按单 Conversation 独立配置阈值、保留尾部、压缩模型、格式、模型尝试顺序和摘要要求，也可切回 `automatic`（切回时关闭新的 `ctx_compress` 提交，仅保留按 `id` 查询回执）。个人模式选已配置且可用的模型；协作模式只在管理员明确设置 modelKeys 时限制。模型目录按搜索词有界返回。

只读模型动作（`conversations`、`view`、`projection`、`changes`、`search`、`expand`、`artifacts`、`book-status`、`book-list`、`book-entity`、`book-source`）全部执行零模型调用并在 `await` 前后复验当前授权与 incarnation，返回严格有界载荷。`search` 将原文命中（`sourceGroups`）与 P1–P4 衍生导航（`derivedNav`）分栏返回并显式报告 `indexComplete` 与 `scanComplete`；`projection` 附带 Sidekick 只读 `current()` 状态；History Book 在停用自动记史后仍可只读浏览已发表版本，且 `book-source` 保持独立于 Book 正文的来源鉴权（返回 `ok` / `forbidden` / `unloaded` / `unavailable`，不因单条受限阻断 Book 阅读）。

页面控件统一使用宿主共享 Astryx 0.7.15 组件（`Switch`、`Selector`、`TextInput`、`TextArea`、`Dialog`），以 Astryx `Dialog` 替代原生 `window.confirm`。本机编辑草稿与待核对 `requestId` 保存在 `sessionStorage`（按 `personId + sessionId + conversationId` 隔离，不存凭据/令牌）；未知结果锁定重复写入并执行有界退避只读核对（`0.8 / 1.6 / 3.2 / 6.4s`，30s 上限），版本冲突提供含 `history` 在内的结构化字段 Diff 表。上下文策略页分别配置后台生成、普通应用模式、可选 Force 比例与整理提示；空 Force 值表示未启用。产品装配提供按原 invocation scope 路由的四个上下文工具（默认 `default` profile，支持 `options.profiles`）与被动阈值提示。settled 整理另需 `materialState`；由这类提示主动发起后续 turn 还需 `sidekickDelivery`；拆权来源回读可传入可选 `options.checkEvidence`。

独立重试从原材料重新生成；连续纠错依赖宿主显式提供的 Compresser Session。两种方式均可提供结构化产物。页面显示真实装配模式。

History Book 独立于 Memo，配置记史模型与现有 Historian 预算后，可从后续产物启用、暂停或关闭。关闭保留已发表 Book。模型配置使用公开 Runtime 模型服务，插件不取得 API key 或原生 registry。

## 从原对话核对整理

从原 Conversation 的「上下文与压缩设置」或 `/dynamite` 打开设置，也可以经状态胶囊、检查器展开至完整工作台。两条路径都在「工作状态」核对原工作和回源，并共用策略、草稿和原请求核对。进入、刷新和返回固定原资源，绑定校验 Session、Conversation、key、profile 和 incarnation。模型搜索的前 128 项上限只约束模型列表。无权、未加载或原绑定过期时保留原目标，禁止代选。

- **操作前**，有普通应用预览时，按同一整理版本展示主动/后台摘要、工具编辑、排队精简与本次可应用的分项计数。排队精简包含受保护项。净量只估算材料增减，缺少预览保留能取得的工作状态和策略说明。按当前策略应用走普通 `flush`，主动管理会保留后台摘要；Force 沿原触发条件执行。生成新摘要依赖已启用的策略与自动生成设置，另行确认模型调用。
- **操作后**，`view`、`run` 使用 action v2。后者返回原目标、操作种类和该次结果，`flush` 透传 `ok` 与说明（最多 4096 字符）；服务报告了整理版本、本次采纳和剩余时一并返回，摘要块编号最多展示前 128 个，计数保持完整。零变化、部分应用、已应用和结果待核对分别呈现。后续刷新独立进行；失败时保留已确认回执、标出上次预览，直到刷新后再据预览操作。
- **结果未知**，按本人、原对话、原 action 和客户端 requestId 查询 `operationByRequest`。页面按用户与持久对话身份分隔草稿、待核对请求和最近应用的查询身份。同一浏览器标签页重开时按原绑定查回执，发布受当前授权约束。查询不会重放操作；同类待核对操作避免重复发起。配置若只确认写入，则用宿主 operation.id 查业务回执；应用当前已保存配置需显式确认。旧版无用户归属的草稿原地保留，核对旧保存只使用原请求身份和版本。
- **输入与后续生成**，有界检查原目标最近输入（最多 32 条、64 KiB）和观察版本。直连 Host 时按同一订阅内的 committed 输入、分支和条目匹配 generation；Pocket 路径用本人首批输入历史的同目标、同条目 `unanswered/blocked`。普通 blocked 只说明生成受阻。容量原因仅采用明确的 Dynamite 归因；输入占用是最近有用量报告的请求，不能解释受阻这一跳。后续请求是否采用、实际发送、工具效果、匹配回复与原工作续行资格分别需要对应证据；证据缺失、换代或观察变化时保留未知。用户仍可核对原对话和调整获准的策略。仅有上述输入证据时不提供续行。

## 从工具后的停点继续

在原对话「工作状态」中，先判读这项工作，再按需核对输入、工具和每次主模型尝试。以下动作依赖配套插件按 Conversation 声明的 v1 能力：

- **核对工作**（`primary-work`）按原工作、输入回执或继续请求查询；查看最新工作是独立选择。工作状态、整理回执、投影版本、分支已裁切范围和发送证据分别呈现。预算预留不能证明已发。确定本地拒绝、服务商拒绝、收到匹配响应与未决尝试分别说明；前序未决时末次拒绝也不能放行。只有同一请求、明确联合超限且可关联重试的输出参数下降，才说明缩小输出。展示节选时按已列和未列数量合计并标明缺行，资格与未决状态按完整工作判断。
- **查阅原文**（`history-source`）只读原分支，按版本、编号和 UTF-16 偏移读一段，前后翻页都重新核对；收起清除正文并返回原触发点。累计裁切只影响出站投影，范围不全时显式说明。最近裁切与特定尝试的关联须同时匹配主请求与采用身份。编号缺失、版本变化或撤权时停止该次读取；新版本需重新核对。原文、工作与设置独立降级，缺尝试记录仍可查获准原文，缺设置时只读，缺插件动作时保留既有配置、整理回执和原对话返回路径。
- **显式继续**（`continue-primary`）仅在原目标、当前权限与宿主资格同时明确，工作无未决、无不完整工具组、设置已确认时提供。先只读复核原工作，再由用户确认当前版本，授权裁切时单列一次性范围及调用成本。沿用原输入与已完成工具结果；续行与恢复整理分别操作。确认后按工作版本和新的继续请求 ID 提交一次。只有明确授权的本次续行携带 `cut: true`。Force、刷新、查看历史和查询都不授予裁切权。
- **查回**：本标签页按本人和原目标隔离，仅保存工作号、继续请求号与确认时的工作版本，不存正文、凭据或裁切授权。回包丢失、重开或手动核对时仅用两个原编号只读查询；无法保存时提示就地核对。查空、节选未列和其他请求成功都保留原票。仅匹配原工作和请求号的完成或未获回答记录解除对应待核对项。
- **版本变化**：旧请求仍未查明时，用户可主动「查看最新工作」。同一工作须取得与全部未决票不同的可续版本，按现有资格重新核对、独立确认，才以新编号继续一次。切换查询对象取消当前确认。版本回转到任一待核对版本、旧票缺版本或宿主仍有未决效果时只提供核对。竞争由宿主按当前停点裁定。

公开消费：`assembleProduct(product)` 返回可传给 `startPocket()` 的产品配置；高级宿主使用 `createDynamitePlugin()` 的 setupConversation、policies 和 service 显式装配。页面使用宿主提供的 React/Astryx runtime。普通 headless 使用继续通过根包入口。
