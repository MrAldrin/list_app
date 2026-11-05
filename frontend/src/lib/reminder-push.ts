export const GENERIC_TITLE = 'ListR';
export const GENERIC_BODY = 'You have reminders. Open ListR.';

const GROUP_ID = /^[A-Za-z0-9_-]{24}$/;

function safeRoomPath(pathname: string): boolean {
	if (!pathname.startsWith('/room/')) return false;
	const segment = pathname.slice('/room/'.length);
	try {
		const slug = decodeURIComponent(segment);
		return (
			slug.length > 0 &&
			slug.length <= 256 &&
			slug !== '.' &&
			slug !== '..' &&
			!['/', '\\', '%', '?', '#'].some((char) => slug.includes(char)) &&
			![...slug].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
			encodeURIComponent(slug) === segment
		);
	} catch {
		return false;
	}
}

type Privacy = 'generic' | 'private';
type PushData = { version: 1; id: string; privacy: Privacy };
export type ReminderEnvelope = {
	web_push: 8030;
	notification: { title: string; body: string; navigate: string; tag: string; data: PushData };
};

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function safeReminderTarget(value: unknown, origin: string): string | null {
	if (typeof value !== 'string') return null;
	try {
		const url = new URL(value, origin);
		if (url.origin !== origin || url.username || url.password || url.search || url.hash)
			return null;
		if (url.pathname !== '/' && !safeRoomPath(url.pathname)) return null;
		// Reject alternate spellings, relative paths and URL normalization.
		if (value !== url.href && value !== url.pathname) return null;
		return url.href;
	} catch {
		return null;
	}
}

function text(value: unknown, max: number): value is string {
	return (
		typeof value === 'string' &&
		value.trim() === value &&
		value.length > 0 &&
		value.length <= max &&
		![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
	);
}

function canonicalConfiguredOrigin(origin: string): boolean {
	if (!origin.startsWith('https://')) return false;
	const authority = origin.slice(8);
	const match = /^([^:]+)(?::([0-9]+))?$/.exec(authority);
	if (!match) return false;
	const [, host, port] = match;
	if (port && (port.startsWith('0') || Number(port) > 65535 || port === '443')) return false;
	const labels = host.split('.');
	return (
		host.length <= 253 &&
		labels.length >= 2 &&
		/^[a-z][a-z0-9-]*$/.test(labels[labels.length - 1]) &&
		labels.every(
			(label) =>
				!label.toLowerCase().startsWith('xn--') &&
				label.length <= 63 &&
				/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
		)
	);
}

export function buildReminderEnvelope(input: {
	origin: string;
	target: string;
	id: string;
	privateContent?: { title: string; body: string } | null;
	allowPrivate?: boolean;
}): ReminderEnvelope {
	if (!canonicalConfiguredOrigin(input.origin)) throw new Error('Invalid canonical origin');
	let canonicalOrigin: URL;
	try {
		canonicalOrigin = new URL(input.origin);
	} catch {
		throw new Error('Invalid canonical origin');
	}
	if (
		canonicalOrigin.protocol !== 'https:' ||
		canonicalOrigin.origin !== input.origin ||
		canonicalOrigin.username ||
		canonicalOrigin.password
	)
		throw new Error('Invalid canonical origin');
	const target = safeReminderTarget(input.target, input.origin);
	if (!target || typeof input.id !== 'string' || input.id.length !== 24 || !GROUP_ID.test(input.id))
		throw new Error('Invalid reminder target or group');
	if (input.allowPrivate !== undefined && typeof input.allowPrivate !== 'boolean')
		throw new Error('Invalid private reminder opt-in');
	if (
		input.privateContent != null &&
		(input.allowPrivate !== true ||
			!record(input.privateContent) ||
			!text(input.privateContent.title, 80) ||
			!text(input.privateContent.body, 240))
	)
		throw new Error('Invalid private reminder content');
	return {
		web_push: 8030,
		notification: {
			title: input.privateContent?.title ?? GENERIC_TITLE,
			body: input.privateContent?.body ?? GENERIC_BODY,
			navigate: target,
			tag: input.id,
			data: {
				version: 1,
				id: input.id,
				privacy: input.privateContent != null ? 'private' : 'generic'
			}
		}
	};
}

export function parseReminderEnvelope(value: unknown, origin: string): ReminderEnvelope | null {
	if (!record(value) || value.web_push !== 8030 || !record(value.notification)) return null;
	const n = value.notification;
	if (
		!record(n.data) ||
		n.data.version !== 1 ||
		(n.data.privacy !== 'generic' && n.data.privacy !== 'private') ||
		typeof n.data.id !== 'string' ||
		n.tag !== n.data.id
	)
		return null;
	try {
		const built = buildReminderEnvelope({
			origin,
			target: n.navigate as string,
			id: n.data.id,
			...(n.data.privacy === 'private'
				? {
						allowPrivate: true,
						privateContent: { title: n.title as string, body: n.body as string }
					}
				: {})
		});
		if (n.title !== built.notification.title || n.body !== built.notification.body) return null;
		return built;
	} catch {
		return null;
	}
}

export function fallbackReminder(origin: string): { title: string; options: NotificationOptions } {
	return {
		title: GENERIC_TITLE,
		options: { body: GENERIC_BODY, data: { target: new URL('/', origin).href } }
	};
}

export function reminderNotification(
	value: unknown,
	origin: string
): { title: string; options: NotificationOptions } {
	const envelope = parseReminderEnvelope(value, origin);
	if (!envelope) return fallbackReminder(origin);
	const n = envelope.notification;
	return { title: n.title, options: { body: n.body, tag: n.tag, data: { target: n.navigate } } };
}
