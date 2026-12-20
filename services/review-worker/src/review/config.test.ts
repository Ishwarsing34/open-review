import { describe, expect, it } from 'vitest';
import { globToRegExp } from '../diff/filter.js';
import { DEFAULT_REPO_CONFIG, instructionsFor, loadRepoConfig, parseRepoConfig } from './config.js';

describe('repo config', () => {
    it('parses a full config', () => {
        const { config, error } = parseRepoConfig(
            [
                'enabled: true',
                'ignore: ["docs/**", "**/*.snap"]',
                'instructions: |',
                '  Use Result types.',
                'path_instructions:',
                '  - path: "src/api/**"',
                '    instructions: Validate input with zod.',
                'max_files: 20',
            ].join('\n'),
        );
        expect(error).toBeUndefined();
        expect(config).toEqual({
            enabled: true,
            ignore: ['docs/**', '**/*.snap'],
            instructions: 'Use Result types.',
            pathInstructions: [{ path: 'src/api/**', instructions: 'Validate input with zod.' }],
            maxFiles: 20,
        });
    });

    it('an empty file means the defaults', () => {
        expect(parseRepoConfig('')).toEqual({ config: DEFAULT_REPO_CONFIG, source: '.reviewpilot.yml' });
    });

    it('invalid YAML, wrong types and unknown keys fall back to the defaults with a reason', () => {
        expect(parseRepoConfig('ignore: [unclosed').error).toMatch(/not valid YAML/);
        expect(parseRepoConfig('max_files: lots').error).toMatch(/max_files/);
        expect(parseRepoConfig('enable: false').error).toMatch(/ignored/); // typo must not silently pass
        expect(parseRepoConfig('enable: false').config).toBe(DEFAULT_REPO_CONFIG);
    });

    it('loads the first file that exists', async () => {
        const files: Record<string, string> = { '.reviewpilot.yaml': 'enabled: false' };
        const loaded = await loadRepoConfig(async (p) => files[p] ?? null);
        expect(loaded).toMatchObject({ source: '.reviewpilot.yaml', config: { enabled: false } });
        expect(await loadRepoConfig(async () => null)).toEqual({ config: DEFAULT_REPO_CONFIG });
    });

    it('selects instructions for the files in a batch', () => {
        const { config } = parseRepoConfig(
            'instructions: global\npath_instructions:\n  - path: "src/api/**"\n    instructions: api rule\n  - path: "web/**"\n    instructions: web rule',
        );
        expect(instructionsFor(config, ['src/api/users.ts', 'README.md'], globToRegExp)).toEqual([
            'global',
            'For src/api/** (src/api/users.ts): api rule',
        ]);
    });
});
