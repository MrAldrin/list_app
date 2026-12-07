// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchKeyboard, type KeyboardArea } from './keyboard';

class TestViewport extends EventTarget {
	height = 800;
	offsetTop = 0;
	scale = 1;
}

const CLOSED = { open: false, inset: 0, top: 0 };

describe('watchKeyboard', () => {
	let viewport: TestViewport;
	let layoutHeight = 800;
	let stop: (() => void) | undefined;
	const report = vi.fn<(area: KeyboardArea) => void>();

	beforeEach(() => {
		viewport = new TestViewport();
		vi.stubGlobal('visualViewport', viewport);
		// The layout viewport height (see keyboard.ts).
		Object.defineProperty(document.documentElement, 'clientHeight', {
			configurable: true,
			get: () => layoutHeight
		});
		layoutHeight = 800;
		vi.stubGlobal('innerHeight', 800);
		vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
		report.mockClear();
	});

	afterEach(() => {
		stop?.();
		stop = undefined;
		document.body.replaceChildren();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function focus(markup: string): HTMLElement {
		document.body.innerHTML = markup;
		const field = document.body.querySelector<HTMLElement>(':scope > *');
		if (!field) throw new Error('Missing focus target');
		field.focus();
		expect(document.activeElement).toBe(field);
		return field;
	}

	it('ignores overscroll, including while the add field stays focused', () => {
		stop = watchKeyboard(report);
		viewport.offsetTop = -357;
		viewport.dispatchEvent(new Event('scroll'));
		expect(report).toHaveBeenLastCalledWith(CLOSED);

		focus('<input type="search">');
		vi.advanceTimersToNextFrame();
		expect(report).toHaveBeenLastCalledWith(CLOSED);
	});

	it('ignores small browser-bar shifts while an editable element has focus', () => {
		focus('<input>');
		stop = watchKeyboard(report);
		viewport.height = 700;
		viewport.dispatchEvent(new Event('resize'));
		expect(report).toHaveBeenLastCalledWith(CLOSED);
	});

	it.each(['<button></button>', '<input type="checkbox">', '<input readonly>'])(
		'ignores a large height change when %s has focus',
		(markup) => {
			focus(markup);
			viewport.height = 500;
			stop = watchKeyboard(report);
			expect(report).toHaveBeenLastCalledWith(CLOSED);
		}
	);

	it.each(['<input type="search">', '<textarea></textarea>', '<div contenteditable="true"></div>'])(
		'updates the area on focus, viewport moves and blur for %s',
		(markup) => {
			viewport.height = 500;
			stop = watchKeyboard(report);
			expect(report).toHaveBeenLastCalledWith(CLOSED);

			const field = focus(markup);
			vi.advanceTimersToNextFrame();
			expect(report).toHaveBeenLastCalledWith({ open: true, inset: 300, top: 0 });

			viewport.offsetTop = 40;
			viewport.dispatchEvent(new Event('scroll'));
			expect(report).toHaveBeenLastCalledWith({ open: true, inset: 260, top: 40 });

			viewport.height = 550;
			viewport.dispatchEvent(new Event('resize'));
			expect(report).toHaveBeenLastCalledWith({ open: true, inset: 210, top: 40 });

			field.blur();
			vi.advanceTimersToNextFrame();
			expect(report).toHaveBeenLastCalledWith(CLOSED);
		}
	);

	it('stays open when iOS moves the visible area by the whole keyboard height', () => {
		focus('<input type="search">');
		stop = watchKeyboard(report);
		viewport.height = 500;
		viewport.offsetTop = 300;
		viewport.dispatchEvent(new Event('scroll'));
		expect(report).toHaveBeenLastCalledWith({ open: true, inset: 0, top: 300 });
	});

	it('uses the page height when iOS 26 shrinks innerHeight with the keyboard', () => {
		// Values measured on an iPhone with the keyboard open.
		layoutHeight = 695;
		vi.stubGlobal('innerHeight', 365);
		focus('<input type="search">');
		stop = watchKeyboard(report);
		viewport.height = 365;
		viewport.offsetTop = 330;
		viewport.dispatchEvent(new Event('resize'));
		expect(report).toHaveBeenLastCalledWith({ open: true, inset: 0, top: 330 });
	});

	it('ignores pinch zoom while a field has focus', () => {
		focus('<input>');
		stop = watchKeyboard(report);
		viewport.scale = 2;
		viewport.height = 400;
		viewport.offsetTop = 200;
		viewport.dispatchEvent(new Event('resize'));
		expect(report).toHaveBeenLastCalledWith(CLOSED);
	});

	it('reports a closed keyboard if the browser has no visual viewport API', () => {
		vi.stubGlobal('visualViewport', null);
		stop = watchKeyboard(report);
		expect(report).toHaveBeenCalledExactlyOnceWith(CLOSED);
	});

	it('removes listeners and cancels a pending focus update on cleanup', () => {
		const cleanup = watchKeyboard(report);
		const field = focus('<input>');
		cleanup?.();
		field.blur();
		viewport.dispatchEvent(new Event('resize'));
		viewport.dispatchEvent(new Event('scroll'));
		vi.advanceTimersToNextFrame();
		expect(report).toHaveBeenCalledExactlyOnceWith(CLOSED);
	});
});
