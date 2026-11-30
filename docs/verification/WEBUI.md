# Dynamite WebUI 插件交付核对

2026-11-30，Windows / Node 24.15.0。此次提交整理沿已安装验收候选进行，产品源码与 `plugin-ui-evidence.tgz` 中的三仓源码输入逐项一致；本次补充 A/B 方法文档、最终制品引用与开发配对记录。

提交前重新执行：Pakka `npm run check`、WebUI `npm run check`、Dynamite `npm run typecheck` 均通过；Pakka 7 个定向文件的 25 项测试全部通过，覆盖协议、调用元数据、Conversation setup、已配置模型推理、Provider HTTP/配置及扩展服务；WebUI 生命周期 3/3。既有安装验收包含 Dynamite 424/424、跨 Session 安装消费、716 页面资源及 8 包 14,681 文件核对，详见原插件验证记录。本轮未将这些历史检查记作重新执行。

主动 LSP 复查四个此前有错误记录的可检查文件均无诊断；大型 durable-adapter.ts 超出 LSP 行数限制，由全仓 TypeScript 检查覆盖。两项位于此次差异外的复杂度/调用数量提示延后；字符串 key 排序提示确认为误报。其余缓存提示包含风格、复杂度和未完成检查，本记录不声称全库 lint 清零。

23 个未跟踪中间归档及配对记录已校验后保全在工作区 `.backups/2026-11-30-webui-pr-preparation/intermediate/`。提交只新增最终前端、最终 Dynamite 插件和当前协议 vendor；已有 tracked 历史制品保持原位。前端原配对 `workingTreeInputsSha256` 仍指向构建当时输入，省略的两个未使用 protocol 归档保全在上述本地目录；可执行源码及当前依赖锁没有改动。

原安装验收证据包 SHA-256：`c0d024cedc6dda55813b89e71ff8413efb415cb5184bdf0ef7fccd5162a32e8f`。提交准备证据包：`webui-pr-evidence.tgz`；SHA-256：`30dcbad91773eb40a5f8bcb5795ed78967d39953f2c78c58fc81f0e25359ba37`。两份包均仅保存在本机，原始日志、截图和逐文件清单未上传。

## 固定配对

宿主基线 `88f12e10ffa3589a086c7471c84e866776c79ce5` 加本轮累计产品源码，Dynamite 基线 `1d4d27c37fee3f11b9451368ef4fd2a1ff86f913` 加插件实现。`integrations/pakka/pairing.json` 的 sourceBase 仅表示基线；已验收的源码输入在本地证据包中，后续提交号不改写历史构建身份。

实际开发宿主归档与安装验收归档相同：`@pakka/agent@0.7.0` SHA-256 `8c11a2f0846094f5f16f5baf840bae48ea663f02417bf0471224e8670957a79f`，Durable `1.7.0-pakka.1`。本次纠正开发 pairing 中遗留的旧 host hash，`installedTests: 0` 保留旧配对字段的原统计；本轮安装回归结果单独记在本文。

已验收 Dynamite 归档 SHA-256 为 `4a9a10adcac10f31e450f92b6c55218fb77fb3b4470a1c504e9556cf6ad647ef`，由 Pakka 的 `integrations/extensions/default.json` 固定。该归档保持安装时的完整字节；本次文档与 pairing 更正属于后续提交整理，未重写归档内的历史元数据。

## 开发依赖恢复

先从配对 Pakka 的私有 release 准备 `package.json` 声明的本地 tarballs，放入 `artifacts/dependencies/`。Agent 使用 `npm run bootstrap:host -- <固定 agent tgz>` 校验；其余包按各自声明路径放置，protocol 使用带摘要的文件名，独立 WebUI SDK 使用 `pakka-webui-sdk.tgz`。全部输入通过 `package-lock.json` integrity 核对后执行 `npm ci`、`npm run typecheck` 与 `npm run build`。这些本地依赖归档不随源码 PR 上传。

独立消费者验证使用已打包 `@pakka/agent`、`@pakka/protocol`、`@pakka/webui` 与 SDK 公共入口。真实双 Session 回归使用 PocketPeople，覆盖读写、原回执、同号 Conversation 隔离、Viewer、撤权和重开，模型请求为 0。
