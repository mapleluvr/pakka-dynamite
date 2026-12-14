import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.env.npm_execpath;
if (!npm || !process.argv[2] || !process.argv[3])
  throw new Error("Run npm run smoke:history -- <agent.tgz> <dynamite.tgz>");
const consumer = mkdtempSync(join(tmpdir(), "dynamite-history-consumer-"));
const evidence = join(root, "docs/.temp", "installed-history-" + Date.now());
mkdirSync(evidence, { recursive: true });
const env = Object.fromEntries(
  ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC", "TEMP", "TMP"].flatMap(
    (key) => (process.env[key] ? [[key, process.env[key]]] : []),
  ),
);
Object.assign(env, {
  HOME: consumer,
  USERPROFILE: consumer,
  PI_CODING_AGENT_DIR: join(consumer, "empty-agent"),
  PI_OFFLINE: "1",
  DO_NOT_TRACK: "1",
  NO_COLOR: "1",
});
const dependencies = {},
  archives = [],
  commands = [];
for (const [name, input] of [
  ["@pakka/agent", process.argv[2]],
  ["@pakka/dynamite", process.argv[3]],
]) {
  const path = resolve(input);
  copyFileSync(path, join(consumer, basename(path)));
  dependencies[name] = "file:./" + basename(path);
  archives.push({
    name,
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
  });
}
writeFileSync(
  join(consumer, "package.json"),
  JSON.stringify({ private: true, type: "module", dependencies }, null, 2),
);
for (const file of ["helpers/listen-http.mjs", "installed/history-fixture.mjs", "installed/history-standalone.mjs"]) {
  const destination = join(consumer, "tests", file);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(join(root, "tests", file), destination);
}
function run(name, args) {
  const result = spawnSync(process.execPath, args, {
    cwd: consumer,
    env,
    encoding: "utf8",
    timeout: 600000,
    maxBuffer: 8 * 1024 * 1024,
  });
  commands.push({ name, code: result.status, error: result.error?.message });
  writeFileSync(
    join(evidence, name + ".log"),
    (result.stdout ?? "") + (result.stderr ?? ""),
  );
  writeFileSync(
    join(evidence, "result.json"),
    JSON.stringify(
      {
        consumer,
        archives,
        commands,
        status: result.status === 0 ? "running" : "failed",
      },
      null,
      2,
    ),
  );
  if (result.status !== 0 || result.error)
    throw new Error(name + " failed; see " + evidence);
}
run("install", [npm, "install", "--ignore-scripts", "--no-audit", "--no-fund"]);
run("standalone", ["tests/installed/history-standalone.mjs", join(consumer, "standalone")]);
run("book-example", ["node_modules/@pakka/dynamite/examples/history-book.mjs"]);
writeFileSync(
  join(evidence, "result.json"),
  JSON.stringify({ status: "passed", consumer, archives, commands }, null, 2),
);
console.log(JSON.stringify({ status: "passed", consumer, evidence }));
