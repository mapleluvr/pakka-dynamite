import { workQuery, workOutput, continueInput, sourceInput, sourceOutput } from "../primary-contract.ts";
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
  actionResultSchema,
} from "./contract.ts";
const action = (
  id: string,
  permission: ExtensionAction["permission"],
  effect: ExtensionAction["effect"],
  input: ExtensionAction["input"],
  output: ExtensionAction["output"],
  version = 1,
): ExtensionAction => ({
  id,
  version,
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
      "从 Conversation 的 ⋯ 菜单打开「上下文与压缩」，也可输入 /dynamite。设置按 Conversation 保存；在「工作状态」查看并应用就绪候选。",
    capabilities:
      "为 Agent 提供原文检索、回读、移出与压缩工具。可分别设置后台摘要生成、普通应用模式、Force-Compact 与整理提示，也可启停 Historian 自动记史。关闭自动记史会保留已发表的 Book；模型调用受宿主授权与预算约束。",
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
    action("view", "read", "read", viewInput, viewSchema, 2),
    action("save", "manage", "write", saveSchema, saveResultSchema),
    action("receipt", "read", "read", receiptInput, nullable(receiptSchema)),
    action(
      "reconcile",
      "manage",
      "write",
      receiptInput,
      nullable(receiptSchema),
    ),
    action("run", "manage", "model", actionInput, actionResultSchema, 2),
    action("primary-work", "read", "read", workQuery, workOutput),
    action("history-source", "read", "read", sourceInput, sourceOutput),
    action("continue-primary", "send", "model", continueInput, workOutput),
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
