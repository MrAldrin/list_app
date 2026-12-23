// The saved names use these code points (Python's str.strip()). JavaScript trim()
// differs for NEL and the information separators, and also strips the BOM.
function isTrimmed(character: string): boolean {
	const codePoint = character.codePointAt(0);
	return (
		codePoint !== undefined &&
		((codePoint >= 0x09 && codePoint <= 0x0d) ||
			(codePoint >= 0x1c && codePoint <= 0x20) ||
			codePoint === 0x85 ||
			codePoint === 0xa0 ||
			codePoint === 0x1680 ||
			(codePoint >= 0x2000 && codePoint <= 0x200a) ||
			codePoint === 0x2028 ||
			codePoint === 0x2029 ||
			codePoint === 0x202f ||
			codePoint === 0x205f ||
			codePoint === 0x3000)
	);
}

/** Remove outer whitespace from names, tags and descriptions. Browser and server must agree. */
export function trimText(text: string): string {
	const characters = Array.from(text);
	let start = 0;
	let end = characters.length;
	while (start < end && isTrimmed(characters[start])) start += 1;
	while (end > start && isTrimmed(characters[end - 1])) end -= 1;
	return characters.slice(start, end).join('');
}
