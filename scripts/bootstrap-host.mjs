import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pairing = JSON.parse(readFileSync(join(root, "integrations/pakka/pairing.json"), "utf8"));
if (pairing.schema !== "pakka-dynamite.pairing.v1" || pairing.host.version !== "0.5.1" || !/^[0-9a-f]{64}$/.test(pairing.host.tarballSha256)) throw new Error("Invalid pinned compatibility pairing");
if (!process.argv[2]) throw new Error("Supply an explicit @pakka/agent checkout or tarball");
const input = resolve(process.argv[2]);
const destination = join(root, "artifacts", "dependencies");
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run via npm run bootstrap:host -- <host checkout or tarball>");
mkdirSync(destination, { recursive: true });
function run(args, cwd) {
	const result = spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: "utf8", timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
	if (result.error || result.status !== 0) throw new Error(String(result.error ?? "") + result.stdout + result.stderr);
	return result.stdout;
}
let tarball = input;
if (!input.endsWith(".tgz")) {
	const manifest = JSON.parse(readFileSync(join(input, "packages", "agent", "package.json"), "utf8"));
	if (manifest.name !== "@pakka/agent" || manifest.version !== "0.5.1" || !manifest.private)
		throw new Error("Expected private @pakka/agent@0.5.1 checkout");
	const modules = join(input, "node_modules");
	if (existsSync(modules) && (lstatSync(modules).isSymbolicLink() || !lstatSync(modules).isDirectory())) throw new Error("Host dependencies must be a lane-local directory, not a symlink");
	if (!existsSync(modules)) run(["ci", "--ignore-scripts", "--no-audit", "--no-fund"], input);
	const temporary = mkdtempSync(join(tmpdir(), "dynamite-host-pack-"));
	// Use Pakka's audited production staging, not a workspace pack bypassing
	// its guard (which leaves a build-only file: Durable dependency).
	run(["run", "pack:agent", "--", temporary], input);
	tarball = join(temporary, "pakka-agent-0.5.1.tgz");
}
// Inspect the packed manifest without installing or running any package script.
const inspect = spawnSync("tar", ["-xOf", basename(tarball), "package/package.json"], { cwd: dirname(tarball), encoding: "utf8" });
if (inspect.status !== 0) throw new Error("Cannot inspect supplied host tarball: " + inspect.stderr);
const manifest = JSON.parse(inspect.stdout);
if (manifest.name !== "@pakka/agent" || manifest.version !== "0.5.1" || !manifest.private || manifest.dependencies?.["@earendil-works/pi-durable"] !== "1.0.3-pakka.1" || !manifest.bundleDependencies?.includes("@earendil-works/pi-durable"))
	throw new Error("Expected audited private @pakka/agent@0.5.1 tarball with bundled Durable 1.0.3-pakka.1");
const sha256 = createHash("sha256").update(readFileSync(tarball)).digest("hex");
if (sha256 !== pairing.host.tarballSha256) throw new Error("Host tarball differs from the pinned development pairing; rebase the pairing explicitly, never overwrite historical evidence");
const installed = join(destination, "pakka-agent-0.5.1.tgz");
if (resolve(tarball) !== resolve(installed)) copyFileSync(tarball, installed);
writeFileSync(join(destination, "provenance.json"), JSON.stringify({ name: manifest.name, version: manifest.version,
	source: input, sha256: createHash("sha256").update(readFileSync(installed)).digest("hex") }, null, 2) + "\n");
console.log("Prepared artifacts/dependencies/pakka-agent-0.5.1.tgz; when its bytes change run npm install --package-lock-only --ignore-scripts --no-audit --no-fund --save-dev @pakka/agent@file:artifacts/dependencies/pakka-agent-0.5.1.tgz, review the integrity change, then npm ci.");
