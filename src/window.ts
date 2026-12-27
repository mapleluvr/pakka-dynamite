import type { MessageLike } from "./entries.ts";
import type * as Core from "./core/window.ts";

export { selectCompressionWindow, selectCompressionWindows, windowMessages, contextStepsBefore } from "./core/window.ts";
export type WindowEntry = Core.WindowEntry<MessageLike>;
export type CompressionWindow = Core.CompressionWindow<MessageLike>;
export type WindowInput = Core.WindowInput<MessageLike>;
export type ContextSelection = Core.ContextSelection<MessageLike>;
