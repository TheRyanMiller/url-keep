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

- **iPhone** — Open URL Keep and scan the QR code in web settings or enter the address. The code contains only the server URL. Sign in once for the native library and share extension. In Safari, wait for the article to load and choose **Share → URL Keep**. Pin it under **More → Edit → Favorites**. The app keeps your latest 20 articles, opened copies and requested audio offline. Change downloads in **Settings → Offline**. Signing out removes downloads and reading positions from the phone.
- **Chrome** — Load the unpacked extension, enter the server address, grant access to that host and sign in. Pin the extension for one-click saves. Turn off **one-click save** in its settings to confirm each save.
- **Web** — Open the same address. The reader downloads the 20 most recently updated articles and articles you open. Settings shows offline coverage and lets you download the entire library. Remote images can still need a connection.

On iPhone, a page shared while offline waits on the phone, and the app sends it once it reaches your server. Elsewhere saving needs a connection. Safari and Chrome can send the loaded page, including personalized or subscriber text. The server operator can read stored content. Other apps can share a link. URL Keep saves the link first and tries the public page if a loaded copy never arrives.

If the new page has at least 30% less readable text, URL Keep keeps your original and shows the shorter copy for review. Closing the sheet keeps the original. Replacing it removes its public link and audio. An identical page leaves both intact.

## Videos

Saving a video adds a link and looks up public metadata. Open it to play, or choose **Download** from the video menu to keep a copy on this device. YouTube and direct video playback sync your place privately. Other embeds support marking watched manually. Use **Open original** when a provider blocks playback.

Downloads are off until the operator authorizes sources for everyone on the server. Only enable material you have permission to download and deliver. Set either or both options and restart the server.

- `VIDEO_DOWNLOAD_HOSTS=media.example.org` allows direct HTTPS MP4, M4V and WebM files on exact, comma-separated public hosts. iPhone downloads require MP4 or M4V.
- For individually authorized videos, set `YT_DLP_PATH` and `FFMPEG_PATH` to the absolute paths of [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [FFmpeg](https://ffmpeg.org), and `VIDEO_DOWNLOAD_IDS` to comma-separated IDs such as `youtube:AbCdEfGhI01,vimeo:12345678`. The server will not start with a video listed and either tool missing, and `url-keep doctor` runs both. It downloads H.264 video and AAC audio up to 720p and merges them into one MP4. Some sources have no compatible stream. Check [YouTube’s download restrictions](https://developers.google.com/youtube/terms/developer-policies) before enabling YouTube.

The server prepares one video at a time. It deletes the temporary file after transfer, after 30 minutes without progress, or after two hours. Defaults are `VIDEO_TEMP_GB=5` total and `VIDEO_FILE_GB=2` per file; a merge briefly needs twice the file’s size. Under **Settings → Offline video**, choose a device limit (5 GB on iPhone, 2 GB per browser) and remove old downloads without losing bookmarks. iPhone starts with Wi-Fi only. Browser storage may be reclaimed.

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

For iPhone, open [URLKeep.xcodeproj](apps/ios/URLKeep.xcodeproj) in Xcode. Choose your signing team for URLKeep and Share. Both targets share a Keychain group and the App Group named by the `URL_KEEP_APP_GROUP` build setting; change it if you use your own bundle identifiers. Run the URLKeep scheme on iOS 17 or later.

## Package a release

- **Mac** — Local builds use an ad hoc signature. For distribution, build the reader, run `node apps/api/build.mjs --sign "Developer ID Application: …"` with your signing identity, then rerun the portable tests and packaging. Submit the matching ZIP under `dist/notary` for [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) before distributing the archive.
- **Homebrew** — Put the verified Mac and Linux archives and checksums together in `dist`. Run `npm run package:brew -- <HTTPS-release-directory>` to generate `dist/Formula/url-keep.rb` for a tap. Omit the URL for local testing. Only packaged platforms are included.
- **Chrome** — Load `apps/extension/dist` for development. Run `npm run package:chrome` on Mac or Linux to create and check the store ZIP.
- **iPhone** — `npm run package:iphone` checks an unsigned device archive. For TestFlight or the App Store, set the build number for both targets and archive with your signing team in Xcode.
