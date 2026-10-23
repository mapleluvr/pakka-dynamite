import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

test("host pairing rejects different valid archive bytes before changing staged evidence", () => {
 const evidence = join(root, "artifacts/durable-migration/pairing-guard");
 mkdirSync(evidence, {recursive: true});
 const dir = mkdtempSync(join(evidence, "probe-"));
 const pairing = JSON.parse(readFileSync(join(root, "integrations/pakka/pairing.json"), "utf8"));
 const original = join(root, `artifacts/dependencies/pakka-agent-${pairing.host.version}.tgz`);
 const provenance = join(root, "artifacts/dependencies/provenance.json");
 const before = readFileSync(original), beforeProvenance = readFileSync(provenance);
 assert.deepEqual([...before.subarray(0,2)], [0x1f, 0x8b]);
 // Change only the gzip header timestamp. Payload, CRC, bundle and manifest
 // remain valid; a version-only guard would accept this different artifact.
 const changed = Buffer.from(before); changed[4] ^= 1;
 const tarball = join(dir, "changed-host.tgz"); writeFileSync(tarball, changed);
 const npmCli = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
 assert.ok(existsSync(npmCli), "Verified Node/npm installation required; no fallback install");
 const env=Object.fromEntries(["PATH","PATHEXT","SystemRoot","WINDIR","COMSPEC","TEMP","TMP"].flatMap(key=>process.env[key]?[[key,process.env[key]]]:[]));
 Object.assign(env,{HOME:dir,USERPROFILE:dir,npm_execpath:npmCli,PI_OFFLINE:"1"});
 try {
  const result = spawnSync(process.execPath, [join(root, "scripts/bootstrap-host.mjs"), tarball], {
   cwd: root, env, encoding: "utf8", timeout: 30000,
  });
  writeFileSync(join(dir,"result.json"), JSON.stringify({status:result.status,error:result.error?.code,stdout:result.stdout,stderr:result.stderr},null,2));
  assert.equal(result.error, undefined); assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Host tarball differs/);
  assert.deepEqual(readFileSync(original), before);
  assert.deepEqual(readFileSync(provenance), beforeProvenance);
 } finally {
  // Keep the red ablation's mutated staging bytes out of later gates too.
  if(!readFileSync(original).equals(before))writeFileSync(original,before);
  if(!readFileSync(provenance).equals(beforeProvenance))writeFileSync(provenance,beforeProvenance);
 }
});
