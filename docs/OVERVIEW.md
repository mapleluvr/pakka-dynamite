# Pakka Dynamite

Dynamite 是面向会话轨迹及派生产物的上下文工作台，提供宿主授权的上下文操作、可编程加工与来源导航，以及可独立读写、由 opt-in Historian 接续的 History Book。

当前契约：[工作台与组件关系](state/context-workbench.md)、[产物与原生投影](state/artifacts.md)、[持久化](state/persistence.md)、[History Book](state/history-book.md)、[WebUI 插件](state/webui.md)。接口与使用从 [README](../README.md)、[ENGINE-PORTS](ENGINE-PORTS.md)、[检索架构](CONTEXT-RETRIEVAL.md)和 [HISTORY-BOOK](HISTORY-BOOK.md)进入；版本与宿主归档见 [package 清单](../package.json)、[开发配对](../integrations/pakka/pairing.json)和锁文件。

当前工作为 issues #3–#6 的上下文工作台 refactor，采用依据见 [形成记录](changes/context-workbench.md)；本机活跃计划位于已忽略的 `docs/.temp/active-plan.md`。state 描述采用的预期，完成度与实验结论由计划和验证记录说明。Pi extension 的设计、模型与比较研究保留原适用范围。

```yaml
验证底座: npm test、npm run typecheck、npm run build；安装消费按 smoke:package / smoke:history 选用
压缩键与活前提判据: 按产物、持久化、Book 与插件归并；保留授权纠偏、原请求恢复与固定配对限制
临时区退场边界: 核清独有改动与活前提后直删过程稿；固定证据原样留存，依赖与构建输出留 artifacts
```
