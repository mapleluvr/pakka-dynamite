import type { DynamiteConfig } from "./config.ts";
import type { CompressionScope } from "./ports.ts";
import { stageProof } from "./store.ts";

export type FixedCompressionScope = Omit<CompressionScope, "basis" | "targetMessages" | "contextMessages">;
export type CompressionWorkData = {
	schema: "dynamite.compression-work.v1" | "dynamite.compression-work.v2";
	stageProof?: string;
	config: DynamiteConfig;
	nativeCorrections: boolean;
	scope: FixedCompressionScope;
};
export function isCompressionWorkSchema(schema: unknown): schema is CompressionWorkData["schema"] {
	return schema === "dynamite.compression-work.v1" || schema === "dynamite.compression-work.v2";
}

/** References and construction inputs are fixed; source bodies stay in host storage. */
export function compressionWork(
	scope: CompressionScope,
	config: DynamiteConfig,
	nativeCorrections: boolean,
): CompressionWorkData {
	const { basis: _basis, targetMessages: _targets, contextMessages: _context, ...fixed } = scope;
	// A v1 worker must not resume a split stage as a whole-span job.
	const retained = scope.change?.preservedUserIds;
	return JSON.parse(
		JSON.stringify({
			schema: retained?.length ? "dynamite.compression-work.v2" : "dynamite.compression-work.v1",
			...(retained?.length ? {stageProof: stageProof(scope.targetFingerprint, scope.targetEntryIds, retained)} : {}),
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
		!isCompressionWorkSchema(work.schema) ||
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
		(s.change !== undefined && (!s.change || s.change.preservedCustomIds !== undefined || typeof s.change.id !== "string" || s.change.id !== s.planId || typeof s.change.digest !== "string" || !/^[a-f0-9]{64}$/.test(s.change.digest) || !strings(s.change.residualEntryIds) || (s.change.preservedUserIds !== undefined && !strings(s.change.preservedUserIds)))) ||
		!s.stepRange ||
		!Number.isSafeInteger(s.stepRange.from) ||
		!Number.isSafeInteger(s.stepRange.to) ||
		s.stepRange.from > s.stepRange.to ||
		"basis" in s ||
		"targetMessages" in s ||
		"contextMessages" in s
	)
		throw new Error("Invalid fixed compression work");
	const retained = s.change?.preservedUserIds;
	if (retained?.length) {
		if (work.schema !== "dynamite.compression-work.v2" ||
			work.stageProof !== stageProof(s.targetFingerprint, s.targetEntryIds, retained))
			throw Error("Invalid split compression work");
	} else if (work.schema !== "dynamite.compression-work.v1" || work.stageProof !== undefined) {
		throw Error("Invalid whole-span compression work");
	}
	return structuredClone(work);
}
