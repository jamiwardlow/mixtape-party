import { Router } from 'express';
import { buildFavoriteExports, buildRoundExports, type PlaylistExportDeps } from '../playlistExport.js';
import { requireAuth, type AccountsDeps, type AuthedRequest } from './accounts.js';
import { loadRound } from '../rounds.js';
import { ServiceUnavailableError } from '../adapters/types.js';
import { gateError } from '../visibility.js';

export interface ExportDeps extends AccountsDeps, PlaylistExportDeps {}

export function createExportRouter(deps: ExportDeps): Router {
  const router = Router();

  router.post('/rounds/:roundId/export', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const round = await loadRound(deps.pool, req.params.roundId);
    if (!round) {
      res.status(404).json({ error: 'round not found' });
      return;
    }
    const guardError = await gateError(deps.pool, accountId, round, 'guessing');
    if (guardError) {
      res.status(guardError.status).json({ error: guardError.error });
      return;
    }

    const services = await buildRoundExports(deps, req.params.roundId, accountId);
    res.json({ services });
  });

  // The Apple half of a round's playlist (#244): matched track ids, and the player's library playlist if they made one.
  router.get('/rounds/:roundId/apple-playlist', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const round = await loadRound(deps.pool, req.params.roundId);
    if (!round) {
      res.status(404).json({ error: 'round not found' });
      return;
    }
    const guardError = await gateError(deps.pool, accountId, round, 'guessing');
    if (guardError) {
      res.status(guardError.status).json({ error: guardError.error });
      return;
    }
    const [ids, library] = await Promise.all([
      deps.pool.query<{ playlist_external_id: string }>(
        "SELECT playlist_external_id FROM round_exports WHERE round_id = $1 AND service = 'apple_music' AND playlist_external_id IS NOT NULL LIMIT 1",
        [req.params.roundId],
      ),
      deps.pool.query<{ library_playlist_id: string }>(
        'SELECT library_playlist_id FROM apple_library_playlists WHERE round_id = $1 AND account_id = $2',
        [req.params.roundId, accountId],
      ),
    ]);
    res.json({
      trackIds: ids.rows[0]?.playlist_external_id.split(',') ?? [],
      // Same title the YouTube save uses.
      name: `Mixtape Party: ${round.theme ?? `Round ${round.roundNumber}`}`.slice(0, 150),
      libraryPlaylistId: library.rows[0]?.library_playlist_id ?? null,
    });
  });

  // The client created the playlist in the player's library; remember it so a second tap doesn't make a duplicate.
  // "Add again" overwrites the stored id (Apple's API can't delete or look one up).
  router.put('/rounds/:roundId/apple-playlist', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const id = (req.body as { libraryPlaylistId?: unknown } | undefined)?.libraryPlaylistId;
    if (typeof id !== 'string' || !id || id.length > 200) {
      res.status(400).json({ error: 'libraryPlaylistId is required' });
      return;
    }
    const round = await loadRound(deps.pool, req.params.roundId);
    if (!round) {
      res.status(404).json({ error: 'round not found' });
      return;
    }
    const guardError = await gateError(deps.pool, accountId, round, 'guessing');
    if (guardError) {
      res.status(guardError.status).json({ error: guardError.error });
      return;
    }
    await deps.pool.query(
      `INSERT INTO apple_library_playlists (round_id, account_id, library_playlist_id) VALUES ($1, $2, $3)
       ON CONFLICT (round_id, account_id) DO UPDATE SET library_playlist_id = EXCLUDED.library_playlist_id, created_at = now()`,
      [req.params.roundId, accountId, id],
    );
    res.status(204).end();
  });

  // MusicKit asks the device for its Music User Token with this; the token itself never comes back to us (#242).
  router.get('/apple-music/developer-token', requireAuth(deps), (_req, res) => {
    try {
      res.json({ token: deps.appleMusicAdapter.developerToken() });
    } catch (err) {
      if (!(err instanceof ServiceUnavailableError)) throw err;
      res.status(503).json({ error: err.message });
    }
  });

  // The client created the favorites playlist in the player's library; remember it (like the round one above).
  // Only updates the row the export just wrote, so there is nothing to record before an export.
  router.put('/favorites/apple-playlist', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const id = (req.body as { libraryPlaylistId?: unknown } | undefined)?.libraryPlaylistId;
    if (typeof id !== 'string' || !id || id.length > 200) {
      res.status(400).json({ error: 'libraryPlaylistId is required' });
      return;
    }
    const done = await deps.pool.query(
      "UPDATE favorite_exports SET apple_library_playlist_id = $2 WHERE account_id = $1 AND service = 'apple_music'",
      [accountId, id],
    );
    res.status(done.rowCount ? 204 : 404).end();
  });

  router.post('/favorites/export', requireAuth(deps), async (req, res) => {
    const accountId = (req as unknown as AuthedRequest).accountId;
    const services = await buildFavoriteExports(deps, accountId);
    res.json({ services });
  });

  return router;
}
