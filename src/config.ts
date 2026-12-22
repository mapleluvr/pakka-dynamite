/**
 * Pure configuration normalization. Acquisition is owned by the caller.
 * Defaults mirror docs/ctx-runtime-model.md: occupancy threshold 65% (clamped
 * at 80%), protected tail 10 steps || 20000 tokens (unit: agentic step), and
 * queue threshold 30000 tokens measured from billed usage.
 */

import {
	DEFAULT_PROTECTED_TAIL,
	MIN_PROTECTED_STEPS,
	normalizeProtectedTail,
	type ProtectedConfig,
} from "./protected-tail.ts";
import { QUEUE_THRESHOLD_TOKENS, type OccupancyThreshold } from "./queue.ts";

export type DynamiteConfig = {
	enabled: boolean;
	threshold: OccupancyThreshold;
	protectedTail: ProtectedConfig;
	queueThresholdTokens: number;
	/** Start async compression runs without waiting for a trigger. */
	autoCompress: boolean;
	/** Ordinary triggers apply background P1 only in automatic mode. */
	applicationMode: "automatic" | "only-force-push";
	/** Optional pressure threshold for applying ready material, independent of route admission. */
	forceThresholdPercentage: number | null;
	/** Advisory messages; automatic follow-up execution requires explicit host assembly. */
	sidekick: boolean;
	/** Windows below this size are not worth a model call. */
	compressionWindowTokens: number;
	/** Upper bound for one compression window (a single step may exceed it). */
	compressionMaxWindowTokens: number;
	/**
	 * Provider output cap for one summary. `0` (the default) leaves the cap to the
	 * host model. A capped/truncated result retries the same fixed window before
	 * trying the next configured model.
	 */
	compressionMaxOutputTokens: number;
	/** Tool mode submits P1 and source-linked P2/P3/P4 through one output call. */
	compressionFormat: "text" | "tool";
	/** P1 guidance handed to the summarizer. */
	compressionInstructions: string;
	/**
	 * Assistant steps of already-covered context sent with each window so the
	 * summary keeps continuity. 0 sends the target alone.
	 */
	compressionContextSteps: number;
	/** Number of attempts made for each model before moving to the next fallback. */
	compressionAttemptsPerModel: number;
	/** Ordered provider/model fallback chain after the primary compressor. */
	compressionFallbackModels: string[];
	/** Append the active session model after configured fallback models. */
	compressionFallbackToSessionModel: boolean;
	/** Thinking level forwarded to supported host inference options. */
	compressionThinkingLevel?: CompressionThinkingLevel;
	/** "provider/model" used for async compression; resolved by the host registry. */
	compressionModel?: string;
};

export const COMPRESSION_THINKING_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;
export type CompressionThinkingLevel =
	(typeof COMPRESSION_THINKING_LEVELS)[number];

/**
 * Pi's summarizer frames the call with its checkpoint template
 * (`## Goal` / `## Constraints` / `## Progress` / `## Next Steps`). The
 * configured instructions complement that template.
 */
export const DEFAULT_COMPRESSION_INSTRUCTIONS = [
	"Keep exact identifiers — paths, symbols, commands, error strings, model names — and the reasons behind decisions.",
	"Drop acknowledgements, restated instructions and dead ends that left no trace; prefer dense facts over prose.",
].join("\n");

export const DEFAULT_CONFIG: DynamiteConfig = {
	enabled: true,
	threshold: { mode: "percentage", percentage: 65 },
	protectedTail: DEFAULT_PROTECTED_TAIL,
	queueThresholdTokens: QUEUE_THRESHOLD_TOKENS,
	// Opt-in because background summaries add provider calls and become candidates
	// for later request projection.
	autoCompress: false,
	applicationMode: "only-force-push",
	forceThresholdPercentage: 90,
	sidekick: false,
	compressionWindowTokens: 20000,
	compressionMaxWindowTokens: 60000,
	compressionMaxOutputTokens: 0,
	compressionFormat: "text",
	compressionInstructions: DEFAULT_COMPRESSION_INSTRUCTIONS,
	compressionContextSteps: 4,
	compressionAttemptsPerModel: 3,
	compressionFallbackModels: [],
	compressionFallbackToSessionModel: false,
};

function asPositiveNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: undefined;
}

function readBoolean(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function asPositiveInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0
		? value
		: undefined;
}

/** 0 is meaningful for `compressionContextSteps`, so this differs from `asPositiveNumber`. */
function asNonNegativeInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value >= 0
		? value
		: undefined;
}

function readThreshold(value: unknown): OccupancyThreshold | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as {
		mode?: unknown;
		percentage?: unknown;
		tokens?: unknown;
	};
	if (raw.mode === "percentage") {
		const percentage = asPositiveNumber(raw.percentage);
		return percentage === undefined
			? undefined
			: { mode: "percentage", percentage };
	}
	if (raw.mode === "tokens") {
		const tokens = asPositiveNumber(raw.tokens);
		return tokens === undefined ? undefined : { mode: "tokens", tokens };
	}
	return undefined;
}

/**
 * Reads the protected tail. `steps` is the unit since the step-granularity
 * change; a legacy `turns` value is accepted and read as steps so an existing
 * file keeps its intent instead of silently falling back to the default.
 */
function readProtectedTail(value: unknown): ProtectedConfig | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as { steps?: unknown; turns?: unknown; tokens?: unknown };
	const steps = asPositiveNumber(raw.steps ?? raw.turns);
	const tokens = asPositiveNumber(raw.tokens);
	if (steps === undefined || tokens === undefined) return undefined;
	return normalizeProtectedTail({ steps, tokens });
}

/** Coerces arbitrary parsed JSON into a usable config, collecting what it dropped. */
export function normalizeConfig(raw: unknown): {
	config: DynamiteConfig;
	warnings: string[];
} {
	const warnings: string[] = [];
	const config: DynamiteConfig = {
		...DEFAULT_CONFIG,
		threshold: { ...DEFAULT_CONFIG.threshold },
	};
	if (!raw || typeof raw !== "object") {
		if (raw !== undefined && raw !== null)
			warnings.push("config is not an object; using defaults");
		return { config, warnings };
	}
	const input = raw as Record<string, unknown>;

	const enabled = readBoolean(input.enabled);
	if (enabled !== undefined) config.enabled = enabled;
	else if (input.enabled !== undefined)
		warnings.push("enabled must be a boolean; using default");

	const threshold = readThreshold(input.threshold);
	if (threshold) config.threshold = threshold;
	else if (input.threshold !== undefined)
		warnings.push("threshold is malformed; using default");

	const protectedTail = readProtectedTail(input.protectedTail);
	if (protectedTail) config.protectedTail = protectedTail;
	else if (input.protectedTail !== undefined)
		warnings.push("protectedTail is malformed; using default");
	if (config.protectedTail.steps < MIN_PROTECTED_STEPS) {
		warnings.push(
			`protectedTail.steps below the floor (${MIN_PROTECTED_STEPS}); raised`,
		);
		config.protectedTail = normalizeProtectedTail(config.protectedTail);
	}

	const queueThreshold = asPositiveNumber(input.queueThresholdTokens);
	if (queueThreshold !== undefined) config.queueThresholdTokens = queueThreshold;
	else if (input.queueThresholdTokens !== undefined)
		warnings.push("queueThresholdTokens is malformed; using default");

	if (input.compressionFormat === "text" || input.compressionFormat === "tool") config.compressionFormat = input.compressionFormat;
	else if (input.compressionFormat !== undefined) warnings.push("compressionFormat must be text or tool; using default");

	if (input.applicationMode === "only-force-push" || input.applicationMode === "automatic") config.applicationMode = input.applicationMode;
	else if (input.applicationMode !== undefined) warnings.push("applicationMode must be only-force-push or automatic; using default");

	if (input.forceThresholdPercentage === null) config.forceThresholdPercentage = null;
	else if (typeof input.forceThresholdPercentage === "number" && Number.isFinite(input.forceThresholdPercentage) && input.forceThresholdPercentage > 80 && input.forceThresholdPercentage < 100) config.forceThresholdPercentage = input.forceThresholdPercentage;
	else if (input.forceThresholdPercentage !== undefined) warnings.push("forceThresholdPercentage must be null or between 80 and 100");
	if (typeof input.sidekick === "boolean") config.sidekick = input.sidekick;
	else if (input.sidekick !== undefined) warnings.push("sidekick must be boolean");

	const autoCompress = readBoolean(input.autoCompress);
	if (autoCompress !== undefined) config.autoCompress = autoCompress;
	else if (input.autoCompress !== undefined)
		warnings.push("autoCompress must be a boolean; using default");

	const windowTokens = asPositiveNumber(input.compressionWindowTokens);
	if (windowTokens !== undefined) config.compressionWindowTokens = windowTokens;
	else if (input.compressionWindowTokens !== undefined)
		warnings.push("compressionWindowTokens is malformed; using default");

	const windowCap = asPositiveNumber(input.compressionMaxWindowTokens);
	if (windowCap !== undefined) config.compressionMaxWindowTokens = windowCap;
	else if (input.compressionMaxWindowTokens !== undefined)
		warnings.push("compressionMaxWindowTokens is malformed; using default");
	if (config.compressionMaxWindowTokens < config.compressionWindowTokens) {
		warnings.push(
			"compressionMaxWindowTokens is below compressionWindowTokens; raised to the minimum",
		);
		config.compressionMaxWindowTokens = config.compressionWindowTokens;
	}

	// 0 means "let the provider/model decide", so this one allows zero.
	const outputCap = asNonNegativeInt(input.compressionMaxOutputTokens);
	if (outputCap !== undefined) config.compressionMaxOutputTokens = outputCap;
	else if (input.compressionMaxOutputTokens !== undefined)
		warnings.push(
			"compressionMaxOutputTokens must be a non-negative integer; using default",
		);

	if (
		typeof input.compressionInstructions === "string" &&
		input.compressionInstructions.trim()
	) {
		config.compressionInstructions = input.compressionInstructions;
	} else if (input.compressionInstructions !== undefined) {
		warnings.push(
			"compressionInstructions must be a non-empty string; using default",
		);
	}

	const contextSteps = asNonNegativeInt(input.compressionContextSteps);
	if (contextSteps !== undefined) config.compressionContextSteps = contextSteps;
	else if (input.compressionContextSteps !== undefined)
		warnings.push(
			"compressionContextSteps must be a non-negative integer; using default",
		);

	const attempts = asPositiveInt(input.compressionAttemptsPerModel);
	if (attempts !== undefined) config.compressionAttemptsPerModel = attempts;
	else if (input.compressionAttemptsPerModel !== undefined)
		warnings.push(
			"compressionAttemptsPerModel must be a positive integer; using default",
		);

	if (input.compressionFallbackModels !== undefined) {
		if (
			Array.isArray(input.compressionFallbackModels) &&
			input.compressionFallbackModels.every(
				(model) => typeof model === "string" && model.trim().length > 0,
			)
		) {
			config.compressionFallbackModels = input.compressionFallbackModels.map((model) =>
				model.trim(),
			);
		} else {
			warnings.push(
				"compressionFallbackModels must be an array of non-empty strings; using default",
			);
		}
	}

	const fallbackToSession = readBoolean(input.compressionFallbackToSessionModel);
	if (fallbackToSession !== undefined)
		config.compressionFallbackToSessionModel = fallbackToSession;
	else if (input.compressionFallbackToSessionModel !== undefined)
		warnings.push(
			"compressionFallbackToSessionModel must be a boolean; using default",
		);

	if (input.compressionThinkingLevel !== undefined) {
		if (
			typeof input.compressionThinkingLevel === "string" &&
			(COMPRESSION_THINKING_LEVELS as readonly string[]).includes(
				input.compressionThinkingLevel,
			)
		) {
			config.compressionThinkingLevel =
				input.compressionThinkingLevel as CompressionThinkingLevel;
		} else {
			warnings.push(
				"compressionThinkingLevel is malformed; using the session level",
			);
		}
	}

	if (
		typeof input.compressionModel === "string" &&
		input.compressionModel.trim()
	) {
		config.compressionModel = input.compressionModel.trim();
	} else if (input.compressionModel !== undefined) {
		warnings.push("compressionModel must be a non-empty string; ignoring");
	}

	return { config, warnings };
}
