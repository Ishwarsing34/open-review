import type { DiffFile } from './parse.js';

export interface SkippedFile {
    path: string;
    reason: string;
}

export interface FilterOptions {
    /** Skip any single file with more changed lines than this. */
    maxChangedLinesPerFile: number;
    /** Review at most this many files. */
    maxFiles: number;
    /** Extra path globs to ignore (simple `*` and `**` support). */
    ignore?: string[];
}

export const DEFAULT_FILTER_OPTIONS: FilterOptions = { maxChangedLinesPerFile: 1500, maxFiles: 50 };

const LOCKFILES = new Set([
    'package-lock.json',
    'npm-shrinkwrap.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lockb',
    'Cargo.lock',
    'poetry.lock',
    'Pipfile.lock',
    'Gemfile.lock',
    'composer.lock',
    'go.sum',
    'flake.lock',
    'packages.lock.json',
]);

const SKIP_EXTENSIONS =
    /\.(png|jpe?g|gif|webp|ico|bmp|tiff?|svg|pdf|zip|gz|tgz|tar|7z|rar|jar|war|woff2?|ttf|otf|eot|mp3|mp4|mov|avi|wasm|exe|dll|so|dylib|bin|dat|lock|snap|map)$/i;

const GENERATED_PATTERNS: RegExp[] = [
    /(^|\/)node_modules\//,
    /(^|\/)vendor\//,
    /(^|\/)third_party\//,
    /(^|\/)(dist|build|out|coverage)\//,
    /(^|\/)\.next\//,
    /(^|\/)__generated__\//,
    /(^|\/)generated\//,
    /\.min\.(js|css)$/i,
    /\.(generated|gen)\.[a-z]+$/i,
    /\.pb\.(go|cc|h)$/,
    /_pb2\.py$/,
    /\.d\.ts\.map$/,
];

export function globToRegExp(glob: string): RegExp {
    let re = '';
    for (let i = 0; i < glob.length; i++) {
        const ch = glob[i] as string;
        if (ch === '*') {
            if (glob[i + 1] === '*') {
                re += '.*';
                i++;
                if (glob[i + 1] === '/') i++;
            } else re += '[^/]*';
        } else if (ch === '?') re += '[^/]';
        else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`);
}

/** Why a file should not be reviewed, or null if it should. */
export function skipReason(file: DiffFile, options: FilterOptions = DEFAULT_FILTER_OPTIONS): string | null {
    const name = file.path.split('/').pop() ?? file.path;
    if (file.status === 'deleted') return 'deleted';
    if (file.binary) return 'binary file';
    if (LOCKFILES.has(name)) return 'lockfile';
    if (SKIP_EXTENSIONS.test(name)) return 'binary or asset file';
    if (GENERATED_PATTERNS.some((p) => p.test(file.path))) return 'generated or vendored code';
    if (options.ignore?.some((g) => globToRegExp(g).test(file.path))) return 'ignored by configuration';
    if (file.hunks.length === 0) return file.status === 'renamed' ? 'renamed without changes' : 'no textual changes';
    if (file.additions === 0) return 'only removals';
    if (file.additions + file.deletions > options.maxChangedLinesPerFile)
        return `too large (${file.additions + file.deletions} changed lines, limit ${options.maxChangedLinesPerFile})`;
    return null;
}

export function filterFiles(
    files: DiffFile[],
    options: FilterOptions = DEFAULT_FILTER_OPTIONS,
): { reviewable: DiffFile[]; skipped: SkippedFile[] } {
    const reviewable: DiffFile[] = [];
    const skipped: SkippedFile[] = [];
    for (const file of files) {
        const reason = skipReason(file, options);
        if (reason) skipped.push({ path: file.path, reason });
        else if (reviewable.length >= options.maxFiles)
            skipped.push({ path: file.path, reason: `over the ${options.maxFiles}-file limit` });
        else reviewable.push(file);
    }
    return { reviewable, skipped };
}
