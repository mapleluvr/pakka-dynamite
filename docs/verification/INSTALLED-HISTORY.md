# 独立 History Book 安装检查

2026-12-01，Windows x64 / Node 24.15.0。本提交从 Pakka `7f4bd2e` 的 integrations 迁入独立 Book fixture 与 standalone 用例，新增本仓 runner；产品源码和已采用插件归档保持不变。

`npm run typecheck` 及 `npm test -- --integration` 73/73 通过。`smoke:history` 在仓外只安装 Agent/Dynamite，通过 Book 生产、读取、编辑、补注、原 Session 重开及独立 example，并断言没有 Memo。使用 Agent 归档 SHA-256 `8c11a2f0846094f5f16f5baf840bae48ea663f02417bf0471224e8670957a79f`，Dynamite 归档 SHA-256 `4a9a10adcac10f31e450f92b6c55218fb77fb3b4470a1c504e9556cf6ad647ef`。该 Agent 是已固定开发配对；Pakka 目录迁移重新打包的消费者另行记录身份。

对应 Memo 来源契约 12/12 及真实 Compresser → Historian → Book → Patchouli 安装消费在 Memo runner 通过。无真实用户凭据、付费 Provider 或 8854 写入。本轮没有重跑 424 项全仓集合；历史全量结果仍绑定插件候选。

本地完整证据包 `integrations-exit-evidence.tgz`：15,341,905 bytes，SHA-256 `0bfffdfa28654483c0c0db6783d5f43d577edd9ba93641b31d5522650d83d851`。原始日志、候选身份和两仓检查结果只在工作区 `.backups/2026-12-01-integrations/` 保存，未上传。
