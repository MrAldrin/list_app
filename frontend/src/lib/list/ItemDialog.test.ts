// @vitest-environment happy-dom
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeItem, makeList } from '#lib/data/test-helpers.ts';
import type { RoomHandle } from '#lib/data/index.ts';
import ItemDialog from './ItemDialog.svelte';

const list = makeList();
let target: HTMLElement;
let cleanup: () => Promise<void>;

function open(
	item: Parameters<typeof makeItem>[1],
	props: Partial<ComponentProps<typeof ItemDialog>> = {}
) {
	const onSave = vi.fn(async () => {});
	const component = mount(ItemDialog, {
		target,
		props: {
			item: makeItem(list.uid, item),
			itemTags: [],
			tags: [],
			tagSettings: list.tag_settings,
			pictures: [],
			links: [],
			online: true,
			onAddPicture: vi.fn(),
			onDeletePicture: vi.fn(),
			canEdit: true,
			onSave,
			onTag: vi.fn(),
			onDelete: vi.fn(),
			onClose: vi.fn(),
			...props
		}
	});
	flushSync();
	cleanup = () => unmount(component);
	return onSave;
}
const field = (type: string) => target.querySelector<HTMLInputElement>(`input[type="${type}"]`);
const labelled = (label: string) =>
	target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
function choose(type: string, value: string) {
	const input = field(type)!;
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	input.dispatchEvent(new Event('change', { bubbles: true }));
	flushSync();
}
function save() {
	target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
}
function clear(what: string) {
	labelled(`Clear ${what}`)!.click();
	flushSync();
}

beforeEach(() => {
	target = document.createElement('div');
	document.body.append(target);
});
afterEach(async () => {
	await cleanup();
	target.remove();
});

it('keeps due editing available while personal reminder settings are hidden', () => {
	open(
		{ date: '2026-11-02', due_time: '12:00', due_timezone: 'UTC' },
		{ reminderRoom: {} as RoomHandle }
	);
	expect(field('date')?.value).toBe('2026-11-02');
	expect(field('time')?.value).toBe('12:00');
	expect(target.textContent).toContain('Time zone: UTC');
	expect(target.textContent).not.toContain('Personal reminders for this item');
});

it('shows the time after a date, and the time zone after a time', () => {
	const onSave = open({});
	expect(field('time')).toBeNull();
	choose('date', '2027-01-02');
	expect(target.textContent).toContain('2027-01-02');
	expect(target.textContent).toContain('+ Time');
	expect(target.querySelector('details')).toBeNull();
	choose('time', '14:00');
	expect(target.textContent).toContain('14:00');
	expect(target.textContent).toContain('Time zone: Europe/Oslo');
	save();
	expect(onSave).toHaveBeenLastCalledWith(
		expect.objectContaining({
			date: '2027-01-02',
			due_time: '14:00',
			due_timezone: 'Europe/Oslo'
		})
	);
});

it('clears the time first and then the date', () => {
	const onSave = open({ date: '2026-11-02', due_time: '12:00', due_timezone: 'UTC' });
	clear('time');
	expect(field('date')?.value).toBe('2026-11-02');
	expect(target.querySelector('details')).toBeNull();
	clear('date');
	expect(field('time')).toBeNull();
	save();
	expect(onSave).toHaveBeenLastCalledWith(
		expect.objectContaining({ date: null, due_time: null, due_timezone: null })
	);
});

it("drops the time when the phone's picker clears the date", () => {
	open({ date: '2026-11-02', due_time: '12:00', due_timezone: 'UTC' });
	choose('date', '');
	choose('date', '2026-11-03');
	expect(field('time')?.value).toBe('');
});

it('opens the picker with a mouse, also when the browser has none', () => {
	open({});
	const showPicker = vi.fn();
	field('date')!.showPicker = showPicker;
	const media = vi.spyOn(window, 'matchMedia');
	media.mockReturnValue({ matches: false } as MediaQueryList);
	field('date')!.click();
	expect(showPicker).not.toHaveBeenCalled();
	media.mockReturnValue({ matches: true } as MediaQueryList);
	field('date')!.click();
	expect(showPicker).toHaveBeenCalledTimes(1);
	showPicker.mockImplementation(() => {
		throw new Error('no picker');
	});
	expect(() => field('date')!.click()).not.toThrow();
	media.mockRestore();
});

it('says why pictures wait while offline', () => {
	open({}, { online: false });
	expect(target.textContent).toContain('Needs a connection');
});
