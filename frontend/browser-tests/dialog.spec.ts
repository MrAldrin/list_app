/** Dialog close/reopen ordering in the real browser's native event queue. */
import { PHONE, signIn } from './support/app';
import { expect, test } from './support/fixtures';

for (const closeAction of ['cancel', 'backdrop'] as const) {
	test(
		`dialog reopens before a queued native close event (${closeAction})`,
		{ tag: '@all-engines' },
		async ({ server, openSession }) => {
			const page = await openSession('dialog-reopen', PHONE);
			await signIn(page, server);
			const bell = page.getByRole('button', { name: /^Due items:/ });
			await bell.click();
			await expect(page.getByRole('dialog')).toBeVisible();

			await page.evaluate(async (action) => {
				const box = document.querySelector('dialog')!;
				const bell = document.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')!;
				if (action === 'cancel') {
					// Escape's cancelable event followed by its native default action.
					if (box.dispatchEvent(new Event('cancel', { cancelable: true }))) {
						box.close();
					}
				} else {
					const bounds = box.getBoundingClientRect();
					box.dispatchEvent(
						new MouseEvent('click', {
							bubbles: true,
							clientX: bounds.right + 1,
							clientY: bounds.bottom + 1
						})
					);
				}
				// Let Svelte apply state changes, then reopen before the native
				// close event's later task. No wall-clock delay or warmed dialog.
				await Promise.resolve();
				bell.click();
				await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			}, closeAction);
			await expect(page.getByRole('dialog')).toBeVisible();
			await expect(page.getByRole('heading', { name: 'Due items', exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(page.getByRole('dialog')).toHaveCount(0);
			await expect(bell).toBeFocused();
		}
	);
}
