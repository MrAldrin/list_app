import { describe, expect, it } from 'vitest';
import { phoneKind } from './phone-kind';

const kind = (userAgent: string, maxTouchPoints = 0) => phoneKind({ userAgent, maxTouchPoints });

describe('phoneKind', () => {
	it('knows Android phones and iPhones', () => {
		expect(kind('Mozilla/5.0 (Linux; Android 10; K) Chrome/159.0.0.0 Mobile', 5)).toBe('android');
		expect(kind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', 5)).toBe('iphone');
	});

	it('tells an iPad from a Mac by its touch screen', () => {
		const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15';
		expect(kind(mac, 5)).toBe('iphone');
		expect(kind(mac, 0)).toBeNull();
	});

	it('is null on other computers', () => {
		expect(kind('Mozilla/5.0 (X11; Linux x86_64) Chrome/159.0.0.0')).toBeNull();
	});
});
