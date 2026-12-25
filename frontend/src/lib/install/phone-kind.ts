// Which phone the install help shows first. A guess from what the browser
// says about itself; the other phone's steps stay one tap away.

export type PhoneKind = 'iphone' | 'android';

/** The phone (or tablet) kind, or null on a computer. */
export function phoneKind(
	browser: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator
): PhoneKind | null {
	if (/Android/i.test(browser.userAgent)) return 'android';
	if (/iPhone|iPad|iPod/i.test(browser.userAgent)) return 'iphone';
	// An iPad calls itself a Mac, but no Mac has a touch screen.
	if (/Macintosh/i.test(browser.userAgent) && browser.maxTouchPoints > 1) return 'iphone';
	return null;
}
