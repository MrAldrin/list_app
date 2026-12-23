/** Control the disposable Android emulator through adb. `adb -e` never reaches a real phone. */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Browser, chromium } from '@playwright/test';
import { Window } from 'happy-dom';
import { freePort } from '../browser-tests/support/server';

const SDK = process.env.ANDROID_HOME ?? path.join(homedir(), 'Android/Sdk');
const ADB = path.join(SDK, 'platform-tools/adb');
const AVD = 'listapp_api35';
const WINDOW_XML = '/sdcard/listr-test-window.xml';
const CHROME = 'com.android.chrome';
export const CHROME_MENU = `${CHROME}:id/menu_button`;
export const LAUNCHER = 'com.google.android.apps.nexuslauncher';
const LAUNCHER_WORKSPACE = `${LAUNCHER}:id/workspace`;
const LAUNCHER_FIRST_PAGE = `${LAUNCHER}:id/search_container_workspace`;

export function adb(...args: string[]): string {
	return execFileSync(ADB, ['-e', ...args], {
		encoding: 'utf8',
		timeout: 30_000,
		maxBuffer: 64 * 1024 * 1024,
		stdio: 'pipe'
	}).trim();
}

/** Stop unless the dedicated test emulator is running. */
export function requireEmulator(): void {
	if (!existsSync(ADB)) throw Error(`Install Android platform-tools or set ANDROID_HOME: ${ADB}`);
	let booted: string;
	try {
		booted = adb('shell', 'getprop', 'sys.boot_completed');
	} catch (error) {
		throw Error('A booted emulator is required', { cause: error });
	}
	if (booted !== '1') throw Error('Start and unlock one Android emulator before this suite');
	if (adb('shell', 'getprop', 'ro.boot.qemu.avd_name') !== AVD)
		throw Error(`Use the dedicated ${AVD} test AVD, not another emulator`);
}

/** Ask until there is an answer. Fails with `message` after `seconds`. */
async function waitFor<T>(
	ask: () => T | false | undefined | Promise<T | false | undefined>,
	message: () => string,
	seconds: number,
	pauseMs = 500
): Promise<T> {
	const deadline = performance.now() + seconds * 1000;
	while (performance.now() < deadline) {
		const answer = await ask();
		if (answer) return answer;
		await sleep(pauseMs);
	}
	throw Error(message());
}

/** One Android control, with everything inside it. */
type ScreenNode = {
	text: string;
	description: string;
	id: string;
	package: string;
	bounds: string;
	clickable: boolean;
	enabled: boolean;
	inside: ScreenNode[];
};

const parser = new new Window().DOMParser();

function screenNodes(): ScreenNode[] {
	adb('shell', 'uiautomator', 'dump', WINDOW_XML);
	// happy-dom rejects Android's XML header.
	const xml = adb('exec-out', 'cat', WINDOW_XML).replace(/^<\?xml.*?\?>/, '');
	const document = parser.parseFromString(xml, 'text/xml');
	const read = (parent: Pick<typeof document, 'querySelectorAll'>): ScreenNode[] =>
		[...parent.querySelectorAll('node')].map((node) => {
			const value = (name: string) => node.getAttribute(name) ?? '';
			return {
				text: value('text'),
				description: value('content-desc'),
				id: value('resource-id'),
				package: value('package'),
				bounds: value('bounds'),
				clickable: value('clickable') === 'true',
				enabled: value('enabled') === 'true',
				get inside() {
					return read(node);
				}
			};
		});
	return read(document);
}

function visibleText(): string {
	return screenNodes()
		.flatMap(({ text, description }) => [text, description])
		.filter(Boolean)
		.join(' ');
}

function tapBounds(bounds: string): void {
	const points = (bounds.match(/\d+/g) ?? []).map(Number);
	if (points.length !== 4) throw Error(`Invalid Android UI bounds: ${bounds}`);
	const [left, top, right, bottom] = points;
	const middle = (from: number, to: number) => String(Math.floor((from + to) / 2));
	adb('shell', 'input', 'tap', middle(left, right), middle(top, bottom));
}

/** Tap the control with this text, description or id. */
export async function tapControl(
	label: string,
	{ seconds = 20, inPackage }: { seconds?: number; inPackage?: string } = {}
): Promise<void> {
	const node = await waitFor(
		() =>
			screenNodes().find(
				({ enabled, text, description, id, package: owner }) =>
					enabled &&
					(inPackage === undefined || owner === inPackage) &&
					[text, description, id].includes(label)
			),
		() => `Android UI did not show enabled ${label}: ${visibleText()}`,
		seconds
	);
	tapBounds(node.bounds);
}

export async function waitForText(text: string): Promise<void> {
	await waitFor(
		() => visibleText().includes(text),
		() => `Android UI did not show ${text}: ${visibleText()}`,
		30
	);
}

const pinnedShortcuts = () =>
	adb('shell', 'cmd', 'shortcut', 'get-shortcuts', '--flags', '4', CHROME)
		.split('ShortcutInfo {id=')
		.slice(1);
const opens = (shortcut: string, url: string) =>
	shortcut.includes(`org.chromium.chrome.browser.webapp_url=${url}}`);

/** Wait until the shortcut of exactly this room is pinned. */
export function installedWebappId(url: string): Promise<string> {
	return waitFor(
		() =>
			pinnedShortcuts()
				.find((shortcut) => opens(shortcut, url))
				?.split(',', 1)[0],
		() => `No installed shortcut for ${url}`,
		20
	);
}

/**
 * Remove the test's icon, if it is the only one. Android can only clear all shortcuts
 * of a package, so anything else that is pinned must stay.
 */
export function removeOnlyShortcut(url: string): void {
	const shortcuts = pinnedShortcuts();
	if (shortcuts.length === 1 && opens(shortcuts[0], url))
		adb('shell', 'cmd', 'shortcut', 'clear-shortcuts', CHROME);
}

/** The installed app in the foreground, if there is one. */
function activeWebappId(): string | undefined {
	const activities = adb('shell', 'dumpsys', 'activity', 'activities');
	const resumed =
		/topResumedActivity=ActivityRecord\{(\w+) u\d+ com\.android\.chrome\/\S*\.WebappActivity\b/.exec(
			activities
		)?.[1];
	if (!resumed) return undefined;
	// An older installed app can still have a task. Read the intent from the same
	// activity record that is now in the foreground.
	return activities
		.split(/^[ \t]*\* Hist\s+#\d+:[ \t]*/m)
		.slice(1)
		.find((record) => record.startsWith(`ActivityRecord{${resumed} `))
		?.match(/^[ \t]*Intent \{[^\n]*\bdat=webapp:\/\/([\w-]+)/m)?.[1];
}

function launcherWorkspace(): Promise<ScreenNode> {
	return waitFor(
		() => screenNodes().find(({ id }) => id === LAUNCHER_WORKSPACE),
		() => 'Android home screen did not open',
		15
	);
}

function swipeLauncher(to: 'next' | 'previous'): void {
	const [start, end] = to === 'next' ? ['950', '100'] : ['100', '950'];
	adb('shell', 'input', 'swipe', start, '1100', end, '1100', '350');
}

async function* launcherPages(): AsyncGenerator<ScreenNode[]> {
	adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
	const isFirst = (nodes: ScreenNode[]) => nodes.some(({ id }) => id === LAUNCHER_FIRST_PAGE);
	let nodes = (await launcherWorkspace()).inside;
	// HOME from an app can return to whichever launcher page was last open.
	for (let swipes = 0; !isFirst(nodes); swipes++) {
		if (swipes === 5) throw Error('Could not find the first Android home screen page');
		swipeLauncher('previous');
		nodes = (await launcherWorkspace()).inside;
	}
	let previous: string | undefined;
	for (let page = 0; page < 5; page++) {
		const layout = JSON.stringify(
			nodes.filter(({ clickable }) => clickable).map(({ text, bounds }) => [text, bounds])
		);
		if (layout === previous) return; // Swiping past the last page leaves it in place.
		yield nodes;
		previous = layout;
		swipeLauncher('next');
		nodes = (await launcherWorkspace()).inside;
	}
}

const listrIcons = (nodes: ScreenNode[]) =>
	nodes
		.filter(
			({ text, description, clickable }) => text === 'ListR' && description === 'ListR' && clickable
		)
		.map(({ bounds }) => bounds)
		.filter(Boolean);

/** Every ListR icon on the home screen, as `page index + bounds`. */
export async function listrIconPositions(): Promise<string[]> {
	const positions: string[] = [];
	let page = 0;
	for await (const nodes of launcherPages()) {
		positions.push(...listrIcons(nodes).map((bounds) => `${page} ${bounds}`));
		page++;
	}
	return positions;
}

export async function launchInstalledWebapp(url: string, position: string): Promise<void> {
	const webappId = await installedWebappId(url);
	let page = 0;
	for await (const nodes of launcherPages()) {
		const bounds = listrIcons(nodes).find((found) => `${page} ${found}` === position);
		page++;
		if (!bounds) continue;
		tapBounds(bounds);
		await waitFor(
			() => activeWebappId() === webappId,
			() => `Could not launch installed shortcut ${webappId} for ${url}`,
			15
		);
		return;
	}
	throw Error(`The new ListR icon moved from ${position}`);
}

/** Connect to Android Chrome while `use` runs. */
export async function withChrome<T>(use: (browser: Browser) => Promise<T>): Promise<T> {
	const port = await freePort();
	const forward = `tcp:${port}`;
	const endpoint = `http://127.0.0.1:${port}`;
	adb('forward', forward, 'localabstract:chrome_devtools_remote');
	try {
		// Chrome opens the debugging socket some time after it starts.
		const answers = async () => {
			try {
				const signal = AbortSignal.timeout(1_000);
				return (await fetch(`${endpoint}/json/version`, { signal })).ok;
			} catch {
				return false;
			}
		};
		const message = () => `Android Chrome debugging did not start: ${visibleText()}`;
		await waitFor(answers, message, 20, 250);
		const browser = await chromium.connectOverCDP(endpoint);
		try {
			return await use(browser);
		} finally {
			await browser.close();
		}
	} finally {
		adb('forward', '--remove', forward);
	}
}

/** Wait until Chrome has a page at this address, without opening one through the debugger. */
export async function waitForPage(browser: Browser, url: string): Promise<void> {
	const session = await browser.newBrowserCDPSession();
	try {
		await waitFor(
			async () => {
				const { targetInfos } = await session.send('Target.getTargets');
				return targetInfos.some((target) => target.type === 'page' && target.url === url);
			},
			() => `Expected Chrome to open ${url}`,
			20,
			250
		);
	} finally {
		await session.detach();
	}
}

export async function openInChrome(url: string): Promise<void> {
	const start = (...args: string[]) => adb('shell', 'am', 'start', '-W', '-a', ...args, CHROME);
	// After a cold boot, Chrome can restore its tabs and lose an address that it gets
	// during startup. Open Chrome before asking it to navigate.
	start('android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER');
	await waitFor(
		() => {
			const nodes = screenNodes();
			if (nodes.some(({ text }) => text.includes('Welcome to Chrome')))
				throw Error(
					"Complete Chrome's first-run choices yourself in the emulator before running " +
						'this test; the test will not agree to terms for you.'
				);
			return nodes.some(({ id }) => id === CHROME_MENU);
		},
		() => `Chrome's toolbar did not open: ${visibleText()}`,
		20
	);
	start('android.intent.action.VIEW', '-d', url);
}
