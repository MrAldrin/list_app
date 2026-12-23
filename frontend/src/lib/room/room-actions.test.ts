// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ApiError } from '#lib/data/types.ts';
import { makeFeed, makeList, makeItem, ROOM, waitFor } from '#lib/data/test-helpers.ts';
import { readyRoom } from '#lib/test-support/room-fixture.ts';
import { button, click, fill, submit } from '#lib/test-support/dom.ts';
import { ReminderApi } from '#lib/reminders/api.ts';
import ChangePasswordDialog from './ChangePasswordDialog.svelte';
import DeleteRoomDialog from './DeleteRoomDialog.svelte';
import RoomLists from './RoomLists.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
afterEach(() => vi.restoreAllMocks());
const wrong = new ApiError(403, 'wrong_password', 'Wrong password');
async function show(
	view: typeof ChangePasswordDialog | typeof DeleteRoomDialog | typeof RoomLists
) {
	vi.spyOn(ReminderApi.prototype, 'enrollment').mockResolvedValue({
		enrollment: { state: 'not_enrolled', revision: null }
	});
	const list = makeList({ name: 'Market' });
	const item = makeItem(list.uid);
	const fixture = await readyRoom(makeFeed({ full: true, lists: [list], items: [item] }));
	const target = document.createElement('div');
	document.body.append(target);
	const onClose = vi.fn(),
		onDeleted = vi.fn();
	const component = mount(view, { target, props: { room: fixture.room, onClose, onDeleted } });
	onTestFinished(async () => {
		await unmount(component);
		fixture.room.release();
		target.remove();
	});
	flushSync();
	return { ...fixture, list, item, target, onClose, onDeleted };
}

it('keeps both fields on a wrong password, clears them on success, and never queues the change', async () => {
	const { api, queue, target, onClose } = await show(ChangePasswordDialog);
	api.changePassword.mockRejectedValueOnce(wrong);
	const [current, next] = target.querySelectorAll<HTMLInputElement>('input');
	fill(current, 'bad');
	fill(next, 'abc');
	submit(target);
	await waitFor(() => expect(button(target, 'Change').disabled).toBe(false));
	expect(api.changePassword).not.toHaveBeenCalled();
	fill(next, ' new ');
	submit(target);
	await waitFor(() => expect(button(target, 'Change').disabled).toBe(false));
	expect(onClose).not.toHaveBeenCalled();
	expect([current.value, next.value]).toEqual(['bad', ' new ']);
	fill(current, 'old');
	submit(target);
	await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
	expect(api.changePassword.mock.calls).toEqual([
		[ROOM.slug, 'bad', ' new '],
		[ROOM.slug, 'old', ' new ']
	]);
	expect([current.value, next.value]).toEqual(['', '']);
	expect(await queue.read()).toEqual([]);
});

it('does not leave the room after failed deletion and clears the secret on success', async () => {
	const { api, target, onDeleted } = await show(DeleteRoomDialog);
	api.deleteRoom.mockRejectedValueOnce(wrong);
	const field = target.querySelector('input')!;
	fill(field, 'bad');
	submit(target);
	await waitFor(() => expect(button(target, 'Delete').disabled).toBe(false));
	expect(onDeleted).not.toHaveBeenCalled();
	fill(field, 'correct');
	submit(target);
	await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
	expect(api.deleteRoom.mock.calls).toEqual([
		[ROOM.slug, 'bad'],
		[ROOM.slug, 'correct']
	]);
	expect(field.value).toBe('');
});

it('a connection loss with New List open blocks Enter without discarding the name', async () => {
	const { room, target, offline } = await show(RoomLists);
	const create = vi.spyOn(room, 'createList');
	click(target, 'Add New List');
	const input = target.querySelector<HTMLInputElement>('dialog input')!;
	fill(input, 'Hardware');
	await offline();
	flushSync();
	expect(button(target, 'Save').disabled).toBe(true);
	submit(target);
	expect(create).not.toHaveBeenCalled();
	expect(input.value).toBe('Hardware');
});

it('live changes update the deletion count without retargeting a confirmation to another list', async () => {
	const { target, room, refresh, list, item } = await show(RoomLists);
	const remove = vi.spyOn(room, 'deleteList').mockResolvedValue({ ok: true, result: {} });
	click(target, 'Delete Market');
	const dialog = target.querySelector('dialog')!;
	expect(dialog.textContent).toContain("Delete 'Market' and its 1 items?");
	const sibling = makeList({ name: 'Bakery' });
	await refresh(
		makeFeed({
			seq: 2,
			full: true,
			lists: [sibling, list],
			items: [item, makeItem(list.uid), makeItem(sibling.uid)]
		})
	);
	flushSync();
	expect(dialog.textContent).toContain("Delete 'Market' and its 2 items?");
	click(dialog, 'Delete');
	expect(remove).toHaveBeenCalledWith(expect.objectContaining({ uid: list.uid }));
});
