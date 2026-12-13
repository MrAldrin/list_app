// The client data layer: the one entry point for pages and components.
//
//   const room = openRoom(slug);       // start: load data, live updates
//   room.store.lists                   // reactive data (see RoomStore)
//   await room.addItem(list, 'milk');  // writes: { ok, result, pending? } or a failure
//   closeRoom(room);                   // stop live updates
//
//   const shared = openShare(token);   // a share link: one list, same API
//   await admin.login(password);       // admin: sign-in, rooms, password reset, invitations
//   await invitation.createRoom(…);    // a creation invitation link
//
// Components never call `fetch` themselves.

import { api as defaultApi, type Api } from './api';
import type { ActionResult } from './result';
import { findOpenRoom, type RoomHandle } from './room-handle';
import type { SnapshotStore } from './snapshot-store';
import { browserSnapshots, standaloneLogin, standaloneLogout } from './standalone-session';
import { ApiError, NetworkError, type Room } from './types';

export {
	RoomHandle,
	openRoom,
	openShare,
	LOCAL_SIGNOUT_TIMEOUT_MS,
	type RoomApi,
	type RoomOptions
} from './room-handle';
export * from './types';
export type { ActionResult } from './result';
export * as admin from './admin';
export * as invitation from './invitation';
export type { RoomStatus, Notice } from './room-store.svelte';
export type { LiveState } from './events';
export {
	connectionStatus,
	CONNECTION_STATUS_DELAY,
	offlineNoticeText,
	SAVED_VIEW_NOTICE_DELAY,
	savedTimeLabel,
	waitingChangesText,
	type ConnectionStatus
} from './status';
export { RoomStore } from './room-store.svelte';
export {
	filterVisibleItems,
	countHiddenChecked,
	DEFAULT_HIDE_DONE,
	MAX_HIDE_DONE_COUNT
} from './visibility';
export {
	ITEM_SORTS,
	itemSortChoice,
	itemSortDirections,
	itemSortFor,
	ITEM_SORT_KEYS,
	sortItems,
	sortLists,
	sortTags,
	type ItemSort,
	type ItemSortChoice,
	type ItemSortKey
} from './order';
export {
	cantBeSentText,
	describeChange,
	notSavedCountText,
	notSentYetText,
	willBeDiscardedText
} from './not-saved';
export type { NotSavedChange } from './room-store.svelte';
export { newId } from './ids';

/** Stops live updates for one `openRoom` call. */
export function closeRoom(room: RoomHandle): void {
	room.release();
}

/** Stops live updates for one `openShare` call. */
export function closeShare(share: RoomHandle): void {
	share.release();
}

/** Signs in to a room and validates its fresh server feed before enabling writes. */
export async function login(
	slug: string,
	password: string,
	client: Api = defaultApi
): Promise<ActionResult<Room>> {
	const room = findOpenRoom(slug);
	if (room) return room.login(password);
	return standaloneLogin(slug, password, client);
}

/** Clears local room access first, then attempts the server sign-out. */
export async function logout(slug: string, client: Api = defaultApi): Promise<ActionResult> {
	const room = findOpenRoom(slug);
	if (room) return room.logout(client);
	return standaloneLogout(slug, client);
}

/** The room if signed in, null if not. Throws for network or server errors. */
export async function whoAmI(slug: string, client: Api = defaultApi): Promise<Room | null> {
	try {
		return await client.whoAmI(slug);
	} catch (error) {
		if (error instanceof ApiError && error.status === 401) return null;
		throw error;
	}
}

/** The server's last-room hint is routing only; it never authorizes access. */
export async function lastRoom(
	client: Pick<Api, 'lastRoom'> = defaultApi,
	snapshots: Pick<SnapshotStore, 'lastRoom'> = browserSnapshots()
): Promise<string | null> {
	try {
		return await client.lastRoom();
	} catch (error) {
		const temporary =
			error instanceof NetworkError ||
			(error instanceof ApiError &&
				([502, 503, 504].includes(error.status) || error.code === 'unavailable'));
		if (!temporary) throw error;
		const saved = await snapshots.lastRoom();
		if (!saved.ok) throw error;
		return saved.value;
	}
}
