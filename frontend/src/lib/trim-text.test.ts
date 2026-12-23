import { describe, expect, it } from 'vitest';
import { trimText } from './trim-text';

describe('trimText', () => {
	it('trims while keeping the display capitalization', () => {
		expect(trimText('  Oat Milk ')).toBe('Oat Milk');
		expect(trimText('\u0085Oat Milk\u0085')).toBe('Oat Milk');
		expect(trimText('\u001cBREAD\u001f')).toBe('BREAD');
		expect(trimText('\ufeffMilk\ufeff')).toBe('\ufeffMilk\ufeff');
		expect(trimText('   ')).toBe('');
	});
});
