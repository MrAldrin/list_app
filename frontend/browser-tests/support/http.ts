/** A small HTTP client with a cookie jar. It sends exactly the headers a test names. */
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { createInterface } from 'node:readline';

type Json = ReturnType<typeof JSON.parse>;
type Headers = Record<string, string>;
export type SendOptions = {
	headers?: Headers;
	/** Sent as JSON. */
	json?: unknown;
	/** Sent as an HTML form. */
	form?: Record<string, string>;
	/** Sent as it is. */
	content?: string | Buffer;
	timeout?: number;
};

export type SetCookie = { value: string; attributes: Record<string, string | true> };

export function setCookies(response: { headers: IncomingHttpHeaders }): Record<string, SetCookie> {
	return Object.fromEntries(
		(response.headers['set-cookie'] ?? []).map((header) => {
			const [[name, value], ...attributes] = header.split(';').map((part) => {
				const at = part.indexOf('=');
				return at < 0 ? [part.trim(), true] : [part.slice(0, at).trim(), part.slice(at + 1).trim()];
			});
			return [
				name,
				{
					value,
					attributes: Object.fromEntries(
						attributes.map(([key, content]) => [String(key).toLowerCase(), content])
					)
				}
			];
		})
	);
}

export class HttpResponse {
	constructor(
		readonly status: number,
		readonly headers: Record<string, string>,
		readonly rawHeaders: IncomingHttpHeaders,
		readonly body: Buffer
	) {}

	get ok(): boolean {
		return this.status >= 200 && this.status < 300;
	}

	get text(): string {
		return this.body.toString();
	}

	json(): Json {
		return JSON.parse(this.text);
	}

	/** The name, value and attributes of the one cookie that this answer sets. */
	get onlyCookie(): SetCookie & { name: string } {
		const cookies = Object.entries(this.cookies);
		if (cookies.length !== 1) throw new Error(`Expected one cookie, got ${cookies.length}`);
		return { name: cookies[0][0], ...cookies[0][1] };
	}

	get cookies(): Record<string, SetCookie> {
		return setCookies({ headers: this.rawHeaders });
	}
}

/** A response that stays open. Close it with `using`. */
export class HttpStream {
	readonly lines: AsyncIterator<string>;

	constructor(private readonly message: IncomingMessage) {
		// A closed stream must not raise an unhandled error in the test.
		message.on('error', () => undefined);
		this.lines = createInterface({ input: message })[Symbol.asyncIterator]();
	}

	get status(): number {
		return this.message.statusCode ?? 0;
	}

	get headers(): Record<string, string> {
		return singleHeaders(this.message.headers);
	}

	async read(): Promise<HttpResponse> {
		const lines: string[] = [];
		for (let next = await this.lines.next(); !next.done; next = await this.lines.next())
			lines.push(next.value);
		const { headers } = this.message;
		return new HttpResponse(this.status, this.headers, headers, Buffer.from(lines.join('\n')));
	}

	[Symbol.dispose](): void {
		this.message.destroy();
	}
}

function singleHeaders(headers: IncomingHttpHeaders): Record<string, string> {
	return Object.fromEntries(
		Object.entries(headers).map(([name, value]) => [name, [value ?? ''].flat().join(', ')])
	);
}

export class HttpClient {
	readonly cookies = new Map<string, string>();

	constructor(
		readonly baseUrl: string,
		private readonly headers: Headers = {}
	) {}

	get cookieHeader(): string {
		return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
	}

	get = (path: string, options?: SendOptions) => this.request('GET', path, options);
	head = (path: string, options?: SendOptions) => this.request('HEAD', path, options);
	post = (path: string, options?: SendOptions) => this.request('POST', path, options);
	put = (path: string, options?: SendOptions) => this.request('PUT', path, options);
	patch = (path: string, options?: SendOptions) => this.request('PATCH', path, options);
	delete = (path: string, options?: SendOptions) => this.request('DELETE', path, options);

	async request(method: string, path: string, options: SendOptions = {}): Promise<HttpResponse> {
		const message = await this.send(method, path, options);
		const chunks: Buffer[] = [];
		for await (const chunk of message) chunks.push(chunk);
		return new HttpResponse(
			message.statusCode ?? 0,
			singleHeaders(message.headers),
			message.headers,
			Buffer.concat(chunks)
		);
	}

	async stream(path: string, options: SendOptions = {}): Promise<HttpStream> {
		return new HttpStream(await this.send('GET', path, options));
	}

	private send(method: string, path: string, options: SendOptions): Promise<IncomingMessage> {
		const [body, type] = encode(options);
		const headers: Headers = {
			...(this.cookies.size > 0 && { Cookie: this.cookieHeader }),
			...(type && { 'Content-Type': type }),
			...((body || method !== 'GET') && { 'Content-Length': String(body?.length ?? 0) }),
			...this.headers,
			...options.headers
		};
		return new Promise((resolve, reject) => {
			const url = new URL(path, this.baseUrl);
			const request = httpRequest(url, { method, headers, agent: false }, (message) => {
				for (const [name, { value, attributes }] of Object.entries(setCookies(message))) {
					if (attributes['max-age'] === '0') this.cookies.delete(name);
					else this.cookies.set(name, value);
				}
				resolve(message);
			});
			// Also limits the silence on an open stream.
			request.setTimeout(options.timeout ?? 5_000, () =>
				request.destroy(new Error(`${method} ${path} was silent for too long`))
			);
			request.on('error', reject);
			request.end(body);
		});
	}
}

function encode({ json, form, content }: SendOptions): [Buffer | undefined, string | undefined] {
	if (json !== undefined) return [Buffer.from(JSON.stringify(json)), 'application/json'];
	if (form !== undefined)
		return [Buffer.from(new URLSearchParams(form).toString()), 'application/x-www-form-urlencoded'];
	return [content === undefined ? undefined : Buffer.from(content), undefined];
}
