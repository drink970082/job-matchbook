import type { Config } from 'jest'

/**
 * Aggregator config: runs BOTH the jsdom unit project and the node integration
 * project so a single `--coverage` run merges them into one report (and one
 * threshold gate that accounts for lines only the integration suite covers).
 */
const config: Config = {
    projects: ['<rootDir>/jest.config.ts', '<rootDir>/jest.integration.config.ts'],
    // Serial: a sub-project's maxWorkers is NOT honored under `projects`, and the
    // integration files share one SQLite file — parallel runs race. Serial across
    // all projects keeps the merged coverage run correct (it's small enough).
    maxWorkers: 1,
    coverageProvider: 'v8',
    collectCoverageFrom: [
        'src/lib/**/*.{ts,tsx}',
        'src/components/**/*.{ts,tsx}',
        '!src/components/ui/**',          // shadcn primitives, not our logic
        '!src/**/*.d.ts',
        '!src/**/__tests__/**',
    ],
    coveragePathIgnorePatterns: ['/node_modules/', '/src/test-utils/'],
    // A few points under the measured values (97.8 / 94.2 / 91.4 / 97.8, #486);
    // ratchet UP as tests are added, never down.
    coverageThreshold: {
        global: { statements: 94, branches: 91, functions: 88, lines: 94 },
    },
}

export default config
