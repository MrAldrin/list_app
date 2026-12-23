/** Draw the app icons in install/icons/ from install/icon.svg. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const INSTALL = path.resolve(import.meta.dirname, '../install');
const SIZES = {
	'favicon-16.png': 16,
	'favicon-32.png': 32,
	'apple-touch-icon.png': 180,
	'icon-192.png': 192,
	'icon-512.png': 512
};

const svg = readFileSync(path.join(INSTALL, 'icon.svg')).toString('base64');
const output = process.argv[2] ?? path.join(INSTALL, 'icons');
const browser = await chromium.launch();
try {
	const page = await browser.newPage();
	for (const [name, size] of Object.entries(SIZES)) {
		await page.setViewportSize({ width: size, height: size });
		await page.setContent(
			`<style>body{margin:0}img{display:block;width:100vw;height:100vh}</style>
			<img src="data:image/svg+xml;base64,${svg}">`
		);
		await page.locator('img').evaluate((image: HTMLImageElement) => image.decode());
		await page.screenshot({ path: path.join(output, name), omitBackground: true });
	}
} finally {
	await browser.close();
}
