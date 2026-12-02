# Linked YouTube Music export via the YouTube Data API (#230)

Part of #200. Researched 2026-12-01 from Google primary docs only. Anything not confirmed on a Google page is marked UNCONFIRMED.

## Question

Can a player link their Google account so the round playlist is written into their own YouTube / YouTube Music library through the YouTube Data API v3, instead of the shared `watch_videos` queue link (#215)? Cookie / unofficial-API auth is out of scope (removed in #213-#215).

## Short answer

Technically yes, and it is the only sanctioned route. It is a poor fit for a small hobby project right now:

- Needs an extra OAuth scope (`youtube` or `youtube.force-ssl`), a server-held refresh token, and Google OAuth app verification (up to 10 days, demo video, privacy policy, domain verification). Until verified, only 100 users can ever grant it, lifetime.
- Default quota is 10,000 units/day per project, 50 units per insert, so about 6-18 playlists/day for a 10-30 track round. Anything beyond that needs a compliance audit and quota extension (no stated lead time).
- Playlists made via the API appear in the YouTube Music library. Confirmed by hands-on test on 2026-12-02 (see Findings 3); not covered by any official doc.
- We already store video IDs, so no `search.list` is needed.

Recommendation: do not put it in the first slice of #200. Keep `watch_videos` as the export. Revisit as a late, optional slice if players actually ask for "save to my library" (see Recommendation).

## Current state (this repo)

- `api/src/routes/googleAuth.ts` (~line 129) requests `scope: 'openid email profile'`. It does not send `access_type=offline` or `prompt=consent`, and does not store a Google refresh token. Sign-in only.
- `api/src/adapters/youtubeMusicAdapter.ts` `playlistUrl()` builds `https://www.youtube.com/watch_videos?video_ids=<comma-joined ids>` (#215). Track `externalId` is already the 11-char YouTube video ID (`isTrackId`), obtained by the adapter's own search, so track-to-videoId matching is already done at submission time.

## Findings

### 1. Scope, sensitivity, verification

- `playlists.insert` and `playlistItems.insert` each accept any one of `youtube`, `youtube.force-ssl`, `youtubepartner`. https://developers.google.com/youtube/v3/docs/playlists/insert , https://developers.google.com/youtube/v3/docs/playlistItems/insert
- Scope descriptions: `youtube` = "Manage your YouTube account"; `youtube.force-ssl` = "See, edit, and permanently delete your YouTube videos, ratings, comments and captions"; `youtube.readonly` = "View your YouTube account". https://developers.google.com/identity/protocols/oauth2/scopes . Google advises requesting the narrowest scope that supports the feature. https://developers.google.com/youtube/v3/guides/authentication
- Neither `youtube` nor `youtube.force-ssl` is narrower in a way that helps us: both are broad. There is no playlist-only scope in the documented list. Choose `youtube` (broadest wording but the "manage account" label is more honest for playlist writes); the docs do not say which is preferred. UNCONFIRMED which one Google reviewers prefer.
- Sensitive vs restricted classification: CONFIRMED on 2026-12-02 in the `mixtape-party` Cloud Console Data Access page: `.../auth/youtube` is labelled **sensitive** (not restricted). The public docs don't label it; the console is the source. The verification doc says classifications show on that page. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- If sensitive: verification "can take up to 10 days". Requirements: publish branding first; verify authorized domains in Search Console (home page public, describes the app); privacy policy on the same domain, linked from the consent screen, explaining how Google user data is accessed/used/stored/shared; per-scope justification including why a narrower scope would not work; unlisted YouTube demo video showing the full OAuth flow in English, the consent screen with the browser address bar showing the client ID, and each scope's feature in use. Google may ask follow-up questions. (same URL)
- Restricted-scope verification (annual re-verify, separate process) has no timeline on the fetched page. https://support.google.com/cloud/answer/13463073
- Unverified cap: an app showing the unverified screen is limited to 100 new users, lifetime of the project, not resettable. https://support.google.com/cloud/answer/15549945
- Testing vs In production: Testing allows 100 listed test users, authorizations/refresh tokens expire after 7 days; the exemption for no expiry applies only if the app requests just `openid`/email/profile (our current sign-in qualifies, adding a YouTube scope removes it). https://support.google.com/cloud/answer/15549945 , https://developers.google.com/identity/protocols/oauth2
- Incremental authorization: request the YouTube scope only when a player taps "Save to my YouTube", with `include_granted_scopes=true`; the new token also covers previously granted scopes. Keeps normal sign-in on the non-sensitive scopes. https://developers.google.com/identity/protocols/oauth2/web-server . The YouTube developer policy also requires requesting only scopes currently used. https://developers.google.com/youtube/terms/developer-policies

### 2. Quota

- Default: 10,000 units/day for all endpoints other than `search.list` and `videos.insert` (each of those two has its own 100-calls/day default). https://developers.google.com/youtube/v3/determine_quota_cost , https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits
- `playlists.insert` = 50 units; `playlistItems.insert` = 50 units; `playlists.list` = 1; `videos.list` = 1. https://developers.google.com/youtube/v3/determine_quota_cost
- Quota is per Cloud project, not per user: all players share it.
- Extension: first complete a compliance audit against the YouTube API Services Terms, via the "YouTube API Services - Audit and Quota Extension Form"; the API team contacts you. No lead time stated. UNCONFIRMED what the audit contains beyond "review of intended use cases". https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits
- Policy obligations that come with the grant (the audit checks these): user must expressly consent before content is created (III.E.3.d) and the feature must be user-initiated (III.C.2.c); store tokens only as long as needed; programmatically revoke the token right away when a user disconnects in-app and delete authorized data within 7 days; delete within 30 days if the user revokes in Google settings; offer data-deletion requests (7 days); privacy policy must explain how to revoke via Google's security page. https://developers.google.com/youtube/terms/developer-policies

### 3. Appears in YouTube Music library?

- Official statement found: playlists can be created in either app and show in the Library; and "If you make a playlist in the YouTube main app, only music videos from your playlist will surface on YouTube Music." https://support.google.com/youtubemusic/answer/7205933
- No official statement found about API-created playlists specifically.
- **Hands-on test, 2026-12-02 (CONFIRMED, empirical, not documented):** using the OAuth Playground with our own web client and the `youtube` scope, `playlists.insert` (private playlist) then `playlistItems.insert` created a playlist that **showed up in the YouTube Music Library**. Caveats: one account, one private playlist, a few tracks; I did not record whether it needed the Playlists filter chip or how long it took, and Google could change this since no doc guarantees it. Not tested with public playlists or non-music videos.
- A user-reported community thread shows phone-created playlists missing from the YT Music library until filtered by the playlists chip (not official).
- Gotchas hit while testing (useful for the real implementation): the Playground's shared default client returned `quotaExceeded`, so calls must run against our own project's quota; in Testing mode the account must be on the Audience test-user list or Google returns `access_denied`; the token exchange must use the same client that issued the code (`invalid_grant` otherwise).
- Consequence: non-music videos in a round (a user-uploaded video, a live clip) would not surface in YT Music.

### 4. Refresh tokens server-side

- Server-side web flow: set `access_type=offline`; refresh token is returned on the first authorization only. To get a new one for a user who already consented, send `prompt=consent` (or user revokes first). https://developers.google.com/identity/protocols/oauth2/web-server
- Refresh: POST `https://oauth2.googleapis.com/token` with `grant_type=refresh_token`. Revoke: POST `https://oauth2.googleapis.com/revoke`. `invalid_grant` means expired/revoked, re-consent needed. (same URL; https://developers.google.com/youtube/v3/guides/authentication)
- Expiry/invalidation causes: Testing status (7 days, since our scope set is no longer basic); user revocation; unused for six months; 100 refresh tokens per account per client ID (newest silently invalidates oldest); changed password only when Gmail scopes present. https://developers.google.com/identity/protocols/oauth2
- Storage: Google says store securely for long-term use. Policy allows tokens "as long as necessary". We would need an encrypted-at-rest column (new table, a migration) and a disconnect endpoint that revokes at Google and deletes the row. Not stored today.
- Nothing needs to be held long-term for a one-shot export: an alternative is to use the access token immediately in the callback (no refresh token, no `access_type=offline`), run the export, discard it. That avoids storage, the 7-day/6-month issues, and most revocation duties, at the cost of re-consent each export (users usually see a quick re-approve, not a full consent, once granted). Whether Google still shows the full consent screen on re-auth is UNCONFIRMED. This is the lightest viable shape.

### 5. Premium

- Nothing in the API docs consults Premium for playlist creation, and the quota/endpoint pages do not mention it. The claim "free accounts can create playlists" is from #206 and I did not find it stated in a primary doc fetched here; UNCONFIRMED but consistent with the playlist help page, which doesn't condition it on a subscription. Premium status is not exposed by the API (no field found).
- Premium does affect playback (ad-free, background play), not export.

### 6. Track to videoId matching

- `playlistItems.insert` needs a `videoId` (`resourceId.kind = youtube#video`); errors include `videoNotFound`, `playlistContainsMaximumNumberOfVideos` (limit value not stated), `videoAlreadyInAnotherSeriesPlaylist`. https://developers.google.com/youtube/v3/docs/playlistItems/insert
- The official docs impose no "music video" requirement for the API itself; the music-video rule is on the YouTube Music side (item 3).
- `search.list`: the quota page says 100 calls/day, 1 unit per call in a separate "Search Queries" bucket, not 100 units as commonly believed. That is the current wording on both the method page and the cost page: "100 calls per day. A call to this method has a quota cost of 1 unit in the Search Queries quota bucket." Either way it is a hard cap of 100 searches/day, so it cannot be used per export. https://developers.google.com/youtube/v3/docs/search/list . I did not see this cap in older material; re-check the page before relying on it.
- We do not need it: submission already stores the video ID (`externalId`), so export = 1 playlists.insert + N playlistItems.insert with IDs we already have.
- Caveat: our IDs come from the adapter's own YouTube Music search (unofficial, no auth). Reading those IDs is not what #213-#215 removed, but a human reviewer in the audit may ask where video IDs come from. Flag, not a blocker.

## Quota math

Cost per round = 50 (playlist) + 50 x N (items). Quota is project-wide per day (10,000).

| Tracks N | Units per round | Rounds per day |
| --- | --- | --- |
| 10 | 550 | 18 |
| 20 | 1,050 | 9 |
| 30 | 1,550 | 6 |
| 50 | 2,550 | 3 |

This is per exported player copy: if every player in a 6-person round saves their own copy, one round at N=20 costs 6 x 1,050 = 6,300 units, so about 1.6 rounds/day. Retries on failure also burn quota (a failed insert may still cost; UNCONFIRMED). Practical ceiling is a handful of rounds per day without an extension, which is plausible for friends-and-family and not for any growth. Mitigations: cache one playlist per round and let players "follow" it instead of copying (not offered by the API quota-free; players would add it via link), and cap exports per day with a graceful fall back to the `watch_videos` link.

## Risks

- Verification friction: 10+ days, demo video, privacy policy, Search Console for `mixtape-party.com` (DNS at GoDaddy, human-only), possibly annual re-verification if restricted.
- 100-user lifetime cap before verification; Testing mode makes tokens die in 7 days. Pre-verification this is effectively unusable beyond the owner and friends added as test users.
- Quota is shared and tiny; a single big round can exhaust the day, breaking exports for everyone. Extension needs an audit with unknown lead time.
- New security surface: a stored YouTube-write token per user; revocation and 7/30-day deletion duties; the auth-lockout rule in CLAUDE.md applies if the Google sign-in flow is changed (adding scopes to the shared sign-in path could break existing logins if consent is declined: keep the YouTube grant a separate, optional flow).
- YT Music visibility of API-created playlists works today (tested once) but is not officially documented, so it could change.
- Policy risk: the audit judges compliance with the API Services Terms; a party game that auto-creates playlists must make each export clearly user-initiated.

## Recommendation for #200 slicing

1. Not in the first slice. `watch_videos` already ships and covers the need with no account, token or quota.
2. If included at all, make it a late, optional, separate slice (own issue, "Save to my YouTube"), gated on a real demand signal:
   - Step 0 is done: `youtube` is sensitive (so verification applies, up to 10 days) and an API-created playlist did appear in the YT Music library. The feasibility question is settled; the remaining question is demand and the verification effort.
   - Shape: separate opt-in OAuth flow (not the sign-in flow), incremental auth, request `youtube` only on tap, use the access token once and discard it (no stored refresh token, no new table), per-day export cap with fallback to the existing `watch_videos` link.
   - Start the verification paperwork only when the slice is committed (lead time 10+ days); until verified it is limited to 100 users, so ship it as owner/test-users only.
3. Do not pursue a quota extension unless usage approaches the ceiling; the audit overhead is out of proportion.
