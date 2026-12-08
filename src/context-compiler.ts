import type { CompressionReceipt } from "./context-change.ts";
import type { MessageLike } from "./entries.ts";

export type ContextCompilationSource = {
  readonly operationId: string;
  readonly sessionId: string;
  readonly entryIds: readonly string[];
  readonly contentVersions: readonly string[];
  readonly messages: readonly MessageLike[];
};
/** A prepared target retains its original read/write checks through asynchronous processing. */
export type ContextCompilation = {
  readonly source: ContextCompilationSource;
  submit(replacementText: string): Promise<CompressionReceipt>;
};
/** Supplied by the composition root, with its own finite execution and original-result recovery. */
export type ContextCompiler = {
  run(
    source: ContextCompilationSource,
    instructions: string,
    signal?: AbortSignal,
  ): Promise<string>;
};
export async function compileContext(
  target: ContextCompilation,
  compiler: ContextCompiler,
  instructions: string,
  signal?: AbortSignal,
): Promise<CompressionReceipt> {
  if (
    typeof instructions !== "string" ||
    !instructions.trim() ||
    instructions.length > 16384
  )
    throw Error("Invalid compiler instructions");
  signal?.throwIfAborted();
  const text = await compiler.run(
    structuredClone(target.source),
    instructions,
    signal,
  );
  signal?.throwIfAborted();
  return target.submit(text);
}
