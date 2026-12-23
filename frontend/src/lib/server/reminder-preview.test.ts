import { Temporal as fallback } from '@js-temporal/polyfill';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { quietEnd, upcoming } from './reminder-preview';
import { relativeRule, type Rule } from './reminder-rules';

// Node 24 lacks Temporal; Bun provides it.
beforeAll(() => {
	if (!globalThis.Temporal) vi.stubGlobal('Temporal', fallback);
});
afterAll(() => vi.unstubAllGlobals());

type Input = Parameters<typeof upcoming>[0];
const enrolled = '2026-01-01T00:00:00.000Z';
const at = (text: string) => Temporal.Instant.from(text + 'Z');
const full = (text: string) => at(text).toString({ fractionalSecondDigits: 3 });
const due = relativeRule('at_due', 0);
const night = { quiet_start: '22:00', quiet_end: '08:00' };
const dateOnly = { due_time: null, due_timezone: null, due_at: null };

type Changes = {
	rules?: Rule[];
	selected?: Partial<Input['selected']>;
	lowerResets?: string[];
	item?: Partial<Input['item']>;
	device?: Partial<Input['device']>;
	enrollment?: Partial<Input['enrollment']>;
};
function preview(now: string, changes: Changes = {}) {
	const { rules = [], selected, lowerResets = [], item, device, enrollment } = changes;
	const policy: Input['selected'] = {
		scope: 'room',
		state: 'replace',
		preset: 'custom',
		rules,
		revision: 1,
		activated_at: enrolled,
		summary_enabled: false,
		...selected
	};
	return upcoming(
		{
			selected: policy,
			lowerResets: lowerResets.map((activated_at) => ({ ...policy, activated_at })),
			item: {
				id: 1,
				list_id: 1,
				date: '2026-03-30',
				due_time: '09:00',
				due_timezone: 'Europe/Oslo',
				due_at: '2026-03-30T07:00:00.000Z',
				due_cycle_started_at: enrolled,
				done: 0,
				...item
			},
			device: {
				id: 1,
				revision: 1,
				expires_at: '2099-01-01T00:00:00Z',
				timezone: 'Europe/Oslo',
				all_day_time: '09:00',
				quiet_start: null,
				quiet_end: null,
				daily_cap: 10,
				spacing_minutes: 5,
				paused: 0,
				content_privacy: 'generic',
				overdue_repeat_days: null,
				anchor_activated_at: enrolled,
				timezone_activated_at: enrolled,
				...device
			},
			enrollment: {
				status: 'active',
				mode: 'custom',
				summary_time: '09:00',
				revision: 1,
				activated_at: enrolled,
				expires_at: '2099-01-01T00:00:00Z',
				policy_activated_at: enrolled,
				summary_activated_at: enrolled,
				token_live: 1,
				...enrollment
			}
		},
		at(now)
	);
}
const fixed = (instant: string, timezone = 'missing/zone'): Rule => ({
	kind: 'fixed',
	id: 'stable',
	date: instant.slice(0, 10),
	time: '09:00',
	timezone,
	instant: full(instant),
	activation: enrolled
});
const times = (result: ReturnType<typeof preview>) =>
	result.entries.map(({ instant, keys }) => [instant, keys]);

describe('rules', () => {
	it('includes equality at activation but never repeats an instant at the current time', () => {
		const changes = { rules: [due], selected: { activated_at: full('2026-03-30T07:00') } };
		expect(times(preview('2026-03-30T06:59:59', changes))).toEqual([
			[full('2026-03-30T07:00'), ['at-due']]
		]);
		expect(preview('2026-03-30T07:00', changes).entries).toEqual([]);
	});
	it('uses the item zone for calendar offsets and the device clock for date-only hours', () => {
		const rules = [relativeRule('calendar', 1), relativeRule('elapsed', 60)];
		const device = { timezone: 'UTC', all_day_time: '12:00' };
		expect(times(preview('2026-03-28T00:00', { rules, device }))).toEqual([
			[full('2026-03-29T07:00'), ['calendar:1d']],
			[full('2026-03-30T06:00'), ['elapsed:60m']]
		]);
		expect(times(preview('2026-03-28T00:00', { rules, device, item: dateOnly }))).toEqual([
			[full('2026-03-29T12:00'), ['calendar:1d']],
			[full('2026-03-30T11:00'), ['elapsed:60m']]
		]);
	});
	it('counts elapsed hours and calendar days differently across a clock change', () => {
		const rules = [due, relativeRule('elapsed', 1440), relativeRule('calendar', 1)];
		const result = preview('2026-03-27T00:00', {
			rules,
			item: { due_at: '2026-03-30T08:00:00.000Z' }
		});
		// The saved instant wins over the wall time for elapsed rules.
		expect(times(result)).toEqual([
			[full('2026-03-29T07:00'), ['calendar:1d']],
			[full('2026-03-29T08:00'), ['elapsed:1440m']],
			[full('2026-03-30T08:00'), ['at-due']]
		]);
	});
	it.each([
		['2026-03-29', '02:30', '2026-03-29T01:00'],
		['2026-10-25', '02:30', '2026-10-25T00:30'],
		['2026-10-25', '09:00', '2026-10-25T08:00']
	])('uses the all-day time of the device on %s at %s', (date, all_day_time, expected) => {
		const result = preview('2026-03-01T00:00', {
			rules: [due],
			item: { date, ...dateOnly },
			device: { all_day_time }
		});
		expect(times(result)).toEqual([[full(expected), ['at-due']]]);
	});
	it('joins rules at one instant and skips an instant that is not in the future', () => {
		const instant = '2026-03-30T07:00';
		const rules = [fixed(instant), due];
		expect(times(preview('2026-03-29T00:00', { rules }))).toEqual([
			[full(instant), ['at-due', 'fixed:stable']]
		]);
		expect(preview('2026-03-30T06:59:59', { rules }).entries).toHaveLength(1);
		expect(preview(instant, { rules }).entries).toEqual([]);
	});
	it.each([
		['schedule', { item: { due_cycle_started_at: '2026-03-30T07:00:00.001Z' } }],
		['policy', { selected: { activated_at: '2026-03-30T07:00:00.001Z' } }]
	])('starts relative rules, not fixed ones, again after a new %s', (_, changes) => {
		const rules = [fixed('2026-03-30T07:00'), due];
		expect(times(preview('2026-03-29T00:00', { rules, ...changes }))).toEqual([
			[full('2026-03-30T07:00'), ['fixed:stable']]
		]);
	});
	it.each([
		['enrollment', { enrollment: { activated_at: '2026-03-30T07:00:00.001Z' } }],
		['reset at a closer level', { lowerResets: ['2026-03-30T07:00:00.001Z'] }]
	])('sends nothing from before a new %s', (_, changes) => {
		const rules = [fixed('2026-03-30T07:00'), due];
		expect(preview('2026-03-29T00:00', { rules, ...changes }).entries).toEqual([]);
	});
	it('applies a new all-day time only to items without a time', () => {
		const device = { anchor_activated_at: '2026-04-01T00:00:00Z' };
		const show = (item: Partial<Input['item']>) =>
			preview('2026-03-29T00:00', { rules: [due], device, item }).entries.length;
		expect([show({}), show(dateOnly)]).toEqual([1, 0]);
	});
	it('keeps fixed reminders when the device time zone is unknown', () => {
		const result = preview('2026-03-01T00:00', {
			rules: [fixed('2026-03-30T07:00'), due],
			item: dateOnly,
			device: { timezone: 'missing/zone' }
		});
		expect(times(result)).toEqual([[full('2026-03-30T07:00'), ['fixed:stable']]]);
		expect(result.reasons).toEqual(['timezone_unavailable']);
	});
	it('does not guess the instant of a timed item, or go outside the calendar', () => {
		const missing = preview('2026-03-01T00:00', {
			rules: [due, relativeRule('elapsed', 60)],
			item: { due_at: null },
			selected: { summary_enabled: true }
		});
		expect(missing.reasons).toEqual(['missing_due_instant']);
		expect(missing.entries.map((e) => e.kind)).toEqual(Array(5).fill('summary'));
		const early = preview('2026-03-01T00:00', {
			rules: [relativeRule('calendar', 1)],
			item: { date: '0001-01-01', ...dateOnly }
		});
		expect(early).toEqual({ entries: [], reasons: ['calendar_out_of_range'] });
	});
	it('says when an item has no date', () =>
		expect(preview('2026-03-01T00:00', { rules: [due], item: { date: null } })).toEqual({
			entries: [],
			reasons: ['undated']
		}));
});

describe('daily summary', () => {
	it('starts on the device day before a timed due date and omits a summary due exactly now', () => {
		const options = {
			selected: { summary_enabled: true },
			device: { timezone: 'America/Los_Angeles' },
			item: { due_time: '01:00', due_at: '2026-03-29T23:00:00Z' }
		};
		const first = preview('2026-03-20T00:00', options).entries[0];
		expect(first).toMatchObject({ local_day: '2026-03-28', instant: full('2026-03-28T16:00') });
		expect(preview('2026-03-28T16:00', options).entries[0].local_day).toBe('2026-03-29');
	});
	const selected = { summary_enabled: true };
	it('starts the day before the due day, stops at five and moves out of quiet hours', () => {
		const { entries } = preview('2026-01-01T00:00', {
			selected,
			item: { date: '2099-01-10', ...dateOnly },
			enrollment: { summary_time: '23:00' },
			device: night
		});
		expect(entries.map((e) => e.local_day)).toEqual(
			['09', '10', '11', '12', '13'].map((day) => '2099-01-' + day)
		);
		expect(entries[0]).toEqual({
			kind: 'summary',
			instant: full('2099-01-09T22:00'),
			keys: [],
			local_day: '2099-01-09',
			deferred_until: full('2099-01-10T07:00')
		});
	});
	it.each(['summary', 'zone'])('waits for the next day after a new %s time', (what) => {
		const now = '2026-04-05T00:00';
		const changed = '2026-04-10T07:00:00.001Z';
		const { entries } = preview(now, {
			selected,
			enrollment: what === 'summary' ? { summary_activated_at: changed } : {},
			device: what === 'zone' ? { timezone_activated_at: changed } : {}
		});
		expect(entries).toHaveLength(5);
		expect(entries[0].local_day).toBe('2026-04-11');
	});
	it('keeps a far fixed reminder and lists a rule before a summary at the same instant', () => {
		const far = preview('2026-01-01T00:00', {
			selected,
			rules: [fixed('2200-03-30T07:00', 'UTC')],
			item: { date: '2300-01-01', ...dateOnly }
		});
		expect(far.entries).toHaveLength(5);
		expect(far.entries[0].instant).toBe(full('2200-03-30T07:00'));
		const same = preview('2026-03-29T12:00', { selected, rules: [due] });
		expect(same.reasons).toEqual([]);
		expect(same.entries.slice(0, 2)).toMatchObject([
			{ kind: 'rules', keys: ['at-due'], local_day: null, instant: full('2026-03-30T07:00') },
			{ kind: 'summary', keys: [], local_day: '2026-03-30', instant: full('2026-03-30T07:00') }
		]);
	});
	it('uses the first 02:15 for a summary but the saved instant for a fixed rule', () => {
		const { entries } = preview('2026-10-24T00:00', {
			selected,
			rules: [fixed('2026-10-25T01:15')],
			item: { date: '2026-10-25', ...dateOnly },
			enrollment: { summary_time: '02:15' },
			device: { quiet_start: '22:00', quiet_end: '02:30' }
		});
		expect(entries.filter((e) => e.instant.startsWith('2026-10-25'))).toMatchObject([
			{
				kind: 'summary',
				instant: full('2026-10-25T00:15'),
				deferred_until: full('2026-10-25T00:30')
			},
			{ kind: 'rules', instant: full('2026-10-25T01:15'), deferred_until: null }
		]);
	});
});

describe('quiet hours', () => {
	const end = (now: string, quiet_start: string | null, quiet_end: string | null, zone: string) =>
		quietEnd(at(now), { timezone: zone, quiet_start, quiet_end } as Input['device']);
	// In Oslo the clock shows 02:00-03:00 twice on 25 October and never on 29 March.
	it.each([
		['22:00', '02:30', '2026-10-24T19:59', null],
		['22:00', '02:30', '2026-10-24T20:00', '2026-10-25T00:30'],
		['22:00', '02:30', '2026-10-25T00:15', '2026-10-25T00:30'],
		['22:00', '02:30', '2026-10-25T00:29:59', '2026-10-25T00:30'],
		['22:00', '02:30', '2026-10-25T00:30', null],
		['22:00', '02:30', '2026-10-25T00:45', null],
		['22:00', '02:30', '2026-10-25T01:15', null],
		['22:00', '02:30', '2026-10-25T01:30', null],
		['02:30', '04:00', '2026-10-25T00:29:59', null],
		['02:30', '04:00', '2026-10-25T00:30', '2026-10-25T03:00'],
		['02:30', '04:00', '2026-10-25T00:45', '2026-10-25T03:00'],
		['02:30', '04:00', '2026-10-25T01:15', '2026-10-25T03:00'],
		['02:30', '04:00', '2026-10-25T01:30', '2026-10-25T03:00'],
		['02:30', '04:00', '2026-10-25T02:59:59', '2026-10-25T03:00'],
		['02:30', '04:00', '2026-10-25T03:00', null],
		['02:30', '01:30', '2026-10-25T00:29:59', null],
		['02:30', '01:30', '2026-10-25T00:30', '2026-10-26T00:30'],
		['02:30', '01:30', '2026-10-25T01:15', '2026-10-26T00:30'],
		['22:00', '02:30', '2026-03-29T00:59', '2026-03-29T01:00'],
		['22:00', '02:30', '2026-03-29T01:00', null],
		['02:30', '04:00', '2026-03-29T00:59', null],
		['02:30', '04:00', '2026-03-29T01:00', '2026-03-29T02:00'],
		['09:00', '17:00', '2026-02-01T08:00', '2026-02-01T16:00'],
		['09:00', '17:00', '2026-02-01T16:00', null],
		['22:00', '08:00', '2026-02-01T21:00', '2026-02-02T07:00'],
		['22:00', '08:00', '2026-02-02T07:00', null]
	])('%s-%s in Oslo at %s ends %s', (start, stop, now, expected) =>
		expect(end(now, start, stop, 'Europe/Oslo')).toBe(expected && full(expected))
	);
	it('handles no quiet hours and both ends of the calendar', () => {
		expect(end('2026-10-25T01:15', null, null, 'Europe/Oslo')).toBeNull();
		expect(end('0001-01-01T01:00', '22:00', '08:00', 'UTC')).toBeNull();
		expect(end('9999-12-31T01:00', '22:00', '08:00', 'UTC')).toBe(full('9999-12-31T08:00'));
		expect(() => end('9999-12-31T23:00', '22:00', '08:00', 'UTC')).toThrow();
	});
});
