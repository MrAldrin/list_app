import { describe, expect, it } from 'vitest';
import fixtures from '../../../tests/reminder_push_payload_fixtures.json';
import { buildReminderEnvelope, parseReminderEnvelope } from './reminder-push';

describe('shared Python and TypeScript push payload fixtures', () => {
	for (const fixture of fixtures) {
		it(fixture.name, () => {
			if (fixture.expected === null) expect(() => buildReminderEnvelope(fixture.input)).toThrow();
			else {
				const built = buildReminderEnvelope(fixture.input);
				expect(built).toEqual(fixture.expected);
				expect(parseReminderEnvelope(built, fixture.input.origin)).toEqual(built);
			}
		});
	}
});

import parseFixtures from '../../../tests/reminder_push_parse_fixtures.json';

describe('shared parser fixtures', () => {
	for (const fixture of parseFixtures) {
		it(fixture.name, () => {
			expect(parseReminderEnvelope(fixture.value, 'https://list.test')).toEqual(fixture.expected);
		});
	}
});
