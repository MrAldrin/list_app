# Pictures on items

An item can have up to 4 pictures. Open the item and tap **Picture** below the
notes. With a date, the button shows only its icon. The phone offers its camera and its saved photos.

- Adding and deleting work at once, not on **Save**. Both need a connection.
- Pictures show in the notes box, below the text and after the pictures of links.
- Tap a picture to enlarge or delete it. A deleted picture cannot come back, so the
  app asks first.
- Undo of an item delete also brings its pictures back.
- Everyone who can open the list sees them, also through a
  [share link](public-sharing.md).
- Items with pictures have a small picture icon in the list.

## Links in notes

Links in the saved notes show as small tiles below the text, and open the site.
A tile has the picture of the page and the name of the site. A new link shows after **Save**. These pictures
do not count toward the 4. Some sites refuse the request or need sign-in; then the
tile has only the name.

## How it works

| Step | Where |
| --- | --- |
| The phone makes a JPEG of at most 1600 pixels and 500 KB. | `list/shrink-picture.ts` |
| The server checks it and makes a new JPEG. This removes hidden data, such as where a photo was taken. | `server/pictures.ts` |
| SQLite keeps one row per picture. The files are in `list-pictures/` beside `list.db`. | `server/pictures.ts` |
| The server gets the picture of a link and keeps a copy of at most 800 pixels. | `server/link-image.ts` |

The folders are under `frontend/src/lib/`. The [endpoints](api-lists-items.md#pictures)
are in the API contract.

- All pictures together can use 300 MB. Then the server refuses new ones, so the
  database keeps its space.
- Every day, the server removes the pictures of items deleted more than 7 days ago,
  unused link pictures and files that belong to nothing.
- The server fetches a link only if it is in a note that the person can read. It
  connects only to public internet addresses, also after a redirect. This stops a
  link from reaching private servers.
- [Backups](deployment.md#backup-before-deploying) include the pictures that people
  added. Link pictures are not in them, because the server can get them again.
