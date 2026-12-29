// The room and share-link picture routes differ only in how access is checked.
import { createHash } from 'node:crypto';
import type { RequestEvent } from '@sveltejs/kit';
import { MAX_UPLOAD_BYTES } from '#lib/picture-limits.ts';
import { apiHandler, PICTURE_CACHE, readPictureBody, runApi } from './api';
import { addPicture, deletePicture, readLinkPicture, readPicture, type Access } from './pictures';

type AccessFor<Event> = (event: Event) => Access;

function jpeg(request: Request, data: Uint8Array<ArrayBuffer>): Response {
	const etag = `"${createHash('sha256').update(data).digest('hex').slice(0, 32)}"`;
	const headers = { ETag: etag, 'Cache-Control': PICTURE_CACHE };
	if (request.headers.get('If-None-Match') === etag)
		return new Response(null, { status: 304, headers });
	return new Response(data, { headers: { ...headers, 'Content-Type': 'image/jpeg' } });
}

export function pictureRoutes<Event extends RequestEvent<{ uid: string }>>(
	access: AccessFor<Event>
) {
	return {
		GET: apiHandler<Event>(async (event) =>
			jpeg(event.request, await runApi(event.request, readPicture(access(event), event.params.uid)))
		),
		PUT: apiHandler<Event>(async (event) => {
			const { request, params, url } = event;
			const body = () => readPictureBody(request, MAX_UPLOAD_BYTES);
			const item = url.searchParams.get('item') ?? '';
			await runApi(request, addPicture(access(event), params.uid, item, body));
			return new Response(null, { status: 204 });
		}),
		DELETE: apiHandler<Event>(async (event) => {
			await runApi(event.request, deletePicture(access(event), event.params.uid));
			return new Response(null, { status: 204 });
		})
	};
}

export function linkPictureRoute<Event extends RequestEvent<{ uid: string }>>(
	access: AccessFor<Event>
) {
	return apiHandler<Event>(async (event) => {
		const { request, params, url } = event;
		const link = url.searchParams.get('url') ?? '';
		const data = await runApi(request, readLinkPicture(access(event), params.uid, link));
		return data ? jpeg(request, data) : new Response(null, { status: 204 });
	});
}
