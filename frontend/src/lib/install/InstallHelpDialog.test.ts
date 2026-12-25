// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import InstallHelpDialog from './InstallHelpDialog.svelte';

const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) Chrome/159.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Safari/604.1';
const COMPUTER = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/159.0.0.0 Safari/537.36';

let component: ReturnType<typeof mount> | undefined;

function open(userAgent: string, onClose = () => {}) {
	vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0 });
	component = mount(InstallHelpDialog, { target: document.body, props: { onClose } });
	flushSync();
	const folded = document.querySelector('details');
	const text = document.querySelector('.body')!.textContent.replace(/\s+/g, ' ');
	return { folded, text };
}

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

describe('InstallHelpDialog', () => {
	it('shows the Android steps first on Android and folds the iPhone steps', () => {
		const { folded, text } = open(ANDROID);
		expect(text).toContain('Tap ⋮ in Chrome, next to the web address. Not the ⋮ in ListR.');
		expect(text).toContain('Tap Install and create shortcut.');
		expect(folded?.open).toBe(false);
		expect(folded?.querySelector('summary')?.textContent).toBe('iPhone or iPad (Safari)');
		expect(folded?.textContent).not.toContain('Not the ⋮ in ListR');
	});

	it('shows the iPhone steps first on an iPhone and folds the Android steps', () => {
		const { folded, text } = open(IPHONE);
		expect(text).toContain('Tap ••• in Safari, next to the web address, then Share.');
		expect(folded?.open).toBe(false);
		expect(folded?.querySelector('summary')?.textContent).toBe('Android (Chrome)');
	});

	it('shows both phones on a computer, each with a picture', () => {
		const { folded } = open(COMPUTER);
		expect(folded).toBeNull();
		expect([...document.querySelectorAll('h3')].map((heading) => heading.textContent)).toEqual([
			'iPhone or iPad (Safari)',
			'Android (Chrome)'
		]);
		expect(document.querySelectorAll('.ring')).toHaveLength(2);
	});

	it('closes from its button', () => {
		const onClose = vi.fn();
		open(ANDROID, onClose);
		[...document.querySelectorAll('button')]
			.find((button) => button.textContent.trim() === 'Close')!
			.click();
		expect(onClose).toHaveBeenCalledOnce();
	});
});
