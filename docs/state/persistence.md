# Dynamite 持久化

Dynamite 的计划、调用结果和 P1–P4 产物由宿主以稳定身份保存在 SQLite 中，提交确认后发布可消费结果。结构端口见 [ENGINE-PORTS](../ENGINE-PORTS.md)。

## 存储与提交

业务 Session 和长期 Compresser Session 各有独立的 SQLite 存储、schema、writer 和提交序列。宿主使用 Pi 的公开 Storage/document/commit 接口，并按 WAL/FULL 策略管理连接。Dynamite 取得冻结的数据和身份绑定的命令。

`RuntimePorts.append()` 的结果可以是 Promise；引擎等待实际提交确认，再返回接受的结果。产物版本、run/block、同版 P1 text 与 P2/P3/P4 bundle、精确采纳回执和本地 checkpoint 在同一业务提交中出现。独立窗口的 HTTP 可以并行，采纳队列依据当前版本分配独立 block ID。

一条 reduce 记录可含多个目标。对绑定完整工具交互的 Assistant 目标，`callGroup` 保存有序来源（条目身份、编号、可用的内容版本和消息）的 SHA-256；queue 和 apply 保留同一指纹。记录中不复制参数。处理旧记录时保持原有按项语义；缺少指纹或当前来源不匹配时不能据此移出整组调用。

一笔 `pair-edit` 按当前路径锚定提交身份及有序回执。逐 Pair 记录拒绝原因，或来源组指纹、提交前有效值指纹和精简投影；精简投影中未变子树沿用固定来源。应用游标的 `lastTrigger.appliedPairIds` 只引用本次采纳项，重开按路径累积，重验每个来源、类型、容器及投影前提。旧游标缺少该字段时贡献零项。按需比对还原结果与原文即可得知字段变化。

跨用户输入的主动摘要同时保存完整来源和仍以原文保留的有序 `change.preservedUserIds`。对这种分段替换，落盘的 `sourceFingerprint` 使用 `stage-v1`，绑定原始内容指纹、有序来源和保留范围。读取核验后还原内容指纹，继续按当前来源版本、实际分段与授权检查。整段替换沿用原内容指纹。旧记录按写入语义解释，读取不改写旧范围。

## 历史裁切

`history-cut` 为锚定当前路径的增量，按顺序保存首次移出投影的来源 ID、Session 与 Conversation 范围内的来源证明、工作与请求身份、裁切 ID、时间、前后输入量、有效上限与一次性授权标记。证明覆盖来源顺序、编号、内容版本和原生模型贡献；无需再存正文或授权。宿主预演不提交裁切。实际采用时，宿主核对同一请求的依据、版本、权限和最终编码，再以裁切 ID 为事务身份提交。前序整理的已确认版本保持有效；裁切已采用与后续发送各有回执。

重开先按路径折叠，再重验来源；重复、损坏或来源不符的有效记录不得静默跳过。累计范围按原文序号重建，相邻部分合并，中间的保留组保持原位置，全部范围只放一个回读标记。只读版本随原文、分支导航、末端或产物变化而失效。旧读者无法解析新记录，换版前保留匹配程序与一致冷备；回退先保全新增工作并核对已发生效果，不删记录直接接管。

## 固定工作

工作保存 plan/job 身份、来源 ID、指纹和内容版本、窗口位置、请求构造参数、配置、模型顺序及有限尝试额度。正文保存在原生历史中；计划用固定引用取得原输入。计划先确认，再准备外部调用。

每个 attempt 保存原预算预约、请求摘要、结果及 usage 状态。完成失败后的 checkpoint 保存下一次模型位置及适用的绝对重试时间。改变配置停止旧链；恢复使用计划中的精确配置与原有限额度。

主动替代的内容与范围摘要绑定原操作 ID，相同提交读回原状态，异内容拒绝复用。直接提交不预留模型调用；委托工作复用固定 work/checkpoint 与原结果恢复。Sidekick 的 settled 条件以宿主 RuntimeRecords 持久化，CAS 胜者取得一次发送资格；未知投递仅按原身份核对。日常与水位提示只在请求投影中呈现。重开按当前材料判断新建议，按[稳定前缀](context-workbench.md#已发送提示与稳定前缀durable-prefix)恢复有效范围内的既有展示决定；已过期的建议仅保留其历史表示。Pakka 的 `prefix` artifact 锚定当前路径，按材料身份和版本保存展示决定（包括空提示）及失效位置。写入沿用宿主的 artifact 版本检查，提交后重取投影依据；计划持久化只证明准备完成。

[History Cut](context-workbench.md#容量耗尽时的-history-cut) 的路径、来源版本、截断边界与省略标记随同期采纳的变更、前缀决定及回执共同提交。重开时从原 Session 验证覆盖范围和回读依据，无法核对时暂停相关投影。提交确认与实际发送证据分别记录。

队列和实际应用仍折叠自原 reduce / block / cursor 记录。cursor.lastTrigger 保留兼容的 cause，新增可选 policyReason 区分 pressure、urgent、volume、ride、wait。缺失时沿用原分类。等待计数、可比样本、输入下界与前缀指纹仅用于当前引擎实例的调度，均不构成可恢复的执行权。

派生索引独立于业务数据库，正文分块与覆盖 checkpoint 同事务提交。默认服务使用内存连接；持久化连接由装配者提供并负责关闭。来源改版先撤下旧命中，覆盖未完成时明确返回 incomplete。

跨用户输入的分段委托使用 `dynamite.compression-work.v2`，恢复前核对同一份分段证明。整段委托与后台生成沿用 v1。旧执行器不得以整段任务接管 v2。已确认封存的响应从原工作身份接续本地采纳。

## 恢复

`DynamiteService.recover()` 经当前 binding 重验来源与授权，继续原计划。planned 工作可进行首次请求；已确认失败的尝试从保存的后继位置继续；已封存结果继续本地验证和采纳。未知外部效果保持原 attempt、预约与隔离状态，等待核对。原操作 token 的序列化值不构成新授权。

Compresser 的完整候选与业务最终封存之间通过原 Session/Conversation、job/attempt 身份和请求摘要核对。跨库中断恢复使用原结果，HTTP 次数和已消费预算保持不变。每个 Compressor Conversation 的 incident、计数、lastError 和 seal 独立保存。

宿主撤销新工作后，已开始的尝试仍可结算／quarantine；结算结束再关闭存储。存储关闭未确认时保留 writer claim。受信任宿主维护命令在确认原进程退出、claim 精确匹配和数据库身份后释放原 claim。

## 读取

P1 与同版 bundle 的 [artifact API](artifacts.md) 保留固定来源、校验范围和当前或过期状态。查询取得冻结结果，不触发推理。reduce 改变 P1 的请求驻留，产物来源仍可读取。

原生历史以公开 ID/cursor 分页读取。日常刷新沿最后确认的 ID 增量加载，显式 reload 和新 Conversation 重新建立读取集；reload 同时冷读重验领域链。编号和来源证明使用当前可见历史，当前 frame 仍会物化这部分历史。

采用来路：[SQLite 形成记录](../changes/sqlite-persistence.md)。
