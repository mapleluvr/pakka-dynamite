# Pakka Dynamite — 首轮迁移交付

2026-10-09，已完成从私有 `pi-dynamite@49b09fc` 到独立 `@pakka/dynamite@0.1.0` 的 headless 迁移，并补齐 `@pakka/agent@0.1.0` 的策略控制接口。独立 reviewer 最终结论为 **ok_with_notes，findings 为空**；父端已验收本轮约定范围。两个 npm package 保持 `private: true`。

## 已交付行为

- 稳定编号、protected tail、reduce 队列与 flush；完成的摘要在触发时进入下一次模型请求，原始会话记录保持不变。
- 固定窗口压缩、前文与目标分离、同一目标的重试和有序模型 fallback、失败计划与受控恢复。
- `StrategyBinding` 是唯一生产接入端口：精确的 write-hook owner、独立 inference grant、模型 allowlist 与有限预算、主机管理的凭据和实际输出上限。
- 每次窗口、attempt、结果接纳和摘要应用核对 source/context 内容与 session/generation/navigation/lease。普通尾部增长允许；edit、ABA、reload、撤权和 shutdown 阻止后续尝试及过期应用。
- 版本化 artifact journal 与物理 receipt；不确定写入阻止重放，重开同会话核对已接纳推理对应的实际磁盘事务。正常重开可复用经验证的摘要，操作 capability 不恢复。
- `createDynamiteTool()` 的 `ctx_reduce` 使用宿主 invocation scope；原生主会话 steering/follow-up 保留。
- included bash 的编号/reduce 仅改请求显示，excluded bash、system/loadout checkpoint 与 native call/result 身份保持受保护。

默认 `autoCompress: false`。启动层自行选择 agent 和策略并授予权限；agent 不依赖 Dynamite。旧 Pi 扩展入口、直接 compact/auth/fs 路径已移出默认生产接口，历史 acquisition helper 仅用于测试。

## 使用与构建

在 sibling host checkout 已存在的情况下：

```sh
cd pakka-dynamite
npm run bootstrap:host -- ../pakka
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
npm test
npm run example:pakka
npm run smoke:package -- ../pakka
```

开发依赖指向仓库内被忽略的 host tarball，bootstrap 必须先于干净检出的 npm ci。lockfile 校验精确 tarball 字节；host runtime 变化后按 README 的命令显式刷新 integrity，不绕过锁文件。应用消费者同时安装两个 tarball；运行时只使用精确 peer `@pakka/agent@0.1.0`，没有 worktree 路径依赖。

[README](../README.md) 给出服务调用示例，[ENGINE-PORTS](ENGINE-PORTS.md) 说明注入引擎，[执行契约](PAKKA-MIGRATION.md) 列出权限边界与交付范围。`examples/local-pakka.mjs` 是本地确定性 HTTP 演示，不需要用户凭据。

## 独立验证

最终审查的 runtime commits：

- Pakka：`f9578776a46c2c07ae783dd97ee75adcb3b5d3af`
- Dynamite：`bd45756f272cd2d4af3c0b9e55fc2587e8bf4678`

后续交付提交仅更新文档与格式设置。Windows / Node 24.15.0 / npm 11.12.1；所有八个 Pi runtime packages 均固定在 1.0.3。

| 验证 | 结果 |
| --- | --- |
| 宿主源端完整测试 | 112/112 |
| Dynamite 源端完整测试 | 334/334 |
| 仓库外安装实际 tarball 后 | 宿主 112/112，Dynamite integration 37/37 |
| reviewer 单独改编的 installed 反例检查 | 19 个断言用例全部通过 |
| 干净 git archive + host bootstrap + npm ci | typecheck/build 与 integration 37/37 通过 |
| 公开 NodeNext 声明、运行示例、导出隔离 | 通过 |
| 安装产物与源码构建一致性 | 50 个 JS/declaration 文件与 23 个 test/helper 文件比对通过 |

测试无跳过或取消，使用真实公开 Pi SDK、本地 HTTP 和实际 session/journal 文件；没有真实模型或付费请求。实测 max_tokens 64/128、失败 fallback、写盘故障、权限拒绝零 HTTP、源变更与恢复；不以 mock compact 参数代替请求证据。

审查期间发现并修复了 unknown-storage 重开重放、截断摘要被接受、失效 block 占用 coverage、usage 缺失报零、取消 job 保留 frame，以及后续接纳校验晚于写盘、adoption 不核对真实事务、多摘要重建顺序错误。原始失败程序和结果保持不变；最终反例明确断言零写入/intent、零重放和正确的下一次 wire 顺序。

本地完整报告和失败/成功证据归档在 `D:/Projects/kappa/kappa-experiments/pakka-dynamite-migration/DELIVERY/`；它们不随私有仓库上传。已审查 tarball SHA256：

- host：`dc5e1c71bbd1b31b9372d01af15a3cd5f4ab7cebabf0023a0fa5d9fb5019519f`
- Dynamite：`0c0d17d46c6ce8ad0de501a463477a39d36145fe4c49afbbc0a7b90556f7ae52`

## 限制与验证备注

本轮不是 TUI/CLI/RPC 产品，不自动导入历史 Pi/Kappa 数据，不实现完整 durable C2、多进程事务、exactly-once billing、任意 Pi 扩展/provider 兼容或 OS sandbox。摘要质量校验是结构性的；sent call 的取消不回滚成本。

reviewer 的默认 LF 格式检查曾标记 25 个未修改的 CRLF 文件。宿主显式配置 `endOfLine: auto` 后标准 format:check 通过，不改 runtime 源码。早先出现的 localhost Connection error 和 Windows 0xC0000142 初始化故障已保留；最终独立审查未发生这些故障，不宣称其环境根因已修复。
