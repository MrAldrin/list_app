/** Build the site and copy it to the home server. Only devices on the private network can open it. */
import { $ } from 'bun';
import { BASE } from './pages';

const HOST = 'homeserver';
const name = BASE.slice(1);

await $`bun run build`.cwd(import.meta.dir);
// Unpack beside the live folder, then swap, so a failed copy changes nothing.
const install = `
set -eu
cd ~/apps
next=$(mktemp -d ${name}.XXXXXXXX)
trap 'rm -rf "$next"' EXIT
tar -xzf - -C "$next"
test -s "$next/index.html"
chmod 755 "$next"
if test -d start-page/${name}; then
	rm -rf ${name}.previous
	mv start-page/${name} ${name}.previous
fi
mv "$next" start-page/${name}
`;
await $`tar -C dist -czf - . | ssh -o BatchMode=yes -o ConnectTimeout=15 ${HOST} ${install}`.cwd(
	import.meta.dir
);
const status =
	await $`ssh -o BatchMode=yes -o ConnectTimeout=15 ${HOST} tailscale status --json`.json();
console.log(`Published https://${status.Self.DNSName.replace(/\.$/, '')}${BASE}/`);
