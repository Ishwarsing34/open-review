import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['{apps,services,packages}/*/src/**/*.test.ts', 'scripts/**/*.test.{ts,mjs}'],
        exclude: ['**/node_modules/**', '**/dist/**', 'apps/web/**'],
        environment: 'node',
    },
});
