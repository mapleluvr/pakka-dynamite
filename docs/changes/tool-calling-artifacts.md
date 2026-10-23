# Tool Calling multi-artifact production

## Formation

The operator requested state-evo investigation and implementation of P2/P3/P4 production on 2026-10-23. [Original design §3.2](../dynamite-design-notes.md#32-提示词与工具约束提交) calls for a controlled tool submission of P1, joint graphs/annotations and clues, with host-bound sources. Source inspection found ordinary assistant text at pakka-adapter → host.infer → result.text and structural P1 checks only.

The adopted [artifact state](../state/artifacts.md) specifies an optional output mode, source-linked graphs/annotations/clues and the strict record boundary. A single submission reuses one trajectory interpretation. Graph merge, agentic evidence reads, independent semantic validation and active model navigation remain research work rather than implicit acceptance claims.

The host's complete OpenSpec record is maintained in the sibling Pakka repository: [change](../../../pakka/openspec/changes/add-auxiliary-tool-output/), [proposal](../../../pakka/openspec/changes/add-auxiliary-tool-output/proposal.md), [design](../../../pakka/openspec/changes/add-auxiliary-tool-output/design.md), [tasks](../../../pakka/openspec/changes/add-auxiliary-tool-output/tasks.md), and its entire [auxiliary-tool-output delta](../../../pakka/openspec/changes/add-auxiliary-tool-output/specs/auxiliary-tool-output/spec.md). The new main spec will be linked when archived. The related [optional-dynamite-product main spec](../../../pakka/openspec/specs/optional-dynamite-product/spec.md) retains the historical product scope. Public host details are in [Strategy API](../../../pakka/docs/reference/STRATEGY-API.md).

## Execution and evidence

Checks selected for this authority/persistence change: failure-first schema/production cases, real Pi/local deterministic HTTP, source/type/build regressions, outside-repository installed public consumers, and the operator-selected independent adversarial review. UI/paid-model runs are outside this selected scope. Actual checks, archive identity and retained RED/GREEN evidence are in [the fixed verification record](../verification/TOOL-CALLING-ARTIFACTS.md). Two selected review attempts failed on B model registration/routing; the original A reports, failure receipts and parent disposition are retained. Source implementation and executed checks are complete, while the full independent protocol and final acceptance remain blocked. The local docs/.temp/active-plan.md tracks that closing work.
