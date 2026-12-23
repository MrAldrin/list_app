/**
 * Svelte admin page: sign in with the app password, the room overview,
 * create a room and reset a room password. Admin never opens a room by itself.
 */
import { PHONE, adminSignIn, appUrl, signIn } from './support/app';
import { expect, test } from './support/fixtures';

const RESET_PASSWORD = 'an-admin-reset-password';

test(
	'admin sign in rooms create and reset',
	{ tag: '@all-engines' },
	async ({ server, openSession }) => {
		const slug = server.roomSlug;
		const owner = await openSession('admin', PHONE);
		const member = await openSession('member', PHONE);
		await signIn(member, server);

		// The start page leads to the admin sign-in; a wrong password is refused.
		await owner.goto(appUrl(server));
		await owner.getByRole('button', { name: 'Admin' }).click();
		await expect(owner).toHaveURL(/\/admin$/);
		await owner.getByLabel('Admin Password').fill('wrong');
		await owner.getByRole('button', { name: 'Log in' }).click();
		await expect(owner.getByRole('alert')).toHaveText('Wrong password');
		await expect(owner.getByLabel('Admin Password')).toHaveValue('');
		await adminSignIn(owner, server);
		await expect(owner.getByRole('link', { name: 'Home' })).toBeVisible();

		// NiceGUI's sign-in address leads to the same page, still signed in.
		await owner.goto(`${server.url}/admin/login`);
		await expect(owner).toHaveURL(/\/admin$/);
		await expect(owner.getByRole('link', { name: 'Home' })).toBeVisible();

		// A room name opens the room page, which still asks for the room password.
		await owner.goto(appUrl(server, 'admin'));
		await owner.getByRole('link', { name: 'Home' }).click();
		await expect(owner).toHaveURL(new RegExp(`/room/${slug}\\?admin=true$`));
		await expect(owner.getByLabel('Room Password')).toBeVisible();

		// Create a room: a blank name is refused, then the room opens.
		await owner.goto(appUrl(server, 'admin'));
		await owner.getByRole('button', { name: 'Create New Room' }).click();
		await owner.getByLabel('Room name').fill('  ');
		await owner.getByLabel('Password', { exact: true }).fill('cabin-pw');
		await owner.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
		await expect(owner.getByText('Room name cannot be empty')).toBeVisible();
		await owner.getByLabel('Room name').fill('Cabin');
		await owner.getByLabel('Password', { exact: true }).fill('cabin-pw');
		await owner.getByLabel('Password', { exact: true }).press('Enter');
		await expect(owner.getByText('Room created')).toBeVisible();
		await expect(owner).toHaveURL(/\/room\/cabin-[0-9a-f]{6}\?admin=true$/);
		expect(server.query('SELECT name FROM rooms ORDER BY name')).toEqual([['Cabin'], ['Home']]);
		// Admin sign-in is not room access.
		await owner.getByLabel('Room Password').fill('cabin-pw');
		await owner.getByLabel('Room Password').press('Enter');
		await expect(owner.getByRole('button', { name: 'Add New List' })).toBeVisible();
		await expect(owner.getByRole('link', { name: 'Back to admin' })).toHaveCount(0);
		await owner.getByRole('button', { name: 'Room menu' }).click();
		await owner.getByRole('button', { name: 'Admin', exact: true }).click();
		await expect(owner).toHaveURL(/\/admin$/);
		await expect(owner.getByRole('link')).toHaveText(['Cabin', 'Home']);

		// Reset the Home password: blank is refused; then the member must sign in again.
		const resetButton = owner.getByRole('button', { name: 'Reset password of Home' });
		await expect(resetButton).toContainText('Reset password');
		await resetButton.click();
		const dialog = owner.getByRole('dialog', { name: 'Admin reset of room password: Home' });
		// The dialog says what happens: members are logged out, share links stay.
		await expect(dialog).toContainText('logged out on every device');
		await expect(dialog).toContainText('Share links to its lists keep working');
		await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
		await expect(owner.getByText('Password cannot be empty')).toBeVisible();
		await expect(dialog).toBeVisible();
		await dialog.getByLabel('New Room Password').fill(RESET_PASSWORD);
		await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
		await expect(owner.getByText('Password reset successfully')).toBeVisible();
		await expect(owner.getByRole('dialog')).toHaveCount(0);

		await expect(member.getByLabel('Room Password')).toBeVisible();
		await member.getByLabel('Room Password').fill(server.password);
		await member.getByLabel('Room Password').press('Enter');
		await expect(member.getByRole('alert')).toHaveText('Wrong room or password.');
		await member.getByLabel('Room Password').fill(RESET_PASSWORD);
		await member.getByLabel('Room Password').press('Enter');
		await expect(member.getByRole('button', { name: 'Add New List' })).toBeVisible();

		// Opened without ?admin=true: the room still asks for its password.
		await owner.goto(appUrl(server, `room/${slug}`));
		await expect(owner.getByLabel('Room Password')).toBeVisible();

		// Log out: the sign-in prompt comes back, also after a reload.
		await owner.goto(appUrl(server, 'admin'));
		await owner.getByRole('button', { name: 'Sign out of admin' }).click();
		await expect(owner.getByLabel('Admin Password')).toBeVisible();
		await owner.reload();
		await expect(owner.getByLabel('Admin Password')).toBeVisible();
	}
);

test('admin deletes a room from the list', async ({ server, openSession }) => {
	const owner = await openSession('admin', PHONE);
	const member = await openSession('member', PHONE);
	await signIn(member, server);
	await expect(member.getByRole('button', { name: 'Add New List' })).toBeVisible();

	// Delete the Home room without opening it. Only the exact name enables Delete.
	await owner.goto(appUrl(server, 'admin'));
	await adminSignIn(owner, server);
	await owner.getByRole('button', { name: 'Delete room Home' }).click();
	const dialog = owner.getByRole('dialog', { name: 'Admin delete of room: Home' });
	await expect(dialog).toContainText('ALL its lists and items');
	await expect(dialog).toContainText('This cannot be undone');
	const deleteButton = dialog.getByRole('button', { name: 'Delete', exact: true });
	await expect(deleteButton).toBeDisabled();
	await dialog.getByLabel('Type the room name to confirm').fill('home');
	await expect(deleteButton).toBeDisabled();
	await dialog.getByLabel('Type the room name to confirm').fill('Home');
	await expect(deleteButton).toBeEnabled();
	await deleteButton.click();

	await expect(owner.getByText('Room deleted')).toBeVisible();
	await expect(owner.getByRole('dialog')).toHaveCount(0);
	await expect(owner.getByText('No rooms yet. Create your first one!')).toBeVisible();
	expect(server.query('SELECT COUNT(*) FROM rooms')).toEqual([[0]]);
	expect(server.query('SELECT COUNT(*) FROM lists')).toEqual([[0]]);

	// The open room page of the member is signed out, as after a normal delete.
	await expect(member.getByLabel('Room Password')).toBeVisible();
	await member.getByLabel('Room Password').fill(server.password);
	await member.getByLabel('Room Password').press('Enter');
	await expect(member.getByRole('alert')).toHaveText('Wrong room or password.');
});
