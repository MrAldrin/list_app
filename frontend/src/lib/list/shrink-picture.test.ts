import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { shrinkPicture } from './shrink-picture';

// Node has no picture decoder: the browser tests cover the real result.
let sizes: (number | null)[];
let readable: boolean;
const drawn: unknown[][] = [];
const encoded: unknown[][] = [];
const context = {
	fillStyle: '',
	fillRect: vi.fn(),
	drawImage: (_: unknown, ...place: unknown[]) => drawn.push(place)
};
let canvasContext: typeof context | null;

beforeEach(() => {
	readable = true;
	canvasContext = context;
	drawn.length = 0;
	encoded.length = 0;
	vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:picture');
	vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
	vi.stubGlobal(
		'Image',
		class {
			naturalWidth = 4000;
			naturalHeight = 3000;
			onload = () => {};
			onerror = () => {};
			set src(_: string) {
				queueMicrotask(() => (readable ? this.onload() : this.onerror()));
			}
		}
	);
	vi.stubGlobal('document', {
		createElement: () => ({
			getContext: () => canvasContext,
			toBlob: (done: (blob: Blob | null) => void, ...settings: unknown[]) => {
				encoded.push(settings);
				const size = sizes.shift();
				done(size ? new Blob([new Uint8Array(size)]) : null);
			}
		})
	});
});
afterEach(() => {
	expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture');
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it('lowers quality and then size until the picture is small enough', async () => {
	sizes = [500_001, null, 500_000];
	expect((await shrinkPicture(new Blob())).size).toBe(500_000);
	expect(encoded).toEqual([
		['image/jpeg', 0.8],
		['image/jpeg', 0.6],
		['image/jpeg', 0.6]
	]);
	expect(drawn).toEqual([
		[0, 0, 1600, 1200],
		[0, 0, 1600, 1200],
		[0, 0, 1200, 900]
	]);
});

it('explains a picture that stays too large or cannot be opened', async () => {
	sizes = [6e5, 6e5, 6e5, 6e5];
	await expect(shrinkPicture(new Blob())).rejects.toThrow('could not be made small enough');
	canvasContext = null;
	await expect(shrinkPicture(new Blob())).rejects.toThrow('could not be made small enough');
	readable = false;
	await expect(shrinkPicture(new Blob())).rejects.toThrow('cannot open the picture');
});
