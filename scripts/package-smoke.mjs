import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run via npm run smoke:package -- <host checkout>");
if (!process.argv[2]) throw new Error("Supply the explicit @pakka/agent checkout to build and verify");
const hostRoot = resolve(process.argv[2]);
const artifacts = join(root, "artifacts", "package-smoke");
mkdirSync(artifacts, { recursive: true });
const consumer = realpathSync.native(mkdtempSync(join(tmpdir(), "dynamite-packed-consumer-")));
const env = Object.fromEntries(["PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC", "TEMP", "TMP"].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
// An explicit public-package cache may be shared without importing a user's
// npm configuration or credentials; profiles and installed trees stay isolated.
const npmCache = process.env.DYNAMITE_TEST_NPM_CACHE;
if (npmCache !== undefined) {
 if (!isAbsolute(npmCache) || !lstatSync(npmCache).isDirectory() || lstatSync(npmCache).isSymbolicLink()) throw new Error("Supply a real absolute public-package cache directory");
 env.npm_config_cache = realpathSync.native(npmCache);
}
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
const expected = JSON.parse(readFileSync(join(root,"package.json"),"utf8"));
const pairing=JSON.parse(readFileSync(join(root,"integrations/pakka/pairing.json"),"utf8"));
assert.equal(pairing.schema,"pakka-dynamite.pairing.v1");assert.equal(pairing.host.version,expected.peerDependencies["@pakka/agent"]);assert.equal(pairing.strategy.version,expected.version);
const hostManifest = JSON.parse(readFileSync(join(hostRoot,"packages/agent/package.json"),"utf8"));
assert.equal(hostManifest.name,"@pakka/agent"); assert.equal(hostManifest.version,expected.peerDependencies["@pakka/agent"]);
if (lstatSync(join(hostRoot, "node_modules")).isSymbolicLink()) throw new Error("Host node_modules must be lane-local");
// Reuse the audited, bootstrapped artifact, not a workspace pack bypassing
// Pakka's prepack guard. Source tests consume this same pinned host archive.
const hostArchive = `pakka-agent-${pairing.host.version}.tgz`;
const hostTar = join(root,"artifacts/dependencies",hostArchive);
const provenance = JSON.parse(readFileSync(join(root,"artifacts/dependencies/provenance.json"),"utf8"));
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
assert.equal(digest(hostTar),provenance.sha256,"Host differs from pinned development tarball");
assert.equal(digest(hostTar),pairing.host.tarballSha256,"Host differs from pinned development pairing");
const inspect = spawnSync("tar",["-xOf",basename(hostTar),"package/package.json"],{cwd:dirname(hostTar),env,encoding:"utf8"});
assert.equal(inspect.status,0);const packedHost=JSON.parse(inspect.stdout);
assert.equal(packedHost.version,hostManifest.version);assert.equal(packedHost.dependencies["@earendil-works/pi-durable"],pairing.host.durableVersion);
assert.ok(packedHost.bundleDependencies.includes("@earendil-works/pi-durable"));
const list=spawnSync("tar",["-tf",basename(hostTar)],{cwd:dirname(hostTar),env,encoding:"utf8",maxBuffer:8*1024*1024});
assert.equal(list.status,0);const hostFiles=list.stdout.split(/\r?\n/).filter(path=>path&&!path.endsWith("/"));assert.ok(hostFiles.length>0);
const hostPack={name:packedHost.name,version:packedHost.version,filename:basename(hostTar),shasum:createHash("sha1").update(readFileSync(hostTar)).digest("hex"),integrity:"sha512-"+createHash("sha512").update(readFileSync(hostTar)).digest("base64"),fileCount:hostFiles.length};
copyFileSync(hostTar,join(consumer,hostPack.filename));
const strategyPack = JSON.parse(run("strategy-pack", [npmCli, "pack", "--json", "--ignore-scripts", "--pack-destination", consumer], root))[0];
assert.ok(strategyPack.files.every(file => !file.path.startsWith("artifacts/") && !file.path.includes("node_modules") && !file.path.endsWith(".tgz")));
for (const path of ["skills/dynamite-memory/SKILL.md", "docs/CONTEXT-WORKBENCH.md", "dist/src/context-compiler.js", "dist/src/context-retrieval.js"]) assert.ok(strategyPack.files.some(file => file.path === path), "Missing context-workbench delivery: " + path);
writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "dynamite-external-consumer", private: true, type: "module", dependencies: { "@pakka/agent": "file:./" + hostPack.filename, "@pakka/dynamite": "file:./" + strategyPack.filename }, devDependencies: { typescript: "7.0.2", "@types/node": "26.6.4" } }, null, 2));
run("install", [npmCli, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org"], consumer);
const installed = JSON.parse(readFileSync(join(consumer, "node_modules/@pakka/dynamite/package.json"), "utf8"));
assert.equal(installed.private, true); assert.equal(installed.pi, undefined); assert.equal(installed.version,expected.version);
assert.deepEqual(installed.peerDependencies,expected.peerDependencies); assert.equal(installed.dependencies, undefined);
assert.equal(installed.devDependencies["@pakka/agent"],"file:artifacts/dependencies/"+hostArchive);
assert.equal(installed.exports["."].import, "./dist/index.js"); assert.equal(installed.exports["."].types, "./dist/index.d.ts");
assert.equal(existsSync(join(consumer, "node_modules/@pakka/dynamite/artifacts")), false);
for (const name of ["@pakka/agent", "@pakka/dynamite"]) { const path = join(consumer, "node_modules", name); assert.equal(lstatSync(path).isSymbolicLink(), false); assert.equal(realpathSync(path), path); }
const tree = JSON.parse(run("dependency-tree", [npmCli, "ls", "--all", "--json"], consumer));
writeFileSync(join(consumer,"dependency-tree.json"),JSON.stringify(tree,null,2));
// Read the compatibility smoke from the recorded source baseline; newer checkout
// layouts must not silently change this fixed archive's acceptance input.
assert.match(pairing.host.sourceBase, /^[a-f0-9]{40}$/);
const hostSmokeSources = [];
for (const target of ["smoke.mjs", "native-storage.mjs"]) {
 const source = `consumer/${target}`;
 const result=spawnSync("git",["-C",hostRoot,"show",pairing.host.sourceBase+":"+source],{env,encoding:"utf8",maxBuffer:1024*1024});
 assert.equal(result.status,0,"Missing pinned host consumer: "+source+"\n"+result.stderr);
 writeFileSync(join(consumer,target),result.stdout);
 hostSmokeSources.push({source,base:pairing.host.sourceBase,sha256:createHash("sha256").update(result.stdout).digest("hex")});
}
run("host-smoke", ["--experimental-import-meta-resolve", "smoke.mjs"], consumer);
// Copy unchanged behavior tests; rewrite ONLY their public imports to compiled exports.
mkdirSync(join(consumer, "tests", "helpers"), { recursive: true });
const integrationTests = readdirSync(join(root, "tests")).filter(name => /^(pakka|durable).*\.test\.mjs$/.test(name));
for(const name of pairing.requiredSuites) assert.ok(integrationTests.includes(name),"Missing acceptance suite: "+name);
for (const name of integrationTests) writeFileSync(join(consumer, "tests", name), readFileSync(join(root, "tests", name), "utf8").replaceAll('"../index.ts"', '"@pakka/dynamite"'));
for(const name of readdirSync(join(root,"tests/helpers")).filter(name=>name.endsWith(".mjs")))
 writeFileSync(join(consumer,"tests/helpers",name),readFileSync(join(root,"tests/helpers",name),"utf8").replaceAll('"../../index.ts"','"@pakka/dynamite"'));
copyFileSync(join(root, "scripts/consumer-types.ts"), join(consumer, "consumer-types.ts"));
copyFileSync(join(root, "examples/headless.mjs"), join(consumer, "engine.mjs"));
run("declarations", [join(consumer, "node_modules/typescript/bin/tsc"), "--noEmit", "--strict", "--module", "NodeNext", "--target", "ES2022", "consumer-types.ts"], consumer);
run("engine-example", ["engine.mjs"], consumer);
writeFileSync(join(consumer, "import-check.mjs"), 'import assert from "node:assert/strict"; import { createDynamite } from "@pakka/dynamite"; assert.equal(typeof createDynamite, "function"); await assert.rejects(import("@pakka/dynamite/src/pakka-adapter.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }); await assert.rejects(import("@pakka/agent/dist/pi-adapter.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });\n');
run("import-check", ["import-check.mjs"], consumer);
writeFileSync(join(consumer, "core-check.mjs"), `
import assert from "node:assert/strict";
import * as core from "@pakka/dynamite/core";
for (const [entry, fn] of [["step-feedback","planReduction"], ["application-policy","materialMeter"],
  ["tool-pairs","pairProjection"], ["context-retrieval","createContextReader"]]) {
  const prior = await import("@pakka/dynamite/" + entry);
  assert.equal(typeof core[fn], "function");
  assert.equal(prior[fn], core[fn]);
}
assert.equal(typeof core.selectCompressionWindows, "function");
assert.equal(typeof core.planPhase, "function");
assert.equal(typeof core.projectionPrefix, "function");
await assert.rejects(import("@pakka/dynamite/src/core/phase.js"), {code:"ERR_PACKAGE_PATH_NOT_EXPORTED"});
`);
run("core-check", ["core-check.mjs"], consumer);
const integrationOutput = run("integration-tests", ["--experimental-strip-types", "--experimental-import-meta-resolve", "--test", "--test-reporter=tap", "--test-concurrency=1", "--test-timeout=20000", ...integrationTests.map(name => "tests/" + name)], consumer);
function counts(output) {
 const result = Object.fromEntries(["tests", "pass", "fail", "skipped", "cancelled","todo"].map(key => { const match = output.match(new RegExp("^# " + key + " (\\d+)$", "m")); assert.ok(match, "Missing test count: " + key); return [key, Number(match[1])]; }));
 assert.equal(result.tests,pairing.installedTests,"Installed compatibility matrix changed; update its pairing explicitly"); assert.equal(result.tests,result.pass); for(const key of ["fail","skipped","cancelled","todo"]) assert.equal(result[key],0);
 return result;
}
const cohort = ["pi-coding-agent", "pi-ai", "pi-agent-core", "pi-tui", "chord", "pi-codemode", "pi-mcp", "pi-images", "pi-schema", "pi-telemetry","pi-durable"].map(name => "@earendil-works/" + name);
const inventory = Object.fromEntries(cohort.map(name => [name, []]));
const cohortVersion = pairing.host.durableVersion.split("-")[0];
const expectedVersions = new Map(["pi-ai", "chord", "pi-schema", "pi-telemetry", "pi-codemode"].map(name =>
 ["@earendil-works/" + name, cohortVersion]));
expectedVersions.set("@earendil-works/pi-durable", pairing.host.durableVersion);
expectedVersions.set("@earendil-works/pi-images", "0.1.1");
function walk(node) { for (const [name, child] of Object.entries(node.dependencies ?? {})) { if (inventory[name]) inventory[name].push(child.version); walk(child); } }
walk(tree); for (const name of cohort) {
 inventory[name] = [...new Set(inventory[name])];
 const version = expectedVersions.get(name);
 assert.deepEqual(inventory[name],version ? [version] : [], "Unexpected production dependency: "+name);
}
function beneath(base, path) { const difference = relative(base, path); return !difference.startsWith("..") && !isAbsolute(difference); }
const lock = JSON.parse(readFileSync(join(consumer, "package-lock.json"), "utf8"));
for (const [name, value] of Object.entries(lock.packages)) { if (value.link) throw new Error("Consumer contains workspace link: " + name); if (value.resolved?.startsWith("file:")) assert.ok(!isAbsolute(value.resolved.slice(5)) && !value.resolved.slice(5).includes("..")); }
let requests=0,errors=0;
for(const name of readdirSync(env.DYNAMITE_TEST_ARTIFACTS)){
 const dir=join(env.DYNAMITE_TEST_ARTIFACTS,name); if(!lstatSync(dir).isDirectory()) continue;
 if(existsSync(join(dir,"requests.json"))) requests+=JSON.parse(readFileSync(join(dir,"requests.json"),"utf8")).length;
 if(existsSync(join(dir,"server-errors.json"))) errors+=JSON.parse(readFileSync(join(dir,"server-errors.json"),"utf8")).length;
}
assert.ok(requests>0);assert.equal(errors,0);
const summary = { consumer, hostSmokeSources, node: process.version,npmCache: npmCache ? "explicit-public-package-cache" : "isolated-cold-cache",integrationTests: counts(integrationOutput),testFiles:integrationTests,declarations: "passed",inventory,providerRequests:requests,providerErrors:errors,
 tarballs: [hostPack, strategyPack].map(packed => ({ name: packed.name, version: packed.version, path: join(consumer, packed.filename), shasum: packed.shasum, sha256:digest(join(consumer,packed.filename)),integrity:packed.integrity,files:packed.fileCount??packed.files.length })), evidence: join(consumer, "evidence") };
assert.ok(beneath(realpathSync.native(tmpdir()), consumer));
writeFileSync(join(artifacts, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
