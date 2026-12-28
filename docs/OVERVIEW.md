# Pakka Dynamite

Dynamite 是面向会话轨迹及派生产物的上下文工作台，提供宿主授权的上下文操作、可编程加工与来源导航，以及可独立读写、由 opt-in Historian 接续的 History Book。

宿主接入：[Dynamite Core](state/context-workbench.md#dynamite-core) 通过 `@pakka/dynamite/core` 提供窗口、保护、整理、读取和投影决策。Pakka 宿主装配从 [Engine Ports](ENGINE-PORTS.md) 进入。

当前契约：[工作台与组件关系](state/context-workbench.md)、[产物与原生投影](state/artifacts.md)、[持久化](state/persistence.md)、[History Book](state/history-book.md)、[WebUI 插件](state/webui.md)。日常使用从 [Conversation 设置与服务指南](CONTEXT-WORKBENCH.md)、[Agent memory skill](../skills/dynamite-memory/SKILL.md) 和 [独立 Book 指南](HISTORY-BOOK.md)进入；开发者接入见 [README](../README.md)、[ENGINE-PORTS](ENGINE-PORTS.md) 与[检索架构](CONTEXT-RETRIEVAL.md)；版本与宿主归档见 [package 清单](../package.json)、[开发配对](../integrations/pakka/pairing.json)和锁文件。

工作台工具、应用策略、Sidekick 和设置页已接入公开包。读[实现验证](verification/context-workbench-2026-12-08.md)可核对实际模型请求、原文回读和安装消费；[P1–P4 检索实验](verification/p1p4-study-2026-12-08.md)测的是能否找到指定来源。原文优先的独立导航仍是推荐，主动与自动压缩对真实任务质量的 A/B 对照尚未进行。[渐进式回读](CONTEXT-RETRIEVAL.md#当前接入)、[Tool Pair 编辑](state/context-workbench.md#ctx_compress-的-tool-pair-编辑)和[日常整理与水位调度](state/context-workbench.md#自动与主动管理)已接入首版共享实现，使用范围见[配置与普通应用](CONTEXT-WORKBENCH.md#普通应用调度)，采用依据见[形成记录](changes/context-workbench.md)。

```yaml
验证底座: npm test、npm run typecheck、npm run build；安装消费按 smoke:package / smoke:history 选用
压缩键与活前提判据: 按产物、持久化、Book 与插件归并；保留授权纠偏、原请求恢复与固定配对限制
临时区退场边界: 核清独有改动与活前提后直删过程稿；固定证据原样留存，依赖与构建输出留 artifacts
```
