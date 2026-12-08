# Context workbench 实现验证

候选：`pakka/context-workbench-refactor`，源码基线 `257a8da2569a7b334ce3c38c0701e9091d4085be` 上的未提交实现；Agent 固定归档 SHA-256 `8c11a2f0846094f5f16f5baf840bae48ea663f02417bf0471224e8670957a79f`，来源配对不变。实现入口：[工作台使用](../CONTEXT-WORKBENCH.md)。

环境：Windows、Node 24.15.0 / npm 11.12.1，仓库独立依赖，隔离配置和 localhost 确定性 HTTP provider。未使用用户凭据或付费模型。

范围：源码全仓、公开宿主、实际工具调用、来源检索/展开、跨块替代、重开和撤权、有限 MAS Compiler、Sidekick 去重与未知投递、设置页 GUI 保存/Runtime 重开、打包公开消费。实际结果如下。

- `npm test`：443/443；随后新增真实磁盘连接关闭/重开的索引用例，定向检索组 4/4。
- `npm run typecheck`、`npm run build`：通过；公开宿主 integration 78/78。
- `npm run smoke:package -- <pakka 工作树>`：仓库外真实安装 78/78，公开声明、导出隔离、独立 host smoke 和 headless 示例通过；fixture provider 488 次 HTTP 请求，0 server errors。
- 实际模型请求验证直接/委托压缩、参数重复收短及并列工具保留；宿主关闭/重开后原文与状态可读，撤权拒绝发布。有限 MAS Compiler 复用原请求回执。
- 检索覆盖中文、标识符、长输出中段、Unicode 跨块精确匹配、预算与游标失效、来源改版撤下旧命中、磁盘断点续建；Sidekick 覆盖去重、条件解除再触发、任务状态区分和未知投递核对。
- ego-browser GUI 实际保存主动模式、Force 90%、Sidekick 开关并重开 Runtime，设置值恢复；验证服务器已正常停止。

RED/GREEN 覆盖直接/委托与跨块压缩、工具参数收短、Force 缺窗口拒绝及公开 Compiler；首次记录中的失败属于开发迭代，最终相应检查通过。打包检查另发现本地 provenance 旧值和宿主脚本搬迁：保全旧记录后通过标准 bootstrap 校正 staging；smoke 固定读取配对 sourceBase 的脚本，避免当前 checkout 改动验收输入。

已安装 Dynamite 候选归档 SHA-256：`b33f8308dedbd14bf4a0f8ee48962e41172b1a31c8837ee77643796a5dda69e8`；该身份保持安装时字节，后续验证正文更新不倒写候选。完整本地证据包 `context-workbench-evidence-v2.tgz`（31,511,508 bytes）SHA-256：`fafa50ada35df7ae322c52d2e8248fed5fcd176fb62ac5a3fd5850790557bc9a`。仅存本机 `.backups/2026-12-08-context-workbench-implementation/`，包含源码输入、tracked patch、原始日志、HTTP 请求、安装证据和 GUI 截图；未上传。

候选 tracked patch SHA-256：`3ba9acb4d5c2bf89d9de87bc375c954c21458fb04a5d62b291223dbc29ec4256`；含 41 个修改/新增文件，新文件合计 2,399 行。完整文件清单在本地证据 `work/delivery-inputs.json`。该身份固定于证据打包前，随后只补充本节结果。62 个文档引用已核对，`git diff --check` 通过。

限制：本次设施验证只覆盖确定性机制。真实 P1–P4 的来源定位效果已在[后续实验](p1p4-study-2026-12-08.md)测量；模型任务 A/B 与默认产品策略仍待安排。当前固定宿主的首次完整 frame 取得和抽取仍有全量开销；索引切片有界不覆盖该宿主性能边界。Force 使用估计占用，并非 provider 精确 tokenization。Book 保持独立公开查询服务。GUI 使用真实组件与隔离 Runtime/Settings，页面壳为本地验证装配。
