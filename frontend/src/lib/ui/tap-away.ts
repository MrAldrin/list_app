// A touch outside the bottom bar closes the phone keyboard and does nothing else.

/** A text field: the controls that open a phone keyboard. */
export function isTextField(target: EventTarget | null): target is HTMLElement {
	return target instanceof HTMLElement && target.matches('input, textarea');
}

/**
 * While a text field in `area` has focus and the phone keyboard is open
 * (`data-keyboard` on the root, see keyboard.ts), a touch (or pen) tap outside
 * `area` only blurs the field, which closes the keyboard. The tap does not
 * reach the page: it does not open an item, tick a box or start a hold. A
 * mouse click acts as usual (there is no on-screen keyboard to close), and so
 * does a tap inside an element marked `data-tap-through` (the toasts, whose
 * Undo belongs to what was just typed). A swipe that scrolls sends no click,
 * so it scrolls and leaves the keyboard open.
 *
 * Returns a function that removes the listeners.
 */
export function closeKeyboardOnTapOutside(area: HTMLElement): () => void {
	const doc = area.ownerDocument;
	const win = doc.defaultView;
	if (!win) return () => {};
	/** The current touch began outside while the field had focus. */
	let swallowing = false;

	function outside(target: EventTarget | null): boolean {
		if (!(target instanceof Node) || area.contains(target)) return false;
		const element = target instanceof Element ? target : target.parentElement;
		return !element?.closest('[data-tap-through]');
	}

	function pointerdown(event: PointerEvent) {
		swallowing =
			event.pointerType !== 'mouse' &&
			// Android's back button closes the keyboard but keeps the focus.
			doc.documentElement.hasAttribute('data-keyboard') &&
			isTextField(doc.activeElement) &&
			area.contains(doc.activeElement) &&
			outside(event.target);
		if (swallowing) event.stopPropagation();
	}

	function stop(event: Event) {
		if (swallowing) event.stopPropagation();
	}

	// Keep the focus where it is until the click, so a swipe keeps the keyboard.
	function mousedown(event: MouseEvent) {
		if (!swallowing) return;
		event.stopPropagation();
		event.preventDefault();
	}

	function click(event: MouseEvent) {
		if (!swallowing) return;
		swallowing = false;
		event.stopPropagation();
		event.preventDefault();
		if (isTextField(doc.activeElement) && area.contains(doc.activeElement))
			doc.activeElement.blur();
	}

	// Capture on the window runs before every handler on the page.
	const listeners: [string, (event: never) => void][] = [
		['pointerdown', pointerdown],
		['pointerup', stop],
		['mousedown', mousedown],
		['mouseup', stop],
		['click', click]
	];
	for (const [type, listener] of listeners)
		win.addEventListener(type, listener as EventListener, true);
	return () => {
		for (const [type, listener] of listeners)
			win.removeEventListener(type, listener as EventListener, true);
	};
}
