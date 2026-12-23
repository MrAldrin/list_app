/** Check room and share signals against the built server and disposable SQLite. */
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from './support/fixtures';
import type { HttpClient, HttpStream } from './support/http';
import {
	apply,
	assertError,
	assertHeaders,
	clientFor,
	copyDb,
	createList,
	feed,
	member,
	shareLinkPath,
	sharePath,
	storage
} from './support/room-api';
import { TestServer } from './support/server';

// Shorter than the heartbeat and recheck periods: a write must wake the stream.
const SILENCE_MS = 3_000;

type Signal = [event: string, data: unknown];

function openEvents(client: HttpClient, scope: string): Promise<HttpStream> {
	return client.stream(`${scope}/events`, { timeout: SILENCE_MS });
}

async function events(client: HttpClient, scope: string): Promise<HttpStream> {
	const stream = await openEvents(client, scope);
	expect(stream.status).toBe(200);
	expect(stream.headers['content-type'].split(';', 1)[0]).toBe('text/event-stream');
	assertHeaders(stream);
	return stream;
}

/** The next signal of the stream, or null after the server closed it. */
async function next(stream: HttpStream): Promise<Signal | null> {
	let event: string | null = null;
	let data: unknown = null;
	for (let line = await stream.lines.next(); !line.done; line = await stream.lines.next()) {
		if (line.value.startsWith('event: ')) event = line.value.slice('event: '.length);
		else if (line.value.startsWith('data: ')) data = JSON.parse(line.value.slice('data: '.length));
		else if (line.value === '' && event !== null) return [event, data];
	}
	return null;
}

test(
	'stream signals match the feed and check access',
	{ tag: '@own-server' },
	async ({ server }) => {
		const slug = server.roomSlug;
		const room = `/api/v1/rooms/${slug}`;
		const owner = await member(server);
		const visitor = clientFor(server.url);
		assertError(await visitor.get(`${room}/events`), 401, 'not_authenticated');
		assertError(await visitor.get('/api/v1/share/invalid/events'), 401, 'share_unavailable');
		const created = await createList(owner, room, 'Shared');
		const uid = created.result.list_uid;
		const share = await sharePath(owner, room, uid);
		using roomEvents = await events(owner, room);
		using sharedEvents = await events(visitor, share);
		expect(await next(roomEvents)).toEqual(['seq', { seq: created.seq }]);
		expect(await next(sharedEvents)).toEqual(['seq', { seq: created.seq }]);
		const privateList = await createList(owner, room, 'Private');
		expect(await next(roomEvents)).toEqual(['seq', { seq: privateList.seq }]);
		const added = await apply(visitor, share, 'item.add', { list_uid: uid, name: 'eggs' });
		const after = added.seq;
		// The private list must not have sent a separate signal in the share stream.
		expect(await next(sharedEvents)).toEqual(['seq', { seq: after }]);
		expect(await next(roomEvents)).toEqual(['seq', { seq: after }]);
		const delta = await feed(owner, room, privateList.seq);
		expect(delta).toMatchObject({ full: false, seq: after, items: [{ name: 'eggs' }] });
		expect((await feed(owner, room, after)).items).toEqual([]);

		const reset = await owner.post(shareLinkPath(room, uid), { json: {} });
		expect(reset.status).toBe(200);
		expect(await next(sharedEvents)).toEqual(['revoked', {}]);
		expect(await next(sharedEvents)).toBeNull();
		assertError(await visitor.get(`${share}/events`), 401, 'share_unavailable');
		const resetSeq = (await feed(owner, room, after)).seq;
		expect(resetSeq).toBeGreaterThan(after);
		expect(await next(roomEvents)).toEqual(['seq', { seq: resetSeq }]);

		// Simulate a restored cursor, then commit a room write to wake the stream.
		{
			using db = storage(server);
			db.execute('UPDATE rooms SET change_seq=0 WHERE slug=?', [slug]);
		}
		const restored = await apply(owner, room, 'room.rename', { name: 'Restored' });
		expect(restored.seq).toBeLessThan(after);
		expect(await next(roomEvents)).toEqual(['seq', { seq: restored.seq }]);
		const full = await feed(owner, room, resetSeq);
		expect(full).toMatchObject({ full: true, seq: restored.seq, room: { name: 'Restored' } });

		const admin = await visitor.post('/api/v1/admin/session', {
			json: { password: server.password }
		});
		expect(admin.ok).toBe(true);
		const resetRoom = await visitor.post(`/api/v1/admin/rooms/${slug}/password`, {
			json: { new_password: 'new live test password' }
		});
		expect(resetRoom.status).toBe(200);
		expect(await next(roomEvents)).toEqual(['revoked', {}]);
		expect(await next(roomEvents)).toBeNull();
		assertError(await owner.get(`${room}/events`), 401, 'not_authenticated');
	}
);

test(
	'stream slots are shared and returned after disconnect',
	{ tag: '@own-server' },
	async ({ server }) => {
		const room = `/api/v1/rooms/${server.roomSlug}`;
		const owner = await member(server);
		const visitor = clientFor(server.url);
		using openStreams = new DisposableStack();
		const created = await createList(owner, room);
		const share = await sharePath(owner, room, created.result.list_uid);
		// Fill all slots, split across both routes. Close the first connection
		// later: that tests cancellation instead of revocation.
		const first = openStreams.use(await events(owner, room));
		const readers = [first];
		for (let index = 0; index < 99; index += 1) {
			const stream = index % 2 ? await events(owner, room) : await events(visitor, share);
			readers.push(openStreams.use(stream));
		}
		for (const reader of readers) expect(await next(reader)).toEqual(['seq', { seq: created.seq }]);
		for (const [client, scope] of [
			[owner, room],
			[visitor, share]
		] as const) {
			using refused = await openEvents(client, scope);
			expect(refused.status).toBe(503);
			assertError(await refused.read(), 503, 'unavailable');
		}
		first[Symbol.dispose]();
		const deadline = performance.now() + 3_000;
		while (true) {
			using stream = await openEvents(visitor, share);
			if (stream.status === 200) {
				expect(await next(stream)).toEqual(['seq', { seq: created.seq }]);
				break;
			}
			assertError(await stream.read(), 503, 'unavailable');
			expect(performance.now(), 'closed stream did not return its slot').toBeLessThan(deadline);
			await sleep(20);
		}
	}
);

test('sync signals on the same existing data', { tag: '@own-server' }, async ({ tmpPath }) => {
	// Compare two signals and one delta per scope, not the whole servers.
	const directories = ['original', 'bun'].map((name) => path.join(tmpPath, name));
	for (const directory of directories) mkdirSync(directory);
	const reference = await TestServer.create(directories[0]);
	const bun = await TestServer.create(directories[1]);
	try {
		await reference.start();
		const room = `/api/v1/rooms/${reference.roomSlug}`;
		const owner = await member(reference);
		const created = await createList(owner, room);
		const uid = created.result.list_uid;
		const share = await sharePath(owner, room, uid);
		await copyDb(reference, bun);
		await bun.start();

		async function observe(server: TestServer): Promise<unknown> {
			const writer = await member(server);
			const reader = clientFor(server.url);
			using roomEvents = await events(writer, room);
			using shareEvents = await events(reader, share);
			const initial = [await next(roomEvents), await next(shareEvents)];
			expect(initial).toEqual([
				['seq', { seq: created.seq }],
				['seq', { seq: created.seq }]
			]);
			const changed = await apply(writer, room, 'list.rename', {
				list_uid: uid,
				name: 'Market',
				base_seq: created.seq
			});
			const signals = [await next(roomEvents), await next(shareEvents)];
			expect(signals).toEqual([
				['seq', { seq: changed.seq }],
				['seq', { seq: changed.seq }]
			]);
			const roomDelta = await feed(writer, room, created.seq);
			const shareView = await feed(reader, share, created.seq);
			expect(roomDelta.full).toBe(false);
			expect(shareView.full).toBe(true);
			expect(roomDelta.lists[0].name).toBe('Market');
			expect(shareView.lists[0].name).toBe('Market');
			return [initial, signals, roomDelta, shareView];
		}

		expect(await observe(bun)).toEqual(await observe(reference));
	} finally {
		await bun.stop();
		await reference.stop();
	}
});

test(
	'stopping the server with an open stream is quick',
	{ tag: '@own-server' },
	async ({ server }) => {
		const client = await member(server);
		using stream = await client.stream(`/api/v1/rooms/${server.roomSlug}/events`);
		expect(stream.status).toBe(200);
		expect(stream.headers['content-type']).toMatch(/^text\/event-stream/);
		expect((await stream.lines.next()).value).toMatch(/^event: seq/);

		const process = server.process!;
		const exited = once(process, 'exit', { signal: AbortSignal.timeout(6_000) });
		const started = performance.now();
		process.kill('SIGTERM');
		await exited;
		// The server closes open streams after its shutdown timeout of one second.
		expect(performance.now() - started).toBeLessThan(4_000);
	}
);
