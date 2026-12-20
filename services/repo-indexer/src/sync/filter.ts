const EXCLUDED_DIRS = new Set([
    'node_modules',
    '.git',
    'dist',
    'build',
    'out',
    '.next',
    '.nuxt',
    '.turbo',
    'coverage',
    '.cache',
    '__pycache__',
    '.venv',
    'venv',
    'vendor',
    'third_party',
    'generated',
    '__generated__',
]);

const EXCLUDED_EXTENSIONS = [
    '.lock',
    '.min.js',
    '.min.css',
    '.map',
    '.snap',
    '.svg',
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.ico',
    '.bmp',
    '.pdf',
    '.zip',
    '.tar',
    '.gz',
    '.tgz',
    '.7z',
    '.jar',
    '.exe',
    '.dll',
    '.so',
    '.dylib',
    '.bin',
    '.wasm',
    '.woff',
    '.woff2',
    '.ttf',
    '.otf',
    '.eot',
    '.mp3',
    '.mp4',
    '.mov',
    // data files: no value for code review and expensive to embed
    '.csv',
    '.tsv',
    '.xls',
    '.xlsx',
    '.parquet',
    '.jsonl',
    '.ndjson',
    '.db',
    '.sqlite',
    '.pkl',
    '.npy',
    '.h5',
];

const EXCLUDED_FILE_NAMES = new Set([
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'bun.lockb',
    'Cargo.lock',
    'poetry.lock',
    'Gemfile.lock',
    'composer.lock',
    'go.sum',
    '.DS_Store',
    'Thumbs.db',
]);

/** Source files above this are almost always generated or data; skipping them saves embedding quota. */
export const MAX_FILE_SIZE = 256 * 1024;

/** Why a file is not indexed, or null if it should be. Decided from the tree alone, before any download. */
export function skipReason(path: string, size: number | undefined): string | null {
    const parts = path.split('/');
    const name = parts.at(-1) ?? path;
    if (EXCLUDED_FILE_NAMES.has(name)) return 'lockfile or system file';
    if (parts.slice(0, -1).some((p) => EXCLUDED_DIRS.has(p))) return 'excluded directory';
    const lower = name.toLowerCase();
    if (EXCLUDED_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'excluded extension';
    if (size !== undefined && size > MAX_FILE_SIZE) return 'too large';
    if (size === 0) return 'empty';
    return null;
}
