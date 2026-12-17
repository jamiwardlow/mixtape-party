# Deezer instead of Apple Music as the fallback search (#264)

Plan only, no code. Researched 2026-12-17 against the code on `main` (c431332), the live Deezer API
(probed from a laptop, not from Cloud Run), and Deezer's developer pages.

## TL;DR

- **Do it, but clear the terms first.** Deezer's API terms limit use to "private, personal and
  non-commercial" purposes, require a registered app and a visible Deezer logo, and say access can
  be withdrawn without notice. This is not new risk: `findDeezerPreview` already calls Deezer for
  every YouTube Music preview, unregistered. Issue 0 below (register the app, ask Deezer) should
  happen before any build.
- **Data model:** add a new `service = 'deezer'`. The migration only widens the `submissions`
  CHECK constraint. It is additive, but it is still a schema change on real data, so the owner
  signs off before it is pushed.
- **Downstream:** Deezer picks get previews (fresh by id), thumbnails (album cover) and a
  deezer.com playback link. They are cross-matched into the YouTube Music and Apple exports by
  ISRC/title/artist. Today Apple fallback picks never reach the YouTube Music playlist; fixing
  that takes one change in `registry.ts` (see Q2).
- **Apple:** drop it from search, keep it for export. Search becomes YTM, then Deezer. Nothing
  players can see is lost: Apple rows have no audio and no artwork today.

## Q1. Data model

### What Apple fallback picks store today

- `submissions.service = 'apple_music'`, `external_id` = the Apple catalog id, plus `title`,
  `artist`, `isrc`, `duration_ms` and `page_url` (`music.apple.com/...`). `art_id` stays null,
  because `AppleMusicAdapter.thumbnailUrl` returns null and no artwork is stored.
- On submit, `AppleMusicAdapter.resolveSubmission` re-verifies the pick through `match`. It
  returns 503 when Apple is down.
- **YouTube Music export:** `buildRoundExports` selects `WHERE service = ANY(exportableServiceNames)`.
  `exportableServiceNames` comes from `playlistServices`, which today is `['youtube_music']`. So
  **Apple fallback picks are silently left out of the YouTube Music playlist.** The guess and
  results screens flag them `excludedFromExport`.
- **Apple export:** `buildAppleTrackIds` covers `exportableServiceNames` plus apple_music. An
  Apple pick reuses its own id, and a YTM pick is matched through `resolveMatch` and the
  `track_matches` cache.

### Options

| | New `service = 'deezer'` | Store as `youtube_music` / `apple_music` with a preview attached |
| --- | --- | --- |
| Truthful row | Yes: the id is a Deezer id | No: the external id would have to be a YTM/Apple id we never found (YTM was down, that is why we fell back) |
| Preview | Adapter resolves by Deezer id | Needs a new `preview_*` column, and a signed preview URL expires (`hdnea=exp=`) |
| Submit-time verification | `/track/{id}` | Has to call the very service that just failed |
| Migration | Widen one CHECK | New column, plus the CHECK anyway if the id is foreign |

**Pick a new `deezer` service.** Pretending to be another service only works if that service is
reachable at submit time, and the fallback exists because it is not.

### Migration (owner sign-off before push)

Follow `0017_apple_music_service.sql`: drop and re-add `submissions_service_check` with
`'deezer'` added. Leave `track_matches`, `round_exports`, `favorite_exports` and
`accounts.listen_on` alone: Deezer is not a match target, export target or listen-on choice.

The Deezer album id goes in the existing BIGINT `art_id` column (it fits). No new columns.

## Q2. How a Deezer pick flows downstream

| Stage | Behaviour | Needs YTM? |
| --- | --- | --- |
| Search | `searchWithFallback` tries YTM first, then Deezer on empty or `ServiceUnavailableError`. The 2-minute breaker (#263) is unchanged | Only for the first try |
| Search row | `thumbnailUrl` comes from the album id; `playback` is `deezer.com/track/{id}`; a preview is available, so no `noAudio` | No |
| Submit | `DeezerAdapter.resolveSubmission` calls `/track/{id}` and stores the id, title, artist, isrc, `duration_ms` (Deezer gives seconds) and `art_id` = album id. A row with `readable:false` is still accepted (the preview has an ISRC fallback) | No |
| Preview (search + guess) | `getPreviewUrl` calls `/track/{id}`. If it is unreadable or has no preview, it falls back to `findDeezerPreview` (ISRC, then title+artist). The URL is always fresh, never stored, because signed URLs expire | No |
| Guess / results | Same as YTM picks: clip plays, artwork shows. `excludedFromExport` is false once Deezer counts as exportable (below) | No |
| YTM export | Matched to a YTM video id by `matchSubmissions` → `resolveMatch(youtubeMusicAdapter, …)`, cached in `track_matches` | **Yes**, at export time, which is usually days after the outage |
| Apple export | Matched by `buildAppleTrackIds` → `resolveMatch(appleMusicAdapter, …)` | No |
| Listen-on / play link | Opens deezer.com. A later issue could resolve to the player's `listen_on` service | No |

### The one real fix: "goes into playlists" is not "has its own playlist"

`exportableServiceNames = playlistServices(registry).map(s => s.service)` conflates two things.
A Deezer pick should be matched *into* both playlists, but Deezer has no playlist of its own.

- `exportableServiceNames` should filter on `adapter.exportable` only. Today that set is just
  `youtube_music`, so this changes nothing until Deezer arrives.
- `playlistServices` keeps requiring `match` + `playlistUrl`. It stays the list of targets.
- `contract.ts` asserts that an exportable service has `match` + `playlistUrl`. Loosen it to "a
  playlist service has both", so a Deezer adapter with `exportable = true` and no `playlistUrl`
  passes.
- `buildAppleTrackIds` (`playlistExport.ts:254`) and the sweep queries (`sweep.ts:262,275`)
  already select `exportableServiceNames` (plus `apple_music`), so they pick up Deezer with no
  further change.

This also fixes a problem that exists today: Apple fallback picks can never reach the YouTube
Music playlist. If Apple is dropped from search (Q3), no new Apple picks are created; old ones
stay as they are.

### Paths that still need YTM

- YTM search itself (the primary path).
- Pasting a YouTube / YouTube Music link (`isTrackId` / link resolution).
- Matching non-YTM picks into the YTM export. A failed match is already reported per track, so
  an outage on export day loses that track from the playlist. It does not lose the submission.

Everything a player sees during a round (search, preview, guess, results) works with YTM down.

## Q3. Keep Apple at all?

**Search: Deezer only. Export: keep Apple.**

Deezer then Apple would add a third hop for the rare case where YTM is down *and* Deezer has no
match. The extra row would still have no audio or artwork, and it costs a breaker, a second
degraded-copy branch and Apple JWT calls on the search path.

Dropping Apple from search loses:

- A fallback when Deezer itself is unreachable at the same time as YTM. The search then reports
  unavailable, which is what happened before #247.
- Apple-only catalog. That is small for the music this game sees; Deezer's catalog is of a
  similar size.
- Submit-time verification against Apple for Apple-listen-on players. Export matching covers this
  later.

It does not lose the Apple export, `listen_on = apple_music`, or the Apple adapter. They are
unchanged.

## Q4. Client changes (`mobile/app/round/[roundId]/submit.tsx` and friends)

- `resultPreviewPath`: add `service` to the query string. `/search/preview` defaults to
  youtube_music, which would send a Deezer id through the YTM adapter. The YTM adapter ignores the
  id and searches by title/artist, so it would mostly work by accident. Pass `service` anyway.
- The `noAudio` banner and "No audio clip" label are for Apple rows. Deezer rows have audio, so
  replace them with a short "YouTube Music is unavailable, showing results from Deezer" line. Keep
  the `degraded` vs not-found split, but drop "Apple Music" from the copy.
- **Attribution:** Deezer requires its logo next to Deezer content. Show it on the banner and on
  Deezer rows. Use their official asset, not a home-made one.
- `guess.tsx:118,135` hard-codes `service === 'apple_music'` to hide play. Replace it with a
  server flag (`noAudio` / `previewable`) on the guess payload, so a new service never needs a
  client edit.
- `mobile/lib/rounds.ts` `ServiceName`: add `'deezer'`. `mobile/lib/theme.ts` service colours and
  labels: add a Deezer entry. Check `favorites.tsx:31-32` and `results.tsx:269-273` for exhaustive
  switches.
- Native builds: old app versions will get rows with `service: 'deezer'`. They show the label
  fallback and still submit, because the server owns the adapter. The label lookups
  (`ui.tsx:265`, `results.tsx:64`) already fall back to the raw service name, and the colour
  lookup returns undefined. Check on a 1.0.3 build that an undefined colour renders acceptably,
  and that the old build's search banner and disabled-play logic do not misfire on Deezer rows.

## Q5. Risk

### Terms (blocking)

From Deezer's API Terms and Guidelines (pages dated "last updated 27 October 2026"):

- Use is limited to "private, personal and non-commercial purpose(s)". Revenue needs a written
  agreement. PRODUCT.md has no ads or paid tier today, so the app is non-commercial for now. Any
  monetization would need a deal with Deezer first.
- The terms say sound recordings may only be accessed "through the Deezer Widget". The guidelines
  allow "30s. extracts" through the API. These conflict. Get a written answer before relying on
  the API previews, which **we already do** for every YTM pick.
- No local copies of Content, metadata included. Storing a Deezer track id and album id is
  probably the minimum any integration needs, but it is not clearly allowed.
- The Deezer logo is mandatory. Apps must be registered (an app id tied to a package name and
  domain). Access can be withdrawn without notice.
- No numeric rate limit is published. Traffic is low (one search per keystroke batch, one track
  lookup per submit, one per preview play), but add a breaker like #263 rather than trusting it.

### Availability from Cloud Run

Not verified. `findDeezerPreview` swallows every error and returns null, so a Deezer block on
Cloud Run IPs would look like "no preview" today, with nothing logged. Issue 1 adds a log line
and a check before anything depends on Deezer being reachable.

### Contract test

Add a `deezer` leg to `.github/workflows/music-service-contract.yml` running a new
`deezerAdapter.integration.test.ts`: search a known song, `/track/{id}` returns a preview, album
image redirects, and the ISRC fallback finds the same recording. It needs no secrets. The workflow
already opens an issue on failure. The GitHub runner's IPs are not Cloud Run's, so this does not
cover the Cloud Run question.

## Q6. Build-ready issues

0. **Register a Deezer app and get Deezer's answer on previews-in-a-game** (human-only). Blocks
   everything below, and the existing preview path too. Ask specifically whether 30 s API previews
   may be the audio in a non-commercial guessing game, and whether track and album ids may be
   stored.

   **Status 2026-12-17 (#265):** Deezer's developer site isn't accepting new apps ("We're not
   accepting new application creation at this time"), so registration can't happen yet. This
   blocks nothing technical: `/search`, `/track/{id}` and the ISRC lookup are public and need no
   app id, which only matters for OAuth. The terms questions went to Deezer by message instead.
   Check the developer site again later before trying to register.
1. **Log Deezer failures and confirm Deezer is reachable from Cloud Run.** Log in
   `findDeezerPreview` instead of silently returning null. Check the production logs after a
   round. No behaviour change.
2. **Separate "goes into playlists" from "has a playlist".** `exportableServiceNames` filters on
   `exportable`; the contract test asserts `match` + `playlistUrl` only for playlist services.
   No behaviour change by itself; a `playlistExport` test with a fake exportable, playlist-less
   adapter covers it.
3. **Add the `deezer` service: migration plus `DeezerAdapter`.** ⚠️ **Schema migration on real
   data: widen `submissions_service_check`. Owner signs off before push.** The adapter covers
   search, `resolveSubmission` via `/track/{id}`, `getPreviewUrl` (by id, then ISRC fallback via
   `findDeezerPreview`), `thumbnailUrl` from the album id, playback to deezer.com,
   `exportable = true`, no `playlistUrl`. Run it through `runMusicServiceAdapterContractTests`.
   Not wired into search yet. Check whether `/album/{id}/image` takes a size parameter.
4. **Switch fallback search to Deezer.** `searchWithFallback(youtubeMusic, deezer, …)`, keeping
   the breaker. Deezer rows carry no `noAudio`. Apple leaves the search path; the Apple adapter
   stays for export. Depends on 2 and 3.
5. **Client: Deezer rows, copy and attribution.** `service` on the preview path, new banner copy,
   Deezer logo, a server `noAudio`/`previewable` flag replacing the `guess.tsx` hard-code,
   `ServiceName` and theme entries, and a check of how old builds handle an unknown service.
   Ship the server flag before or with 4.
6. **Deezer contract-test leg.** New integration test plus a matrix leg in
   `music-service-contract.yml`.

Order: 0 → 1 → 2 → 3 → (4 + 5 together) → 6. Issues 1, 2 and 6 can be built while waiting on 0;
3 onwards should wait.
