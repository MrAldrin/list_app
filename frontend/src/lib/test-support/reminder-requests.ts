import { onTestFinished, vi } from 'vitest';
import { id, room } from './server';

export const base = `${room}/reminders`;
export const enroll = `${base}/enrollment`;
export const prefs = `${base}/preferences`;
export const device = `${prefs}/device`;
export const preview = `${base}/preview`;
export const write = (fields: Record<string, unknown>) => ({ op_id: id(), ...fields });

// Advance the reminder clock without waiting or changing the SQLite clock.
export function reminderClock(at: string) {
	const now = vi.spyOn(Temporal.Now, 'instant');
	onTestFinished(() => now.mockRestore());
	const set = (instant: string) => now.mockReturnValue(Temporal.Instant.from(instant));
	set(at);
	return set;
}
