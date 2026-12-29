import { MAX_PICTURE_SIDE, MAX_UPLOAD_BYTES } from '#lib/picture-limits.ts';

// Try good quality first, then smaller versions until the file is small enough.
const ATTEMPTS = [
	{ side: MAX_PICTURE_SIDE, quality: 0.8 },
	{ side: MAX_PICTURE_SIDE, quality: 0.6 },
	{ side: 1200, quality: 0.6 },
	{ side: 800, quality: 0.6 }
];

function decode(file: Blob): Promise<HTMLImageElement> {
	const url = URL.createObjectURL(file);
	const image = new Image();
	return new Promise<HTMLImageElement>((resolve, reject) => {
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error('This phone cannot open the picture.'));
		image.src = url;
	}).finally(() => URL.revokeObjectURL(url));
}

/** The size that fits in a square of `side`, without making a small picture larger. */
export function fitInside(width: number, height: number, side: number) {
	const scale = Math.min(1, side / Math.max(width, height));
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale))
	};
}

/** Makes a small JPEG on the device, so a photo of many megabytes is never sent. */
export async function shrinkPicture(file: Blob): Promise<Blob> {
	const image = await decode(file);
	const canvas = document.createElement('canvas');
	for (const { side, quality } of ATTEMPTS) {
		const { width, height } = fitInside(image.naturalWidth, image.naturalHeight, side);
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d');
		if (!context) break;
		// JPEG has no transparency; without this, transparent parts become black.
		context.fillStyle = '#fff';
		context.fillRect(0, 0, width, height);
		context.drawImage(image, 0, 0, width, height);
		const jpeg = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, 'image/jpeg', quality)
		);
		if (jpeg && jpeg.size <= MAX_UPLOAD_BYTES) return jpeg;
	}
	throw new Error('The picture could not be made small enough.');
}
