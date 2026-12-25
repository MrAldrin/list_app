// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { guardMovingRows, MOVE_GUARD_MS } from './moving-rows.ts';

let list: HTMLElement;
let row: HTMLButtonElement;
let taps: number;
let guard: ReturnType<typeof guardMovingRows>;

function tap(pointerType = 'touch', detail = 1, target: HTMLElement = row) {
	const down = new Event('pointerdown', { bubbles: true });
	Object.assign(down, { pointerType });
	target.dispatchEvent(down);
	target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['performance'] });
	list = document.createElement('ul');
	row = document.createElement('button');
	list.append(row);
	document.body.append(list);
	taps = 0;
	row.addEventListener('click', () => (taps += 1));
	guard = guardMovingRows(list);
	guard.rowsChanged(['a', 'b']);
});

afterEach(() => {
	guard.stop();
	list.remove();
	vi.useRealTimers();
});

test('taps act on the first rows and on rows that kept their places', () => {
	tap();
	guard.rowsChanged(['a', 'b']);
	tap();
	expect(taps).toBe(2);
});

test('a touch just after the rows moved does nothing, a later one acts', () => {
	guard.rowsChanged(['b', 'a']);
	vi.advanceTimersByTime(MOVE_GUARD_MS - 1);
	tap();
	expect(taps).toBe(0);
	vi.advanceTimersByTime(1);
	tap();
	expect(taps).toBe(1);
});

test('a row that went away counts as a move', () => {
	guard.rowsChanged(['a']);
	tap();
	expect(taps).toBe(0);
});

test('a row above the change still takes a touch, a row below it does not', () => {
	const second = document.createElement('button');
	second.addEventListener('click', () => (taps += 1));
	list.append(second);
	guard.rowsChanged(['a', 'new', 'b']);
	tap();
	expect(taps).toBe(1);
	tap('touch', 1, second);
	expect(taps).toBe(1);
	// A later change further down does not free the rows that moved before it.
	guard.rowsChanged(['a', 'new', 'b', 'c']);
	tap('touch', 1, second);
	expect(taps).toBe(1);
});

test('a shorter list guards the rows above the change too', () => {
	// At the end of the page, a row that goes away pulls the rows above it down.
	guard.rowsChanged(['a', 'b', 'c']);
	vi.advanceTimersByTime(MOVE_GUARD_MS);
	guard.rowsChanged(['a', 'b']);
	tap();
	expect(taps).toBe(0);
});

test('a mouse and the keyboard act at once after a move', () => {
	guard.rowsChanged(['b', 'a']);
	tap('mouse');
	tap('touch', 0);
	expect(taps).toBe(2);
});

test('stop removes the guard', () => {
	guard.rowsChanged(['b', 'a']);
	guard.stop();
	tap();
	expect(taps).toBe(1);
});
