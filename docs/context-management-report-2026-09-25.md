# pi-dynamite 上下文压缩、轨迹维护与方案比较报告

> **时间声明**：本报告按 `2026-09-25 15:27:43 Asia/Shanghai`（`2026-09-25T07:27:43Z`）的工作区和公开资料快照撰写。pi-dynamite 指当前目录的 `0.1.0` 源码；Pi API 验证基于本机 `@earendil-works/pi-coding-agent 0.87.1`。本机已安装的 Magic Context 是 `@cortexkit/pi-magic-context 0.42.6`，npm provenance 指向源码提交 `698f5721b936dd4569ed59aefba5bc858c9e81c0`。公开上游当时已前进至 `0.43.1`（提交 `d30bc705...`）；下文对本机 Magic Context 的描述以 `0.42.6` 对应源码为准，不把后续功能倒灌到已安装版本。
>
> **范围**：这是实现逻辑与证据盘点，不是压缩质量实验。单元测试、类型检查和可执行 benchmark runner 分别只能证明不同层次的事情；除非有固定任务集、对照组和任务结果，不将它们写成语义保真证据。

## 摘要

- **pi-dynamite** 是 Pi `context` hook 上的请求级投影器。Pi 的 session 文件保持原样；压缩 block、reduce 队列、运行记录和游标保存在旁路 append-only JSONL 中。已提交 block 和 reduce 只在后续 hook 触发时反映到模型请求。后台摘要默认关闭。
- **Magic Context 0.42.6** 是更完整的长期上下文/跨 session 记忆系统：它用 Historian 将历史整理为多档 compartments，按年龄、重要度和预算衰减渲染，同时管理标签、事实和项目记忆。Pi 集成会接管其配置下的 compaction 边界；它不是与 pi-dynamite 当前“只变换请求、不改 session”相同的架构。
- **Pi 原生 `/compact`** 以摘要加保留尾部压缩当前 transcript，并将 compaction 结果作为 Pi session 状态持久化。它解决单 session 的上下文窗口问题，不提供同等范围的跨 session 项目记忆。
- **LLMLingua-2** 是相邻的 prompt token 压缩研究，而非 agent 插件。作者在指定任务基准报告了 2–5 倍压缩率和 1.6–2.9 倍端到端延迟缩减；这是本次比较中找到的量化任务级证据，但不能直接外推为多轮工具轨迹的保真度。
- **当前效果证据的上限**：pi-dynamite 的 156 项测试和 strict typecheck 证明已覆盖行为契约，不证明摘要保留了任务所需语义。Magic Context 仓库提供了 LongMemEval live runner，但没有随仓库提交可核验得分；Pi 原生 compact 的实现/测试也不等于公开质量基准结果。

## 1. pi-dynamite：Assistant Step 内的状态与压缩

### 1.1 Host 边界与轨迹身份

Pi 仍是 session 树、原始 transcript、provider 请求、模型 registry、credentials 和 `/compact` 的所有者。pi-dynamite 注册 `context` hook，只改当前 provider request 的 `messages`；不会 append、重写或 cut Pi session entry。

一次 hook 读取三种视图，各有不同职责：

1. **Raw entries**：来自 Pi `ReadonlySessionManager`，用于稳定的原始 entry ordinal 和当前 branch anchor。
2. **Canonical projection**：来自 Pi `buildSessionProjection()`，已经应用持久化 context edits，用来确定消息实际可见性及与请求的对齐关系。
3. **Hook request**：Pi 交给扩展的非 system 消息。Pi 会在 hook 之后恢复 system prompt/tool state；system message 不应进入 Dynamite 的可见集合。

因此，ordinal 并不是“当前模型看到的第几个消息”。context edit 省略的普通历史 entry 仍保留 raw 序号；Pi compaction/branch summary 是不透明边界，不占 ordinal、不可 reduce，且压缩窗口不能跨越。`bashExecution.excludeFromContext` 仍参与 hook transcript 对齐，但 Pi 会在 provider 转换时丢弃它，所以它不编号、不计 usage/step/tail，也不会进入摘要窗口。若 canonical projection 与 hook request 无法对齐，插件 fail-open，原样返回请求。

### 1.2 触发、记账与压缩

默认配置在 `<Pi agent directory>/dynamite/config.json`：

| 参数 | 默认值 | 含义 |
| --- | ---: | --- |
| occupancy trigger | 65% | 百分比模式；上限钳制为 80%，缺少 usage 不视为命中 |
| reduce queue trigger | 30,000 tokens | 可执行队列所覆盖的 raw-region token 数 |
| protected tail | 10 assistant steps 或 20,000 tokens | 两个条件任一成立就保留该尾部 |
| compression window | 20,000–60,000 tokens | 小于下限不调用摘要模型；单个完整 step 可超过上限 |
| `autoCompress` | `false` | 后台摘要 opt-in；默认不会自动生成新 block |

计量优先取 provider 已报告的 `input + cacheRead + cacheWrite`。相邻 assistant 请求的正向差分是新增 prompt work 的账单级总量；一个差分可能涵盖多条 entry，因此 entry 分摊仍按本地 token estimator 权重估算。无 usage 的尾部和初始历史也走 estimator，不应称为逐 entry 的精确 tokenizer 计数。

当 `autoCompress` 开启时，hook 可为最旧的合格窗口启动一个异步 run：按完整 assistant step 选窗，排除已覆盖内容、opaque boundary、Pi 排除的 bash entry，并留下 protected tail。摘要通过 Pi 导出的 `compact()` 和模型 registry 调用；默认模型是 session model，可覆盖。输出经结构/长度类检查后记作 candidate run/block，**不会立即替换当前请求**；后续 trigger 才将 candidate 提交到活动 projection。结构检查不是独立的语义正确性验证。

每 session 同时最多一个 run；窗口最多重试三次，失败后进入十分钟 cooldown，单次模型调用有五分钟 timeout。压缩模型用量和 accepted/rejected/failed 状态记在 sidecar。

### 1.3 轨迹保存、projection 与工具面

每个 Pi session 有一个 `<Pi agent directory>/dynamite/sessions/<encoded cwd>/<Pi session filename>` JSONL。记录包含 header、run、block、reduce 和 cursor，并锚定写入时的 Pi leaf entry。读取时仅 fold 当前 leaf 的祖先路径上的记录，因此 branch 不需要在 Pi session 外再复制维护一棵树。

请求投影按序应用：

1. 已提交 block 替换其来源 raw entries；
2. 已 reduce 的 compaction block 整体移除；
3. 已 reduce 的普通消息清空正文，但保留 Pi 仍需的协议字段和 tool pairing。

`/ctx-reduce <tags>` 与模型可调用的 `ctx_reduce` 共用队列。目标为 `#N` 或 `Compaction:N`，支持列表和范围。入队本身不改变当前 request；达到阈值、显式 `/ctx-flush` 或 occupancy trigger 后才 apply。工具面还包括 `/ctx-info [sessionId]`、`/ctx-flush` 和 `/dynamite` 配置对话框。原始 Pi JSONL 保持可供 TUI、导出和后续 adapter 读取。

核心文件：[`src/pi-adapter.ts`](../src/pi-adapter.ts)、[`src/snapshot.ts`](../src/snapshot.ts)、[`src/runtime.ts`](../src/runtime.ts)、[`src/projection.ts`](../src/projection.ts)、[`src/store.ts`](../src/store.ts)、[`src/window.ts`](../src/window.ts)、[`src/summarizer.ts`](../src/summarizer.ts)、[`index.ts`](../index.ts)。已实现契约见 [`docs/ctx-runtime-model.md`](ctx-runtime-model.md)。

### 1.4 抽象 Assistant Step 时序图

下图中的 Assistant Step 是可由 user/tool 输入、assistant 输出和工具往返组成的执行步。Pi 可能在一个工具循环内多次触发 `context` hook；sidecar candidate 与模型可见的 committed projection 是两个不同状态。

```mermaid
sequenceDiagram
    actor U as User / Tool result
    participant P as Pi session + agent loop
    participant H as pi-dynamite context hook
    participant S as Dynamite sidecar JSONL
    participant C as Pi compact() summarizer
    participant M as Working model

    loop 每次 provider request / Assistant Step 内的模型调用
        P->>H: context(messages, current leaf)
        H->>P: 读取 raw entries、canonical projection、usage
        H->>H: 过滤 system；对齐 canonical 与 hook 消息
        H->>H: raw entries 赋稳定 ordinal；excluded bash 仅参与对齐
        alt 对齐失败
            H-->>P: 原样返回 incoming messages（fail-open）
        else 对齐成功
            H->>S: 按当前 leaf ancestor fold sidecar state
            H->>H: 投影已 committed blocks 与已 apply reductions
            opt occupancy / reduce threshold / flush 命中
                H->>S: append apply、cursor 与 branch anchor
                H->>H: 重建本次 request projection
            end
            opt autoCompress=true 且存在合格旧窗口
                H-->>C: 完整 step 窗口 + summary instructions
                C->>C: 调 Pi compact()，检查结构输出
                C->>S: append run + candidate block（尚未提交）
            end
            H-->>P: 返回 request-local projected messages
        end
        P->>M: system/tool state + projected conversation
        M-->>P: assistant response / tool call
        P->>P: 正常 append Pi session entries
    end

    U->>H: /ctx-reduce 或 ctx_reduce(tags)
    H->>S: append queued targets；当前 request 不变
```

## 2. 相邻方案：同一问题，不同压缩形态

### 2.1 Magic Context 0.42.6

**逻辑**：Pi/OpenCode 原始轨迹和 tag store → pressure、commit cluster、未处理历史量触发 → 保护 live tail，Historian subagent 分块读取 raw history → 产出 chronological compartments、事实和事件 → 校验 ordinal/range/gap/lookahead → SQLite 持久化 → 后续 transform 将旧历史按 tier/预算衰减后注入。Pi 使用稳定的 `m[0]` 基线与 `m[1]` 增量来兼顾 prompt-cache 稳定性；P1 较详尽，至 P4 退化为 anchor，超过 archive 边界可省略。年龄、importance 和预算压力由确定性 renderer 选档，不需再次调用 LLM。原 session 历史仍可通过 `ctx_expand` 回查，另外的项目 memory/search 负责跨 session 召回。

Pi 工具/命令面包含 `ctx_reduce`（`§N§` 标记）、`ctx_expand`、`ctx_search`、`ctx_memory`、`ctx_note`，以及 `/ctx-wrapup`、`/ctx-recomp`、`/ctx-status`、`/ctx-flush` 等。0.42.6 的 Pi 源码在 compaction 启用时会取消 Pi 原生 `session_before_compact`，并通过 Pi `appendCompaction()` 延后写入自己的边界标记；因此它会改变宿主 session 状态，不能与“只改 outgoing request”的 pi-dynamite 当成相同生命周期。当前两者还都注册 `ctx_reduce`，在同一 Pi 自动发现环境中有工具名冲突；没有验证二者共载兼容性。

**目标**：不只是缩短单次 prompt；它将“长历史分层保留 + 跨 session 项目记忆 + 可搜索/可展开原始轨迹”作为整体，让近期内容保持高保真、旧内容以更低 token 密度仍可被召回，并减少重复注入对 provider prompt cache 的扰动。

**效果证据**：0.42.6 源码含有大量单元、golden 和 host-parity 测试；仓库也提供 LongMemEval runner，用真实 OpenCode HTTP API 重放多 session user turns，在新 session 提问并用 benchmark judge 评分。但该 runner 明确针对 OpenCode，不是本机 Pi 扩展的 live 评测；检查到的源码树只有 runner/judge/config/types，没有随仓库提交的结果文件或可核验准确率。因此可确认“有评测途径”，不能据此声称 Magic Context 的摘要保真率或 LongMemEval 分数。

### 2.2 Pi 原生 `/compact`

**逻辑**：当前 session projection → 按 context 压力和保留设置确定 cut point → 对旧前缀生成 checkpoint 风格摘要（Goal、Constraints、Progress、Decisions、Next Steps 等）→ 在 session 中记录 compaction boundary/summary → 后续 projection 用 summary 加被保留的近期原消息。

**目标**：用 Pi 自己的生命周期将当前 transcript 控制在 context window 内，保留近期细节并为较早历史保存可读 checkpoint；不提供 Magic Context 式跨 session 项目 memory，也不提供 pi-dynamite 的 sidecar reduce queue。区别于 Dynamite 调 `compact()` 来**生成一个旁路 candidate**，Pi 原生 `/compact` 会持久化 host compaction entry，因此不能用于“请求改写、session 轨迹完全不变”的语义。

**效果证据**：Pi 仓库有 compact cut-point、session lifecycle 和模型调用测试，可证明 API 路径和状态转换；本次查阅到的 Pi 文档/源码没有对摘要任务成功率或记忆保真度给出公开量化 benchmark。机制测试不等于输出语义有效。

### 2.3 LLMLingua-2（研究型 token compressor）

**逻辑**：输入 prompt 文本 → 小型 token 分类器（以 GPT-4 token-level 判断/标注蒸馏训练）选择保留 token → 删除低价值 token → 把更短文本交给下游 LLM。它压缩的是 prompt 表示，不负责 Pi entry identity、branch、工具调用原子性、sidecar 恢复或跨 session memory。

**目标**：降低长 prompt 的输入 token、成本和端到端延迟；与管理 agent 轨迹的插件不是同一种产品边界。

**效果证据**：Findings of ACL 2024 论文在 LongBench、MeetingBank、ZeroScrolls、GSM8K、BBH 等任务报告：约 **2–5× prompt compression** 时仍取得有竞争力的任务表现，端到端 latency 改善约 **1.6–2.9×**；压缩器本身相对先前方法约快 **3–6×**。这些是作者报告的特定数据集/模型/比率结果，不代表多轮 coding-agent 的工具协议或关键约束能无损保留，也不是独立复现。论文没有证明可把这些倍率直接套到 pi-dynamite 的摘要窗口。

## 3. 证据等级与结论

| 方案 | 当前能确认的证据 | 不能据此推出 |
| --- | --- | --- |
| pi-dynamite | 最近一次全套回归 `156/156`、strict typecheck、Pi loader smoke；adapter/runtime/projection/branch/boundary/excluded-message 等机制有测试 | 不证明真实 provider 生成的摘要能维持任务成功率；`autoCompress` 默认关闭，当前验证不是压缩质量实验 |
| Magic Context 0.42.6 | 机制测试/golden/parity；仓库提供真实 OpenCode + 官方 LongMemEval judge 的 runner | 没有提交结果分数；runner 不针对 Pi host，也不单独隔离 Historian 摘要对检索得分的因果贡献 |
| Pi 原生 `/compact` | 官方实现及生命周期/cut-point 测试 | 没有从本次查阅资料中找到可复核的任务级保真率或 token-vs-success 曲线 |
| LLMLingua-2 | 同行评审论文的指定基准、压缩率和 latency 数字 | 不能证明 agent trajectory summarization、Pi 工具协议或跨 session 记忆的效果 |

据现有证据，只有 LLMLingua-2 给出了可直接引用的公开量化任务结果；对 pi-dynamite、Magic Context 与 Pi 原生 compact，眼下有实现/路径证据，但还缺“压缩后任务是否仍成功”的公开分数。对 Magic Context，LongMemEval runner 是正向的可复现实验基础，不是结果本身。

### 建议的 pi-dynamite 效果实验

若要回答“压缩形态有多有效”，应固定真实 Pi 轨迹、provider/model、system prompt、工具集合和任务答案，分别跑至少三臂：完整 raw context、Pi 原生 `/compact`、pi-dynamite（开启 `autoCompress`）。Magic Context 应单独运行一臂，不与 pi-dynamite 同时加载，既避免 `ctx_reduce` 冲突，也避免无法归因。每条轨迹设置在压缩前未透露的任务问题，单独评分“只依赖当前 prompt”和“允许调用历史检索”两种能力；记录成功率/关键约束遗漏、实际 provider input tokens、摘要成本与延迟，并报告样本数及置信区间。用精确 ID、错误、决策反转、工具配对、context edit、branch、excluded bash 和边界项做分层案例。这样才能把机制完整性、检索补偿和语义压缩质量分开。

## 4. 资料与来源

**工作区实现与宿主**

- [pi-dynamite runtime contract](ctx-runtime-model.md)、[`src/runtime.ts`](../src/runtime.ts)、[`src/snapshot.ts`](../src/snapshot.ts)、[`src/projection.ts`](../src/projection.ts)、[`src/pi-adapter.ts`](../src/pi-adapter.ts)。
- [Pi Coding Agent 0.87.1 compaction implementation](https://github.com/earendil-works/pi/blob/f07218c4d4bbc12bef056a7058c3dd49dfe41abe/packages/agent/src/harness/compaction/compaction.ts) 与 [compaction tests](https://github.com/earendil-works/pi/blob/f07218c4d4bbc12bef056a7058c3dd49dfe41abe/packages/agent/test/harness/compaction.test.ts)；运行时接口以本机安装版本为准。

**Magic Context**

- [本机 Pi package README](https://github.com/cortexkit/magic-context/blob/698f5721b936dd4569ed59aefba5bc858c9e81c0/packages/pi-plugin/README.md) 与 [0.42.6 package manifest](https://github.com/cortexkit/magic-context/blob/698f5721b936dd4569ed59aefba5bc858c9e81c0/packages/pi-plugin/package.json)。
- [0.42.6 Historian/decay architecture](https://github.com/cortexkit/magic-context/blob/698f5721b936dd4569ed59aefba5bc858c9e81c0/ARCHITECTURE.md)、[Pi integration source](https://github.com/cortexkit/magic-context/blob/698f5721b936dd4569ed59aefba5bc858c9e81c0/packages/pi-plugin/src/index.ts) 与 [LongMemEval runner description](https://github.com/cortexkit/magic-context/blob/698f5721b936dd4569ed59aefba5bc858c9e81c0/packages/plugin/scripts/longmemeval/README.md)。
- [上游当时的 0.43.1 manifest](https://github.com/cortexkit/magic-context/blob/d30bc7054c79b404950c344361de34ddf8ae1cf4/packages/pi-plugin/package.json)，仅用于版本漂移声明。

**研究型压缩**

- Jiang et al., *LLMLingua-2: Data Distillation for Efficient and Faithful Task-Agnostic Prompt Compression*, Findings of ACL 2024: [ACL Anthology](https://aclanthology.org/2024.findings-acl.57/), [arXiv](https://arxiv.org/abs/2403.12968), [reference implementation](https://github.com/microsoft/LLMLingua).

公开资料访问时间：`2026-09-25`。本报告未运行 Magic Context LongMemEval，也未调用外部摘要 provider 生成压缩输出。
