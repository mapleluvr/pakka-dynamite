# Dynamite Core 双宿主候选验证 · 2026-12-27

范围：[Core 与上下文工作台](../state/context-workbench.md#dynamite-core)、[持久化恢复](../state/persistence.md#恢复)。Windows，Node 24.15.0，npm 11.12.1，TypeScript 7.0.2。使用隔离的本地 HTTP、原生 SQLite、Pi 1.10.0 和固定 Pakka 配套。检查者：Rein-dynamite-alg（主线自查）。

## 候选身份

- `pakka/dyn-core-convergence`，基线 `6c6083f62c278cda5fe45c731483cf94894eee3f` 加本地变更（含 #15/#16）；候选文件清单摘要 `d6ff7ab095f3857580cfb7999dacc9f65341d71bf40f4c85e2d4c7c36cddb9d7`。
- Pi `feat/dyn-core-convergence`，基线 `44a5ac13ef5a2ffc32b5d173cdccab38c9b571de` 加本地变更；候选文件清单摘要 `b48935baa7d94016d894dc229c53ef0d0aaeb4296ef5f84dad03dfe9689260a4`。两份清单按相对路径排序，取 CRLF 归一为 LF 后的文件 SHA-256、两个空格、路径、LF，整体 UTF-8 SHA-256；不含本回执和本地证据。
- `@pakka/agent@0.7.0` 归档 SHA-256 `8c11a2f0846094f5f16f5baf840bae48ea663f02417bf0471224e8670957a79f`；`@pakka/dynamite@0.5.0` 归档 SHA-256 `2df82084b8f100ce644704bcfa1d8ccee4a3b76feb75a16a1304287acef56c29`。候选配套未发布。

## 实测

- Pakka：`npm run typecheck`、构建通过；`npm test` 645/645。原生提交冲突后复用封存结果，采纳回执丢失后按原事务核实，首次 Historian 消费仅收到一份材料。未确认效果保持隔离，授权仍有效的读取可独立继续。单独测试覆盖重开采纳和撤权。
- `smoke:package`：仓库外安装与公开声明通过，100/100；本地 Provider 615 次、服务错误 0。`smoke:history`：单独安装、历史回读及 Book 示例通过。安装门禁从 90 更新到 100；测试接收端跨 UTF-8 分块丢字已复现并修复，原文断言保留。
- Pi：类型检查、`npm test` 742/742、`test:wire` 通过。Core 的 22 个 JS 和声明文件与归档一致。两引擎对照覆盖成功、拒绝、有效工作和 19 块的合成轨迹，重开后的替换及保留一致。
- 主线修复了首轮独立审查提出的覆盖、来源失效、保护和回执问题。追加独立复核受阻。真实 Gemini CC 桥、付费模型对照、GUI 重连流程及宿主内部审计日志单独竞争未核验。Pakka 只读工作历史已接入；独立 Agent Note 投递仍需宿主锚点能力。

完整本地证据包 SHA-256：`bd7fdcd7d4edb3455c86b1f6194e4a72b3f359e01310438fcb63cf385de06790`。原始证据留在本机。
