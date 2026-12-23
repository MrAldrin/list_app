import { Schema } from 'effect';
import { TagColor } from '#lib/contracts/v1/feed.ts';

// Legacy rows can contain malformed JSON. Feed reads and edits must agree
// about which tag names and colors survive.
function storedJson(raw: string | null): unknown {
	try {
		return raw === null ? null : (JSON.parse(raw) as unknown);
	} catch {
		return null;
	}
}

export function tags(raw: string | null): string[] {
	const value = storedJson(raw);
	return Array.isArray(value) ? value.filter((tag) => typeof tag === 'string') : [];
}

const isTagColor = Schema.is(TagColor);
export function colors(raw: string | null): Map<string, number> {
	const value = storedJson(raw);
	if (!value || typeof value !== 'object' || Array.isArray(value)) return new Map();
	return new Map(
		Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, number] =>
			isTagColor(entry[1])
		)
	);
}
