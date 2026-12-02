# Apple Music previews on the guess screen (#247)

Part of #200 (slice 15). Researched 2026-12-02 from Apple primary pages only. Anything not confirmed on an Apple page is marked UNCONFIRMED.

## Question

Are Apple Music previews (the ~30s clips from the Apple Music API / MusicKit, `attributes.previews[].url`) allowed as the audio on the guess screen, where players hear a clip and guess who picked the song?

## Short answer

**NO.** Do not play Apple Music previews on the guess screen. The guess screen uses the clip as the game's soundtrack, which is the use App Review Guideline 5.2.5 names as unauthorized. The reported guideline is accurate: it also requires a link to the music in Apple Music whenever previews are provided, but a link does not make the use legal.

- Guideline 5.2.5 bans using previews "for their entertainment value (such as ... the soundtrack to a game)" or "in any other unauthorized manner". A guess-who-picked-it round is a game whose core mechanic is hearing the clip.
- The Apple Music Feed terms (the only preview-specific license text found) bar use "for independent entertainment value apart from its promotional purpose" and require previews to sit on screens that promote that song. The guess screen does not promote the song; the song is the puzzle.
- Keep the Apple adapter returning null previews. No code change needed.

## Findings

### 1. App Review Guideline 5.2.5 (CONFIRMED)

Source: https://developer.apple.com/app-store/review/guidelines/ (section 5.2.5, Apple Products).

- Quote: "Music from iTunes and Apple Music previews may not be used for their entertainment value (such as as the background music to a photo collage or the soundtrack to a game) or in any other unauthorized manner."
- Quote: "If you provide music previews from iTunes or Apple Music, you must display a link to the corresponding music in iTunes or Apple Music."
- No "30-second" figure appears in the guidelines. The text is not conditioned on MusicKit or the REST API; it covers the preview audio itself.
- Related, same page: 4.5.2 (MusicKit apps must follow the Apple Music Identity Guidelines; users must initiate Apple Music playback; no downloading or sharing of music files from MusicKit APIs; cover art and metadata only "in connection with music playback or playlists"). 5.2.3 bars saving or downloading media from Apple Music and similar sources without authorization.

### 2. Developer Program License Agreement, section 3.3.6 (CONFIRMED text; version caveat)

Source: https://developer.apple.com/support/downloads/terms/apple-developer-program/Apple-Developer-Program-License-Agreement-English.pdf (3.3.6 D "MusicKit", 3.3.6 F "Apple Music Feed API"; definition of "Apple Music Feed Content"). Apple says the version accepted in the developer account is the binding one, so re-read it there before building. https://developer.apple.com/support/terms/apple-developer-program-license-agreement/

- 3.3.6 D (MusicKit): use only "for purposes unrelated to facilitating access to Your end users' Apple Music subscriptions" is barred; you "must follow the Apple Music Identity Guidelines"; if you offer playback, "full songs must be enabled", user-initiated, with standard controls; MusicKit Content may be played "only as rendered by the MusicKit APIs"; no download; no synchronizing with other content. Playing a 30s clip as a game round is not subscriber-facing Apple Music playback.
- 3.3.6 F (Apple Music Feed API) is the only place the agreement spells out preview rules. It is about the Feed API, not the catalog REST API, so strictly it may not apply to `previews[].url` from the catalog. UNCONFIRMED whether Apple applies it by analogy; its conditions are the best signal of intent. Previews may be shown "for the purposes of promoting the subject" of the content, and only if:
  - placed only on screens that promote that content;
  - proximate to an Apple Music badge that links directly to Apple Music (or iTunes) pages for the music;
  - attributed "provided courtesy of Apple Music" for song or video previews;
  - streamed only, not downloaded, saved, cached, or synchronized with video;
  - "not used for independent entertainment value apart from its promotional purpose";
  - not used to promote other goods or services.
- A guess game fails the "promote the subject" and "entertainment value" conditions. Our server also would need to avoid caching the clip (relevant to any preview proxy).

### 3. Apple Music API reference (PARTIAL)

- The song resource has an `attributes.previews` array of objects with a `url` (audio file). Source search hit: https://developer.apple.com/documentation/applemusicapi/songs/attributes-data.dictionary . The fetched copy of that page was empty (JS-rendered), so field wording, any length statement, and any usage notes on that page are UNCONFIRMED.
- The "~30 second" length is not stated in any Apple page I could read. It appears only in developer forum posts (not authoritative). UNCONFIRMED.
- MusicKit for Swift exposes `Song.previewAssets` (iOS 15+), per an Apple staff forum reply surfaced in search (https://developer.apple.com/forums/thread/685311). Search snippet only; not read in full. Secondary, UNCONFIRMED.
- A forum thread asking whether 30s previews plus a link to the full song are allowed in a messaging app has zero replies and no Apple staff answer: https://developer.apple.com/forums/thread/746163 . Apple has not blessed this pattern publicly.
- The iTunes Search API terms reportedly limit previews to promoting store content "and not for entertainment purposes". Seen only as a search-snippet quote; not fetched. UNCONFIRMED, and a different API.

### 4. Link and badge rules, in case the answer ever becomes yes (CONFIRMED)

Source: https://marketing.services.apple/apple-music-identity-guidelines (redirect target of https://www.apple.com/itunes/marketing-on-music/identity-guidelines.html).

- "You must provide a link to Apple Music wherever a badge or lockup is used online."
- Use the "Listen on" badge for artists, albums, songs and playlists ("Watch on" for music videos; "Pre-add on" for pre-release albums, not allowed with MusicKit or for single songs). "Do not eliminate the Listen on ... call-to-action message."
- One Apple Music badge per piece of communication. Do not alter Apple-provided badge artwork (gray border stays); use Apple-localized artwork, no homemade translations.
- Clear space of at least one-tenth the badge height on all sides; minimum 30 px for digital; the badge must not be the dominant graphic; place it below or to the right of the content and smaller than the main images and message.
- Background: black or white, a solid color, or an image that does not hurt readability.
- "Open in Apple Music" as wording does not appear on that page; do not use it as the badge text. The guidelines page says nothing about previews.
- Badge artwork and generator: Apple Music Marketing Tools (https://toolbox.marketingtools.apple.com/). Not fetched, UNCONFIRMED beyond the search result title.

## Recommendation

1. Close #247 as NO. Previews stay off for Apple Music tracks; the Apple adapter keeps returning null previews. The guess screen must not play Apple clips.
2. The unambiguous Apple-sanctioned route for audio is full-song playback by a user with an Apple Music subscription via MusicKit, user-initiated and with standard controls. That is a different feature, not a guess-screen clip, and needs a MusicKit/subscriber design of its own. Not proposed here.
3. No follow-up slice is filed, per the issue's "If yes". Optional, only if Apple Music becomes a supported service for submitting or exporting rounds, a link-only slice (outside the guess screen, no audio):
   - Title: "Show a 'Listen on Apple Music' link for Apple tracks on the reveal screen".
   - Done when: Apple tracks display Apple's localized "Listen on Apple Music" badge (one per screen, unmodified, clear space and 30 px minimum respected) linking to the song's Apple Music URL (`attributes.url`); no preview audio is fetched or played for Apple tracks; the guess screen still skips audio for tracks without a permitted preview source.
4. Before any future yes: ask Apple Developer Support or re-read 5.2.5 and the account-version DPLA, since the REST `previews` field has no usage note I could confirm.
