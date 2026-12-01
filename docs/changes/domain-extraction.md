# 配对领域仓库迁出

2026-12-01，Pakka 将 Memo、RSI、MAS DevPack 迁入各自独立仓库，MAS 核心继续提供公共基础能力。Dynamite 沿用本仓；History Book 与 Historian 的实现、存储和授权契约保持不变。

本仓开发依赖移除未使用的 MAS DevPack，改用通用 contribution 宿主 `@pakka/server@0.6.0` 和配套 WebUI 安装归档。内容 hash 区分同版本的固定输入，package-lock 保存完整 integrity；不覆盖原 `integrations/pakka/` 历史配对。Memo 的 History Book 组合消费入口改指向独立仓。

配对安装后类型检查与集成回归 73/73 通过，包含真实 HTTP 推理、压缩产物、授权撤销、原 Session 重开与跨 Session 插件服务。宿主完整产品回归进一步发现配置变更后同 Host 重复登记 Dynamite principal；独立回归先复现，随后改为复用连接并按新 incarnation 重绑服务。连续两次 cwd 切换后原配置和回执保持、旧绑定失效、Session 重开且零模型请求；完整 Dynamite 回归 424/424、类型与构建通过。此轮结果不替代既有固定配对的历史验收；完整迁移验证记录归 Pakka 和新领域仓，原始证据在本机保留。固定摘要与本地证据包身份见 [verification](../verification/DOMAIN-EXTRACTION.md)。公开检查发现旧历史中的原始日志和 Session 存储归档，当前继续 private；本地历史清理预览与后续远端改写分别管理。
