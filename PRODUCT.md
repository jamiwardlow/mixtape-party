# Product

<!-- impeccable:product-schema 1 -->

## Platform

ios

Expo/React Native (Expo Router) targeting iOS, Android and web with one shared design language — no per-OS (Cupertino vs. Material) divergence. The web client is the same Expo app, served at `mixtape-party.com` alongside a standalone marketing landing page.

## Users

Friend groups playing a recurring music-guessing party game together, in casual/social settings (not a work or productivity context).

## Product Purpose

Friends join a shared "season." Each round has a theme; every player anonymously submits one track fitting the theme from any supported music service. Once submissions close, players guess who submitted which track. Results reveal the submitters, correct guessers, and round scores.

## Positioning

A social music-discovery game built around anonymous submission + guessing, rather than a straight playlist-sharing or listening-party tool — the mechanism is the guessing game, not the music library.

## Operating Context

- Rounds move through three phases: submission → guessing → results.
- Players search and submit without linking an account: one search field (YouTube Music first, Apple Music only as a fallback match source), or paste a YouTube Music or Bandcamp track link. Bandcamp is link-only (no search API; album links are rejected).
- Track playback during guessing depends on whether the guesser can play that track's service in-app (deep link) vs. web fallback. Tracks with no playable clip show "No clip", and the submit step warns about them.
- At guessing-open, picks are matched across services (YouTube Music, Apple Music) and the match is checked against track duration.
- Players choose a "listen on" service (Apple Music or YouTube Music; one-time prompt plus a Settings row) that decides where exported playlists open. Choosing one also links it.
- Results include reactions and comments on picks. Players can also save favorites and export them as a playlist.
- Seasons are joined via invite code/link.
- Cross-service playlist export is available on the guess screen and in the guessing-open email: YouTube (`watch_videos` link, optional "Save to my YouTube" via Google OAuth) and Apple Music (client-side MusicKit build from matched ids, written to the player's library). Qobuz is blocked on partner API access (#257).
- Notifications (email and push) cover reminders and phase-transition alerts, driven by a per-minute sweep.
- Accounts use email/password plus Google and Apple sign-in, with password reset and in-app account deletion.

## Capabilities and Constraints

- Two submission services, each with a distinct brand identity to surface per track: YouTube Music, Bandcamp. Apple Music is a matching and export target only, not a submission source (its adapter is a fallback search/match source).
- No official brand logo asset files are present in the repo yet — badges must be built from brand color + wordmark/monogram until real logo assets are supplied.
- The mobile app uses the Sticker Pop design system (`DESIGN.md`, `mobile/lib/theme.ts`, `mobile/lib/ui.tsx`): plain React Native styles, no NativeWind, light and dark themes that follow the OS setting (dark: "Die-cut Violet, black cards", #198).
- App icon, splash and Play store art (feature graphic, store icon) are done (#137). Store listing drafts are in `docs/store-listing.md`.

## Brand Commitments

Product name: "Mixtape Party"

## Evidence on Hand

No real user testimonials, screenshots, or brand assets on hand. Do not fabricate any.

## Product Principles

1. Anonymity during submission/guessing is the core mechanic — the UI must never leak who submitted a track before guesses are locked in.
2. Casual and social over professional/productivity — visual tone should read as a party game, not a dashboard.
3. Service-neutral: no single music service should read as more "native" or favored than another in the UI.
4. Mobile-first, single shared design language across iOS and Android.

## Accessibility & Inclusion

No formal requirement. In practice: reel animation respects the OS reduce-motion setting, errors use an alert live region, and focus rings are drawn on web.
