import type { RequestEvent } from '@sveltejs/kit';
import { Schema } from 'effect';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiHandler, apiSuccess, apiWriteError, readApiBody } from './api';

const origin = 'https://list.test';
const Body = Schema.Struct({ name: Schema.String });
const headers = { origin, 'content-type': 'application/json' };
const event = (init: RequestInit) => {
	const request = new Request(origin + '/api', init);
	return { request, url: new URL(request.url), route: { id: '/api' } } as unknown as RequestEvent;
};
const post = (body: BodyInit) => event({ method: 'POST', headers, body }).request;

beforeEach(() => vi.stubEnv('MODE', 'typescript-server'));
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it('lets only an empty DELETE omit the JSON content type', () => {
	const plain = { origin };
	expect(apiWriteError(event({ method: 'DELETE', headers: plain }))).toBeUndefined();
	expect(apiWriteError(event({ method: 'POST', headers: plain }))?.status).toBe(415);
	const text = { origin, 'content-type': 'text/plain' };
	expect(apiWriteError(event({ method: 'DELETE', headers: text, body: 'x' }))?.status).toBe(415);
	expect(apiWriteError(event({ method: 'DELETE', headers, body: '{}' }))).toBeUndefined();
});
it('needs the exact origin, also when the browser says same-origin', () => {
	for (const extra of [{}, { 'sec-fetch-site': 'same-origin' }] as Record<string, string>[]) {
		const send = (from: string) =>
			apiWriteError(
				event({ method: 'POST', headers: { ...headers, ...extra, origin: from }, body: '{}' })
			)?.status;
		expect(send(origin)).toBeUndefined();
		for (const other of ['https://list.test:444', 'http://list.test', 'null'])
			expect(send(other)).toBe(403);
	}
});
it('accepts exactly 64 KiB and refuses larger, badly encoded and non-object bodies', async () => {
	const body = (bytes: number) => JSON.stringify({ name: 'a'.repeat(bytes - 11) });
	expect((await readApiBody(post(body(65536)), Body)).name).toHaveLength(65525);
	await expect(readApiBody(post(body(65537)), Body)).rejects.toMatchObject({ status: 413 });
	const invalidUtf8 = new Uint8Array([...Buffer.from('{"name":"'), 0xff, ...Buffer.from('"}')]);
	const split = new Uint8Array([...Buffer.from('{"name":"å'), 0xc3]);
	for (const bytes of [invalidUtf8, split])
		await expect(readApiBody(post(bytes), Body)).rejects.toMatchObject({ status: 400 });
	for (const value of ['null', '[]', '1', '"x"'])
		await expect(readApiBody(post(value), Body)).rejects.toMatchObject({
			status: 422,
			message: 'The body must be a JSON object.'
		});
});
it('answers 500 without logging the error text, and does not serve the API in a static build', async () => {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	const handler = apiHandler(() => {
		throw new Error('secret SQL binding');
	});
	const failed = await handler(event({}));
	expect(failed.status).toBe(500);
	expect(await failed.json()).toEqual({
		error: { code: 'internal_error', message: 'Something went wrong on the server.' }
	});
	expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
	vi.stubEnv('MODE', 'production');
	expect((await handler(event({}))).status).toBe(404);
});
it('sends no body with status 204', async () => {
	const empty = apiSuccess({ status: 204, response: Schema.Null }, null);
	expect([empty.status, await empty.text()]).toEqual([204, '']);
});
