# 领域迁出配对与配置重绑验证

日期：2026-12-01。基线 e3cd9a85a2ee1a1e7bb5513023a82433dcde8c61，加本轮宿主开发依赖配对和 principal 复用修正。Windows / Node.js 24.15.0，本机确定性 HTTP，未读取真实凭据。

移除未使用的 DevPack 开发依赖，消费通用 server contribution 宿主。集成回归 73/73、全量回归 424/424、build/typecheck 通过。真实 PocketPeople 回归覆盖跨 Session 授权与同号隔离；同 Conversation 连续更改 cwd 后，原配置与原保存回执保持、旧 incarnation 绑定失效，原 Session 可重开且零模型请求。

固定归档经 Pakka 仓外安装验证，product、Dynamite 5/5 与配置重绑通过。固定归档身份由配套 Pakka product/extensions.json 保存；后续文档与提交身份分别记录，保持历史 pairing 不变。

本地证据包 dynamite-evidence.tgz，41,216 bytes，SHA-256 `7497b6b1c306db017f4812acc8133911174de4c3980c4be5a7207c189d33b135`。包含本轮源码差异与实际运行记录；未上传。

公开前检查发现旧仓及其历史仍含 docs/verification/evidence 原始日志和测试 Session 存储归档。迁移与验证已完成；仓库继续 private，历史清理仅准备本地预览，远端历史改写须独立批准。npm publication 保持关闭。
