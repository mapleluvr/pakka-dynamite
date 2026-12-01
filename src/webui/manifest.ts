import type {
  ExtensionManifest,
  ExtensionAction,
} from "@pakka/protocol/extensions";
import {
  viewInput,
  viewSchema,
  saveSchema,
  saveResultSchema,
  receiptSchema,
  receiptInput,
  nullable,
  actionInput,
} from "./contract.ts";
const action = (
  id: string,
  permission: ExtensionAction["permission"],
  effect: ExtensionAction["effect"],
  input: ExtensionAction["input"],
  output: ExtensionAction["output"],
): ExtensionAction => ({
  id,
  version: 1,
  scope: "conversation",
  permission,
  effect,
  timeoutMs: 5000,
  input,
  output,
});
export const manifest: ExtensionManifest = {
  api: 1,
  id: "dynamite",
  version: "0.5.0",
  title: "Dynamite",
  metadata: {
    description: "管理对话上下文、压缩策略与 History Book。",
    publisher: "Pakka",
    source: "@pakka/dynamite",
    interaction:
      "从对话菜单进入上下文与压缩。各 Conversation 独立保存设置；History Book 与工作状态在同一页面查看。",
    capabilities:
      "读取上下文状态与已保存产物；按明确操作保存策略、启停自动压缩和 History Book，或执行一次压缩。模型调用沿当前授权与预算。",
  },
  entries: [
    {
      id: "configuration",
      title: "上下文与压缩",
      location: "conversation",
      scope: "conversation",
      interface: "configuration",
    },
  ],
  facets: {
    backend: "webui.js",
    webui: {
      entry: "index.js",
      publicDir: "public",
      api: 2,
      runtime: "react19-astryx0.7.15",
      styles: ["dynamite.css"],
    },
  },
  services: ["dynamite"],
  actions: [
    action("view", "read", "read", viewInput, viewSchema),
    action("save", "manage", "write", saveSchema, saveResultSchema),
    action("receipt", "read", "read", receiptInput, nullable(receiptSchema)),
    action(
      "reconcile",
      "manage",
      "write",
      receiptInput,
      nullable(receiptSchema),
    ),
    action("run", "manage", "model", actionInput, viewSchema),
  ],
  commands: [
    {
      id: "dynamite",
      title: "Dynamite 设置",
      slash: "dynamite",
      interface: "configuration",
    },
  ],
  interfaces: [
    {
      id: "configuration",
      title: "上下文与压缩",
      slot: "settings",
      scope: "conversation",
      export: "DynamiteSettings",
      navigation: false,
    },
  ],
};
