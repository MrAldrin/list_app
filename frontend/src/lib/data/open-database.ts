export function openKeyedDatabase(
	factory: IDBFactory,
	name: string,
	version: number,
	stores: readonly string[]
): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		let request: IDBOpenDBRequest;
		try {
			request = factory.open(name, version);
		} catch (error) {
			reject(error);
			return;
		}
		let finished = false;
		request.onupgradeneeded = () => {
			const database = request.result;
			for (const store of stores) {
				if (!database.objectStoreNames.contains(store))
					database.createObjectStore(store, { keyPath: 'key' });
			}
		};
		request.onsuccess = () => {
			if (finished) {
				request.result.close();
				return;
			}
			finished = true;
			request.result.onversionchange = () => request.result.close();
			resolve(request.result);
		};
		request.onerror = () => {
			if (finished) return;
			finished = true;
			reject(request.error ?? new Error('IndexedDB could not be opened'));
		};
		request.onblocked = () => {
			if (finished) return;
			finished = true;
			reject(new Error('IndexedDB upgrade is blocked'));
		};
	});
}
