# Dynamite 配置插件

2026-11-29，用户确认配置、领域服务与页面只在 pakka-dynamite，以插件提供。独立 `webui` export 提供 manifest、Backend、React facet 与可选 assembleProduct，宿主只提供通用端口。

新增按 Conversation 的版本化配置、原请求回执、运行时顺序应用和显式 reconcile。模型搜索有界返回，避免大量已配置模型使整个插件 manifest 无法加载。History Book 对接现有 Historian，默认关闭，显式启用后从后续产物开始。

插件自主交互接入 UI API 2 后，原实例跨 Session 验收暴露服务适配仅传 Conversation 短 ID 的问题。两个公开服务绑定入口改为使用 `people.resourceId(target)`，通过真实 PocketPeople 的独立 Session、同号 ID、viewer、撤权、保存回执与重开回归。单 Session 的空授权 stub 无法覆盖此契约；新增用例归属插件集成重型验证，并在仓库外安装包消费时复用。

## 2026-12-22 · 原操作回执与工作状态

`dev` 的配置页按资源直达。旧工作台候选第 129 条对话的代选问题与本入口分开处理；本入口用同号跨 Session、缺失、换代及位于 128 条之后的原目标防回归。

原 `run` 丢弃 `flush` 的决定再读配置，空队列、已提交后刷新失败和未知操作容易混淆。将操作回执与工作状态拆开，服务按需返回普通应用预览，预览不可用时保留基础读路径。页面区分当时剩余与当前可用，保留最近应用的查询身份。配置核对先查扩展操作，使用宿主分配的 operation.id 关联业务回执；显式 reconcile 与只读核对分开。

Pocket/Catalog 与直接 Host Client 的输入证据不同：前者可以没有 Host receipt 事件，预算拒绝和容量拒绝都可能表现为 blocked。采用原输入条目与当前观察的有界关联，避免把上一条输入的阻断、上次请求用量或服务就绪当成当前工作的诊断。原页面的设置入口、应用模式默认值与 Force 权限保持不变。回归入口：`tests/webui-receipts.test.mjs`、`tests/plugin-session-authority.test.mjs`。

预期见 [state](../state/webui.md)。配对 Pakka 的形成与验证任务位于其 `openspec/changes/add-conversation-usage-plugin/`。实际基线 d=1d4d27c、p=88f12e1、w=23b5f8b；固定验证结果和开发配对更正见[交付核对](../verification/WEBUI.md)。
