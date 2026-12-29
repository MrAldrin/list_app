// Shared by the server and the browser. Kept free of other imports.

export const MAX_ITEM_PICTURES = 4;
/** The longest side of a saved picture, in pixels. */
export const MAX_PICTURE_SIDE = 1600;
/** The largest upload. Bun's server refuses bodies above 512 KB before the app sees them. */
export const MAX_UPLOAD_BYTES = 500_000;
