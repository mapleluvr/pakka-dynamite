import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { DYNAMITE_DIR_NAME, DYNAMITE_SESSIONS_DIR_NAME, decodeRecords, foldRecords, type StoreRecord, type HeaderRecord, type SessionIdentity, type StoreState } from "../../src/store.ts";
export * from "../../src/store.ts";
export function dynamiteRoot(agentDir: string): string {
	return join(agentDir, DYNAMITE_DIR_NAME);
}

export function dynamiteSessionsRoot(agentDir: string): string {
	return join(dynamiteRoot(agentDir), DYNAMITE_SESSIONS_DIR_NAME);
}

/** cwd encoding used by the host for its session directory. */
export function encodeCwd(cwd: string): string {
	return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

function baseName(filePath: string): string {
	const parts = filePath.split(/[/\\]/);
	return parts.at(-1) || "";
}

/**
 * Store path for one host session file. Falls back to `<sessionId>.jsonl` when
 * the host session file path is unknown (in-memory sessions).
 */
export function storePathFor(identity: SessionIdentity): string {
	const dir = join(
		dynamiteSessionsRoot(identity.agentDir),
		encodeCwd(identity.cwd),
	);
	const file = identity.sessionFile
		? baseName(identity.sessionFile)
		: `${identity.sessionId}.jsonl`;
	return join(dir, file);
}

/** Appends records, creating the file and its header when missing. */
export function appendRecords(
	path: string,
	records: StoreRecord[],
	options: { header?: HeaderRecord } = {},
): void {
	if (records.length === 0) return;
	mkdirSync(dirname(path), { recursive: true });
	let payload = "";
	if (!existsSync(path) && options.header)
		payload += `${JSON.stringify(options.header)}\n`;
	for (const record of records) payload += `${JSON.stringify(record)}\n`;
	appendFileSync(path, payload, "utf8");
}

export function readRecords(path: string): StoreRecord[] {
	if (!existsSync(path)) return [];
	return decodeRecords(readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line)));
}
/**
 * Store files belonging to one session id, wherever that session was run: the
 * store mirrors the host file name, which embeds the id, so a cross-session
 * lookup needs no host session manager.
 */
export function findStoreFiles(agentDir: string, sessionId: string): string[] {
	const root = dynamiteSessionsRoot(agentDir);
	if (!existsSync(root)) return [];
	const matches: string[] = [];
	const suffix = `_${sessionId}.jsonl`;

	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const dirPath = join(root, entry.name);
		for (const file of readdirSync(dirPath)) {
			if (file === `${sessionId}.jsonl` || file.endsWith(suffix))
				matches.push(join(dirPath, file));
		}
	}
	return matches.sort(compareStrings);
}

function compareStrings(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

export function loadState(
	path: string,
	ancestors: ReadonlySet<string>,
): { state: StoreState; path: string } {
	const records = readRecords(path);
	return { state: foldRecords(records, ancestors), path };
}
