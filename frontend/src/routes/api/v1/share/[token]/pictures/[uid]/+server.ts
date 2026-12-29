import { pictureRoutes } from '#lib/server/picture-routes.ts';
import type { RequestEvent } from './$types';

export const { GET, PUT, DELETE } = pictureRoutes<RequestEvent>(({ params }) => ({
	kind: 'share',
	token: params.token
}));
