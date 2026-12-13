/** The browser's localStorage, or null where it is blocked (private mode, tests). */
export function browserStorage(): Storage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}
