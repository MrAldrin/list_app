import { expect, it } from 'vitest';
import { colors, tags } from './stored-tags';

it.each([null, '', 'bad', 'null', '1', '"Milk"', '{"0":"Milk"}'])('reads no tags from %s', (raw) =>
	expect(tags(raw)).toEqual([])
);
it.each([null, '', 'bad', 'null', '1', '"Milk"', '[1,2]'])('reads no colors from %s', (raw) =>
	expect(colors(raw)).toEqual(new Map())
);
it('keeps the valid entries of a partly damaged row', () => {
	expect(tags('["b",1,null,"a"]')).toEqual(['b', 'a']);
	expect(colors('{"a":0,"b":7,"c":"1","d":6}')).toEqual(
		new Map([
			['a', 0],
			['d', 6]
		])
	);
});
