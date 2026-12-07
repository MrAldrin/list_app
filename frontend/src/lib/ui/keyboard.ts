const KEYBOARD_MIN_HEIGHT = 100;
const TEXT_INPUT_TYPES = new Set(['email', 'number', 'password', 'search', 'tel', 'text', 'url']);

function isEditable(element: Element | null): boolean {
	if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
		return (
			!element.readOnly &&
			!element.matches(':disabled') &&
			(element instanceof HTMLTextAreaElement || TEXT_INPUT_TYPES.has(element.type))
		);
	}
	return element instanceof HTMLElement && element.isContentEditable;
}

/**
 * The part of the layout viewport that an open on-screen keyboard leaves
 * visible, in CSS pixels. `inset` is the covered height at the bottom. `top` is
 * how far the browser has moved the visible area down: iOS does this when a
 * field gets focus, so the top of a fixed layout would go off the screen. iOS
 * can move it by the whole keyboard height; `inset` is then 0 while the
 * keyboard is still open. Both are 0 while no keyboard is open.
 */
export interface KeyboardArea {
	open: boolean;
	inset: number;
	top: number;
}

const CLOSED: KeyboardArea = { open: false, inset: 0, top: 0 };

/** Report the keyboard area while an on-screen keyboard covers the page. */
export function watchKeyboard(onChange: (area: KeyboardArea) => void): (() => void) | undefined {
	const viewport = window.visualViewport;
	if (!viewport) {
		onChange(CLOSED);
		return;
	}

	const update = () => {
		// Fixed elements are placed in the layout viewport. Its height is the
		// root's clientHeight. Do not use innerHeight: iOS 26 Safari shrinks it
		// together with the visible area when the keyboard opens (measured on
		// an iPhone: innerHeight and visualViewport.height 365, clientHeight 695).
		const layoutHeight = document.documentElement.clientHeight;
		// The visible height shrinks by the keyboard, wherever iOS has moved it.
		// Pinch zoom also shrinks it; the page then keeps its normal layout.
		const open =
			layoutHeight - viewport.height > KEYBOARD_MIN_HEIGHT &&
			!(viewport.scale > 1.01) &&
			isEditable(document.activeElement);
		if (!open) {
			onChange(CLOSED);
			return;
		}
		// iOS can report a negative offsetTop during rubber-band scrolling.
		const top = Math.max(0, viewport.offsetTop);
		onChange({ open, inset: Math.max(0, layoutHeight - viewport.height - top), top });
	};
	let frame = 0;
	const updateAfterFocus = () => {
		// Read the new active element after focus has moved, not during focusout.
		window.cancelAnimationFrame(frame);
		frame = window.requestAnimationFrame(update);
	};

	update();
	viewport.addEventListener('resize', update);
	viewport.addEventListener('scroll', update);
	document.addEventListener('focusin', updateAfterFocus);
	document.addEventListener('focusout', updateAfterFocus);
	return () => {
		viewport.removeEventListener('resize', update);
		viewport.removeEventListener('scroll', update);
		document.removeEventListener('focusin', updateAfterFocus);
		document.removeEventListener('focusout', updateAfterFocus);
		window.cancelAnimationFrame(frame);
	};
}
