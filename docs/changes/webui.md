# Dynamite 配置插件

2026-11-29，用户确认配置、领域服务与页面只在 pakka-dynamite，以插件提供。独立 `webui` export 提供 manifest、Backend、React facet 与可选 assembleProduct，宿主只提供通用端口。

新增按 Conversation 的版本化配置、原请求回执、运行时顺序应用和显式 reconcile。模型搜索有界返回，避免大量已配置模型使整个插件 manifest 无法加载。History Book 对接现有 Historian，默认关闭，显式启用后从后续产物开始。

插件自主交互接入 UI API 2 后，原实例跨 Session 验收暴露服务适配仅传 Conversation 短 ID 的问题。两个公开服务绑定入口改为使用 `people.resourceId(target)`，通过真实 PocketPeople 的独立 Session、同号 ID、viewer、撤权、保存回执与重开回归。单 Session 的空授权 stub 无法覆盖此契约；新增用例归属插件集成重型验证，并在仓库外安装包消费时复用。

## 2026-12-22 · 原操作回执与工作状态

`dev` 的配置页按资源直达。旧工作台候选第 129 条对话的代选问题与本入口分开处理；本入口用同号跨 Session、缺失、换代及位于 128 条之后的原目标防回归。

原 `run` 丢弃 `flush` 的决定再读配置，空队列、已提交后刷新失败和未知操作容易混淆。将操作回执与工作状态拆开，服务按需返回普通应用预览，预览不可用时保留基础读路径。页面区分当时剩余与当前可用，保留最近应用的查询身份。配置核对先查扩展操作，使用宿主分配的 operation.id 关联业务回执；显式 reconcile 与只读核对分开。

Pocket/Catalog 与直接 Host Client 的输入证据不同：前者可以没有 Host receipt 事件，预算拒绝和容量拒绝都可能表现为 blocked。采用原输入条目与当前观察的有界关联，避免把上一条输入的阻断、上次请求用量或服务就绪当成当前工作的诊断。原页面的设置入口、应用模式默认值与 Force 权限保持不变。回归入口：`tests/webui-receipts.test.mjs`、`tests/plugin-session-authority.test.mjs`。

## 2026-12-22 · 从已接纳输入核对主尝试与原文

同一工具执行后，Host 可在正常回答、本地停止和收包后断线时都恢复可用。用户需要知道这次输入和工具结果去了哪里。沿用原对话的「工作状态」，把结果和可做的下一步排在最前，逐次模型尝试与分段原文按需展开，普通整理的预览、应用回执和策略独立保留。

实际装配有三种覆盖：插件未声明核对动作，宿主缺少尝试记录但仍能读原文，完整装配可以核对原工作并显式继续。设置读取失败也保留只读核对。续行前重新读取同一工作，服务返回的版本随设置变化；授权仅发给这一次继续。两个客户端从同一版本继续时，未关联到本人请求的结果保留待核对，另可查看最新工作。长工作按服务端报告的未列数量提示节选，避免把受限列表当成全部尝试，或因为缺行停用整个工作面板。

决策与身份回归见 `tests/webui-primary.test.mjs`。联调从原对话对照发送、明确停点、断线、撤权和重开，按原工具结果、实际 HTTP、服务回执和页面查回交叉验证。

预期见 [state](../state/webui.md)。配对 Pakka 的形成与验证任务位于其 `openspec/changes/add-conversation-usage-plugin/`。实际基线 d=1d4d27c、p=88f12e1、w=23b5f8b；固定验证结果和开发配对更正见[交付核对](../verification/WEBUI.md)。
