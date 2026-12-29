// @vitest-environment happy-dom
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { waitFor } from '#lib/data/test-helpers.ts';
import { button, click } from '#lib/test-support/dom.ts';
import { toasts } from '#lib/ui/toasts.svelte.ts';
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
type Props = ComponentProps<typeof ItemPictures>;
function show(props: Partial<Props> = {}) {
	const onAdd = vi.fn(async (): Promise<{ ok: true } | { ok: false; message: string }> => ({
		ok: true
	}));
	const onView = vi.fn();
	const component = mount(ItemPictures, {
		target,
		props: { pictures: [], links: [], online: true, onAdd, onView, ...props }
	});
	flushSync();
	cleanup = () => unmount(component);
	return { onAdd: (props.onAdd as typeof onAdd) ?? onAdd, onView };
}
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
	const { onAdd } = show({ pictures: [picture(1), picture(2)] });
	choose();
	expect(onAdd).not.toHaveBeenCalled();
	choose('a', 'b', 'c');
	expect(button(target, 'Adding…').disabled).toBe(true);
	choose('ignored while busy');
	await waitFor(() => expect(button(target, 'Add picture').disabled).toBe(false));
	expect(onAdd).toHaveBeenCalledTimes(2);
	expect(toasts.items.map(({ message }) => message)).toEqual([
		'An item can have at most 4 pictures.'
	]);
});

it('stops at the first refusal and shows why', async () => {
	const onAdd = vi.fn(async () => ({ ok: false as const, message: 'No more room' }));
	show({ onAdd });
	choose('a', 'b');
	await waitFor(() => expect(toasts.items[0]?.message).toBe('No more room'));
	expect(onAdd).toHaveBeenCalledTimes(1);
	shrinkPicture.mockRejectedValueOnce(new Error('Cannot open'));
	choose('a');
	await waitFor(() => expect(toasts.items[1]?.message).toBe('Cannot open'));
});

it('shows pictures and links offline, but adds only with a connection', () => {
	const { onView } = show({
		online: false,
		pictures: [picture(1)],
		links: [
			{ href: 'https://www.shop.test/a', src: '/link-picture' },
			{ href: 'https://unsent.test/', src: null }
		]
	});
	expect(button(target, 'Add picture').disabled).toBe(true);
	expect(target.textContent).toContain('Needs a connection');
	target.querySelector<HTMLButtonElement>('.pictures button')!.click();
	expect(onView).toHaveBeenCalledWith(picture(1));
	const link = target.querySelector('a')!;
	expect([link.textContent?.trim(), link.href]).toEqual(['shop.test', 'https://www.shop.test/a']);
	link.querySelector('img')!.dispatchEvent(new Event('error'));
	flushSync();
	expect(link.querySelector('img')).toBeNull();
	expect(target.querySelectorAll('a')[1].innerHTML).not.toContain('img');
});

it('hides the button when the item is full, and opens the file chooser otherwise', async () => {
	show({ pictures: [1, 2, 3, 4].map(picture) });
	expect(target.textContent).not.toContain('Add picture');
	await cleanup();
	show();
	const opened = vi.spyOn(target.querySelector<HTMLInputElement>('input')!, 'click');
	click(target, 'Add picture');
	expect(opened).toHaveBeenCalled();
});

it.each([
	[4000, 3000, { width: 1600, height: 1200 }],
	[300, 200, { width: 300, height: 200 }],
	[10_000, 1, { width: 1600, height: 1 }]
])('fits %d × %d in 1600', (width, height, size) =>
	expect(fitInside(width, height, 1600)).toEqual(size)
);
