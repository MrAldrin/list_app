// Self-contained: the deployment tool sends this file to Bun over standard input.
// Prints each wanted picture as one base64 line; the line is empty when the file is gone.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = join(process.env.DB_SOURCE.replace(/\.db$/, '') + '-pictures', 'items');
for (const uid of process.env.PICTURES.split(' ')) {
	const file = join(folder, uid + '.jpg');
	console.log(`PICTURE ${uid} ${existsSync(file) ? readFileSync(file).toString('base64') : ''}`);
}
console.log('PICTURES_END');
