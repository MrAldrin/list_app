import { pictureRoutes } from '#lib/server/picture-routes.ts';
import { roomToken } from '#lib/server/room-cookies.ts';
import type { RequestEvent } from './$types';

export const { GET, PUT, DELETE } = pictureRoutes<RequestEvent>((event) => ({
	kind: 'room',
	slug: event.params.slug,
	token: roomToken(event, event.params.slug)
}));
