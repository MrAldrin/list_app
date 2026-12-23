import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

/** The two tests share one emulator, so they run one after the other. */
export default defineConfig({
	testDir: 'android-tests',
	outputDir: path.join(tmpdir(), 'listr-android-tests'),
	preserveOutput: 'failures-only',
	globalSetup: './browser-tests/support/build.ts',
	workers: 1,
	forbidOnly: true,
	retries: 0,
	timeout: 300_000,
	expect: { timeout: 10_000 },
	reporter: [['list']]
});
