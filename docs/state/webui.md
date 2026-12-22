# Dynamite WebUI 插件

Dynamite 在自身 package 的 `@pakka/dynamite/webui` 入口提供 Backend、React 页面、manifest 和可信产品装配。宿主通过通用 Conversation 生命周期、模型目录和 RuntimeRecords 提供能力；配置、运行策略、记史装配与页面都由本仓维护。

WebUI 声明采用 UI API 2，填写用途、发布方、声明来源、交互说明与能力用途；显式向 Conversation 三点菜单登记「上下文与压缩」。页面、服务、策略与 History Book 装配由本包维护；实例级插件管理只介绍能力并引导选择原对话。

配置绑定原 Session 和 Conversation，采用版本条件保存。服务授权使用宿主 `people.resourceId(target)` 返回的完整资源身份，读写、回执与工作操作均保持原 Session 范围；不同 Session 中相同的原生 Conversation ID 不共享权限。页面读取和原回执查询不执行压缩或记史；保存后的运行时应用按版本串行化，旧回执不能恢复旧配置。应用失败保留原保存身份，通过显式 reconcile 应用当前已保存版本。确定的字段错误、模型不可用与版本冲突允许继续编辑；未知结果先核对。

每个新建、重开或配置变更后的 Conversation 在接纳输入前恢复策略。同一 Host 上复用插件的 principal 连接；配置切换释放旧策略与服务后，按新的 incarnation 重新绑定，旧页面绑定拒绝继续使用，原配置与请求回执仍按持久身份读取。默认关闭后台摘要生成和 Historian 自动记史；用户可配置阈值、保留尾部、压缩模型、格式、模型尝试顺序和摘要要求。个人模式选已配置且可用的模型；协作模式只在管理员明确设置 modelKeys 时限制。模型目录按搜索词有界返回。

上下文策略页分别配置后台生成、普通应用模式、可选 Force 比例与整理提示。字段、草稿保存、回执与重开沿原版本契约；空 Force 值表示未启用。产品装配提供按原 invocation scope 路由的四个上下文工具（默认 `default` profile，支持 `options.profiles`）与被动阈值提示。settled 整理另需 `materialState`；由这类提示主动发起后续 turn 还需 `sidekickDelivery`。

独立重试从原材料重新生成；连续纠错依赖宿主显式提供的 Compresser Session。两种方式均可提供结构化产物。页面显示真实装配模式。

History Book 独立于 Memo，配置记史模型与现有 Historian 预算后，可从后续产物启用、暂停或关闭。关闭保留已发表 Book。模型配置使用公开 Runtime 模型服务，插件不取得 API key 或原生 registry。

## 从原对话核对整理

从原 Conversation 的「上下文与压缩」或 `/dynamite` 打开设置，进入「工作状态」。进入、刷新和返回固定原资源，绑定校验 Session、Conversation、key、profile 和 incarnation。模型搜索的前 128 项上限只约束模型列表。无权、未加载或原绑定过期时保留原目标，禁止代选。

- **操作前**，有普通应用预览时，按同一整理版本展示主动/后台摘要、工具编辑、排队精简与本次可应用的分项计数。排队精简包含受保护项。净量只估算材料增减，缺少预览保留能取得的工作状态和策略说明。按当前策略应用走普通 `flush`，主动管理会保留后台摘要；Force 沿原触发条件执行。生成新摘要依赖已启用的策略与自动生成设置，另行确认模型调用。
- **操作后**，`view`、`run` 使用 action v2。后者返回原目标、操作种类和该次结果，`flush` 透传 `ok` 与说明（最多 4096 字符）；服务报告了整理版本、本次采纳和剩余时一并返回，摘要块编号最多展示前 128 个，计数保持完整。零变化、部分应用、已应用和结果待核对分别呈现。后续刷新独立进行；失败时保留已确认回执、标出上次预览，直到刷新后再据预览操作。
- **结果未知**，按本人、原对话、原 action 和客户端 requestId 查询 `operationByRequest`。页面按用户与持久对话身份分隔草稿、待核对请求和最近应用的查询身份。同一浏览器标签页重开时按原绑定查回执，发布受当前授权约束。查询不会重放操作；同类待核对操作避免重复发起。配置若只确认写入，则用宿主 operation.id 查业务回执；应用当前已保存配置需显式确认。旧版无用户归属的草稿原地保留，核对旧保存只使用原请求身份和版本。
- **输入与后续生成**，有界检查原目标最近输入（最多 32 条、64 KiB）和观察版本。直连 Host 时按同一订阅内的 committed 输入、分支和条目匹配 generation；Pocket 路径用本人首批输入历史的同目标、同条目 `unanswered/blocked`。普通 blocked 只说明生成受阻。容量原因仅采用明确的 Dynamite 归因；输入占用是最近有用量报告的请求，不能解释受阻这一跳。后续请求是否采用、实际发送、工具效果、匹配回复与原工作续行资格分别需要对应证据；证据缺失、换代或观察变化时保留未知。允许核对原对话和获准的策略操作；没有自动重送或续行入口。

公开消费：`assembleProduct(product)` 返回可传给 `startPocket()` 的产品配置；高级宿主使用 `createDynamitePlugin()` 的 setupConversation、policies 和 service 显式装配。页面使用宿主提供的 React/Astryx runtime。普通 headless 使用继续通过根包入口。
