import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Fixture writer only. The host must already be closed; open the exact public
 * Durable dependency bundled by that installed host, never a second implementation.
 * This seeds genuine native entries for the governed host to consume on reopen.
 * No native objects escape this test helper or enter the production graph.
 */
export async function seedNativeHistory(file, conversationId, drafts) {
	await assert.rejects(access(join(dirname(file), "pakka-writer.json")), (error) => error.code === "ENOENT");
	const anchor = import.meta.resolve("@pakka/agent");
	const root = import.meta.resolve("@earendil-works/pi-durable", anchor);
	const [{ createSession }, { openNodeSqliteStorage }, { BACKGROUND_CONTEXT }] = await Promise.all([
		import(root),
		import(import.meta.resolve("@earendil-works/pi-durable/storage/sqlite/node", anchor)),
		import(import.meta.resolve("@earendil-works/chord/context", root)),
	]);
	const session = createSession(await openNodeSqliteStorage(file));
	try {
		return await session.commit(async (tx) => {
			const records = [];
			for (const build of drafts) {
				const draft = typeof build === "function" ? build(records) : build;
				const entry = await tx.appendEntry(Number(conversationId), draft);
				records.push(entry);
			}
			return records;
		}, BACKGROUND_CONTEXT);
	} finally {
		await session.close(BACKGROUND_CONTEXT);
	}
}
