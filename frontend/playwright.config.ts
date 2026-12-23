import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

const CHROMIUM_WORKERS = 6;

export default defineConfig({
	testDir: 'browser-tests',
	outputDir: path.join(tmpdir(), 'listr-browser-tests'),
	preserveOutput: 'failures-only',
	globalSetup: './browser-tests/support/build.ts',
	// Set --workers=4 for a run with several engines; scripts/test-tier.ts does.
	workers: Math.min(CHROMIUM_WORKERS, availableParallelism()),
	fullyParallel: true,
	forbidOnly: true,
	retries: 0,
	timeout: 90_000,
	expect: { timeout: 10_000 },
	reporter: [['list']],
	// A trace of every test costs much processor time. Use --trace on for one test.
	use: { screenshot: 'only-on-failure', trace: 'off' },
	projects: [
		{ name: 'chromium', grepInvert: /@phone-look/, use: { browserName: 'chromium' } },
		{ name: 'firefox', grep: /@all-engines/, use: { browserName: 'firefox' } },
		{ name: 'webkit', grep: /@all-engines/, use: { browserName: 'webkit' } },
		// WebKit is the engine of every iPhone browser.
		{ name: 'phone-look', grep: /@phone-look/, use: { browserName: 'webkit' } }
	]
});
