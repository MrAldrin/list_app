// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { expect, it, vi } from 'vitest';
import { waitFor } from '#lib/data/test-helpers.ts';
import { button, click } from '#lib/test-support/dom.ts';
import PictureViewer from './PictureViewer.svelte';

it('asks before it deletes, and closes after', async () => {
	const target = document.createElement('div');
	document.body.append(target);
	const onDelete = vi.fn(async () => undefined);
	const onClose = vi.fn();
	const component = mount(PictureViewer, {
		target,
		props: { src: '/pictures/a', canDelete: true, onDelete, onClose }
	});
	flushSync();
	expect(target.querySelector('img')?.getAttribute('src')).toBe('/pictures/a');
	click(target, 'Delete picture');
	expect(target.textContent).toContain('This cannot be undone.');
	click(target, 'Cancel');
	await waitFor(() => expect(target.querySelector('img')).not.toBeNull());
	expect(onDelete).not.toHaveBeenCalled();
	click(target, 'Delete picture');
	click(target, 'Delete');
	await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
	expect(onDelete).toHaveBeenCalledTimes(1);
	await unmount(component);

	const offline = mount(PictureViewer, {
		target,
		props: { src: '/pictures/a', canDelete: false, onDelete, onClose }
	});
	flushSync();
	expect(button(target, 'Delete picture').disabled).toBe(true);
	click(target, 'Close');
	expect(onClose).toHaveBeenCalledTimes(2);
	await unmount(offline);
	target.remove();
});
