# Using URL Keep

For phone access, use an HTTPS address reachable from the phone. See [Connect a phone or another computer](self-hosting.md#connect-a-phone-or-another-computer) to set one up.

- **iPhone and iPad** — Open URL Keep and scan the QR code in web settings or enter the address. The code contains only the server URL. Sign in once for the native library and share extension. In Safari, wait for the article to load and choose **Share → URL Keep**. Pin it under **More → Edit → Favorites**.
- **Chrome extension** — Load the unpacked extension, enter the server address, grant access to that host and sign in. Pin the extension for one-click saves. Turn off **one-click save** in its settings to confirm each save. The extension needs a connection.
- **Web** — Open the same address and sign in. For offline launches, use HTTPS or localhost in a browser that allows site storage and service workers. Open the app online once on each device and let your downloads finish.

Safari and Chrome can send the loaded page, including personalized or subscriber text. The server operator can read stored content. Other apps can share a link. URL Keep saves the link first and tries the public page if a loaded copy never arrives.

## Find a save

Search by title, author, site or URL. On the web, press `/` to focus search. Choose **Reading**, **Videos**, **Posts** or **Downloaded** to narrow the results. **All** searches across your library.

Once you’ve started reading, choose **Reading → In progress** to pick up where you left off on this device. **Unread** shows full articles you haven’t started and **Read** shows those you’ve finished. Use **All** within Reading to include links and previews.

Already read an article elsewhere? Open its **…** menu in the library and choose **Mark read**. **Mark unread** clears your place in that copy. On iPhone and iPad, swipe right on a row to reveal the same actions. Reading progress stays on this device.

## Adjust the reading view

URL Keep starts with the **Press** style and the black-and-white **Paper** palette. Open **Settings → Appearance** to change the style, colors or list density. While reading, use **Aa** to adjust the typeface, text size or line spacing. On the web, the left and right arrow keys move between choices.

In articles with multiple headings, open **Contents** in the toolbar to jump to a section. A checkmark shows where you are. Choose **Start** to return to the title.

## Listen to an article

When narration is available, choose **Listen** to play a recording. Use the curved arrows to skip ten seconds, drag the slider to a passage, or select **1×** to change speed. Go back to the library to keep listening. Tap the title in the mini player to return to the article.

On iPhone, if there’s no recording yet, **Listen** asks before sending the article to your server’s narration provider. Long articles can take several minutes. Once the server accepts the request, you can leave the article. URL Keep checks for the recording when it syncs.

If audio fails, look under **Listen** or in the player for the cause. On iPhone, a brief notice also appears if you’ve scrolled past the controls. The error stays with the article until you dismiss it or the problem clears. Choose **Copy details** to share the failed step, time and error code. The copied text omits the article’s title, text and URL.

## Offline reading

The iPhone app and web reader keep the latest 20 articles and X reads by default, plus copies you open. Use the **Downloaded** filter (cloud with a checkmark) to see what you can read. To bring an older item with you, choose **Download** from its menu. If you open an undownloaded article offline, the app queues it for your next connection. When a new edition is arriving, you can keep reading the previous download.

Before a trip, check the counts in **Settings → Downloads** on iPhone or **Settings → Offline reading** on the web. Choose **All items** or **Download the entire library** for every available reader copy. Wait for any offline launch warning to clear before closing the browser. A full download also requests persistent browser storage when available. Clearing site data still removes downloads and pending changes.

Headphones on iPhone mark downloaded audio. On the web, open a narrated article to save the recording if offline audio is enabled and space allows. Some publisher images may still need a connection.

Without a connection you can search, read, resume, mark videos watched, add links, rename saves and delete them. Changes stay on this device across restarts. On iPhone, tap the pending count and choose **Read saved page** to read a Safari capture while it waits to send. A link alone needs the server to fetch its text. Open URL Keep when connected to send pending changes and check any that need attention. A deletion takes down the public link only after the server accepts it.

If your session expires, sign back in to the same account to send pending links, renames, deletions and video progress. Signing out yourself or clearing site data removes local copies and can discard unsent changes. Keep the app signed in while traveling. Browser storage can also be evicted if the device runs low on space.

## Getting a full article

A **Possible preview** opens with the available excerpt and a link to the publisher. On iPhone, tap **Read in…** to open the publisher’s app when available, or the original page on the web. For an offline copy, tap **Sign in to save full article** and sign in on the publisher’s page if needed. When the full text appears, the app sends the page to your URL Keep server and returns to the reader. **Save article** sends the page as it shows. If the publisher signs you in through another service, that service’s page opens over the publisher’s and closes when it is done. Some publishers and services restrict embedded sign-in. A website sign-in made in the reader also serves the share extension on this iPhone. Clear them with **Settings → Forget website sign-ins**.

If the new page has at least 30% less readable text, URL Keep keeps your original and shows the shorter copy for review. Closing the sheet keeps the original. Replacing it removes its public link and audio. An identical page leaves both intact.

## X posts, threads and Articles

Share a public X post or Article, or paste its link. Open the **Posts** tab to see your saves. Posts saved from the same thread share one library row. Tap the list icon in the reader to jump to any post. A bookmark marks each saved post in the list. Use **Check for more** when an author adds posts. A **partial** label flags known gaps.

The server automatically requests public post IDs from [FxEmbed](https://docs.fxembed.com/api/introduction/) and downloads images from X. Opening an imported link triggers its first lookup. No X sign-in is needed. Text and available photos work offline after download. X copies need revalidation within 30 days. Videos play on X. If an internal Article link opens only a sign-in page, save the author’s public post to match it to the Article.

See [how the X reader works](x-threads.md) for supported links, storage limits and refresh behavior.

## Videos

Saving a video adds a link and looks up public metadata. Open it to play. Videos stream from their source and need a connection. YouTube and direct video playback sync your place privately. Other embeds support marking watched manually. Use **Open original** when a provider blocks playback.

## Move one library

Use **Settings → Library transfer** on the web. The `.ndjson` export includes URLs, titles, timestamps, watch progress and sanitized article HTML. Import skips existing URLs. Choose bookmarks HTML for a browser. Credentials, public links, images and recordings stay out of both exports.
