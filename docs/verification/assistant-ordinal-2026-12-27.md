# Assistant 编号载体对齐 · 2026-12-27

范围：[编号归属](../state/context-workbench.md#dynamite-core)。Windows，Node 24.15.0，npm 11.12.1，固定公开宿主、隔离 SQLite 和本地 HTTP。主线自查：Rein-dynamite-alg。

- Pakka `pakka/dyn-core-convergence`，基线 `6c6083f` 加本地变更；候选清单 SHA-256 `ff3be3cf0fbc7cebe48ceab105e176ec0db36d7585b9046d4d658705b6f52a91`。Pi `feat/dyn-core-convergence`，基线 `44a5ac1` 加本地变更；清单 `5235d7923d0a22e1470aa833b08bfb70a951a8cf5175550eda2750d905eda32f`。清单沿用[前次约定](core-convergence-2026-12-27.md)，排除 verification 和本地证据。
- 配套包 SHA-256：`@pakka/agent@0.7.0` 为 `8c11a2f0846094f5f16f5baf840bae48ea663f02417bf0471224e8670957a79f`，`@pakka/dynamite@0.5.0` 为 `17662408d11ddf08ab66e0f879f011f540970b57491c0d813780790cd93936b6`。
- 先复现普通回复和纯调用携带合成编号、载体退出后错误转挂等问题。新契约下，源码类型检查、构建、全量测试 651/651 通过。签名正文、调用与结果、重开后的来源退出和载体退出分别核对。前缀绑定只证明该分支的投影选择。
- 仓库外安装及公开声明通过，100/100；本地 Provider 616 次请求，服务错误 0。Pi 类型检查、742/742、wire、24 个固定文件校验通过。两个引擎对照 5/5，含重开、错尾号提示和逆序并行回执。
- 未接入个人实例、真实模型或用户会话。测试确认出站表示，无法单独归因 GUI 案例或推断仿写概率。低权限资料独立插入与逐项发送核对由宿主另行设计。

本地证据包 SHA-256：`e26d1f5c450898615a1abf75b397405634dc800c10736d8e43964c6abe64714b`。原始证据仅本机保留。
