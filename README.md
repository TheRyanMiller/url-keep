# URL Keep

URL Keep is a private reading list you can host yourself. Save links and full articles, read offline, and sync your place across devices. One server runs the web reader, API and background jobs. SQLite stores your library on disk.

## Start from source

Use Node.js 24.15+ on the 24.x line or Node 26+. If you use nvm, run `nvm install` after entering the project directory.

```sh
git clone https://github.com/TheRyanMiller/url-keep.git
cd url-keep
npm ci
npm start
```

Open the **private setup link** printed in your terminal. Enter your email and a password of at least 8 characters. You’re the owner. Choose **add a url** to save your first link.

Return to [localhost:8788](http://localhost:8788) any time the server is running. Stop with Ctrl+C and run `npm start` to resume. Your library lives in `.url-keep` in your home directory. The server creates its own secret and SQLite database on first start. You can leave every setting at its default.

If you missed the link, run `npm start -- setup --link` in a second terminal. It replaces the unused link. Once the owner exists, new accounts require an invitation.

**Already running a development build?** This version starts with a new database format. [Export your library before switching](docs/self-hosting.md#switch-from-an-earlier-database-format).

## Run with Docker Compose

From the checkout, Docker Compose can build and run everything without Node on the host.

```sh
docker compose up --build --wait
docker compose exec keep url-keep setup --link
```

Open the link from the second command. Compose runs in the background and keeps your library in a named volume. Use `docker compose stop` and `docker compose start` to pause and resume. See [backups and upgrades](docs/self-hosting.md#back-up-and-upgrade) before updating.

## Develop locally

After `npm ci`, run `npm run dev` for live editing at [localhost:5173](http://localhost:5173). The API and reader share one terminal. By default, development uses a separate library in `apps/api/data`.

## Next steps

- [Run a private server](docs/self-hosting.md) covers the standalone executable, npm package, configuration, HTTPS, invitations, recovery and backups.
- [Use the reader](docs/reading.md) covers saving from Chrome and iPhone, offline downloads, full articles, X threads, videos and library transfers.
- [Contribute or package a release](CONTRIBUTING.md) covers tests, builds and distribution.

Both quickstarts listen on this computer only. Public sharing and narration are off. Saving a link can contact the publisher. Public X post lookups use FxEmbed by default. See [what leaves the server](docs/self-hosting.md#privacy) before inviting others.
