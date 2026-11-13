# 2026-11-13：History Book 自身授权整改验证

## 固定对象与结果

Dynamite 基线 `e074c14c15b423f4b094d11c1e94a297fa99c116`，宿主基线 `cc1cdd8aead42cd0afe018c75973f09fd369184d`；均为验证时的未提交工作树，后续保存参考分支不倒写此候选和归档身份。环境 Windows x64、Node 24.15.0、npm 11.12.1。

范围是已发表 Book 按自身授权读取、引用元数据不自动继承目标正文读权、真正回源核验目标，以及 `Historian.status()` 的最终自身授权。来源键摘要随版本固定；后装配端口不重读已保存引用或改变旧索引。Book 服务和编辑仍归 Dynamite，Memo 只消费已有公开能力，不把图书馆适配加回上游。

- 目标反例先失败，再修正；保留 Book 本体撤权、目标回源拒绝、旧版本/重开及编码预算对照。
- 格式整理前完整回归 **417/417**；格式后定向 11 文件 **31/31**，分别保留实际时点，不把局部结果称为新全量。
- build、typecheck 与选用文档链接/锚点、格式检查通过。
- 固定安装归档：Dynamite SHA-256 `861bba3b496d0ad5578e199de6481006df56005b075e3701fdba1369ca5373ba`；宿主 Agent `ce2c97aee1e42e59ee519059477486878eee131773ba26a150a052003e17af0d`。它们是产品归档身份，不是证据包 hash。
- 仓库外独立 Book 无需 Memo；真实 Compresser→Historian→Book→Patchouli 分别发表 Book 补注和 Memo Wiki；来源契约 **12/12**，原 Session 重开新增模型请求 **0**。模型只访问本地确定性 provider；不验证自由模型语义质量。

跨仓首批整改复审确认本仓两项修正，但因宿主 RSI 继续 BLOCK；原结果保留。宿主六文件归属修正的后续八阶段 `4f134eb3` 双方 **OK with notes**、无分歧，其间本仓产品字节未改。此局部结论不覆盖全部 RSI 或整体 release。原 Windows 全量子进程崩溃、GUI、Board 与 Historian 执行层重构不在本轮范围。

## 本地证据

`non-board-remediation-evidence-final.zip`，74,548,331 字节，SHA-256 **`3d187fb5530346435233a53764cbeaa8a525f1dc28f26b7f04a614f597bead05`**。内包 11,821 项原文件、外包 9 项封装/文档收尾材料及各 manifest 均逐项读回一致；候选共 2,289 文件，冻结 manifest SHA-256 `771d7659ddb8ee441f07d1b33aeb4b1b29e185830b5d87797d35d72ca9686e52`。

恢复入口：工作区 `.backups/2026-11-13-non-board-remediation/README.md`。仅本地受限保存，未提交或上传原始日志、TAP、逐文件清单、依赖树、截图及证据包。排除临时 profile、数据库与 claim；云端由用户处理。

验证收尾时暂存区为空、尚未提交/推送。用户随后授权保存 `pakka/history-book` 参考分支，不创建 PR 或合并；分支推送不代表整体 release 放行。契约与形成见 [state](../state/history-book.md)、[change](../changes/history-book.md)；宿主固定汇总见 `pakka-history-book/docs/verification/REVIEWED-PUBLICATION.md`。
