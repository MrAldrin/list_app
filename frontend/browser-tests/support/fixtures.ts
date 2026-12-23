import { mkdirSync, statSync } from 'node:fs';
import { test as base, expect } from '@playwright/test';
import { BrowserSessions, type OpenSession } from './sessions';
import { TestServer } from './server';

type TestFixtures = {
	/** A folder for this test. It is kept only if the test fails. */
	tmpPath: string;
	/** The app server with an empty database and a new Home room. */
	server: TestServer;
	/** Open pages in new browser contexts: `openSession(role, options)`. */
	openSession: OpenSession;
};

type WorkerFixtures = {
	/** One app server for all tests of this worker. */
	sharedServer: TestServer;
};

function expectNoServerError(log: string): void {
	for (const sign of [
		'Unexpected API error',
		'"logLevel":"ERROR"',
		'"logLevel":"FATAL"',
		'UnhandledPromiseRejection'
	])
		expect(log, log).not.toContain(sign);
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
	// Playwright requires the `{}` pattern for a fixture without dependencies.
	// oxlint-disable-next-line no-empty-pattern
	tmpPath: async ({}, use, testInfo) => {
		mkdirSync(testInfo.outputDir, { recursive: true });
		await use(testInfo.outputDir);
	},

	sharedServer: [
		// oxlint-disable-next-line no-empty-pattern
		async ({}, use, workerInfo) => {
			const directory = `${workerInfo.project.outputDir}/server-${workerInfo.workerIndex}`;
			mkdirSync(directory, { recursive: true });
			const server = await TestServer.create(directory);
			try {
				await server.start();
				await use(server);
			} finally {
				await server.stop();
			}
		},
		{ scope: 'worker' }
	],

	// Tests share one server process per worker; starting one takes about a
	// second. A test that stops or restarts the server, or needs a server that no
	// earlier test has used, asks for its own with the tag `@own-server`.
	server: async ({ sharedServer, tmpPath }, use, testInfo) => {
		if (testInfo.tags.includes('@own-server')) {
			const server = await TestServer.create(tmpPath);
			try {
				await server.start();
				await use(server);
			} finally {
				await server.stop();
			}
			expectNoServerError(server.log());
			return;
		}
		sharedServer.resetData();
		const logStart = statSync(sharedServer.logPath).size;
		await use(sharedServer);
		const { running } = sharedServer;
		const newLog = sharedServer.log(logStart);
		// Keep the worker's later tests usable, then fail this one.
		if (!running) await sharedServer.start();
		expect(running, 'The test stopped the shared server; tag it @own-server.').toBe(true);
		expectNoServerError(newLog);
	},

	openSession: async ({ browser, tmpPath }, use) => {
		const sessions = new BrowserSessions(browser, tmpPath);
		try {
			await use(sessions.newPage);
		} finally {
			await sessions.close();
		}
	}
});

export { expect };
