/**
 * Old addresses keep working after Svelte moved from /app/ to /.
 *
 * The earlier app's page shapes (`/room/{slug}`, `/list/{slug}`, `/share/{token}`,
 * `/create-room/{token}`, `/admin`, `/admin/login`) and the `/app/...` addresses
 * of the phone-testing time all open the Svelte app.
 */
import { PHONE, createList, signIn } from './support/app';
import { expect, test } from './support/fixtures';
import { waitForApiIdle } from './support/sessions';

test('old list address without a last room', async ({ server, openSession }) => {
	const page = await openSession('old-list', PHONE);
	await page.goto(`${server.url}/app/list/groceries?admin=true`);
	await expect(page).toHaveURL(`${server.url}/list/groceries?admin=true`);
	await expect(page.getByText('Connect to open this saved list')).toBeVisible();
});

test('room and old list address', async ({ server, openSession }) => {
	const slug = server.roomSlug;
	const page = await openSession('member', PHONE);

	await page.goto(`${server.url}/room/${slug}`);
	await expect(page.getByLabel('Room Password')).toBeVisible();
	await signIn(page, server);
	await expect(page).toHaveURL(`${server.url}/room/${slug}`);
	const listSlug = (await createList(page, 'Groceries')).split('/').at(-1)!;

	// NiceGUI's list address has no room: it opens the list in the last room.
	await waitForApiIdle(page);
	await page.goto(`${server.url}/list/${listSlug}`);
	await expect(page).toHaveURL(`${server.url}/room/${slug}/list/${listSlug}`);
	await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();

	// The bare address goes to the last room.
	await waitForApiIdle(page);
	await page.goto(`${server.url}/`);
	await expect(page).toHaveURL(`${server.url}/room/${slug}`);
	await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
});
