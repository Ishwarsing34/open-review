import { parse } from 'yaml';
import { z } from 'zod';

/**
 * Per-repository settings from `.reviewpilot.yml`. Read from the PR's **base** branch, so a pull request cannot
 * switch off or loosen its own review.
 *
 * ```yaml
 * enabled: true                  # false: post nothing (the check run reports "skipped")
 * ignore:                        # extra path globs to skip (`*` = one segment, `**` = any depth)
 *   - "docs/**"
 *   - "**\/*.generated.ts"
 * instructions: |                # guidance added to every review of this repo
 *   We use Result types instead of exceptions.
 * path_instructions:             # guidance for matching files only
 *   - path: "src/api/**"
 *     instructions: "Every handler must validate input with zod."
 * max_files: 50                  # review at most this many files per run
 * ```
 */
export const CONFIG_PATHS = ['.reviewpilot.yml', '.reviewpilot.yaml'] as const;

const MAX_INSTRUCTIONS = 2000;

const ConfigSchema = z
    .object({
        enabled: z.boolean().default(true),
        ignore: z.array(z.string().min(1).max(200)).max(100).default([]),
        instructions: z.string().max(MAX_INSTRUCTIONS).optional(),
        path_instructions: z
            .array(
                z.object({ path: z.string().min(1).max(200), instructions: z.string().min(1).max(MAX_INSTRUCTIONS) }),
            )
            .max(20)
            .default([]),
        max_files: z.number().int().min(1).max(200).optional(),
    })
    .strict();

export interface RepoConfig {
    enabled: boolean;
    ignore: string[];
    instructions?: string;
    pathInstructions: { path: string; instructions: string }[];
    maxFiles?: number;
}

export const DEFAULT_REPO_CONFIG: RepoConfig = { enabled: true, ignore: [], pathInstructions: [] };

export interface LoadedConfig {
    config: RepoConfig;
    /** Which file it came from, when one exists. */
    source?: string;
    /** Set when the file exists but is invalid: the defaults are used and the summary says why. */
    error?: string;
}

/** Parses and validates a config file. Never throws: an invalid file yields the defaults plus an error. */
export function parseRepoConfig(text: string, source: string = CONFIG_PATHS[0]): LoadedConfig {
    let raw: unknown;
    try {
        raw = parse(text) ?? {};
    } catch (error) {
        return {
            config: DEFAULT_REPO_CONFIG,
            source,
            error: `${source} is not valid YAML: ${(error as Error).message.split('\n')[0]}`,
        };
    }
    const result = ConfigSchema.safeParse(raw);
    if (!result.success) {
        const issue = result.error.issues[0];
        const where = issue?.path.length ? issue.path.join('.') : 'file';
        return {
            config: DEFAULT_REPO_CONFIG,
            source,
            error: `${source} was ignored: ${where}: ${issue?.message ?? 'invalid'}`,
        };
    }
    const c = result.data;
    return {
        source,
        config: {
            enabled: c.enabled,
            ignore: c.ignore,
            ...(c.instructions?.trim() ? { instructions: c.instructions.trim() } : {}),
            pathInstructions: c.path_instructions,
            ...(c.max_files ? { maxFiles: c.max_files } : {}),
        },
    };
}

/** Loads the first config file that exists at `ref`. `read` returns null when a file is missing. */
export async function loadRepoConfig(read: (path: string) => Promise<string | null>): Promise<LoadedConfig> {
    for (const path of CONFIG_PATHS) {
        const text = await read(path);
        if (text !== null) return parseRepoConfig(text, path);
    }
    return { config: DEFAULT_REPO_CONFIG };
}

/** Repo-wide instructions plus those whose glob matches a file in the batch. */
export function instructionsFor(config: RepoConfig, paths: string[], toRegExp: (glob: string) => RegExp): string[] {
    const out: string[] = [];
    if (config.instructions) out.push(config.instructions);
    for (const p of config.pathInstructions) {
        const re = toRegExp(p.path);
        const matching = paths.filter((path) => re.test(path));
        if (matching.length) out.push(`For ${p.path} (${matching.join(', ')}): ${p.instructions}`);
    }
    return out;
}
