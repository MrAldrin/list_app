// A touch that lands just after the rows moved was aimed at the old places, so
// it would hit a neighbour. Such a touch does nothing; the user taps again.

/** How long after a move a touch may still be aimed at the old places. */
export const MOVE_GUARD_MS = 300;

/**
 * Ignores touch (and pen) taps in `list` for `MOVE_GUARD_MS` after its rows
 * change places. Rows above the first change stayed where they were, so a tap on
 * them counts, unless the list got shorter. A mouse or the keyboard acts as usual. Call `rowsChanged` with the
 * row ids in screen order after every change; the first call only records. Each
 * child of `list` is one row.
 */
export function guardMovingRows(list: HTMLElement): {
	rowsChanged: (uids: readonly string[]) => void;
	stop: () => void;
} {
	let shown: readonly string[] | null = null;
	let movedAt = -Infinity;
	/** The first place whose row changed. */
	let movedFrom = 0;
	let touch = false;

	function pointerdown(event: PointerEvent) {
		touch = event.pointerType !== 'mouse';
	}

	function click(event: MouseEvent) {
		// A click from the keyboard or a screen reader has no click count.
		if (!touch || event.detail === 0) return;
		if (performance.now() - movedAt >= MOVE_GUARD_MS) return;
		const place = [...list.children].findIndex((row) => row.contains(event.target as Node));
		if (place >= 0 && place < movedFrom) return;
		event.preventDefault();
		event.stopPropagation();
	}

	// Capture runs before the row's own handlers.
	list.addEventListener('pointerdown', pointerdown, true);
	list.addEventListener('click', click, true);
	return {
		rowsChanged(uids) {
			const before = shown;
			shown = [...uids];
			if (before === null) return;
			let first = 0;
			while (first < uids.length && uids[first] === before[first]) first += 1;
			if (first === uids.length && first === before.length) return;
			// A shorter list at the end of the page pulls every row down.
			if (uids.length < before.length) first = 0;
			const now = performance.now();
			// Two moves close together: the higher one counts for both.
			movedFrom = now - movedAt < MOVE_GUARD_MS ? Math.min(movedFrom, first) : first;
			movedAt = now;
		},
		stop() {
			list.removeEventListener('pointerdown', pointerdown, true);
			list.removeEventListener('click', click, true);
		}
	};
}
