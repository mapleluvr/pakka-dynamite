import { DatabaseSync, backup } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The test runner enables the public parent-URL resolver. Use the exact cohort
// installed inside @pakka/agent, not another top-level Durable dependency.
const anchor = import.meta.resolve("@pakka/agent");
const { openNodeSqliteStorage } = await import(
	import.meta.resolve("@earendil-works/pi-durable/storage/sqlite/node", anchor)
);
const { BACKGROUND_CONTEXT } = await import(import.meta.resolve("@earendil-works/chord/context", anchor));

export async function withSnapshot(file, read) {
	const directory = await mkdtemp(join(tmpdir(), "dynamite-sqlite-read-"));
	let source, storage;
	try {
		source = new DatabaseSync(file, { readOnly: true });
		const snapshot = join(directory, "snapshot.sqlite");
		await backup(source, snapshot);
		source.close();
		source = undefined;
		storage = await openNodeSqliteStorage(snapshot);
		return await read(storage);
	} finally {
		source?.close();
		try {
			await storage?.close(BACKGROUND_CONTEXT);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
}

/** Logical entry history, independent of WAL checkpoint timing and domain docs.
 * Each line is a queried native record, not a line from a JSONL backend. */
export async function readConversationText(file, conversationId) {
	const id = Number(conversationId);
	if (!Number.isSafeInteger(id) || id < 1) throw new Error("Invalid native Conversation identity");
	return withSnapshot(file, async (storage) => {
		const entries = [];
		let cursor;
		do {
			const page = await storage.scanEntries(
				{ conversationId: id, order: "ascending" },
				128,
				cursor,
				BACKGROUND_CONTEXT,
			);
			entries.push(...page.items);
			cursor = page.next;
		} while (cursor);
		return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
	});
}

/** A real connection-level write exclusion. It applies to the open host's next
 * commit; renaming or chmod of a WAL database file is not such an exclusion. */
export function blockSqliteWrites(file) {
	const connection = new DatabaseSync(file);
	connection.exec("BEGIN IMMEDIATE");
	let closed = false;
	return () => {
		if (closed) return;
		closed = true;
		try {
			connection.exec("ROLLBACK");
		} finally {
			connection.close();
		}
	};
}
