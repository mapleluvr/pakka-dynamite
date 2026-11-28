# History Book：Pakka `dev` 安装配对（2026-11-26）

本记录保留首次集成候选。包含目标授权与 Memo 标题修正的组合见[后续配对](HISTORY-BOOK-AUTHORIZATION-PAIR.md)。

验证对象：Dynamite `aa6468589fe3f10b286e2d2022df15bf705a2a2d` × Pakka `7a329040efc3fc49bb11ad6e7280e28338765924`。环境为 Windows x64、Node 24.15.0、npm 11.12.1。两仓分别从固定提交建立干净的 `core.autocrlf=false` 工作树，通过各自锁文件安装。

## 复现与安装身份

按 [README 的 Development And Verification](../../README.md#development-and-verification) 构建当前配对。Pakka 的 `pack:agent` 包含全工作区构建；Dynamite 的 `bootstrap:host` 检查宿主归档版本与 SHA-256，`npm ci` 另行检查锁文件 integrity。使用已保全归档时核对同一摘要。旧 History 开发配对见[原配对记录](../../integrations/pakka/0.5.0-history-trial-pairing.json)和[原验证](REVIEWED-PUBLICATION.md)。

| 安装产物 | SHA-256 |
| --- | --- |
| `@pakka/agent@0.7.0`，内含 Durable `1.4.0-pakka.4` | `8eadbb8c25a65faab3e217b665cbead6fcd2d9ef5f3321f8b59597799d6832e3` |
| `@pakka/dynamite@0.5.0` | `a6f949567c79a67b7a83c3800e164d3a08cb6459b97391d0d87e621a0a633bba` |
| `@pakka/memo@0.1.0`（图书馆组合） | `8f6dc9ccd3304b2e08f06d3096688a278837a8653101c5ff6c3c1a7440adff20` |
| `@pakka/mas@0.4.0`（图书馆组合） | `afdbb9eb85fcc7df949f25c425d329f824cf960e4eee3ca324aec41fe916bcc1` |

独立重建 Agent 与上次同一宿主归档逐字节一致；Dynamite 首次构建打包与安装矩阵再次构建打包的摘要一致。

## 实际结果

- Dynamite 构建、类型检查、完整源码回归 **417/417**；`smoke:package` 的仓库外兼容矩阵 **73/73**，公开类型、安装依赖和宿主 smoke 通过。
- Pakka 构建及 `check` 通过；`--suite affected --scope history,memo`（含 core）共 **50 个文件、198/198**，无跳过、无待执行文件。此次未选整个 Pakka release 集。
- 同一归档组合运行 `smoke:history`：未安装 Memo 时独立 Book 编辑至第 2 版，读回第 1 版。增加 Memo、MAS 后，安装态类型及来源边界 **12/12** 通过；Compresser → Historian → Book → Patchouli → Memo 共 13 次本地模型请求，发布 1 次图书馆知识、写入 1 个 Book 补注，重开原 Session 新增 **0** 次请求。
- 验证使用确定性本地 provider，覆盖安装、调用、持久化与恢复。自由模型编史质量和默认 GUI 装配另行评估。此前的验证与审查各自保留原适用范围；当前双仓独立复审单列于 [PR #1](https://github.com/mapleluvr/pakka-dynamite/pull/1)。

本地运行证据包 `pr1-history-gates-aa64685.zip`，293,114 字节，整体 SHA-256 `d6f9162afd55fd8dc160ca4cf893f5a3c08f1ffa7addad32a3a899d1eff2ce89`，101 项内容逐项读回核对通过。仅本地保全。
