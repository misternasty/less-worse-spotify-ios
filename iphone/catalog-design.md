# A local Spotify catalog for iPhone Shortcuts

**Version 1 is implemented and tested on iPhone.** Every Spotify link shared with **Spotify Share Tools** gets a local receipt. The catalog uses Spotify URIs to relate shares, public page metadata and matching oEmbed responses. **Spotify Catalog** exposes the dictionary interface used by **Find Spotify Item** and **Play from Catalog**. [Installation, examples and backup](README.md#install-the-catalog)

## What one share buys you

On November 27, 2026, the public page for **Upbeat Apoplexy** reported **388 playlist entries**. Its first response contained 30 entries, with 30 distinct track URIs, 30 album URIs, and 31 artist URIs. It also identified the playlist owner. The first entry yields these relationships from the same page. [Public playlist](https://open.spotify.com/playlist/31A9RawDFbaOtuuWVLbUzz)

```mermaid
flowchart LR
    P["Upbeat Apoplexy · playlist"] -->|contains| T["Hey I Don't Work Here · track"]
    P -->|owned by| U["yokoboji · user"]
    T -->|performed by| A["Tom Cardy · artist"]
    T -->|on album| B["Big Dumb Idiot · album"]
```

I loaded the observed rows into a temporary relational store on the Mac. An offline query for tracks by **Tom Cardy** returned **Hey I Don't Work Here**, its album, and the playlist it came from. Using the album URI from that result, one public album lookup yielded **December 9, 2022** as the release date. This is the intended path for a shortcut that knows an artist and needs an album field the original share omitted. [Public album](https://open.spotify.com/album/0bh9TnPCRsV5oJYb5K8Ytp)

## Capture and storage

Use Scriptable's `FileManager.local().libraryDirectory()` with a `SpotifyCatalog/v1/` subdirectory. Scriptable documents the library directory for long-lived files. On the connected iPhone running **iOS 27.2.1**, I wrote a UUID-tagged JSON file from a normal Shortcuts run and read the identical UUID in a second run launched from Spotify's Share Sheet. The reader removed the test file. Other shortcuts can access the catalog through **Run Shortcut**. A versioned JSON export via **Save File** would make it portable across devices or a Scriptable reinstall. [Scriptable FileManager](https://scriptable.app/docs/reference/filemanager/#librarydirectory)

1. **Save the input before the network or menu.** Give each invocation a `captureId`. Enumerate the explicitly supplied items and the Spotify links within each caption, in order. Write one receipt per occurrence within a single capture file. Keep the exact supplied URL or URI, its ordinal and the capture time. An image accompanied by a link uses that link. An image alone has no URL to capture. Restrict clipboard fallback to the existing explicit standalone lookup.
2. **Resolve each distinct target once per batch.** Reuse the parser's route recognition, short-link expansion, public page lookup and oEmbed checks. For a multi-share, save every receipt immediately and return the first item to the existing share menu. A shortcut invoking the catalog directly can access the whole batch. If expansion fails, a later `ensure` can retry the short link and attach its verified destination to the original receipt.
3. **Write immutable JSON files.** Publish each capture or observation by writing a uniquely named pending file and moving it to a unique final filename in the same directory. Readers process validated, complete files. Replaying the same `(captureId, ordinal)` and input yields the original receipt. Reusing that key with a different input reports a conflict. Two deliberate shares get distinct capture IDs. Concurrent runs write separate files. Track failed attempts separately so a timeout, an interrupted run or a private page leaves the last successful facts available.
4. **Build the searchable view from those files.** Start with dictionaries for resources, aliases, and outgoing and incoming relationships. If replay makes searches slow on the phone, add a disposable index snapshot listing exactly which event IDs it covers. Replay newer or previously unseen files on top. Measure cold search on the phone before introducing another storage dependency. A future SQLite-backed host can keep the same request and export formats.

| Logical record | Key | What to keep |
| --- | --- | --- |
| Share occurrence | `captureId` + ordinal | Exact input, expanded destination if available, time, optional playback offset, resolved resource URI and resolution status. An unresolved receipt is addressable as `share/<captureId>/<ordinal>`. |
| Resource | Fully typed, case-sensitive Spotify URI | Kind, semantic subtype, canonical public URL if available, title and observed fields such as artwork, duration, credits or release date. A URI alone is a valid partial record. |
| Alias | Observed URL or legacy URI | The resource it resolved to and the observation that established the mapping. Retain the share-specific query on its receipt. |
| Relationship | Source URI, relation, target URI | For example, track → artist, track → album, playlist → owner, episode → series, chapter → book, station → seed. For ordered collections also record observation ID and occurrence/position. |
| Observation | Unique event ID | Time, origin (share, related row, public item page or oEmbed), source URI or receipt, fields supplied and collection coverage when applicable. A caller can trace a result back to the share that introduced it. |

For a book published at `/show/`, keep the actual `spotify:show:…` URI and record `subtype: audiobook`. A radio playlist keeps its playlist URI. A seeded station can reference its seed explicitly. A local-track URI carries its encoded metadata. Keep Jam, Blend, collaborative invitations, unknown Spotify routes and unresolved short links as receipts even when there is no reusable catalog identity. Distinct invite tokens and two playback moments for an episode must survive as distinct destinations. Directly shared and discovered items are separate search scopes. Account library membership and live playback require their own evidence.

## Turning a page into related records

Extend the existing parser at `matchingData` and `enrichment`. Emit a list of observed resources and relationships alongside the existing item dictionary at the internal interface. Reuse `artistDetails`, `album`, `series`, `owner` and `seed`. Read playlist rows from `content.items[]` using `itemV2.data` or `itemV3.data`, and album rows from `tracksV2.items[].track`. Store named credits without IDs as display text until an observation establishes their identity. [Shared-item parser](spotify-shared-item.js)

For each fact, prefer the item's own identity-matched public page, use structured collection rows to fill gaps, and accept oEmbed titles and artwork only for a matching resource under the parser's existing rules. oEmbed is the source for embed support. Within the same source quality, prefer the newer observation and use event ID to break ties. Missing fields preserve prior values, including meaningful values such as `false` and `0`. Keep raw HTML and session data out of the store. [Spotify oEmbed reference](https://developer.spotify.com/documentation/embeds/reference/oembed)

Track playlist membership as an observation in time. For the example above, record 30 observed positions, a reported total of 388, and a next offset of 30. Preserve repeated tracks at different positions. A later partial page can establish new entries and positions. Positions it does not cover remain historical observations with their dates. The cache can answer “which shared playlists have I seen this track in?” immediately.

## A dictionary contract for other shortcuts

Every request and result carries `v: 1`. **Spotify Catalog** takes a dictionary and returns a dictionary without a menu. Search and lookup run offline by default. A caller can read a result with **Get Dictionary Value**.

| Operation | Input | Result |
| --- | --- | --- |
| `capture` | Ordered `items` and an optional caller-supplied `captureId` for retry | `receipts[]` with stable refs and status for every supplied Spotify link. |
| `observe` | A known resource URI, supplied metadata, and its source ref | Merged resource and related refs. Pass existing script results here to avoid interpreting their nested URLs as new shares. |
| `get` / `related` | A URI, known URL/alias, receipt ref, or typed catalog ID. For relationships, add `relation` and `direction`. | The cached record or matching records. An unknown name or bare ID can go to search for disambiguation. |
| `search` | `q`, optional `kinds`, `scope` (`shared`, `discovered`, or `all`), and `limit` | Ordered `items[]`. Each has a stable `ref`, kind and display label, plus URI, title and subtitle when known. |
| `ensure` | `ref`, requested `fields`, and explicit `network: true` to allow a fetch | Cached resource, `missing[]` and lookup status. Follow only the requested resource's known URL or the public route derived from its verified kind and ID. |
| `format` | `ref` and `as` | A `value` or `status: unavailable`. Formats include `uri`, `webUrl`, `openUrl`, `embedHtml` and `playInput`. |

Use **Run Shortcut** between shortcuts. **Spotify Catalog** also accepts the same request as URL-encoded JSON text through `shortcuts://x-callback-url/run-shortcut`. Set `reply: "json"` to return JSON text for Apple's `x-success` result. [Callback example](README.md#call-the-catalog-from-another-shortcut) · [Apple's x-callback-url contract](https://support.apple.com/en-am/guide/shortcuts/apdcd7f20a6f/10.0/ios/27)

**Find Spotify Item** can issue a request like this and present `items[]` with **Choose from List**.

```json
{"v":1,"op":"search","q":"Tom Cardy","kinds":["track"],"scope":"all","limit":10}
```

For the observed playlist, the matching row would display **Hey I Don't Work Here** with subtitle **Tom Cardy · Big Dumb Idiot** and carry `spotify:track:3OUaTEgKLHVIb0ZMavyPY7` as its ref. Rank exact URI/alias matches first, then exact titles, then title, creator and album text. Normalize case and accents in display text. Keep IDs unchanged. Display kind and artist, album, or owner to distinguish equal titles. Pass the selected row's ref onwards. A name-only input returns local candidates or an empty list. An identified album missing its date can be completed independently.

```json
{"v":1,"op":"ensure","ref":"spotify:album:0bh9TnPCRsV5oJYb5K8Ytp","fields":["releaseDate"],"network":true}
```

Fetch the clean public URL when a public field is missing. Honor rate limits and leave unavailable fields listed in `missing`. Return an outcome such as `found`, `partial`, `not_found` or `ambiguous`. To open an invitation or playback moment, ask for `openUrl` with the receipt ref. To share the bare catalog link, ask for `webUrl` with the resource ref, which returns the parser's existing `url` field. Generate the iframe from the matching cached embed and apply an episode offset only for the selected receipt.

## From a cached item to a Spotify action

I bound three separate Shortcuts magic variables to the native **Open Playlist** action for *Upbeat Apoplexy* on **iOS 27.2.1 / Spotify 9.2.2**. A URL-typed HTTPS value, a text-typed `spotify:playlist:…` URI and a Shortcuts dictionary containing kind, ID, URI, URL and title each produced **“Which playlist?”** with only **Cancel**. In the control run, Apple's **Open URLs** action opened the correct playlist in Spotify using the same HTTPS link.

Spotify declares seven URL-representable media entity types. Apple's protocol lets the system obtain a universal link from one of those entities. Apple's audio search mechanism lets Siri obtain matching entities from the owning app. The catalog can provide the right identifier for each destination, while native entity inputs still need a demonstrated source of Spotify-typed values. [Bundle action and entity map](../README.md#app-intents) · [Apple URL-representable entities](https://developer.apple.com/documentation/appintents/urlrepresentableentity) · [Apple audio search](https://developer.apple.com/documentation/mediaintents/responding-to-audio-search-and-playback-requests)

| Visible action | Declared input | How the catalog can use it |
| --- | --- | --- |
| Open Song, Album, Artist, Playlist, Podcast, Episode, Audiobook | `target` of the corresponding Spotify entity type | For **Open in Spotify**, pass the item's public URL to **Open URLs**. Playlist navigation was verified. The other six native actions need their own input tests. |
| Play Something | `audioEntity` (Spotify's union of eight media types), playback attributes defaulting to an empty list, optional queue location and warmup result | Runtime playback from a cache dictionary is unverified. For a known item, dispatch to its saved Play shortcut. |
| Add to Your Library | `audioEntity` | Requires a usable typed target. A share adds a receipt to the local catalog. |
| Add or Remove from Your Library | `target` and `affinityState` (`like`, `dislike`, `unset`) | Supply a verified typed target and an explicit affinity when this integration is available. |
| Add to Playlist | `audioEntity` and `playlist` of type `SpotifyPlaylistEntity` | Catalog search can select both records. Both native parameter bindings need verification. |
| Create a Playlist | Optional text `prompt` | Can accept text assembled from the selection. The declaration has no playlist output. Sharing the resulting playlist can establish its URI. |
| Play Radio | No parameters | Runs against Spotify's current context. A cached radio playlist or station has its own URI and can be selected separately. |

**Play from Catalog** accepts a search query or a selected ref. For a registered favorite such as *Upbeat Apoplexy*, it dispatches by exact URI to a **Run Shortcut** action bound to the saved **Play Upbeat Apoplexy** shortcut. For another supported item, **Copy Play Action** passes `{uri, title}` into the existing generator and produces a fixed-target card to paste into a shortcut. **Open in Spotify** uses the item's destination. A link-only target opens directly. [Play action generator](spotify-play-action.js) · [Copy and paste workflow](README.md#spotify-share-tools)

## Implementation order and acceptance

1. Add capture and offline `get`/`search` to the share workflow and expose **Spotify Catalog** via **Run Shortcut**. Keep the current share menu and its single-item dictionary output. Test two overlapping shares, multi-link text, a repeated deliberate share, a retry with the same ID, a failed write, and cancellation before enrichment. Reopen Shortcuts and retrieve the receipts offline. [Shortcut builder](../tools/build_spotify_shortcut.py)
2. Add structured observations, `related`, `ensure` and `format`. Use the playlist → track → album/artist example as an end-to-end fixture. Also check duplicate playlist entries, two episode offsets, an unresolved invitation, local audio, and a book served under a show URL. Verify that an unavailable page leaves earlier fields intact and a partial playlist displays its observed count.
3. Add **Find Spotify Item** and **Play from Catalog**. Test two equal titles, one URI-bound saved Play shortcut, one supported item without a saved shortcut, and one link-only item. Qualify additional native actions individually when a genuine Spotify entity can be passed into them. Use a disposable playlist for any future write-action test.

### Acceptance results

On November 28, 2026, sharing **Upbeat Apoplexy** from Spotify 9.2.2 on iOS 27.2.1 saved the original link and identified 30 of 388 reported playlist entries. A later run found the track, artist and album offline, then fetched the missing album release date on request. The on-device check verified a native dictionary result, relationship traversal, playlist iframe output and an idempotent backup re-import. A separate `x-callback-url` call returned the cached Tom Cardy record as JSON text and opened the supplied success destination. Cold searches of the 105-resource catalog took 7–10 ms, including reading and replaying the journal.

The picker distinguished the album and track both named **Big Dumb Idiot**. **Play from Catalog** started playback through the existing **Play Upbeat Apoplexy** shortcut. It also copied a native **Play Hey I Don't Work Here** card for a track discovered through the playlist, which I pasted and ran on the iPhone. The link-only route opened the playlist owner's profile in Spotify.

On December 5, all 16 automated tests passed with the live public-page probe enabled. The new regression fixture covers mixed playlist formats, duplicate tracks, missing positions and recovery on a new capture. The updated parser also passed an isolated Scriptable test on iOS 27.2.1, caching 30 of 30 supplied playlist rows and resolving the track and album offline. [Test commands](README.md#rebuild-on-this-mac)
