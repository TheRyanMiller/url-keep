# Developing URL Keep

Use Node.js 24.15 or later in the 24.x line, or Node 26+. With nvm, run `nvm install` from this checkout to use the exact version in `.nvmrc`. All npm commands below run at the repository root.

```sh
npm ci
npm run dev
```

Open the setup link printed in your terminal. The reader and API share [localhost:5173](http://localhost:5173). Vite updates the reader as you edit. Node restarts the API when its imports change. New libraries use [one SQLite schema](apps/api/schema.sql). To test a schema edit, start with a fresh development directory. An interactive restart replaces any unused setup link. Use `npm run dev:setup` for a fresh code.

Development uses the ignored `apps/api/data/` directory. Leave `DATA_DIR` unset to keep it separate from your real library. Set `PORT` to change the port.

`npm start` builds the production reader, including the service worker, and runs it against the regular library. Use a temporary `DATA_DIR` to try an upgrade or restore. See [server settings](docs/self-hosting.md#settings).

## Check a change

```sh
npm run typecheck
npm test
```

For a shorter feedback loop, pass a file or directory after `--`. For example, `npm test -- apps/web/src/offline/sync.test.ts` runs the sync tests. Add `-t "limits automatic downloads"` to run just that case.

To exercise both startup paths in a real browser, install Chromium with `npx playwright install chromium` and run `npm run test:setup`. Use `-- --webkit` with WebKit installed for the same checks there. The tests use disposable libraries and check the setup link, manual fallback and first sign-in.

On a Mac with Xcode and an iPhone simulator, run `npm run test:iphone`. Use `npm run test:iphone -- --fast` to skip the WebKit cases or `npm run test:iphone -- --webkit` to run just those cases.

## Build and distribute

`npm run build` builds the reader, Node server and Chrome extension. Run `node apps/api/dist/node/cli.mjs` to start the built server. This command skips the web build on restart. Use `npm run build:server` to skip the extension.

**Node package** — Run `npm run package:node` and `npm run test:node`. The first command builds the reader, bundles the server dependencies and writes `dist/url-keep-<version>.tgz` and its SHA-256 checksum. The second installs the package offline in a temporary directory and tests it. Use the explicit packaging command even when npm lifecycle hooks are disabled. Keep the package local or distribute the file directly. The recipient needs [only Node and npm](docs/self-hosting.md#node-package).

**Executable** — Use the official Node build in `.nvmrc`. Some system packages disable single-executable builds. Run `npm run build:native`, then `npm run test:portable` and `npm run package:native`. The executable is in `apps/api/dist`. The verified archive and SHA-256 checksum are in `dist`. The portable test also checks the Swift client on macOS.

**Docker** — With Docker Compose running, `bash scripts/test-image.sh` builds and exercises the image using a throwaway project and volume.

To check phone-sized browser layouts and offline behavior against the packaged server, build with `npm run build:native`, install the test browsers with `npx playwright install chromium webkit`, and run `npm run test:offline`. Add `-- --large` to exercise the 25,000-save limit or `-- --expiry` to expire the session while changes are waiting. Each run creates temporary accounts and local data, holds verification open, stops the server, and checks downloads and queued changes after a restart. The reported timings are elapsed milliseconds.

## Article extraction

Article cleanup rules must hold for any site. Use structure, shared class names and published metadata. Avoid matching a single site’s markup or wording. Before changing one, run `npm run cleanup-report -- scripts/cleanup-sample.txt --out cleanup-report.md` (git ignores that file because it quotes page text) to see what cleanup removes from current pages in several languages.

For a repeatable body-text check, use a local copy of the [Scrapinghub benchmark](https://github.com/scrapinghub/article-extraction-benchmark/tree/4a3bc979f76c0df73cb95fe272e2fc1b96f9f010) containing `ground-truth.json` and `html/`. Run `npm run --silent benchmark -- "$DATA" > before.json` before editing and `npm run --silent benchmark -- "$DATA" before.json > after.json` afterwards, keeping reports outside the checkout. Review the changed pages printed to stderr. Phrase overlap misses things like broken note links and preview status, so keep focused cases in the test suite.

For a multilingual check, use the `tests/` directory from [Trafilatura’s evaluation data](https://github.com/adbar/trafilatura/tree/a127766501e450eafaccfffdd8561ba577428d0c/tests), with `evaldata.json` and `cache/` together. Run `npm run --silent benchmark:passages -- "$TESTS" development > development.json`. Once the rules are settled, repeat with `validation` for the other half. Omit the split to check all pages. Keep these reports outside the checkout too.

The passage check runs offline. It counts expected passages found and unwanted passages retained across all pages, folding whitespace and preserving case. An unreadable page misses all its expected passages. The report includes the indices of missed and extra passages for review against the original annotations. Check the actual output when a score changes. A useful caption or an intentionally omitted navigation link can disagree with an annotation.

## Native clients and release checks

For iPhone, open [URLKeep.xcodeproj](apps/ios/URLKeep.xcodeproj) in Xcode. Choose your signing team for URLKeep and Share. Both targets share a Keychain group and the App Group named by the `URL_KEEP_APP_GROUP` build setting. Change it if you use your own bundle identifiers. Run the URLKeep scheme on iOS 17 or later.

- **Mac** — Local builds use an ad hoc signature. For distribution, build the reader, run `node apps/api/build.mjs --sign "Developer ID Application: …"` with your signing identity, then rerun the portable tests and packaging. Submit the matching ZIP under `dist/notary` for [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) before distributing the archive.
- **Homebrew** — Put the verified Mac and Linux archives and checksums together in `dist`. Run `npm run package:brew -- <HTTPS-release-directory>` to generate `dist/Formula/url-keep.rb` for a tap. Omit the URL for local testing. Only packaged platforms are included.
- **Chrome** — Load `apps/extension/dist` for development. Run `npm run package:chrome` on Mac or Linux to create and check the store ZIP.
- **iPhone** — `npm run package:iphone` checks an unsigned device archive. For TestFlight or the App Store, set the build number for both targets and archive with your signing team in Xcode.
