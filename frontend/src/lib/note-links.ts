// The web links in an item's description. The browser shows them, and the
// server only fetches a link that is really in the description.

const MAX_LINKS = 10;

/** Sentence punctuation after a link is not part of it; a balanced `)` is. */
function withoutTail(link: string): string {
	let end = link.length;
	while (end > 0) {
		const last = link[end - 1];
		const text = link.slice(0, end);
		const extraBracket = last === ')' && text.split(')').length > text.split('(').length;
		if (!extraBracket && !'.,;:!?\'"]}*_'.includes(last)) break;
		end -= 1;
	}
	return link.slice(0, end);
}

/** The http and https links in the text, in order and without repeats. */
export function noteLinks(text: string): string[] {
	const found = [...text.matchAll(/\bhttps?:\/\/[^\s<>"]+/gi)].map(([link]) => withoutTail(link));
	return [...new Set(found)].filter((link) => URL.canParse(link)).slice(0, MAX_LINKS);
}

/** A short name for a link: its site, without "www.". */
export function linkSite(link: string): string {
	return new URL(link).hostname.replace(/^www\./, '');
}
