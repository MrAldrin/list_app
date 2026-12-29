import { linkPictureRoute } from '#lib/server/picture-routes.ts';
import type { RequestEvent } from './$types';

export const GET = linkPictureRoute<RequestEvent>(({ params }) => ({
	kind: 'share',
	token: params.token
}));
