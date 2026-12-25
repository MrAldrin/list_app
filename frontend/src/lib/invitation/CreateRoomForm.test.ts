// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { json, waitFor } from '#lib/data/test-helpers.ts';
import CreateRoomForm from './CreateRoomForm.svelte';

const { goto } = vi.hoisted(() => ({ goto: vi.fn(async () => undefined) }));
vi.mock('$app/navigation', () => ({ goto }));

const CREATE = 'POST /api/v1/invitations/link/rooms';
const LOGIN = 'POST /api/v1/rooms/beach-1/session';
const room = { slug: 'beach-1', name: 'Beach' };

let target: HTMLElement;
let component: ReturnType<typeof mount>;
let requests: { route: string; body: unknown }[];
let answers: Record<string, () => Response>;

beforeEach(() => {
	requests = [];
	answers = { [CREATE]: () => json(200, { room }), [LOGIN]: () => json(200, { room }) };
	vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		const route = `${init?.method} ${String(input)}`;
		requests.push({ route, body: JSON.parse(String(init?.body)) });
		return answers[route]();
	});
	target = document.createElement('div');
	document.body.append(target);
	component = mount(CreateRoomForm, { target, props: { token: 'link' } });
	flushSync();
});

afterEach(async () => {
	await unmount(component);
	target.remove();
	goto.mockClear();
	vi.unstubAllGlobals();
});

function submit(name: string, password: string) {
	for (const [id, value] of [
		['new-room-name', name],
		['new-room-password', password]
	]) {
		const input = target.querySelector<HTMLInputElement>(`#${id}`)!;
		input.value = value;
		input.dispatchEvent(new Event('input', { bubbles: true }));
	}
	target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
	flushSync();
}

const alertText = () => target.querySelector('[role="alert"]')?.textContent;
const button = () => target.querySelector<HTMLButtonElement>('button[type="submit"]')!;

it('creates the room, signs in with the same password and opens it', async () => {
	submit('Beach', 'beach-pw');
	await waitFor(() => expect(goto).toHaveBeenCalledWith('/room/beach-1'));
	expect(requests).toEqual([
		{ route: CREATE, body: { name: 'Beach', password: 'beach-pw' } },
		{ route: LOGIN, body: { password: 'beach-pw' } }
	]);
});

it('opens the room page for its password prompt when the sign-in fails', async () => {
	answers[LOGIN] = () => json(503, { error: { code: 'unavailable', message: 'Busy' } });
	submit('Beach', 'beach-pw');
	await waitFor(() => expect(goto).toHaveBeenCalledWith('/room/beach-1'));
	expect(button().disabled).toBe(true);
});

it('shows a short password in the form and sends nothing', () => {
	submit('Beach', 'abc');
	expect(alertText()).toBe('Password must be at least 4 characters');
	expect(requests).toEqual([]);
});

it('keeps the form usable after a rejected name, but not after a dead link', async () => {
	answers[CREATE] = () => json(422, { error: { code: 'invalid', message: 'Bad name' } });
	submit(' ', 'beach-pw');
	await waitFor(() => {
		flushSync();
		expect(alertText()).toBe('Bad name');
	});
	expect(button().disabled).toBe(false);

	answers[CREATE] = () =>
		json(404, { error: { code: 'invitation_unavailable', message: 'Link is dead' } });
	submit('Beach', 'beach-pw');
	await waitFor(() => {
		flushSync();
		expect(alertText()).toBe('Link is dead');
	});
	expect(button().disabled).toBe(true);
	expect(goto).not.toHaveBeenCalled();
});
