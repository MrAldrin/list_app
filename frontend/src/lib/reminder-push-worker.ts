import { reminderNotification, safeReminderTarget } from './reminder-push';

type PushLike = {
	data: { json(): unknown } | null;
	notification?: unknown;
	waitUntil(promise: Promise<unknown>): void;
};
type ClickLike = {
	notification: { data: unknown; close(): void };
	waitUntil(promise: Promise<unknown>): void;
};
type WindowLike = { url: string; focus(): Promise<unknown> };
type WorkerEnvironment = {
	origin: string;
	showNotification(title: string, options: NotificationOptions): Promise<void>;
	matchWindows(): Promise<readonly WindowLike[]>;
	openWindow(url: string): Promise<unknown>;
};

export function handleReminderPush(event: PushLike, worker: WorkerEnvironment): void {
	// A declarative PushEvent already carries the browser's proposed notification.
	// Let the browser display it once; on older browsers there is no such object.
	if (event.notification != null) return;
	let payload: unknown;
	try {
		payload = event.data?.json();
	} catch {
		/* use visible generic fallback */
	}
	const notification = reminderNotification(payload, worker.origin);
	event.waitUntil(worker.showNotification(notification.title, notification.options));
}

export function handleReminderClick(event: ClickLike, worker: WorkerEnvironment): void {
	event.notification.close();
	const data = event.notification.data;
	const target =
		safeReminderTarget(
			typeof data === 'object' && data !== null && 'target' in data ? data.target : null,
			worker.origin
		) ?? new URL('/', worker.origin).href;
	event.waitUntil(
		(async () => {
			const windows = await worker.matchWindows();
			const match = windows.find((window) => window.url === target);
			if (match) await match.focus();
			else await worker.openWindow(target);
		})()
	);
}
