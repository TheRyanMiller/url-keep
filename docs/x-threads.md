# X posts, threads and Articles in URL Keep

Save a public X link from the browser, the iOS share sheet or the add dialog. Each new save starts a lookup. Existing bookmarks and imports get the same compact rows immediately and load when opened. The [X tab](../apps/web/src/x/library.tsx) counts a verified chain once, with a jump target for each saved post. A video attached to a post stays in X.

## Supported links

The [shared parser](../packages/shared/src/x.ts) accepts status and Article links on x.com, twitter.com, fxtwitter.com and fixupx.com, including mobile hosts, photo and video suffixes, and the /i/web/status form. It keeps numeric IDs as decimal strings. The original URL survives for **Open original**, and a manual rename takes precedence over the generated headline. Search includes the saved URLs, author, handle and title. Historical completed reader copies stay in Reading.

A native Article can have two IDs. A public /{handle}/article/{post-id} link and its publishing status identify the same post. The internal /i/article/{article-id} form can return a sign-in page, and the provider may only know the publishing post ID. If a lookup fails, the saved link stays in the library. A publishing post whose Article explicitly names that internal ID joins the links. The reader never infers a match from titles.

X supplies structured Article blocks. The [Article parser](../apps/api/src/x/article.ts) turns supported headings, paragraphs, lists, quotes, dividers, preformatted code, inline marks and images into data. Unknown attachments link to X and incomplete bodies get a preview warning. A section menu navigates headings. An external essay linked by a post has its own optional save action.

## Reconstructing a thread

1. Request the selected post from the [FxEmbed thread API](https://github.com/FxEmbed/FxEmbed/blob/main/docs/specs/fxtwitter-openapi.json) and validate its post ID, provider, author and type. The fallback for a recoverable failure is a single status lookup.
2. Build a [chain](../apps/api/src/x/thread.ts) by following explicit reply IDs from the saved post in both directions. Require the same author ID at each step. Exclude unrelated replies, quotes and repost attribution. Stop on missing or conflicting information, cycles and ambiguous forks. Follow the branch containing the saved post when that path is known. Other branches have separate links.
3. Check missing parents and the last visible post within budget. A lone post with a thread hint may receive a bounded conversation check. Join overlapping windows only when their author IDs, post IDs and parent links agree. An apparently complete chain can still have an undiscovered continuation. The UI reports the number recovered and flags known gaps.
4. Preserve the author's text when entity offsets do not match the expected link. Keep a single level of quoted content, show poll snapshots and hide sensitive images until revealed. A confirmed withdrawal invalidates affected copies, including posts nested as quotes. A failed lookup cannot establish deletion.

## Storage and refresh

[SQLite](../apps/api/migrations/0011_x_threads.sql) stores private per-account snapshots and a membership index. Protocol 1 keeps the reading bucket and adds optional X metadata and an instance capability. The [worker](../apps/api/src/x/worker.ts) publishes under a lease, charges each shared copy once and deletes it on last removal. Public sharing and narration are unavailable for X copies. Export includes the original bookmarks. A restore drops derived X copies and pending lookups.

New saves and explicit refreshes fetch automatically. The server sends public post IDs to FxEmbed and requests bounded images from X's media host. Neither service receives the reader's URL Keep credentials, signed-in X page, or cookies. A self-hosted server that cannot use these services can run with X_THREADS=false for link-only support. This clears saved X copies and stops new lookups while preserving the original links.

Each attempt allows four API calls, 15 seconds, 2 MiB of response data and 100 posts. Normalized text is bounded at 1.5 MB. Up to 16 display-sized images, avatars and posters share another 1.5 MB before base64 encoding. Missing media links back to the post. Videos and GIFs play on X. Transient failures allow up to two delayed retries. An unavailable post retains its permalink.

The server checks active libraries for copies due for daily revalidation. Unverified copies expire after 30 days. The [web cache](../apps/web/src/offline/db.ts) and [iOS cache](../apps/ios/App/LibraryFiles.swift) each store text and images together by version. They respect download settings, purge obsolete copies during sync and reject stale writes after a version change or sign-out. A download indicator means the text and bundled images are available on that device. Follow external links while online.

## Verification

The [server tests](../apps/api/src/x/x.test.ts), [web tests](../apps/web/src/x/x.test.tsx) and [iOS tests](../apps/ios/Tests/LibraryTests.swift) use synthetic fixtures. To check real provider behavior in a disposable library, use these public examples. Results can change over time.

| Public example | Observed result |
| --- | --- |
| [Liquid Software](https://x.com/gakonst/status/2133596759859327200) from its [fourth post](https://x.com/gakonst/status/2133596772148678854) | Seven posts, six main photos, five quotes and a separate essay |
| [Long-running thread](https://x.com/i/status/1002103360646823936) | The first 31 posts expanded to 41 after checking the boundary |
| [Native Article](https://x.com/thedankoe/article/2010751592346030461) | 218 blocks, seven sections, 69 list items, six quotes and three images |

For a manual offline check, open a downloaded copy, move to another post or section, return to the library, disconnect and reopen. Verify the saved position, photos and section links. Save another post from that chain and delete just one of the two saves. The remaining anchor should still open the thread.
