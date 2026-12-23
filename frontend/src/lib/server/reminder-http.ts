import type { RequestEvent } from '@sveltejs/kit';
import { DEVICE_LIFETIME_SECONDS } from './reminder-store';
import { roomToken, schemeCookie, cookieOptions, readCookie } from './room-cookies';

export function reminderAccess(event: RequestEvent, slug: string) {
	const secret = readCookie(event, schemeCookie(event.url, 'device'));
	return {
		slug,
		roomToken: roomToken(event, slug),
		deviceSecret: secret && [...secret].length <= 256 ? secret : null
	};
}

export function setDeviceCookie({ cookies, url }: RequestEvent, secret: string) {
	cookies.set(schemeCookie(url, 'device'), secret, {
		...cookieOptions(url),
		maxAge: DEVICE_LIFETIME_SECONDS
	});
}
