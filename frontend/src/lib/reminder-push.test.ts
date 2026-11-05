import { describe, expect, it, vi } from 'vitest';
import {
	buildReminderEnvelope,
	GENERIC_BODY,
	parseReminderEnvelope,
	reminderNotification,
	safeReminderTarget
} from './reminder-push';
import { handleReminderClick, handleReminderPush } from './reminder-push-worker';

const origin = 'https://list.test';
const id = 'abcdefghijklmnopqrstuvwx';
const valid = () => buildReminderEnvelope({ origin, target: '/room/kitchen-123abc', id });
function environment() {
	return {
		origin,
		showNotification: vi.fn(async (title: string, options: NotificationOptions) => {
			void title;
			void options;
		}),
		matchWindows: vi.fn(async () => [] as { url: string; focus(): Promise<void> }[]),
		openWindow: vi.fn(async (url: string) => {
			void url;
		})
	};
}

describe('reminder push contract', () => {
	it('builds the declarative format with generic default and stable tag', () => {
		expect(valid()).toEqual({
			web_push: 8030,
			notification: {
				title: 'ListR',
				body: GENERIC_BODY,
				navigate: `${origin}/room/kitchen-123abc`,
				tag: id,
				data: { version: 1, id, privacy: 'generic' }
			}
		});
		expect(parseReminderEnvelope(valid(), origin)).toEqual(valid());
	});
	it('requires explicit opt in and bounds for private or count content', () => {
		const input = { origin, target: '/', id, privateContent: { title: 'ListR', body: 'Milk' } };
		expect(() => buildReminderEnvelope(input)).toThrow();
		expect(buildReminderEnvelope({ ...input, allowPrivate: true }).notification.body).toBe('Milk');
		expect(() =>
			buildReminderEnvelope({
				...input,
				allowPrivate: true,
				privateContent: { title: 'x', body: 'x'.repeat(241) }
			})
		).toThrow();
	});
	it('rejects unsafe origins, paths and identifiers', () => {
		for (const target of [
			'//evil.test/',
			'https://evil.test/room/a',
			'/room/a?token=x',
			'/room/a#x',
			'/share/secret',
			'/admin',
			'/room/%61',
			'/room/a%2Fb',
			'/room/a%252Fb',
			'/room/a%3Fb',
			'/room/a/../b',
			'room/a',
			'/room/a\\evil'
		])
			expect(safeReminderTarget(target, origin)).toBeNull();
		expect(safeReminderTarget('/room/%C3%A5', origin)).toBe(`${origin}/room/%C3%A5`);
		expect(() =>
			buildReminderEnvelope({ origin: 'https://list.test/path', target: '/', id })
		).toThrow();
		expect(() => buildReminderEnvelope({ origin: 'http://list.test', target: '/', id })).toThrow();
		expect(() => buildReminderEnvelope({ origin, target: '/', id: 'not-opaque' })).toThrow();
	});
	it('uses generic root fallback for unknown, invalid and mismatched envelopes', () => {
		for (const value of [
			null,
			{},
			{ web_push: 8031 },
			{ ...valid(), notification: { ...valid().notification, navigate: 'https://evil.test/' } },
			{ ...valid(), notification: { ...valid().notification, body: 'leak' } },
			{
				...valid(),
				notification: { ...valid().notification, data: { version: 2, id, privacy: 'private' } }
			}
		]) {
			expect(reminderNotification(value, origin)).toEqual({
				title: 'ListR',
				options: { body: GENERIC_BODY, data: { target: `${origin}/` } }
			});
		}
	});
});

describe('worker event handlers', () => {
	it('keeps each imperative display alive, including empty and malformed pushes', async () => {
		for (const data of [
			null,
			{
				json: () => {
					throw new Error('bad');
				}
			},
			{ json: () => ({}) },
			{ json: valid }
		]) {
			const worker = environment();
			const promises: Promise<unknown>[] = [];
			handleReminderPush({ data, waitUntil: (p) => promises.push(p) }, worker);
			expect(promises).toHaveLength(1);
			await Promise.all(promises);
			expect(worker.showNotification).toHaveBeenCalledOnce();
			expect(worker.showNotification.mock.calls[0]?.[1].body).toBe(GENERIC_BODY);
		}
	});
	it('propagates a failed imperative display through the event lifetime', async () => {
		const worker = environment();
		const failure = new Error('notification display failed');
		worker.showNotification.mockRejectedValue(failure);
		const promises: Promise<unknown>[] = [];
		handleReminderPush({ data: null, waitUntil: (promise) => promises.push(promise) }, worker);
		expect(worker.showNotification).toHaveBeenCalledOnce();
		expect(promises).toHaveLength(1);
		await expect(Promise.all(promises)).rejects.toBe(failure);
	});
	it('does not display a second notification for a declarative proposed notification', () => {
		const worker = environment();
		const waitUntil = vi.fn();
		handleReminderPush({ data: null, notification: {}, waitUntil }, worker);
		expect(worker.showNotification).not.toHaveBeenCalled();
		expect(waitUntil).not.toHaveBeenCalled();
	});
	it('closes and focuses exact matching windows or opens only a safe target', async () => {
		const worker = environment();
		const focus = vi.fn(async () => {});
		const close = vi.fn();
		worker.matchWindows.mockResolvedValue([{ url: `${origin}/room/kitchen-123abc`, focus }]);
		let promise: Promise<unknown> = Promise.resolve();
		handleReminderClick(
			{
				notification: { data: { target: '/room/kitchen-123abc' }, close },
				waitUntil: (p) => {
					promise = p;
				}
			},
			worker
		);
		await promise;
		expect(close).toHaveBeenCalledOnce();
		expect(focus).toHaveBeenCalledOnce();
		expect(worker.openWindow).not.toHaveBeenCalled();
		handleReminderClick(
			{
				notification: { data: { target: 'https://evil.test/' }, close },
				waitUntil: (p) => {
					promise = p;
				}
			},
			worker
		);
		await promise;
		expect(worker.openWindow).toHaveBeenCalledWith(`${origin}/`);
	});
});
