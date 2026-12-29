/** Pictures for tests, made here so that no picture file is in the repository. */
import { execFileSync } from 'node:child_process';

/** An uncompressed picture: blue on the left, orange on the right, darker at the bottom. */
export function bitmap(width: number, height: number): Buffer {
	const row = Math.ceil((width * 3) / 4) * 4;
	const data = Buffer.alloc(54 + row * height);
	data.write('BM');
	data.writeUInt32LE(data.length, 2);
	data.writeUInt32LE(54, 10);
	data.writeUInt32LE(40, 14);
	data.writeInt32LE(width, 18);
	data.writeInt32LE(height, 22);
	data.writeUInt16LE(1, 26);
	data.writeUInt16LE(24, 28);
	for (let y = 0; y < height; y += 1) {
		const light = 0.5 + (0.5 * y) / height;
		for (let x = 0; x < width; x += 1) {
			const [red, green, blue] = x < width / 2 ? [40, 100, 230] : [240, 140, 30];
			data.set([blue * light, green * light, red * light], 54 + y * row + x * 3);
		}
	}
	return data;
}

/** A JPEG as a phone saves it: stored on its side, with "turn right" and a place in its hidden data. */
export function phonePhoto(width: number, height: number): Buffer {
	const code =
		'process.stdout.write(await new Bun.Image(Buffer.from(await Bun.stdin.arrayBuffer())).jpeg({ quality: 95 }).buffer())';
	const jpeg = execFileSync('bun', ['--no-env-file', '-e', code], {
		input: bitmap(width, height),
		maxBuffer: 64 * 1024 * 1024
	});
	const exif = Buffer.concat([
		Buffer.from(
			'Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0',
			'latin1'
		),
		Buffer.from('SECRET-PLACE')
	]);
	const header = Buffer.from([0xff, 0xe1, 0, 0]);
	header.writeUInt16BE(exif.length + 2, 2);
	return Buffer.concat([jpeg.subarray(0, 2), header, exif, jpeg.subarray(2)]);
}
