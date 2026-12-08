# Dynamite WebUI 插件

Dynamite 在自身 package 的 `@pakka/dynamite/webui` 入口提供 Backend、React 页面、manifest 和可信产品装配。宿主通过通用 Conversation 生命周期、模型目录和 RuntimeRecords 提供能力；配置、运行策略、记史装配与页面都由本仓维护。

WebUI 声明采用 UI API 2，填写用途、发布方、声明来源、交互说明与能力用途；显式向 Conversation 三点菜单登记「上下文与压缩」。页面、服务、策略与 History Book 装配由本包维护；实例级插件管理只介绍能力并引导选择原对话。

配置绑定原 Session 和 Conversation，采用版本条件保存。服务授权使用宿主 `people.resourceId(target)` 返回的完整资源身份，读写、回执与工作操作均保持原 Session 范围；不同 Session 中相同的原生 Conversation ID 不共享权限。页面读取和原回执查询不执行压缩或记史；保存后的运行时应用按版本串行化，旧回执不能恢复旧配置。应用失败保留原保存身份，通过显式 reconcile 应用当前已保存版本。确定的字段错误、模型不可用与版本冲突允许继续编辑；未知结果先核对。

每个新建、重开或配置变更后的 Conversation 在接纳输入前恢复策略。同一 Host 上复用插件的 principal 连接；配置切换释放旧策略与服务后，按新的 incarnation 重新绑定，旧页面绑定拒绝继续使用，原配置与请求回执仍按持久身份读取。默认关闭后台摘要生成和 Historian 自动记史；用户可配置阈值、保留尾部、压缩模型、格式、模型尝试顺序和摘要要求。个人模式选已配置且可用的模型；协作模式只在管理员明确设置 modelKeys 时限制。模型目录按搜索词有界返回。

上下文策略页分别配置后台生成、普通应用模式、可选 Force 比例与整理提示。字段、草稿保存、回执与重开沿原版本契约；空 Force 值表示未启用。产品装配提供按原 invocation scope 路由的四个上下文工具（默认 `default` profile，支持 `options.profiles`）与被动阈值提示。settled 整理另需 `materialState`；由这类提示主动发起后续 turn 还需 `sidekickDelivery`。

独立重试从原材料重新生成；连续纠错依赖宿主显式提供的 Compresser Session。两种方式均可提供结构化产物。页面显示真实装配模式。

History Book 独立于 Memo，配置记史模型与现有 Historian 预算后，可从后续产物启用、暂停或关闭。关闭保留已发表 Book。模型配置使用公开 Runtime 模型服务，插件不取得 API key 或原生 registry。

公开消费：`assembleProduct(product)` 返回可传给 `startPocket()` 的产品配置；高级宿主使用 `createDynamitePlugin()` 的 setupConversation、policies 和 service 显式装配。页面使用宿主提供的 React/Astryx runtime。普通 headless 使用继续通过根包入口。
