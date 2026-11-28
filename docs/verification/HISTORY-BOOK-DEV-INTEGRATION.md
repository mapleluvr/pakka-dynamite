# 2026-11-28 History Book dev 安装验证

独立复审 [Dynamite #1](https://github.com/mapleluvr/pakka-dynamite/pull/1) 与 [Pakka #19](https://github.com/mapleluvr/pakka/pull/19)。Dynamite 的 `dev` 为 `e074c14`，工作头 `4c641e3`，本地合并 `92a228b`；Pakka 的 `dev` 为 `45b95a6`（含 #21），工作头 `a3a6921`，本地合并 `f0d1e00`。审查后没有修改产品实现。Dynamite 包内的 state/changes 收尾对应 `9b97719`（树同本地合并 `89dbf72`），其余验证记录不入包。

Windows、Node 24.15.0、npm 11.12.1；真实 SQLite 与 loopback 确定性 provider，不使用真实模型或用户配置。Dynamite 构建、类型检查、全量 418/418 通过；用开发锁中的 Agent 做仓外安装兼容矩阵 73/73，461 次本地请求、0 provider 错误。Pakka 构建/检查及核心＋History/Memo 50 文件 198/198 通过。

| 本轮安装归档 | SHA-256 |
| --- | --- |
| Agent 0.7.0（当前 Pakka 集成） | `8640ba4a2cbe8c9c753d536e8b209f57baa790b1c2ef035b21cd89ff800a24be` |
| Dynamite 0.5.0 | `761192645949ec4261cf9e59110dcfe8ab0b540a7d728c128d4842ff8269b9a6` |
| Memo 0.1.0 | `6bd23fc4d5ac3ed15a7a21c95ad8cee0c575c8345b48138b8da86ec9545af9e8` |
| MAS 0.4.0 | `afdbb9eb85fcc7df949f25c425d329f824cf960e4eee3ca324aec41fe916bcc1` |

独立 Book 无 Memo 可编辑到 v2、读取 v1。实际材料回源按产物及具体 archive entry/contentVersion 授权；Book 已发表正文、图和已存引文不继承目标读权。安装态 Historian 8/8：含请求 guard 的撤权对照，以及真实原生两次请求间执行、Book 与输入产物的复查；有效纠错成功，重开不发第三次。显式 Historian 使用自己的持久尝试预约与单工作限制，不把普通辅助总账当作授权。

使用新 Agent 安装组合的 Memo 来源契约 12/12；Compresser→Historian→Book→Patchouli→Memo 的 13 次本地请求完成一项发表、一个 Book 补注，重开新增请求为 0。未验证 GUI、真实模型史学质量或 Pakka 全仓 release。开发锁仍保留原 Agent `8eadbb8c25a65faab3e217b665cbead6fcd2d9ef5f3321f8b59597799d6832e3`；历史 Dynamite 包与当时结果见[此前配对](HISTORY-BOOK-AUTHORIZATION-PAIR.md)，不改写旧证据。

本地原始证据包 `history-pair-dev-20261128.zip`，216508 字节，SHA-256 `19dfa11a70eb313de79a837f41a693baae0bdb51b59bf8ce71bf7960325b4c0a`；未上传。
