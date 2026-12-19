# Running a private URL Keep server

Start with [the source or Docker quickstart](../README.md#start-from-source). You can also install a build from someone you trust. Every version runs the same reader, API, SQLite database and background jobs. A single server is enough.

## Standalone executable

Choose the archive for your OS and CPU. Apple silicon uses `darwin-arm64`, Intel Macs use `darwin-x64`, and Linux uses `linux-arm64` or `linux-x64`. Windows uses `win32-x64`. Download the matching `.sha256` alongside the archive.

Verify from the download directory. On macOS use `shasum -a 256 -c <archive>.sha256`, on Linux use `sha256sum -c <archive>.sha256`, and on Windows compare `Get-FileHash <archive>` with the checksum. Unpack the archive and run `./url-keep` or `.\url-keep.exe` in a terminal. The executable includes the reader and database schema and needs no Node installation.

## Node package

For a `.tgz` built with [the packaging command](../CONTRIBUTING.md#build-and-distribute), use Node 24.15+ in the 24.x line or Node 26+. Verify the matching checksum as above and replace the example filename with yours. The package contains the complete server and reader and needs no install scripts or dependency downloads.

```sh
npm install --global ./url-keep-2.0.0.tgz
url-keep
```

If you prefer a local install, run `npm install ./url-keep-2.0.0.tgz` in an empty directory, then `npx --no-install url-keep`.

## First sign-in

Open the one-time link from your terminal and create the owner account. Keep the link private. Anyone who can use it first can claim the server. The email is your sign-in name. URL Keep doesn’t send email. After setup, open [localhost:8788](http://localhost:8788) or your configured address.

For a service, use `url-keep serve` or `npm start -- serve`. Services and redirected output omit the link. Compose already uses `serve`. Get a link in another terminal under the same OS account, with the same settings.

| Installation | Get a new setup link | Check the library |
| --- | --- | --- |
| Source | `npm start -- setup --link` | `npm start -- doctor` |
| Compose | `docker compose exec keep url-keep setup --link` | `docker compose exec keep url-keep doctor` |
| Executable | `./url-keep setup --link` | `./url-keep doctor` |
| Global npm package | `url-keep setup --link` | `url-keep doctor` |

Omit `--link` to print a code to paste into the form. Use only the newest code or link. Creating the owner closes setup. If you lose access after that, use [account recovery](#manage-access).

## Settings

Start with no configuration. The server listens on `127.0.0.1:8788` and uses `http://localhost:8788` as the browser origin. Keep the data directory private, on local disk, and run one server per directory.

For Compose, copy [`.env.example`](../.env.example) to `.env` beside `compose.yaml` if you need changes. Uncomment the desired values and run `docker compose up --wait`. For the executable and npm, set environment variables in the shell or service manager and restart. These commands don’t read Compose’s `.env`.

| Variable | Default | When to change it |
| --- | --- | --- |
| `DATA_DIR` | `.url-keep` in your home folder | Use the same absolute directory for every command. Compose uses its `library` volume at `/data`. |
| `PORT` | `8788` | Select a free port. With Compose set `KEEP_PORT` instead. The default browser address follows the port. |
| `HOST` | `127.0.0.1` | Bind another interface only if needed. Compose binds inside the container and publishes only to host loopback. |
| `PUBLIC_ORIGIN` | `http://localhost:8788` | Use the exact HTTPS origin people open, without a path. Plain HTTP is supported only on loopback. |
| `TRUST_PROXY` | `false` | Enable only when a trusted proxy handles all traffic and overwrites `X-Real-IP`. |
| `PUBLIC_SHARING` | `false` | Let readers publish individual saved copies. |
| `X_THREADS` | `true` | **Setting this to false clears stored X copies** and keeps the links. |
| `NARRATION_SERVICE_ORIGIN`, `NARRATION_SERVICE_TOKEN` | unset | Provide both for narration. Keep them configured until queued deletions finish. |

URL Keep accepts up to 300,000 Unicode characters of spoken text per article. For long articles, configure the narration service to accept that much text and allow for UTF-8 and JSON overhead. With `narration-service`, set `NARRATION_TEXT_LIMIT_CHARS=300000`, `NARRATION_REQUEST_LIMIT_BYTES=1500000` and `NARRATION_FILE_LIMIT_BYTES=201326592` on the service. The 192 MiB file limit allows nearly seven hours at 64 kbps. Allow at least the same request size at any proxy in front of the narration service.

## Connect a phone or another computer

For a server you reach over SSH, you can keep the defaults and forward the port to your laptop. Run `ssh -N -L 8788:127.0.0.1:8788 user@your-host` on the laptop and open [localhost:8788](http://localhost:8788) while connected.

For access without a tunnel, give the server an HTTPS address reachable by that device. Point the address at your reverse proxy, forward the whole site to the local port, preserve the browser’s Origin header and accept request bodies of at least 5 MiB. Keep the backend on loopback when the proxy runs on the same host. For example, this Caddy site forwards to the default port.

```caddyfile
keep.example.com {
    reverse_proxy 127.0.0.1:8788
}
```

Set `PUBLIC_ORIGIN=https://keep.example.com` in Compose’s `.env` or in the server environment. Replace the example domain in both places and restart. To use the executable from a Unix shell, for example, run `PUBLIC_ORIGIN=https://keep.example.com ./url-keep serve`.

Open the HTTPS address and sign in. In **Settings → Connect a device**, show the QR code for your phone. It contains only the server address. See [saving from your devices](reading.md) for client setup.

## Manage access

Use **Settings → Manage access** on the web, or run one of these commands. With Compose replace `./url-keep` with `docker compose exec keep url-keep`. From source use `npm start --`.

```sh
./url-keep invite reader@example.com
./url-keep recover owner@example.com
./url-keep transfer-owner reader@example.com
```

Deliver codes privately. On the sign-in screen choose **use an invitation or recovery code**, enter the matching email and set a password. Invitations expire after 48 hours and recovery codes after one hour. A password change revokes all sessions and integration tokens. Ownership can transfer only to another existing member.

Each account can hold 25,000 bookmarks and 512 MiB of article HTML. To move one account, use [library transfer](reading.md#move-one-library).

## Privacy

The server operator can read saved content, including personalized or subscriber pages sent from devices. Readers have separate libraries. Sign out on shared devices. Offline devices can retain downloaded content until they reconnect.

Saving a URL can contact the publisher or a video provider. X lookups send public post IDs to FxEmbed and fetch images from X. See [how X copies work](x-threads.md). A configured narration service receives article text and stores recordings.

If public sharing is enabled, a reader can publish a specific copy. Replacing the copy revokes the link. **Possible preview** is a guess about paywalls or sign-up prompts. Check what the copy contains before sharing it.

## Switch from an earlier database format

This release opens only the current SQLite format. It won’t convert a previous development database or restore a snapshot in another format.

1. Finish syncing pending edits on every device with the previous server and clients. Keep that installation and a private backup.
2. In the previous reader, each account exports its [library as NDJSON](reading.md#move-one-library).
3. Start this version with a fresh `DATA_DIR` or a different Compose project name. Create the owner, invite other readers and import each file into its own account. Check the results before retiring the previous installation.

Transfer moves saved items. Accounts, passwords, public links, credentials and recordings stay on the previous server. Sign in again on each device and download offline copies again.

## Back up and upgrade

A backup takes a consistent snapshot while the server runs. Choose a new filename each time. It includes every library and the password hashes. Keep a private copy off the host and back up external recordings separately.

For the executable, run `./url-keep backup keep-backup.sqlite`. From source run `npm start -- backup keep-backup.sqlite`. For Compose, copy the snapshot out of the volume.

```sh
docker compose exec keep url-keep backup /data/keep-backup.sqlite
docker compose cp keep:/data/keep-backup.sqlite ./keep-backup.sqlite
```

Keep the previous version with the backup. For updates within the same database format, stop the server before replacing it and use the same data directory and settings when you restart.

- **Source** — Update the checkout, run `npm ci`, then `npm start`.
- **Compose** — Update the checkout in the same directory and run `docker compose up --build --wait`. Keep the same Compose project name to reuse the volume. **`docker compose down -v` deletes the library volume.**
- **Executable or npm package** — Verify the new archive and replace the executable, or install the new package, then restart.

Run `doctor` to check configuration and database integrity. Use `doctor --live` or open [the readiness endpoint](http://localhost:8788/api/ready) to check the running server. Update the iPhone app and extension together with the server.

## Restore a backup

Restore before the first start on a fresh host or in a new data directory. Keep the backup outside that directory. Restore refuses to overwrite a library.

```sh
./url-keep restore keep-backup.sqlite
./url-keep
```

For Compose, use a fresh project and volume. In a Unix shell, pass the backup on standard input so the container can restore it without changing its permissions. Allow space for the temporary input and restored database.

```sh
docker compose run --rm --build --no-deps -T keep restore - < keep-backup.sqlite
docker compose up --wait
```

Accounts and passwords survive. Restore invalidates old sessions, codes and public links, resets X copies to links and starts a fresh offline cache. Configure the same HTTPS address or enter the new one on each device, then sign in again.

## Troubleshooting

- **Port already in use** — Choose another port. For example, run `PORT=8888 npm start` in a Unix shell or set `$env:PORT = "8888"` before running `npm start` in PowerShell. For Compose set `KEEP_PORT=8888` in `.env`.
- **Sign-in rejected at a different address** — Use the exact browser origin the server printed. Even `127.0.0.1` and `localhost` are different origins. Check `PUBLIC_ORIGIN` and your proxy headers.
- **Missing credential secret** — Check the directory and file permissions. If you lost the secret, restore a backup to a fresh directory and sign in again.
- **Setup appears again** — Check the data directory printed at startup, the OS account and the Compose project name before creating another owner. Development has a separate library.
- **A command can’t find the library** — Run it with the same `DATA_DIR` and user as the server. In Compose, run it inside the service with `docker compose exec keep url-keep`.
