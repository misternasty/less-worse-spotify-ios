# Spotify shortcut capability research

The December 3, 2026 tests used Spotify 9.2.4 on an iPhone 15 running iOS 27.2.1 and desktop Spotify 1.3.10.2586 on macOS 27.2. The [bundle map](../README.md#app-intents) describes the earlier Spotify 9.2.2 iOS package. The experiments used a separate **Check Spotify Capabilities** shortcut in **Spotify Catalog Test Copies** and a temporary copy of the catalog parser. For the workflows available today, see the [Spotify Shortcuts reference](actions-reference.md).

## Background search and library queries

| Use case | Result and integration path |
| --- | --- |
| Search by title or artist | `spotify:search:Tom%20Cardy` opened Spotify's Search tab and populated results on the iPhone. This gives **Find Spotify Item** an interactive fallback where the user can share a chosen result. The unauthenticated public `/search/Tom%20Cardy` HTML supplied zero catalog entities and zero result links in the probe. |
| Get an artist's releases | Tom Cardy's public artist page supplied three albums and eight singles under `discography.albums.items[].releases.items[]` and `discography.singles.items[].releases.items[]`. The public `/discography/all` URL returned a page shell in the same test. Cache the observed releases with their `spotify:album:` URIs. Use each album's existing `artist` relation so `related` with `direction: "in"` lists that artist's releases. Extract featured appearances separately from main credits. |
| Get an album's tracks | The public **Big Dumb Idiot** page supplied all 12 tracks under `tracksV2.items[].track`, with `totalCount: 12`. The current parser already reads that shape. Keep coverage on the album record for bigger or incomplete releases. |
| Get the user's saved playlists | **Spotify Library** reads the signed-in desktop Web Player’s root tree in Scriptable. It returns saved playlists across folders and filters by owner. The native playlist action consumes a selected playlist and declares no library output. Spotify’s account-data export also includes created and saved playlists as a dated snapshot. |

[Tom Cardy](https://open.spotify.com/artist/0hQBkU2vuMYXucmd89JUSw) · [Big Dumb Idiot](https://open.spotify.com/album/0bh9TnPCRsV5oJYb5K8Ytp) · [Spotify account-data contents](https://support.spotify.com/us/article/understanding-my-data/) · [Get Current User's Playlists](https://developer.spotify.com/documentation/web-api/reference/get-a-list-of-current-users-playlists)

Spotify's `AudioIntentValueQuery` resolves Apple's system `AudioSearchEntity` to `SpotifyAudioEntityCases`. Its ordinary entity queries resolve Spotify's entities when the system needs them for an intent. Apple's `EntityStringQuery` adds a picker search and `EnumerableEntityQuery` can generate a **Find** action. The iPhone probe found an empty runtime picker for an invalid album binding. All 13 donations in the exported **Spotify Actions List** were `INPlayMediaIntent`. The system search resolver remains an integration point for Siri.

[Apple on responding to audio search](https://developer.apple.com/documentation/MediaIntents/responding-to-audio-search-and-playback-requests) · [EntityQuery](https://developer.apple.com/documentation/appintents/entityquery) · [EnumerableEntityQuery](https://developer.apple.com/documentation/appintents/enumerableentityquery)

### SiriKit search probe

**Check Spotify SiriKit Search** ran on the paired iPhone with iOS 27.2.1 on December 4, 2026. Its `is.workflow.actions.sirikit.donation.handle` action used a native archive of `INSearchForMediaIntent(mediaItems: nil, mediaSearch: …)` as `IntentData`. Each search used `INMediaSearch.mediaName` and the artist media type. Spotify's extension declares the search intent under `IntentsSupported`. The bundle's `Intents.intentdefinition` contains donation combinations for `INPlayMediaIntent`. [Bundle intent declarations](../README.md#sirikit-and-extension-entry-points) · [Apple's search intent](https://developer.apple.com/documentation/intents/insearchformediaintent)

| Saved action | Observed result |
| --- | --- |
| `Tom Cardy` with launch ID `x-apple-siri-app://com.spotify.client` | Spotify opened its Search tab with results. The next Shortcuts action counted zero items. |
| Same query with `com.spotify.client.intents` as the extension bundle ID | Spotify again opened Search with results. Shortcuts received zero items. |
| `Daft Punk` with the extension ID, `backgroundLaunch` set in the intent metadata and `ShowWhenRun` off | Spotify opened Search with the new query and results. Shortcuts received zero items. |
| A magic variable from the Base64 Decode action in `IntentData` | Shortcuts failed to load the probe. On Mac, WorkflowKit tried to read the attachment dictionary's byte length while deserializing the action. Replacing the attachment with saved archive data restored the runnable probe. |

Apple's SiriKit response type has a `mediaItems` property. The probe measured the output of the Shortcuts action. It did not inspect Spotify's internal response. For a shortcut that accepts a runtime string, URL-encode the text and open `spotify:search:<encoded query>` to show Spotify's live results. `Spotify Catalog`'s `search` operation returns cached items as structured output for downstream steps. [SiriKit search response](https://developer.apple.com/documentation/intents/insearchformediaintentresponse) · [Apple on donated actions](https://developer.apple.com/documentation/sirikit/offering-actions-in-the-shortcuts-app)

## Playlist items and pagination

| Public source | Upbeat Apoplexy | Today's Top Hits |
| --- | --- | --- |
| Playlist page `initialState` → `content.items` | 30 ordered rows of 388 reported | 30 rows of 50 reported |
| Playlist embed `__NEXT_DATA__` → `props.pageProps.state.data.entity.trackList` | 100 rows, with the same first 30 as the playlist page | 50 rows, with a different ordered prefix from the playlist page |
| Signed-out desktop Web Player, scrolling the playlist | A track link at every position from 1 through 388 | — |

The large playlist's page advertised `nextOffset: 30`. Requesting `?offset=30&limit=30` returned the identical 30 URIs. Adding `?offset=100` to its embed also returned the identical 100 URIs. A public embed can provide more useful items, but its order and coverage must be attributed to the embed. Only extend a page's observed positions after checking the collection URI and the ordered overlapping rows. A count that equals the reported total is insufficient evidence when the sources disagree.

[Upbeat Apoplexy page](https://open.spotify.com/playlist/31A9RawDFbaOtuuWVLbUzz) · [Upbeat Apoplexy embed](https://open.spotify.com/embed/playlist/31A9RawDFbaOtuuWVLbUzz) · [Today's Top Hits page](https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M)

The bundled parser reads both `itemV2.data` and `itemV3.data`. It takes the new row's URI, title and contributors from the row and its `identityTrait`, and uses `contentHierarchyParent` to link the album or show. `consumptionExperienceTrait` supplies the duration in seconds and any explicit label, with additional metadata available in `typedEntity.data`. The live catalog test identified 30 of 30 playlist rows and recovered the track → album relationship offline. [Collection parser](spotify-shared-item.js#L390) · [Catalog tests](../tools/test_spotify_catalog.mjs)

For the authenticated path, `GET /playlists/{id}/items` provides offset paging. Spotify documents access for playlists the authorized user owns or collaborates on. Follow `next`, preserve duplicate occurrences and unavailable positions, and check that the playlist snapshot remains consistent before updating the active catalog positions. Spotify's documented App Remote content API can also fetch an item by URI and ask for a container's children. It exposes recommendations and has no offset or limit on the child call. Verify actual counts with an authorized SDK session before using it as a collection source. [Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items) · [Development Mode changes](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide) · [App Remote content API](https://spotify.github.io/ios-sdk/html/Protocols/SPTAppRemoteContentAPI.html)

### Actions cURL and the rendered Web Player

On December 4, 2026, command-line cURL reproduced the page and embed results for **Upbeat Apoplexy**, including the identical rows after changing each offset. In a signed-out desktop browser, Spotify initially rendered 25 track rows. Scrolling through the grid named **Upbeat Apoplexy** loaded overlapping groups of rows. Its `aria-rowcount` was 389 including the header. Each of the 388 song positions had a track link, and overlapping observations agreed at every position. The separate recommendations grid was excluded. [Test playlist](https://open.spotify.com/playlist/31A9RawDFbaOtuuWVLbUzz)

For a catalog import, key each occurrence by playlist and position so repeated tracks survive. Store the track or episode URI, observation time and displayed total. Keep a scan partial when positions are missing, the total changes or overlapping rows disagree. The desktop result establishes coverage for this playlist in this session. The iPhone layout needs a separate test.

The Mac has Actions 4.2.1 and the paired iPhone has 4.2.0. The Mac's **Run cURL Command** declaration accepts one HTTP request and returns fields including `statusCode`, `headers`, `bodyText` and `finalURL`. It supports custom headers, redirects and timeouts. The supported options omit the cookie-file and cookie-jar flags (`-b` and `-c`). The action can pass a response to another step. Rendering Spotify's JavaScript and operating its player controls require a browser. [Actions developer's iPhone cURL guide](https://sindresorhus.com/guides/run-curl-iphone)

For the saved-playlist menu, the signed-out `/collection/playlists` request returned HTTP 200 and zero playlist links. The browser showed an empty **Your Library** grid. For a live account scan, use the **Playlists** filter in signed-in **Your Library**, include folders and key playlists by URI. The public profile shows the subset published there. Spotify's **Account data** export also includes created and saved playlists and their tracks as a dated snapshot. [Your Library](https://support.spotify.com/us/article/your-library/) · [Playlist privacy and access](https://support.spotify.com/us/article/playlist-privacy-and-access/) · [Account data contents](https://support.spotify.com/us/article/understanding-your-data/)

On iPhone, **Run JavaScript on Web Page** takes the active Safari page from the share sheet and can return JSON. Scriptable also lets a script load a URL in a `WebView` instance and evaluate JavaScript before presenting it. A phone-only helper would need to verify that a Spotify login in that view survives a second shortcut invocation and that loading rows finishes within the available runtime. [Apple's Safari action](https://support.apple.com/en-gb/guide/shortcuts/apd218e2187d/9.0/ios/26) · [Scriptable WebView](https://scriptable.app/docs/reference/webview/)

The hidden Scriptable WebView now handles Connect controls, queue requests, Recents, playlists, and account library queries on iPhone. A Mac helper that kept a signed-in browser open could expose similar commands over SSH. Live Connect transfer remains unverified. [Queue and Recents findings](#queue-and-recents-in-scriptable) · [Playlist and Library findings](#playlists-and-library-in-scriptable) · [Spotify Connect](https://support.spotify.com/us/article/spotify-connect/)

## Playback state

- **Desktop Spotify through AppleScript.** The installed Spotify app's `Spotify.sdef` defines `player state`, `current track`, and `player position`. A live read returned `playing`, a Spotify track URI, title, artist, album, duration and position. The Mac was the output device shown on the iPhone's Spotify Connect screen. Position arrived in seconds and track duration in milliseconds in the test. A Mac shortcut can convert these fields into a dictionary for the catalog. A paused player can retain a track, so the state field and track field should stay independent.
- **iPhone utilities.** Actions' **Is Audio Playing** returned **Yes** while Spotify Connect was playing on the Mac. It provides one Boolean about audio. Apple's **Get Current Song** displayed a generic **iTunes Media** result in the same session and supplied no Spotify title or URI. The deprecated Last.fm helper reported Last.fm's now-playing marker for linked accounts. [Actions](https://sindresorhus.com/actions) · [Apple's Get Current Song example](https://support.apple.com/my-mm/guide/shortcuts/apd4618db957/ios) · [Last.fm migration](actions-reference.md#deprecated-lastfm-now-playing)
- **Spotify WebViews.** The bundle's `minnoNative.getPlaybackState()` returns `uri`, `contextUri`, `title`, `artist`, `isPaused`, `positionMs`, and `durationMs` inside a Spotify-hosted WebView. The native message handler and reply belong to that WebView. The public iFrame API reports the state of the embed it controls. [Bundle WebView methods](../README.md#embedded-webview-objects-and-methods) · [Spotify iFrame events](https://developer.spotify.com/documentation/embeds/references/iframe-api#events)
- **Spotify App Remote on iPhone.** A companion with a Spotify client ID, registered redirect and user authorization can call `getPlayerState` and subscribe to changes. The documented fields include track URI, context URI, paused state and position. Spotify recommends reconnecting when the companion becomes active and may require an app switch to wake Spotify. Verify background access on a device with working development credentials before promising a background shortcut. [Getting started](https://developer.spotify.com/documentation/ios/getting-started) · [App lifecycle](https://developer.spotify.com/documentation/ios/concepts/application-lifecycle) · [Player state](https://spotify.github.io/ios-sdk/html/Protocols/SPTAppRemotePlayerState.html)
- **Spotify Soloist as a Connect output.** Spotify's headless client runs on Apple Silicon Macs as well as Linux and Windows. Once selected as the Spotify Connect device, `soloist ctl now --json` provides status and item metadata, and `soloist ctl queue --json` returns upcoming tracks. The local WebSocket API streams playback changes. This integration requires a separate Soloist key and a Premium account for setup. It would be useful when a dedicated player can be the output device. The commands were reviewed in the official documentation. [Spotify Soloist](https://developer.spotify.com/documentation/soloist) · [Soloist CLI](https://developer.spotify.com/documentation/soloist/reference/soloist-ctl) · [WebSocket events](https://developer.spotify.com/documentation/soloist/reference/websocket-api)

## Toggle playback

On iPhone, the built-in **Play/Pause** is the system media control. A shortcut called **Toggle Media Playback** can use it for whichever media session iOS routes the command to. This investigation kept the active Mac playback session running, so Spotify Connect toggling from the iPhone remains to be verified. Verify phone speaker and Connect separately before naming a shortcut **Toggle Spotify**.

On Mac, Spotify's scripting dictionary defines `playpause`, `play` and `pause`. App Remote exposes `pause` and `resume`, and Soloist offers `soloist ctl pause` and `soloist ctl play`. Use explicit **Pause** and **Resume** where a downstream action might retry. For a toggle on App Remote, read `isPaused`, then issue the matching command. The hidden `TogglePlaybackAppIntent` expects `widgetPlaybackState` and `referrer`, with optional track and context URLs. Its Boolean output has an unspecified meaning. [Player API](https://spotify.github.io/ios-sdk/html/Protocols/SPTAppRemotePlayerAPI.html) · [Soloist controls](https://developer.spotify.com/documentation/soloist/reference/soloist-ctl#control) · [Spotify intent map](../README.md#app-intents)

### Scriptable Web Playback prototype

The signed-in desktop Web Player exposed play/pause, current track and artist, repeat, shuffle, mute, volume, progress, and the Connect picker. The player sometimes links the current track title to its album. The Now Playing panel can show the track URI in a context link, and the album’s public page can supply its title. Live tests changed and restored shuffle, volume, and position through page JavaScript. The Connect picker identified the active and available devices. Next, previous, and device transfer were checked with a local WebKit fixture. [Prototype and operation list](README.md#spotify-web-playback-prototype)

The first December 4 iPhone probe used iOS 27.2.1 and Scriptable 1.8.5. In the background WebView, the document finished loading and selected the mobile player bundle. Spotify's embedded session marked it signed in and set `isMWPAndPlaybackCapable` to `false`. Presenting the same view at full width showed a personalized page and a Connect registration request, with the mobile navigation and player still absent. The mobile bundle uses the flag to decide whether to render the signed-in player and handoff card. [Supported browsers](https://support.spotify.com/us/article/web-player-help/) · [Scriptable WebView](https://scriptable.app/docs/reference/webview/)

The Mac Chromium capture showed that Connect initializes after the document loads. From navigation start, `DOMContentLoaded` took 584 ms and `load` took 1,095 ms. The Connect dealer socket upgraded at 895 ms. Device registration started at 2,193 ms and returned HTTP 200 155 ms later.

Shortcuts' **Show Web View** displayed the mini-player and a **You are listening on** card while the Mac was playing. **Continue** dismisses the card and keeps the current output. **Listen on this phone** requests a transfer. The native view's share sheet showed **Spotify Safari Player**. Its nested command menu stalled on both attempts while **Show Web View** remained open. [Apple’s Safari action](https://support.apple.com/en-gb/guide/shortcuts/apd218e2187d/9.0/ios/26)

In the standalone Safari app on the same iPhone, the signed-in mobile session reported `playbackCapable: true`. **Read Playback State** dismissed the live prompt in roughly half a second and returned the track URI, artist, album, shuffle and repeat state, duration, position, and active Mac. **Pause** and **Play** each reported an acknowledged change on that Mac. **List Connect Devices** returned five entries and identified the active Mac. [Shortcut setup](README.md#run-from-safari-on-iphone)

The WebKit tests exercise a delayed mini-player, a session with playback disabled, and automatic **Continue** followed by a state read. They also cover the case where the card stays open and the shortcut returns `handoff_required`. Safari’s share shortcut runs inside the active page and returns a dictionary to Shortcuts. It requires a foreground Safari tab with its own Spotify sign-in.

#### Background Connect in Scriptable

Spotify assigned `isMWPAndPlaybackCapable` in the HTML response. Requests with the same mobile WebKit user agent returned `false` with no extra tokens, `false` with only `Safari/`, and `true` when `Version/` was present. The on-device `WebView.loadRequest()` test still got `false` when given the Safari-style header. In the same hidden view, an in-page same-origin fetch with that header returned HTTP 200 with `signedIn: true` and `playbackCapable: true`. [Scriptable's WebView API](https://scriptable.app/docs/reference/webview/#loadrequestrequest)

The shortcut starts a fresh, top-level WebView and runs the HTML Spotify returns with the server's script policy. The browser keeps the sign-in data in its own session. It receives Connect state from Spotify's live page store and calls that store's playback actions. The handoff card and playback buttons are outside the background command path. **Check Player Layout** reports whether the mobile page, store, and Connect registration appeared.

On the iPhone, the installed shortcut returned track, artist, album, progress and active Mac playback while `document.visibilityState` was `hidden`. Separate **Pause** and **Play** runs each reported an acknowledged change. A second shortcut passed a `devices` dictionary, skipped the command menu, and received a native Shortcuts dictionary with the active device and available outputs. An on-device Scriptable probe using the same Connect dispatcher changed and restored shuffle, repeat, volume, and playback position on the Mac while the WebView remained hidden.

A cold run returned the device before the current track arrived. Playback reads and controls now wait for the track snapshot within the startup deadline. Device-only calls can return as soon as Connect reports a device or playback session. The updated shortcut returned the live track after 2.6 seconds in the iPhone retest. The WebKit fixture covers delayed track arrival, skips, transfer, and unavailable controls. Audio output from the WebView, transfer between real devices, and locked-phone execution remain unverified.

#### Observed Connect command

Seek and shuffle sent a `POST` to `/connect-state/v1/player/command/from/{senderDeviceId}/to/{targetDeviceId}`. The host in this test was `guc3-spclient.spotify.com`. The shuffle request included `Authorization` and `client-token` headers and used the following JSON structure. The example substitutes placeholder field values. Header values and device identifiers were excluded from the capture notes.

```json
{
  "command": {
    "endpoint": "set_options",
    "shuffling_context": true,
    "modes": {"context_enhancement": "<mode>"},
    "logging_params": {
      "page_instance_ids": ["<page-instance>"],
      "interaction_ids": ["<interaction>"],
      "command_id": "<command-id>"
    }
  }
}
```

The shape is evidence of what Spotify’s signed-in client sent. A standalone cURL implementation would need to establish valid client authorization and device routing. The prototype invokes the page’s controls and reads the resulting player state. [Spotify Connect](https://support.spotify.com/us/article/spotify-connect/)

## Queue and Recents in Scriptable

The hidden WebView can also load Spotify’s desktop page using a same-origin request with the desktop Safari user agent. The desktop bootstrap checks `appServerConfig.isAnonymous` and retains the page’s script policy. Its React provider exposes the Web Player services that the Shortcuts prototype uses. WebKit handles the existing Spotify sign-in for these services. The implementation depends on private client interfaces and may need an update when Spotify changes those interfaces. [Scriptable source](spotify-web-activity.js)

| Surface | Observed contract |
| --- | --- |
| Queue | `PlayerAPI.getQueue()` returns separate `current`, `queued`, and `nextUp` values. Add takes track URIs. Remove and reorder take queue occurrences, with Spotify’s occurrence IDs where present. `ConnectDevicesAPI` identifies the active output. The prototype checks the resulting manual order after a command. |
| Collections | `PlaylistAPI.getContents()` returns ordered rows with the starting offset and total length. The desktop client’s `getAlbumNameAndTracks` query returns `tracksV2` rows and `pagingInfo.nextOffset`. The shortcut finishes reading the collection before submitting its playable track URIs. |
| Playlist save | The Web Player’s root-list service creates the playlist. The shortcut verifies private permissions before using the playlist service to add the captured queue tracks and read them back. |
| Recents | `RecentsAPI.getContents()` loads the account feed used by `/recents`. The `recents` operation pages raw activity rows and marks played items, saved items, and play groups. Group headers identify playback context. Dates have day precision. |
| Native navigation | `spotify:internal:recents` opened iOS Recents on the paired iPhone. `spotify:internal:now-playing` opened Now Playing, and tapping its Queue icon opened the native queue. Spotify rejected `spotify:queue`, `spotify:internal:queue`, `spotify:openqueue`, and `spotify://openqueue`. |

The installed shortcuts on iOS 27.2.1 returned a live queue for Mac Connect playback and showed Recents track and collection results. A dictionary call through **Run Shortcut** dry-ran one 12-track album and one 388-row playlist. It returned 397 playable Spotify track references and 3 skipped rows. A second dictionary call read 25 Recents rows at offset 100 and returned `nextOffset: 125`. Queue edits and playlist creation were tested with fixtures for acknowledgement, manual occurrence selection, ordering, and playlist privacy. [Queue and Recents tests](../tools/test_spotify_web_activity.mjs) · [User commands](actions-reference.md#queue-and-recently-played)

## Playlists and library in Scriptable

The signed-in desktop Web Player exposes the services below in the same WebKit session as the queue prototype. The shortcuts use the Web Player’s existing authorization. These are private client interfaces and their names or result shapes can change independently of the Spotify Developer API. [Scriptable source](spotify-web-library.js) · [Commands and result types](actions-reference.md#playlists-and-library)

| Surface | Observed contract |
| --- | --- |
| Folders and saved playlists | `RootlistAPI.getContents()` returns a nested folder tree. Folder entries have a Spotify URI and a stable-looking 16-hex folder ID. The Web Player represents a position inside a folder using its end-group URI. `createFolder`, `createPlaylist`, and `move` accept these position objects. The shortcut uses the whole tree because the paged library playlist filters can collapse children and include placeholder rows. |
| Playlist membership and order | `PlaylistAPI.getContents()` returns ordered rows with offsets, a total and per-occurrence `uid` values. `remove` and `move` take those UIDs. The shortcut reads all pages before comparing track membership or previewing an edit. It validates a snapshot of the order and reads back each write. |
| Details and access | `PlaylistAPI.updateDetails()` takes the name, description, or `imageUploadToken`. `uploadImage()` receives JPEG bytes and returns that temporary token. `PlaylistPermissionsAPI.getBasePermission()` and `setBasePermission()` use `BLOCKED` for private and `VIEWER` for public. New playlists get an initial neutral title until private access is verified. |
| Saved items and likes | `LibraryAPI.getTracks()` pages Liked Songs. `getContents()` supports the `Albums` and `Artists` filters, and `contains(...uris)` checks membership. In the observed desktop client `getArtistView()` returned `null`, so the artist helper pages Liked Songs and compares every credited artist’s URI. |
| Liked Songs playback | `PlayerAPI.play()` accepts the generic `spotify:collection:tracks` context through the currently active Connect output. Desktop playback resolves it to an account-specific collection URI. The shortcut reads back Connect state to confirm the context. Native Liked Songs navigation uses the generic Spotify URI. |
| AI drafting and cover generation | Shortcuts uses on-device **Use Model** or ChatGPT’s `AskIntent` to draft text. Image Playground’s `GenerateImageIntent` produces an image, which can be converted to JPEG and sent through the normal playlist cover route. Model order suggestions use original row positions and a snapshot revision. The shortcut runs the actual Spotify write only after approval. |

On December 5, the signed-in iPhone paged saved playlists, liked tracks, liked albums, and followed artists. A full artist scan covered 3,707 Liked Songs, and the membership check found a known liked track. The signed **Spotify Library** shortcut also returned a native dictionary with the requested saved-playlist offset and the next offset.

The write probe created a private three-row playlist, moved it into a newly created folder, and reordered it. The signed **Spotify Playlist** shortcut found both occurrences of a track and removed the duplicate, leaving two rows. The Web Player confirmed the new name, description, private access, folder, and uploaded custom cover. A second cover upload from the iPhone used an Image Playground drawing generated on the Mac. The iPhone returned `unconfirmed` when the artwork had yet to refresh in its WebView. The new artwork appeared on a fresh Web Player read. [Playlist and Library tests](../tools/test_spotify_web_library.mjs)

On the iPhone, **Spotify Playlist AI** used the ChatGPT app to draft a name, description, and cover prompt, then showed the output for review in Shortcuts. A synthetic two-row model response was validated against the test playlist’s current revision. The native **Spotify Playlist Cover** returned a 1,024 × 1,024 image on the Mac. Shortcuts resized it to a 512 × 512 JPEG and carried the Base64 through a native request dictionary. The paired iPhone 15 reports Apple Intelligence unavailable. [Apple’s model options](https://support.apple.com/guide/shortcuts/use-apple-intelligence-in-shortcuts-tpg3vrvwmclv/ios)

The iPhone’s Liked Songs playback preflight found the active Mac Connect output. Starting Liked Songs and making a playlist public were verified with automated fixtures. [Playlist and Library tests](../tools/test_spotify_web_library.mjs)

## Native Spotify entities

Two saved action parameter values resolved and ran on the iPhone. `com.spotify.client.OpenAlbumIntent` opened **Big Dumb Idiot** and `com.spotify.client.OpenPlaylistIntent` opened **Upbeat Apoplexy**. A bare string in `target` and a serialized album value with just the bare catalog ID both led to the empty **Which album?** picker. The identifier field needs the full canonical URI for the tested actions.

```json
{
  "identifier": "spotify:album:0bh9TnPCRsV5oJYb5K8Ytp",
  "title": { "key": "Big Dumb Idiot" }
}
```

In the workflow plist this is the literal `WFWorkflowActionParameters.target`. The tested `AppIntentDescriptor` used `BundleIdentifier: com.spotify.client`, `TeamIdentifier: 2FNC3A47ZF`, `Name: Spotify`, and `AppIntentIdentifier: OpenAlbumIntent` or `OpenPlaylistIntent`. Select the Open action from the catalog `kind` and validate the URI against that kind. At runtime, passing the same identifier and title through **Get Dictionary from Input** into **Open Album** produced the empty **Which album?** picker. The tested implementation path is to write the literal into a generated shortcut. A companion could also define its own typed catalog entity for use with its own actions.

`SpotifyAudioEntityCases` is the alternative type used by **Play Something**, **Add to Your Library**, and **Add to Playlist**. Its alternatives carry an actual typed member, such as an album or song. The successful `target` binding establishes the individual album and playlist shapes. Qualify the union separately with a genuine saved action containing a selected member, then qualify both parameters of **Add to Playlist** with a disposable playlist. The existing `playInput` and SiriKit Play-card generator are ready for playback while this work proceeds. [Catalog transports](catalog-design.md#from-a-cached-item-to-a-spotify-action) · [Apple on AppEntity identifiers](https://developer.apple.com/documentation/appintents/defining-app-entities-for-your-custom-data-types)

## Development tools

**Headless Shortcuts** built from `be0be14` on macOS 27.2. I exported the existing 42-action **Play from Catalog** from a SQLite backup, then verified `create`, `edit` and `export` against that backup with `HEADLESS_SHORTCUTS_DATABASE`. Replacement preserved the workflow ID, name and the supplied action parameters. I also edited the separate Mac capability-check shortcut, and the newly added entity checks synced to and ran on the physical iPhone. This can save the import and paste steps on a Mac with a synced library. The CLI takes unsigned workflow plists and its `edit` replaces a complete record. Use the Apple-signed export route for portable files. [Headless Shortcuts](https://github.com/OwenPawl/Headless-Shortcuts/tree/be0be14) · [Apple shortcut signing](https://support.apple.com/guide/shortcuts-mac/run-shortcuts-from-the-command-line-apd455c82f02/mac)

**Shortpy IDE** at `bd6351b` has a CLI for plist ↔ Python conversion and ToolRenderer metadata over a bridge to an iOS simulator. Building the bridge against both installed runtimes, iOS 27.0 and 27.1, failed at linking because the toolchain could not find `ToolRenderer`. The checkout's native-view source check also failed an assertion. With a compatible runtime and a passing build, qualify it on an actual exported Spotify action and compare its descriptor, parameter types, opaque SiriKit data, and UUID references after round trip. The paired iPhone remains the test host for Spotify entity resolution. [Shortpy IDE](https://github.com/OwenPawl/Shortpy-IDE/tree/bd6351b) · [Simulator bridge](https://github.com/OwenPawl/Shortpy-IDE/blob/bd6351b/bridge/README.md)

## Suggested implementation order

1. Extend `ensure` to refresh known playlist, album and artist URIs using public pages. Keep one ordered observation per source. Surface `{ observedCount, identifiedCount, reportedTotal, complete }` alongside items, and preserve gaps and duplicates through the existing `contains` positions.
2. Add **Search on Spotify** to **Find Spotify Item** as a foreground handoff. Keep cached `search` available to downstream shortcuts while offline. **Spotify Library** now provides the live saved-playlist menu.
3. Add a Mac **Get Spotify Playback** helper returning `{ state, uri, title, artist, album, positionMs, durationMs }` and use explicit Mac playback controls. Keep the iPhone's Boolean audio signal labeled as audio activity. Add an App Remote adapter only when its authorization and connection lifecycle can be verified.
4. Add fixed native **Open Album** and **Open Playlist** workflow generation to the existing Python builder. Supply the verified literal entity values and use Headless Shortcuts as an optional Mac install/edit path. Reuse the current SiriKit path for playable items until the alternative type is qualified.
