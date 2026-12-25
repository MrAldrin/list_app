# Phone testing

Open the app from your laptop on your phone, to look into a problem that shows
only there. This is optional and rarely needed.

Your phone cannot use the laptop's `localhost`. Tailscale, a private network
between your own devices, gives the laptop an address that the phone can reach.

## Start the test server

```bash
bun run --cwd frontend serve:phone
```

This builds the app and starts it on port 8080 with a separate test database, in
`~/.local/share/list_app/svelte-phone-test/`. It never uses production. The
script prints the address for the phone and each room's code. The `Home` room uses
`APP_PASSWORD`. Stop the server with Ctrl-C when you are done.

Put options at the end:

| Option | Effect |
| --- | --- |
| `--seed` | Adds sample lists, and a room `Cabin` with the password `cabin`. |
| `--fresh` | Deletes the test database first. Use `--fresh --seed` on a new day, so due dates count from today. |
| `--skip-build` | Uses the last build. |
| `--db`, `--port` | Another test database or port. |

If port 8080 is in use, the script names the program that has it. The sample rooms
always have the codes `home-test` and `cabin-test`.

## Set up the network once

**HTTPS, recommended.** Tailscale Serve forwards private HTTPS traffic to port 8080:

```bash
sudo tailscale serve --bg http://127.0.0.1:8080
```

`tailscale serve status` shows the address. Keep Funnel off: it would open the app
to the public internet. The [access rules](https://login.tailscale.com/admin/acls)
must let the phone reach the laptop on `tcp:443`.

**Plain HTTP.** Open `http://<laptop-tailscale-ip>:8080`. The access rules must
allow `tcp:8080`, and so must the laptop's firewall:

```bash
sudo ufw allow in on tailscale0 to any port 8080 proto tcp
```

**Home Wi-Fi without Tailscale.** Open `http://<laptop-ip>:8080` (`hostname -I`
shows the address) and allow your home network in the firewall. The server listens
on every network, so use one that you trust.

HTTP and HTTPS are different sites to the browser, so sign in again after a switch.
Secure cookies and some features need HTTPS.

## If the page does not load

1. Check that the server is running and that Tailscale is on, on both devices.
2. Check that the phone's address in the Tailscale access rule is correct
   (`tailscale status`). A wrong address blocks the phone without a message.
3. For plain HTTP, check the firewall with `sudo ufw status`.
