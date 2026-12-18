# URL Keep

Save a link or the page you’re reading. Each account has a private library. The reader, server and SQLite migrations ship in one executable.

## Start

Download the archive for your OS and processor with its matching `.sha256` file. Verify it with `shasum -a 256 -c <archive>.sha256` on Mac, `sha256sum -c <archive>.sha256` on Linux or compare `Get-FileHash <archive>` on Windows. Unpack it and run the executable in a terminal.

```sh
./url-keep
```

On Windows run `.\url-keep.exe` in PowerShell. Open [localhost:8788](http://localhost:8788) and use the code printed in the terminal to create the owner account. Pick a password of at least 8 characters. `./url-keep setup` replaces an unused code. Setup closes once the first account exists.

The default library lives in `.url-keep` in your home directory. To move it, set `DATA_DIR` to the same absolute path for every command. Keep the directory private and on local disk. Run one server per directory.

## Connect your devices

For phone access, use an HTTPS address reachable from the phone. Forward the entire origin to `127.0.0.1:8788`, preserve the browser’s Origin header and allow requests of at least 5 MiB. Start the server with that address.

```sh
PUBLIC_ORIGIN=https://keep.example.com ./url-keep serve
```

`serve` keeps setup codes out of service logs. Run `./url-keep setup` separately for a new unattended installation. `PORT` changes the local port and `HOST` changes the listen address. Set `TRUST_PROXY=true` only when a trusted proxy controls all incoming traffic and replaces `X-Real-IP`.

- **iPhone and iPad** — Open URL Keep and scan the QR code in web settings or enter the address. The code contains only the server URL. Sign in once for the native library and share extension. In Safari, wait for the article to load and choose **Share → URL Keep**. Pin it under **More → Edit → Favorites**.
- **Chrome extension** — Load the unpacked extension, enter the server address, grant access to that host and sign in. Pin the extension for one-click saves. Turn off **one-click save** in its settings to confirm each save. The extension needs a connection.
- **Web** — Open the same address and sign in. For offline launches, use HTTPS or localhost in a browser that allows site storage and service workers. Open the app online once on each device and let your downloads finish.

Safari and Chrome can send the loaded page, including personalized or subscriber text. The server operator can read stored content. Other apps can share a link. URL Keep saves the link first and tries the public page if a loaded copy never arrives.

## Offline reading

The iPhone app and web reader keep the latest 20 articles and X reads by default, plus copies you open. Use the **Downloaded** filter (cloud with a checkmark) to see what you can read. To bring an older item with you, choose **Download** from its menu. If you open an undownloaded article offline, the app queues it for your next connection. When a new edition is arriving, you can keep reading the previous download.

Before a trip, check the counts in **Settings → Downloads** on iPhone or **Settings → Offline reading** on the web. Choose **All items** or **Download the entire library** for every available reader copy. Wait for any offline launch warning to clear before closing the browser. A full download also requests persistent browser storage when available. Clearing site data still removes downloads and pending changes.

Headphones on iPhone mark downloaded audio. On the web, open a narrated article to save the recording if offline audio is enabled and space allows. Some publisher images may still need a connection.

Without a connection you can search, read, resume, mark videos watched, add links, rename saves and delete them. Changes stay on this device across restarts. On iPhone, tap the pending count to read a captured Safari page while it waits to send. A link alone needs the server to fetch its text. Open URL Keep when connected to send pending changes and check any that need attention. A deletion takes down the public link only after the server accepts it.

If your session expires, sign back in to the same account to send pending links, renames, deletions and video progress. Signing out yourself or clearing site data removes local copies and can discard unsent changes. Keep the app signed in while traveling. Browser storage can also be evicted if the device runs low on space.

## Getting a full article

A **Possible preview** opens with the available excerpt and a link to the publisher. On iPhone, tap **Read in…** to open the publisher’s app when available, or the original page on the web. For an offline copy, tap **Sign in to save full article** and sign in on the publisher’s page if needed. When the full text appears, the app sends the page to your URL Keep server and returns to the reader. **Save article** sends the page as it shows. If the publisher signs you in through another service, that service’s page opens over the publisher’s and closes when it is done. Some publishers and services restrict embedded sign-in. A website sign-in made in the reader also serves the share extension on this iPhone. Clear them with **Settings → Forget website sign-ins**.

If the new page has at least 30% less readable text, URL Keep keeps your original and shows the shorter copy for review. Closing the sheet keeps the original. Replacing it removes its public link and audio. An identical page leaves both intact.

## X posts, threads and Articles

Share a public X post or Article, or paste its link. Open the **X** tab to see your saves. Saving a post in the middle of a thread keeps your place in it. If you save several posts along the same reply chain, the reader marks each one and the library shows one row. Use **Check for more** when an author adds posts. A **partial** label flags known gaps.

The server automatically requests public post IDs from [FxEmbed](https://docs.fxembed.com/api/introduction/) and downloads images from X. Opening an old or imported link triggers its first lookup. No X sign-in is needed. Text and available photos work offline after download. X copies need revalidation within 30 days. Videos play on X. If an internal Article link opens only a sign-in page, save the author’s public post to match it to the Article.

See [how the X reader works](docs/x-threads.md) for supported links, storage limits and refresh behavior.

## Videos

Saving a video adds a link and looks up public metadata. Open it to play. Videos stream from their source and need a connection. YouTube and direct video playback sync your place privately. Other embeds support marking watched manually. Use **Open original** when a provider blocks playback.

## Manage access

Use **Settings → Manage access** on the web or run an operator command. Deliver codes privately. Invitations expire after 48 hours and recovery codes after one hour.

```sh
./url-keep invite reader@example.com
./url-keep recover owner@example.com
./url-keep transfer-owner reader@example.com
```

Each account can hold 25,000 bookmarks and 512 MiB of article HTML. Password changes revoke all sessions and integration tokens. Sign out on shared devices. Offline devices can retain downloaded copies until they reconnect.

Public links and narration are off by default. `PUBLIC_SHARING=true` lets readers publish a specific saved copy. Replacing it revokes its link. A copy that seems to stop at a paywall or sign-up prompt is labeled **Possible preview**. The label is a guess, so publishing it stays your call. Narration requires `NARRATION_SERVICE_ORIGIN` and `NARRATION_SERVICE_TOKEN`. That service receives article text and stores recordings. Keep it configured until queued deletions finish.

## Move, upgrade or recover

**One account** — Use **Settings → Library transfer** on the web. The `.ndjson` export includes URLs, titles, timestamps, watch progress and sanitized article HTML. Import skips existing URLs. Choose bookmarks HTML for a browser. Credentials, public links, images, recordings and downloaded videos stay out of both exports.

**Whole server** — Back up before updating. The command works while the server is running. Choose a new filename and keep a private copy off the host. It includes all libraries and password hashes. Back up external recordings separately.

```sh
./url-keep backup keep.sqlite
```

Verify the new archive. Stop the server, replace the executable and restart with the same data directory and settings. Pending migrations run in one transaction. Update the iPhone app and extension together with the server. `./url-keep doctor` checks configuration, migrations and database integrity. `/api/ready` reports live readiness. Keep the previous executable and backup together for rollback.

On a fresh host, put the backup outside the new data directory and restore before starting the server.

```sh
./url-keep restore keep.sqlite
./url-keep
```

Restore refuses to overwrite a library. It preserves accounts and passwords, invalidates old sessions, codes and public links, and starts a fresh offline cache. Configure the same HTTPS address or enter the new one on each device, then sign in again.

## Build from source

Use the Node version in `.nvmrc` and run `npm ci`, `npm run build`, then `npm run package`. Find the executable in `apps/api/dist` and the verified archive and SHA-256 checksum in `dist`. Run `npm run typecheck`, `npm test` and `npm run test:portable` to verify the build. Article cleanup rules must hold for any site: structure, shared class names and published metadata, never a single site's markup or wording. Before changing one, run `npm run cleanup-report -- scripts/cleanup-sample.txt --out cleanup-report.md` (git ignores that file; it quotes page text) to see what cleanup removes from current pages in several languages.

To check phone-sized browser layouts and offline behavior against the packaged server, build with `npm run build:app`, install the test browsers with `npx playwright install chromium webkit`, and run `npm run test:offline`. Add `-- --large` to exercise the 25,000-save limit or `-- --expiry` to expire the session while changes are waiting. Each run creates temporary accounts and local data, holds verification open, stops the server, and checks downloads and queued changes after a restart. The reported timings are elapsed milliseconds.

For a repeatable body-text check, use a local copy of the [Scrapinghub benchmark](https://github.com/scrapinghub/article-extraction-benchmark/tree/4a3bc979f76c0df73cb95fe272e2fc1b96f9f010) containing `ground-truth.json` and `html/`. Run `npm run --silent benchmark -- "$DATA" > before.json` before editing and `npm run --silent benchmark -- "$DATA" before.json > after.json` afterwards, keeping reports outside the checkout. Review the changed pages printed to stderr. Phrase overlap misses things like broken note links and preview status, so keep focused cases in the test suite.

For iPhone, open [URLKeep.xcodeproj](apps/ios/URLKeep.xcodeproj) in Xcode. Choose your signing team for URLKeep and Share. Both targets share a Keychain group and the App Group named by the `URL_KEEP_APP_GROUP` build setting; change it if you use your own bundle identifiers. Run the URLKeep scheme on iOS 17 or later.

## Package a release

- **Mac** — Local builds use an ad hoc signature. For distribution, build the reader, run `node apps/api/build.mjs --sign "Developer ID Application: …"` with your signing identity, then rerun the portable tests and packaging. Submit the matching ZIP under `dist/notary` for [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) before distributing the archive.
- **Homebrew** — Put the verified Mac and Linux archives and checksums together in `dist`. Run `npm run package:brew -- <HTTPS-release-directory>` to generate `dist/Formula/url-keep.rb` for a tap. Omit the URL for local testing. Only packaged platforms are included.
- **Chrome** — Load `apps/extension/dist` for development. Run `npm run package:chrome` on Mac or Linux to create and check the store ZIP.
- **iPhone** — `npm run package:iphone` checks an unsigned device archive. For TestFlight or the App Store, set the build number for both targets and archive with your signing team in Xcode.
