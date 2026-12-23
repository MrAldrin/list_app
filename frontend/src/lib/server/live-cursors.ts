import { SqliteClient } from '@effect/sql-sqlite-bun';
import { Effect } from 'effect';
import { readRoomSeq, requireRoomAccess } from './room-access';
import { readShareSeq, requireShareAccess } from './share-access';

export function readRoomCursor(slug: string, token: string | null) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		return yield* sql.withTransaction(
			Effect.gen(function* () {
				const { id } = yield* requireRoomAccess(slug, token);
				return { roomId: id, seq: yield* readRoomSeq(id) };
			})
		);
	});
}

export function readShareCursor(token: string) {
	return Effect.gen(function* () {
		const sql = yield* SqliteClient.SqliteClient;
		return yield* sql.withTransaction(
			Effect.gen(function* () {
				const share = yield* requireShareAccess(token);
				return { roomId: share.roomId, seq: yield* readShareSeq(share) };
			})
		);
	});
}
