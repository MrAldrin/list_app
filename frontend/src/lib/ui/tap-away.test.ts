// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeKeyboardOnTapOutside } from './tap-away';

const bar = document.createElement('section');
const field = document.createElement('textarea');
const item = document.createElement('button');
const undo = document.createElement('button');
const toast = document.createElement('aside');
const page = vi.fn();
const sequence = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'];
let detach: () => void;
beforeEach(() => {
	toast.setAttribute('data-tap-through', '');
	toast.append(undo);
	bar.append(field);
	document.body.append(bar, item, toast);
	document.documentElement.setAttribute('data-keyboard', '');
	field.focus();
	page.mockClear();
	for (const type of sequence) document.body.addEventListener(type, page);
	detach = closeKeyboardOnTapOutside(bar);
});
afterEach(() => {
	detach();
	for (const type of sequence) document.body.removeEventListener(type, page);
	document.documentElement.removeAttribute('data-keyboard');
	document.body.replaceChildren();
});
function send(target: Node, type: string, pointerType = 'touch') {
	return target.dispatchEvent(
		new PointerEvent(type, { pointerType, bubbles: true, cancelable: true })
	);
}
function tap(target: Node, pointerType = 'touch') {
	for (const type of sequence) send(target, type, pointerType);
}

it('stops a pen press before a row can start a hold, then blurs only on click', () => {
	send(item, 'pointerdown', 'pen');
	send(item, 'pointerup', 'pen');
	expect(send(item, 'mousedown')).toBe(false);
	expect(document.activeElement).toBe(field);
	send(item, 'mouseup');
	expect(send(item, 'click')).toBe(false);
	expect(document.activeElement).not.toBe(field);
	expect(page).not.toHaveBeenCalled();
	tap(item);
	expect(page).toHaveBeenCalledTimes(sequence.length);
});
it('a swipe without a click leaves the keyboard open and the next Undo tap works', () => {
	send(item, 'pointerdown');
	send(item, 'pointercancel');
	expect(document.activeElement).toBe(field);
	const text = document.createTextNode('Undo');
	undo.append(text);
	tap(text);
	expect(page).toHaveBeenCalledTimes(sequence.length);
	expect(document.activeElement).toBe(field);
});
it('does not redirect clicks after focus moves to another field mid-gesture', () => {
	const other = document.createElement('input');
	document.body.append(other);
	send(item, 'pointerdown');
	other.focus();
	expect(send(item, 'click')).toBe(false);
	expect(document.activeElement).toBe(other);
	tap(item);
	expect(page).toHaveBeenCalledTimes(sequence.length);
});
it('leaves mouse, in-bar and post-unmount events alone', () => {
	tap(item, 'mouse');
	tap(field);
	detach();
	tap(item);
	expect(page).toHaveBeenCalledTimes(3 * sequence.length);
	expect(document.activeElement).toBe(field);
});
