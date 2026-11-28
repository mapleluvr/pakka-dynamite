# History Book：目标授权与最终安装配对（2026-11-26）

本次验证固定 Dynamite `f4fbe90ce40e262fb5fbb580a361a99f92e26143`（实现 `a8ed9b39f001aa8bafd235ab1efbaa3dc43b3bfc`）及 Pakka `624756f185d438a75371c4061e5e670b92cdfc31`（Memo 与宿主示例）。Windows x64、Node 24.15.0、npm 11.12.1；从两个干净的 `core.autocrlf=false` 检出构建，安装端在仓库外通过公开导出消费。此前候选见[旧配对结果](HISTORY-BOOK-DEV-PAIR.md)。

| 产品归档 | SHA-256 |
| --- | --- |
| `@pakka/agent@0.7.0`（与 Pakka `7a32904` 归档逐字节一致） | `8eadbb8c25a65faab3e217b665cbead6fcd2d9ef5f3321f8b59597799d6832e3` |
| `@pakka/dynamite@0.5.0` | `bfe49adbf3e17879af2ed39bb12afbae983c3dc0d07f425b0f0829b81afec66f` |
| `@pakka/memo@0.1.0` | `6bd23fc4d5ac3ed15a7a21c95ad8cee0c575c8345b48138b8da86ec9545af9e8` |
| `@pakka/mas@0.4.0` | `afdbb9eb85fcc7df949f25c425d329f824cf960e4eee3ca324aec41fe916bcc1` |

按 [README](../../README.md#development-and-verification) 运行。Dynamite 类型、构建、全量 **418/418**；仓外兼容矩阵 **73/73**，公开声明与宿主 smoke 通过。两种安装检查使用相同的 Agent 与 Dynamite 字节。

- **目标授权。** 另在编译产物上验证 `HistorianOptions.checkEvidence` 两种策略的公开类型，并运行 7 项 Historian 用例（**7/7**）：章节与已存引文独立可读，按实际 artifact 或 archive entry/contentVersion 检查回源；同权旧短位置可读，分权时从固定父产物重新导航。重开已计划工作的受控请求端检查首次/修正请求的执行权、Book 及实际批次材料；未展开的引用无需另行授予正文读权。重复运行的用例不计为新的源码覆盖。
- **实际使用。** 只装 Agent 与 Dynamite，Book 编辑至 v2 后读回 v1。装入 Memo 与 MAS 后，安装态来源测试 **12/12**，其中含长中文标题分页与固定实体读取。Compresser → Historian → Book → Patchouli → Memo 产生 **13** 次本地 provider 请求、**1** 个 Book 补注、**1** 次图书馆发布；重开原 Session 新增 **0** 次请求。
- **消费端回归。** Pakka 构建、`check` 及 History/Memo affected（含 core）**50 个文件、198/198** 通过。范围为显式 headless 组合；使用确定性本地 provider，未评估自由模型的史料判断或修改预算规则。

本地原始证据包 `history-authorization-f4fbe90-624756f.zip`（257,076 字节，130 项逐项读回核对），整体 SHA-256：`617d4dcfe8628b3269b47aaf74bc019319a4b9fe354e7daf3e4518e1671345a2`。
