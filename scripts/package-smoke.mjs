import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run via npm run smoke:package -- <host checkout>");
if (!process.argv[2]) throw new Error("Supply the explicit @pakka/agent checkout to build and verify");
const hostRoot = resolve(process.argv[2]);
const artifacts = join(root, "artifacts", "package-smoke");
mkdirSync(artifacts, { recursive: true });
const consumer = mkdtempSync(join(tmpdir(), "dynamite-packed-consumer-"));
const env = Object.fromEntries(["PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC", "TEMP", "TMP"].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
Object.assign(env, { HOME: consumer, USERPROFILE: consumer, PI_CODING_AGENT_DIR: join(consumer, "isolated-profile"), PI_OFFLINE: "1", DO_NOT_TRACK: "1", NO_COLOR: "1",
	DYNAMITE_TEST_ARTIFACTS: join(consumer, "evidence", "dynamite"), PAKKA_TEST_ARTIFACTS: join(consumer, "evidence", "host") });
for (const path of [env.DYNAMITE_TEST_ARTIFACTS, env.PAKKA_TEST_ARTIFACTS]) { mkdirSync(path, { recursive: true }); writeFileSync(join(path, "manifest.jsonl"), ""); }
writeFileSync(join(artifacts, "consumer-path.txt"), consumer + "\n");
function run(name, args, cwd) {
	const result = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8", timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
	writeFileSync(join(artifacts, name + ".log"), "cwd=" + cwd + "\n" + (result.stdout ?? "") + (result.stderr ?? "") + "\nexit=" + result.status + "\n");
	if (result.error || result.status !== 0) throw new Error(name + " failed: " + result.error + "\n" + result.stdout + "\n" + result.stderr);
	return result.stdout;
}
if (lstatSync(join(hostRoot, "node_modules")).isSymbolicLink()) throw new Error("Host node_modules must be lane-local");
run("host-build", [npmCli, "run", "build"], hostRoot);
const hostPack = JSON.parse(run("host-pack", [npmCli, "pack", "--workspace", "@pakka/agent", "--json", "--ignore-scripts", "--pack-destination", consumer], hostRoot))[0];
const strategyPack = JSON.parse(run("strategy-pack", [npmCli, "pack", "--json", "--ignore-scripts", "--pack-destination", consumer], root))[0];
assert.ok(strategyPack.files.every(file => !file.path.startsWith("artifacts/") && !file.path.includes("node_modules") && !file.path.endsWith(".tgz")));
writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "dynamite-external-consumer", private: true, type: "module", dependencies: { "@pakka/agent": "file:./" + hostPack.filename, "@pakka/dynamite": "file:./" + strategyPack.filename }, devDependencies: { typescript: "7.0.2", "@types/node": "26.6.4" } }, null, 2));
run("install", [npmCli, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org"], consumer);
const installed = JSON.parse(readFileSync(join(consumer, "node_modules/@pakka/dynamite/package.json"), "utf8"));
assert.equal(installed.private, true); assert.equal(installed.pi, undefined); assert.deepEqual(installed.peerDependencies, { "@pakka/agent": "0.1.0" }); assert.equal(installed.dependencies, undefined);
assert.equal(installed.devDependencies["@pakka/agent"], "file:artifacts/dependencies/pakka-agent-0.1.0.tgz");
assert.equal(installed.exports["."].import, "./dist/index.js"); assert.equal(installed.exports["."].types, "./dist/index.d.ts");
assert.equal(existsSync(join(consumer, "node_modules/@pakka/dynamite/artifacts")), false);
for (const name of ["@pakka/agent", "@pakka/dynamite"]) { const path = join(consumer, "node_modules", name); assert.equal(lstatSync(path).isSymbolicLink(), false); assert.equal(realpathSync(path), path); }
// Exercise the packed host's cut, artifact and inference boundary separately.
copyFileSync(join(hostRoot, "scripts", "consumer-smoke.mjs"), join(consumer, "host-smoke.mjs"));
run("host-smoke", ["host-smoke.mjs"], consumer);
// Copy unchanged Dynamite behavior tests; the only rewrite is their import of installed compiled exports.
mkdirSync(join(consumer, "tests", "helpers"), { recursive: true });
const integrationTests = readdirSync(join(root, "tests")).filter(name => /^pakka.*\.test\.mjs$/.test(name));
for (const name of integrationTests) writeFileSync(join(consumer, "tests", name), readFileSync(join(root, "tests", name), "utf8").replaceAll('"../index.ts"', '"@pakka/dynamite"'));
copyFileSync(join(root, "tests/helpers/pakka-fixture.mjs"), join(consumer, "tests/helpers/pakka-fixture.mjs"));
const hostTests = readdirSync(join(hostRoot, "packages/agent/test")).filter(name => /\.(ts|mjs)$/.test(name));
mkdirSync(join(consumer, "host-tests"));
for (const name of hostTests) writeFileSync(join(consumer, "host-tests", name), readFileSync(join(hostRoot, "packages/agent/test", name), "utf8").replaceAll('"../src/index.ts"', '"@pakka/agent"'));
copyFileSync(join(root, "scripts/consumer-types.ts"), join(consumer, "consumer-types.ts"));
copyFileSync(join(root, "examples/headless.mjs"), join(consumer, "engine.mjs"));
run("declarations", [join(consumer, "node_modules/typescript/bin/tsc"), "--noEmit", "--strict", "--module", "NodeNext", "--target", "ES2022", "consumer-types.ts"], consumer);
run("engine-example", ["engine.mjs"], consumer);
writeFileSync(join(consumer, "import-check.mjs"), 'import assert from "node:assert/strict"; import { createDynamite } from "@pakka/dynamite"; assert.equal(typeof createDynamite, "function"); await assert.rejects(import("@pakka/dynamite/src/pakka-adapter.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }); await assert.rejects(import("@pakka/agent/dist/pi-adapter.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });\n');
run("import-check", ["import-check.mjs"], consumer);
const integrationOutput = run("integration-tests", ["--experimental-strip-types", "--test", "--test-reporter=tap", "--test-concurrency=1", "--test-timeout=20000", ...integrationTests.map(name => "tests/" + name)], consumer);
const hostOutput = run("host-tests", ["--experimental-strip-types", "--expose-gc", "--test", "--test-reporter=tap", "--test-concurrency=1", ...hostTests.filter(name => name.endsWith(".test.ts")).map(name => "host-tests/" + name)], consumer);
function counts(output) { return Object.fromEntries(["tests", "pass", "fail", "skipped", "cancelled"].map(key => { const match = output.match(new RegExp("^# " + key + " (\\d+)$", "m")); assert.ok(match, "Missing test count: " + key); return [key, Number(match[1])]; })); }
const tree = JSON.parse(run("dependency-tree", [npmCli, "ls", "--all", "--json"], consumer));
const cohort = ["pi-coding-agent", "pi-ai", "pi-agent-core", "pi-tui", "chord", "pi-codemode", "pi-mcp", "pi-telemetry"].map(name => "@earendil-works/" + name);
const inventory = Object.fromEntries(cohort.map(name => [name, []]));
function walk(node) { for (const [name, child] of Object.entries(node.dependencies ?? {})) { if (inventory[name]) inventory[name].push(child.version); walk(child); } }
walk(tree); for (const name of cohort) { inventory[name] = [...new Set(inventory[name])]; assert.deepEqual(inventory[name], ["1.0.3"]); }
function beneath(base, path) { const difference = relative(base, path); return !difference.startsWith("..") && !isAbsolute(difference); }
const lock = JSON.parse(readFileSync(join(consumer, "package-lock.json"), "utf8"));
for (const [name, value] of Object.entries(lock.packages)) { if (value.link) throw new Error("Consumer contains workspace link: " + name); if (value.resolved?.startsWith("file:")) assert.ok(!isAbsolute(value.resolved.slice(5)) && !value.resolved.slice(5).includes("..")); }
const summary = { consumer, node: process.version, hostTests: counts(hostOutput), integrationTests: counts(integrationOutput), declarations: "passed", inventory,
	tarballs: [hostPack, strategyPack].map(packed => ({ name: packed.name, version: packed.version, path: join(consumer, packed.filename), shasum: packed.shasum, sha256: createHash("sha256").update(readFileSync(join(consumer, packed.filename))).digest("hex"), integrity: packed.integrity, files: packed.files.length })), evidence: join(consumer, "evidence") };
assert.ok(beneath(tmpdir(), consumer));
writeFileSync(join(artifacts, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
