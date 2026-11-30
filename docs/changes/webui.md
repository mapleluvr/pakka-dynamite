# Dynamite 配置插件

2026-11-29，用户确认配置、领域服务与页面只在 pakka-dynamite，以插件提供。独立 `webui` export 提供 manifest、Backend、React facet 与可选 assembleProduct，宿主只提供通用端口。

新增按 Conversation 的版本化配置、原请求回执、运行时顺序应用和显式 reconcile。模型搜索有界返回，避免大量已配置模型使整个插件 manifest 无法加载。History Book 对接现有 Historian，默认关闭，显式启用后从后续产物开始。

插件自主交互接入 UI API 2 后，原实例跨 Session 验收暴露服务适配仅传 Conversation 短 ID 的问题。两个公开服务绑定入口改为使用 `people.resourceId(target)`，通过真实 PocketPeople 的独立 Session、同号 ID、viewer、撤权、保存回执与重开回归。单 Session 的空授权 stub 无法覆盖此契约；新增用例归属插件集成重型验证，并在仓库外安装包消费时复用。

预期见 [state](../state/webui.md)。配对 Pakka 的形成与验证任务位于其 `openspec/changes/add-conversation-usage-plugin/`。实际基线 d=1d4d27c、p=88f12e1、w=23b5f8b；固定验证结果和开发配对更正见[交付核对](../verification/WEBUI.md)。
