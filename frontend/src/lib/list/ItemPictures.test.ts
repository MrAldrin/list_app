// @vitest-environment happy-dom
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { waitFor } from '#lib/data/test-helpers.ts';
import { toasts } from '#lib/ui/toasts.svelte.ts';
import AddPicture from './AddPicture.svelte';
import ItemPictures from './ItemPictures.svelte';
import { fitInside } from './shrink-picture.ts';

const shrinkPicture = vi.hoisted(() => vi.fn(async (file: Blob) => file));
vi.mock('./shrink-picture.ts', async (original) => ({
	...(await original<typeof import('./shrink-picture.ts')>()),
	shrinkPicture
}));

const picture = (n: number) => ({ uid: `p${n}`, src: `/pictures/p${n}` });
let cleanup: () => Promise<void>;
let target: HTMLElement;
type Add = ComponentProps<typeof AddPicture>['onAdd'];
function showButton(props: Partial<ComponentProps<typeof AddPicture>> = {}) {
	const onAdd = vi.fn<Add>(async () => ({ ok: true }));
	const component = mount(AddPicture, {
		target,
		props: { count: 0, online: true, hintId: 'hint', onAdd, ...props }
	});
	flushSync();
	cleanup = () => unmount(component);
	return onAdd;
}
const addButton = () => target.querySelector<HTMLButtonElement>('button[aria-label$=" picture"]');
function choose(...names: string[]) {
	const input = target.querySelector<HTMLInputElement>('input[type=file]')!;
	const files = names.map((name) => new File([name], name));
	Object.defineProperty(input, 'files', { value: files, configurable: true });
	input.dispatchEvent(new Event('change', { bubbles: true }));
	flushSync();
}
beforeEach(() => {
	target = document.createElement('div');
	document.body.append(target);
	shrinkPicture.mockClear();
});
afterEach(async () => {
	await cleanup();
	target.remove();
	for (const toast of toasts.items) toasts.dismiss(toast.id);
});

it('adds the chosen pictures one after the other, and only as many as fit', async () => {
	const onAdd = showButton({ count: 2 });
	choose();
	expect(onAdd).not.toHaveBeenCalled();
	choose('a', 'b', 'c');
	expect(addButton()?.getAttribute('aria-label')).toBe('Adding picture');
	expect(addButton()?.disabled).toBe(true);
	choose('ignored while busy');
	await waitFor(() => expect(addButton()?.disabled).toBe(false));
	expect(onAdd).toHaveBeenCalledTimes(2);
	expect(toasts.items.map(({ message }) => message)).toEqual([
		'An item can have at most 4 pictures.'
	]);
});

it('stops at the first refusal and shows why', async () => {
	const onAdd = vi.fn(async () => ({ ok: false as const, message: 'No more room' }));
	showButton({ onAdd });
	choose('a', 'b');
	await waitFor(() => expect(toasts.items[0]?.message).toBe('No more room'));
	expect(onAdd).toHaveBeenCalledTimes(1);
	shrinkPicture.mockRejectedValueOnce(new Error('Cannot open'));
	choose('a');
	await waitFor(() => expect(toasts.items[1]?.message).toBe('Cannot open'));
});

it('shows the links first and then the pictures, and a link without a picture by name', async () => {
	const onView = vi.fn();
	const component = mount(ItemPictures, {
		target,
		props: {
			pictures: [picture(1)],
			links: [
				{ href: 'https://www.shop.test/a', src: '/link-picture' },
				{ href: 'https://unsent.test/', src: null }
			],
			onView
		}
	});
	cleanup = () => unmount(component);
	flushSync();
	expect([...target.querySelectorAll('ul')].map((list) => list.getAttribute('aria-label'))).toEqual(
		['Links in notes', 'Pictures']
	);
	target.querySelector('button')!.click();
	expect(onView).toHaveBeenCalledWith(picture(1));
	const [link, unsent] = target.querySelectorAll('a');
	expect([link.textContent?.trim(), link.href]).toEqual(['shop.test', 'https://www.shop.test/a']);
	link.querySelector('img')!.dispatchEvent(new Event('error'));
	flushSync();
	expect(link.querySelector('img')).toBeNull();
	expect(link.textContent?.trim()).toBe('shop.test');
	expect(unsent.querySelector('img')).toBeNull();
});

it('opens the file chooser, waits for a connection, and goes away when the item is full', async () => {
	showButton();
	const opened = vi.spyOn(target.querySelector<HTMLInputElement>('input')!, 'click');
	addButton()!.click();
	expect(opened).toHaveBeenCalled();
	await cleanup();
	showButton({ online: false });
	expect(addButton()?.disabled).toBe(true);
	expect(addButton()?.getAttribute('aria-describedby')).toBe('hint');
	await cleanup();
	showButton({ count: 4 });
	expect(addButton()).toBeNull();
});

it.each([
	[4000, 3000, { width: 1600, height: 1200 }],
	[300, 200, { width: 300, height: 200 }],
	[10_000, 1, { width: 1600, height: 1 }]
])('fits %d × %d in 1600', (width, height, size) =>
	expect(fitInside(width, height, 1600)).toEqual(size)
);
