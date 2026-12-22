import type { DynamiteConfig } from "./config.ts";
import type { CompressionScope } from "./ports.ts";

export type FixedCompressionScope = Omit<CompressionScope, "basis" | "targetMessages" | "contextMessages">;
export type CompressionWorkData = {
	schema: "dynamite.compression-work.v1";
	config: DynamiteConfig;
	nativeCorrections: boolean;
	scope: FixedCompressionScope;
};
/** References and construction inputs are fixed; source bodies stay in host storage. */
export function compressionWork(
	scope: CompressionScope,
	config: DynamiteConfig,
	nativeCorrections: boolean,
): CompressionWorkData {
	const { basis: _basis, targetMessages: _targets, contextMessages: _context, ...fixed } = scope;
	return JSON.parse(
		JSON.stringify({
			schema: "dynamite.compression-work.v1",
			config,
			nativeCorrections,
			scope: fixed,
		}),
	);
}
/** Domain metadata is data, not a new capability. The host reauthorizes its own work. */
export function readCompressionWork(value: unknown): CompressionWorkData {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Invalid compression work metadata");
	const work = value as CompressionWorkData,
		s = work.scope;
	const strings = (v: unknown): v is string[] =>
		Array.isArray(v) && v.every((x) => typeof x === "string" && x.length > 0);
	if (
		work.schema !== "dynamite.compression-work.v1" ||
		typeof work.nativeCorrections !== "boolean" ||
		!work.config ||
		!s ||
		typeof s.planId !== "string" ||
		!s.planId ||
		typeof s.sessionId !== "string" ||
		!strings(s.targetEntryIds) ||
		!s.targetEntryIds.length ||
		!strings(s.contextEntryIds) ||
		!strings(s.targetContentVersions) ||
		!strings(s.contextContentVersions) ||
		s.targetContentVersions.length !== s.targetEntryIds.length ||
		s.contextContentVersions.length !== s.contextEntryIds.length ||
		!s.models?.length ||
		s.models.some((m) => typeof m.provider !== "string" || typeof m.id !== "string") ||
		!Number.isSafeInteger(s.maxAttempts) ||
		s.maxAttempts < 1 ||
		!Number.isSafeInteger(s.inputBlockId) ||
		s.inputBlockId! < 1 ||
		typeof s.anchorEntryId !== "string" ||
		typeof s.targetFingerprint !== "string" ||
		(s.instructions !== undefined && (typeof s.instructions !== "string" || !s.instructions.trim() || Buffer.byteLength(s.instructions) > 65536)) ||
		(s.change !== undefined && (!s.change || typeof s.change.id !== "string" || s.change.id !== s.planId || typeof s.change.digest !== "string" || !/^[a-f0-9]{64}$/.test(s.change.digest) || !strings(s.change.residualEntryIds) || (s.change.preservedUserIds !== undefined && !strings(s.change.preservedUserIds)))) ||
		!s.stepRange ||
		!Number.isSafeInteger(s.stepRange.from) ||
		!Number.isSafeInteger(s.stepRange.to) ||
		s.stepRange.from > s.stepRange.to ||
		"basis" in s ||
		"targetMessages" in s ||
		"contextMessages" in s
	)
		throw new Error("Invalid fixed compression work");
	return structuredClone(work);
}
