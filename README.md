# Mixtape Party

A music-guessing party game for friend groups. Join a shared season; each round has a theme, and everyone anonymously submits one track that fits it (YouTube Music or Bandcamp, no account linking). Then everyone guesses who submitted what, and the results reveal the submitters and the scores.

Play at [mixtape-party.com](https://mixtape-party.com).

## Layout

- `api/`: Express + Postgres API, deployed to Cloud Run (Postgres on Neon)
- `mobile/`: Expo / React Native (Expo Router) app for iOS, Android and web; also serves the landing page
- `PRODUCT.md`: product intent. `DESIGN.md`: design system. `docs/`: agent and issue-tracker notes

## Development

```bash
cd api && cp .env.example .env && npm install && npm run dev   # API
cd mobile && npm install && npx expo start                      # app
```

`npm test` and `npm run typecheck` in each of `api` and `mobile` run the same checks as the pre-push hook. See `api/.env.example` for configuration.

## Deploy

Pushing to `main` runs Cloud Build (`cloudbuild.yaml`), which migrates the database and deploys both services to Cloud Run. There are no branches or PRs.
