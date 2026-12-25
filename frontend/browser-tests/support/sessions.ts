import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import type {
	Browser,
	BrowserContext,
	BrowserContextOptions,
	Page,
	Request,
	WebError
} from '@playwright/test';

const API_PREFIX = '/api/v1/';
const API_QUIET_MS = 300;
const API_IDLE_TIMEOUT_MS = 5_000;

type PageState = {
	/** API requests that have not answered yet. */
	pending: Set<Request>;
	lastActivity: number;
	/** The test holds the live stream on purpose, so it never answers. */
	liveStreamHeld: boolean;
	/** The test reloads the page while requests are open. */
	expectsReloadCancel: boolean;
};

const states = new WeakMap<Page, PageState>();

export function pageState(page: Page): PageState {
	let state = states.get(page);
	if (!state) {
		state = {
			pending: new Set(),
			lastActivity: performance.now(),
			liveStreamHeld: false,
			expectsReloadCancel: false
		};
		states.set(page, state);
	}
	return state;
}

/**
 * Remember which API requests of the page have not answered yet.
 *
 * `lost` collects each request that failed or that a page load cancelled. A
 * teardown error shows the list, so a cancelled request has a name.
 *
 * A live stream counts as answered when its response starts.
 *
 * A request of a document that the page has left never answers: a page load
 * cancels it, often without a failure event. It is dropped when the new
 * document arrives. Keeping it made each close wait the full idle time.
 */
function trackApiRequests(page: Page, lost: string[]): void {
	const state = pageState(page);
	let leaving = false;

	function ended(request: Request): void {
		if (state.pending.delete(request)) state.lastActivity = performance.now();
	}

	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
			leaving = true;
		} else if (request.url().includes(API_PREFIX)) {
			state.pending.add(request);
			state.lastActivity = performance.now();
		}
	});
	page.on('framenavigated', (frame) => {
		// A new document: every request of the old one is cancelled now.
		if (!leaving || frame !== page.mainFrame()) return;
		leaving = false;
		for (const request of state.pending)
			lost.push(`${request.method()} ${request.url()} (open when the page loaded ${frame.url()})`);
		state.pending.clear();
		state.lastActivity = performance.now();
	});
	page.on('response', (response) => ended(response.request()));
	page.on('requestfinished', ended);
	page.on('requestfailed', (request) => {
		if (request.url().includes(API_PREFIX))
			lost.push(`${request.method()} ${request.url()} (${request.failure()?.errorText})`);
		ended(request);
	});
}

/**
 * Wait until the page has sent no API request for a short while.
 *
 * The room reloads and reopens its live stream after route changes. WebKit
 * reports requests that a navigation or a closing page cancels as page
 * errors, so tests wait before they leave a page.
 */
export async function waitForApiIdle(page: Page): Promise<void> {
	const state = states.get(page);
	if (!state) return;
	const deadline = performance.now() + API_IDLE_TIMEOUT_MS;
	while (performance.now() < deadline && !page.isClosed()) {
		const quiet = performance.now() - state.lastActivity >= API_QUIET_MS;
		const waiting = [...state.pending].some(
			(request) => !(state.liveStreamHeld && request.url().endsWith('/events'))
		);
		if (quiet && !waiting) return;
		await page.waitForTimeout(25);
	}
}

/**
 * WebKit only: leave or close a page after its requests ended, because WebKit
 * reports each cancelled request as a page error. A test that cancels requests
 * on purpose sets `expectsReloadCancel`; its page leaves at once.
 */
function settleBeforeLeaving(page: Page): void {
	const settle = async () => {
		if (!pageState(page).expectsReloadCancel) await waitForApiIdle(page);
	};
	const goto = page.goto.bind(page);
	const reload = page.reload.bind(page);
	const close = page.close.bind(page);
	page.goto = async (...args) => {
		await settle();
		return goto(...args);
	};
	page.reload = async (...args) => {
		await settle();
		return reload(...args);
	};
	page.close = async (...args) => {
		await settle();
		return close(...args);
	};
}

// WebKit reports a request that a reload cancels as a page error, e.g.
// "/api/v1/rooms/<slug>/session due to access control checks."
const RELOAD_CANCEL_ERROR = 'due to access control checks';
// The live-update stream (/events) is long-lived; WebKit reports it the same way
// when the network goes away or a page closes. The app reconnects by design.
const EVENTS_STREAM_CANCEL_ERROR = '/events due to access control checks';

export type OpenSession = (role: string, options?: BrowserContextOptions) => Promise<Page>;

/** Separate browser contexts, each with its own cookies and storage, with error checks. */
export class BrowserSessions {
	readonly profiles: string[] = [];
	private readonly contexts: BrowserContext[] = [];
	private readonly errors: string[] = [];
	private readonly lostRequests: string[] = [];

	constructor(
		private readonly browser: Browser,
		private readonly directory: string
	) {}

	/** Open a page in a new context: its own cookies, storage and session. */
	newPage: OpenSession = async (role, options = {}) => {
		const context = await this.newContext(role, options);
		this.contexts.push(context);
		// Exercise the copy-dialog fallback, not OS-native sharing dialogs.
		await context.addInitScript("Object.defineProperty(navigator, 'share', {value: undefined})");
		context.on('weberror', (error) => this.recordError(error));
		// Persistent contexts already have one blank tab; do not leave a keeper.
		const webkit = this.browser.browserType().name() === 'webkit';
		const page = context.pages()[0] ?? (await context.newPage());
		trackApiRequests(page, this.lostRequests);
		if (webkit) {
			settleBeforeLeaving(page);
			// Pages that the test opens later in this context.
			context.on('page', (opened) => {
				trackApiRequests(opened, this.lostRequests);
				settleBeforeLeaving(opened);
			});
		}
		return page;
	};

	private async newContext(role: string, options: BrowserContextOptions): Promise<BrowserContext> {
		if (this.browser.browserType().name() !== 'webkit') return this.browser.newContext(options);
		// WebKit's ephemeral CacheStorage does not survive page replacement
		// (Playwright #41618). Exercise normal-browser storage, not private mode.
		const profile = mkdtempSync(path.join(this.directory, `webkit-${role}-`));
		this.profiles.push(profile);
		const { storageState, ...rest } = options;
		const context = await this.browser.browserType().launchPersistentContext(profile, rest);
		if (storageState !== undefined) await context.setStorageState(storageState);
		return context;
	}

	/** Keep a page error, except a reload cancel that the page expects. */
	private recordError(error: WebError): void {
		const message = String(error.error());
		if (message.includes(EVENTS_STREAM_CANCEL_ERROR)) return;
		const page = error.page();
		if (page && pageState(page).expectsReloadCancel && message.includes(RELOAD_CANCEL_ERROR))
			return;
		this.errors.push(message);
	}

	async close(): Promise<void> {
		const failures: unknown[] = [];
		for (const context of this.contexts) {
			try {
				for (const page of context.pages()) await waitForApiIdle(page);
			} catch (error) {
				failures.push(error);
			}
			try {
				await context.close();
			} catch (error) {
				failures.push(error);
			}
		}
		for (const profile of this.profiles) rmSync(profile, { recursive: true, force: true });
		if (this.errors.length > 0)
			failures.push(
				new Error(
					[
						'Unhandled browser errors:',
						...this.errors,
						'API requests that failed or that a page load cancelled:',
						...this.lostRequests.slice(-20)
					].join('\n')
				)
			);
		if (failures.length > 0) throw new Error(failures.map(String).join('\n\n'));
	}
}
