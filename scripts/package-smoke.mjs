import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run this smoke via npm run smoke:package");
function run(command, args, cwd) {
	const result = spawnSync(command, args, { cwd, encoding: "utf8" });
	if (result.error || result.status !== 0) throw new Error(`${command} ${args.join(" ")}\n${result.error ?? ""}${result.stdout}${result.stderr}`);
	return result.stdout;
}
const packed = JSON.parse(run(process.execPath, [npmCli, "pack", "--json", "--pack-destination", "artifacts"], root))[0];
const consumer = mkdtempSync(join(tmpdir(), "dynamite-consumer-"));
writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }));
run(process.execPath, [npmCli, "install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", join(root, "artifacts", packed.filename)], consumer);
const installed = JSON.parse(readFileSync(join(consumer, "node_modules/@pakka/dynamite/package.json"), "utf8"));
assert.equal(installed.private, true);
assert.equal(installed.pi, undefined);
assert.equal(installed.peerDependencies, undefined);
assert.equal(installed.dependencies, undefined);
assert.equal(installed.exports["."].import, "./dist/index.js");
assert.equal(installed.exports["."].types, "./dist/index.d.ts");
writeFileSync(join(consumer, "smoke.mjs"), readFileSync(join(root, "examples/headless.mjs"), "utf8"));
console.log(run(process.execPath, ["smoke.mjs"], consumer).trim());
writeFileSync(join(consumer, "consumer.ts"), `import { DynamiteRuntime, type HostBase, type HostView, type RuntimeFrame, type RuntimeLifecycle, type RuntimePorts, type CompressionScope, type CompressionJob, type ProjectionResult, type SummaryRange, type InferenceRequest, type AppendReceipt, type MessageLike, type RunRecord } from "@pakka/dynamite";
export function construct(base: HostBase): DynamiteRuntime { return new DynamiteRuntime(base); }
export type PortSurface = [HostView, RuntimeFrame, RuntimeLifecycle, RuntimePorts, CompressionScope, CompressionJob, ProjectionResult, SummaryRange, InferenceRequest, AppendReceipt, MessageLike, RunRecord];
`);
run(process.execPath, [join(root, "node_modules/typescript/lib/tsc.js"), "--noEmit", "--strict", "--module", "NodeNext", "--target", "ES2022", "--lib", "ES2022,DOM", "consumer.ts"], consumer);
console.log(JSON.stringify({ consumer, tarball: join(root, "artifacts", packed.filename), shasum: packed.shasum, integrity: packed.integrity, declarationCheck: "passed", runtimeDependencies: "none" }, null, 2));
