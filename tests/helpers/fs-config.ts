import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_CONFIG, normalizeConfig, type DynamiteConfig } from "../../src/config.ts";
import { dynamiteRoot } from "./fs-store.ts";
export * from "../../src/config.ts";
export const CONFIG_FILE_NAME = "config.json";

export function configPath(agentDir: string): string {
	return join(dynamiteRoot(agentDir), CONFIG_FILE_NAME);
}

/**
 * Cache for the parsed config file. The request path asks for the config
 * several times per provider request, and the file only changes when this
 * extension writes it or the user edits it: mtime + size is enough, plus an
 * explicit invalidation from `writeConfig`.
 */
const configCache = new Map<
	string,
	{ mtimeMs: number; size: number; config: DynamiteConfig; warnings: string[] }
>();

/** Copies the mutable parts so callers can never mutate the cached config. */
function cloneConfig(config: DynamiteConfig): DynamiteConfig {
	return {
		...config,
		threshold: { ...config.threshold },
		protectedTail: { ...config.protectedTail },
		compressionFallbackModels: [...config.compressionFallbackModels],
	};
}

export function readConfig(agentDir: string): {
	config: DynamiteConfig;
	path: string;
	warnings: string[];
} {
	const path = configPath(agentDir);
	let stamp: { mtimeMs: number; size: number } | undefined;
	try {
		const stat = statSync(path);
		stamp = { mtimeMs: stat.mtimeMs, size: stat.size };
	} catch {
		stamp = undefined;
	}

	const cached = configCache.get(path);
	if (
		cached &&
		stamp &&
		cached.mtimeMs === stamp.mtimeMs &&
		cached.size === stamp.size
	) {
		return {
			config: cloneConfig(cached.config),
			path,
			warnings: cached.warnings,
		};
	}

	if (!stamp) {
		configCache.delete(path);
		return {
			config: cloneConfig(DEFAULT_CONFIG),
			path,
			warnings: [],
		};
	}

	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		const { config, warnings } = normalizeConfig(parsed);
		configCache.set(path, { ...stamp, config, warnings });
		return { config: cloneConfig(config), path, warnings };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			config: cloneConfig(DEFAULT_CONFIG),
			path,
			warnings: [`config unreadable (${message}); using defaults`],
		};
	}
}

export function writeConfig(agentDir: string, config: DynamiteConfig): string {
	const path = configPath(agentDir);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf8");
	configCache.delete(path);
	return path;
}
