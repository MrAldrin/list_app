import { expect, it, vi } from 'vitest';
import { readyRoom } from '../test-support/room-fixture';
import { Api } from './api';
import { ShareApi } from './share';
import { fakeFetch, makeFeed, makeItem, makeList } from './test-helpers';
import { ApiError } from './types';

const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' });

it('sends a picture as bytes, to the room or to the share link', async () => {
	const fetch = fakeFetch(
		new Response(null, { status: 204 }),
		new Response(null, { status: 204 }),
		new Response(null, { status: 204 })
	);
	const api = new Api(fetch);
	const share = new ShareApi(api);
	await api.addPicture(api.pictureUrl('home', 'p1'), 'i1', jpeg);
	await share.addPicture(share.pictureUrl('token', 'p2'), 'i1', jpeg);
	await share.deletePicture(share.pictureUrl('token', 'p2'));
	expect(fetch.mock.calls.map(([url, init]) => [init?.method, url])).toEqual([
		['PUT', '/api/v1/rooms/home/pictures/p1?item=i1'],
		['PUT', '/api/v1/share/token/pictures/p2?item=i1'],
		['DELETE', '/api/v1/share/token/pictures/p2']
	]);
	const [, init] = fetch.mock.calls[0];
	expect(init?.body).toBe(jpeg);
	expect(init?.headers).toMatchObject({ 'Content-Type': 'image/jpeg' });
	const link = 'https://a.test/?q=1&b=2';
	expect(api.linkPictureUrl('home', 'i1', link)).toBe(
		'/api/v1/rooms/home/items/i1/link-picture?url=https%3A%2F%2Fa.test%2F%3Fq%3D1%26b%3D2'
	);
	expect(share.linkPictureUrl('token', 'i1', link)).toContain('/share/token/items/i1/link-picture');
});

it('shows a changed picture at once, and never queues it', async () => {
	const list = makeList();
	const item = makeItem(list.uid);
	const feed = makeFeed({ full: true, lists: [list], items: [item] });
	const { room, api, setFeed, offline } = await readyRoom(feed);
	setFeed({ ...feed, seq: feed.seq + 1, items: [{ ...item, pictures: ['p1'] }] });
	expect(await room.addPicture(item, jpeg)).toMatchObject({ ok: true });
	expect(api.addPicture).toHaveBeenCalledWith(
		expect.stringMatching(/\/pictures\/[\da-f-]{36}$/),
		item.uid,
		jpeg
	);
	expect(room.store.item(item.uid)?.pictures).toEqual(['p1']);
	expect(await room.deletePicture('p1')).toMatchObject({ ok: true });

	api.addPicture.mockRejectedValue(new ApiError(409, 'too_many_pictures', 'At most 4'));
	expect(await room.addPicture(item, jpeg)).toMatchObject({ ok: false, message: 'At most 4' });
	vi.mocked(api.addPicture).mockClear();
	await offline();
	expect(await room.addPicture(item, jpeg)).toMatchObject({ ok: false });
	expect(api.addPicture).not.toHaveBeenCalled();
	room.release();
});
