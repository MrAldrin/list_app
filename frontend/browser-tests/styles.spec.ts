/**
 * The first page carries its own styles. A phone once opened an invitation
 * link without loading the linked style files, and the page had no styling.
 */
import { PHONE, adminSignIn, appUrl } from './support/app';
import { expect, test } from './support/fixtures';

test('invitation page is styled without its style files', async ({ server, openSession }) => {
	const owner = await openSession('admin', PHONE);
	await owner.goto(appUrl(server, 'admin'));
	await adminSignIn(owner, server);
	await owner.getByRole('button', { name: 'Generate 7-day invitation' }).click();
	const link = await owner.getByLabel('Invitation link').inputValue();

	const visitor = await openSession('visitor', PHONE);
	// Empty answers, not failed ones: the scripts still start, as on that phone.
	await visitor.route('**/_app/immutable/assets/*.css', (route) =>
		route.fulfill({ contentType: 'text/css', body: '' })
	);
	await visitor.goto(link);
	const button = visitor.getByRole('button', { name: 'Create room' });
	await expect(button).toBeVisible();
	await expect(button).toHaveCSS('background-color', 'rgb(37, 99, 235)');
	await expect(visitor.locator('header')).toHaveCSS('display', 'flex');
});
