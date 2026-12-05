/** Fans one notification out to accounts: the in-app record, then push and email per their settings. Used by the sweep and comments. */
import type { Pool } from 'pg';
import { listLeagues } from '../routes/leagues.js';
import type { EmailChannel, NotificationPayload, NotificationType, PushChannel, PushToken } from './types.js';

export interface NotifierDeps {
  pool: Pool;
  pushChannel: PushChannel;
  emailChannel: EmailChannel;
}

const isReminder = (type: NotificationType) => type.endsWith('_reminder') || type.endsWith('_last_call');

/** Records a notification for each account, then delivers it by push and email per their settings. */
export async function notifyAccounts(
  deps: NotifierDeps,
  accountIds: string[],
  type: NotificationType,
  payload: NotificationPayload,
  refs: { roundId?: string; leagueId?: string },
  { email = true }: { email?: boolean } = {},
): Promise<void> {
  if (accountIds.length === 0) return;

  await deps.pool.query(
    `INSERT INTO notifications (account_id, type, round_id, league_id, title, body)
     SELECT unnest($1::uuid[]), $2, $3, $4, $5, $6`,
    [accountIds, type, refs.roundId ?? null, refs.leagueId ?? null, payload.title, payload.body],
  );

  const settingsResult = await deps.pool.query<{ account_id: string; push_enabled: boolean; email_enabled: boolean }>(
    'SELECT account_id, push_enabled, email_enabled FROM notification_settings WHERE account_id = ANY($1)',
    [accountIds],
  );
  const settingsByAccount = new Map(settingsResult.rows.map((row) => [row.account_id, row]));
  const pushEnabledIds = accountIds.filter((id) => settingsByAccount.get(id)?.push_enabled ?? true);
  const emailEnabledIds = email ? accountIds.filter((id) => settingsByAccount.get(id)?.email_enabled ?? true) : [];

  const sends: Promise<unknown>[] = [];

  if (pushEnabledIds.length > 0) {
    sends.push(
      deps.pool
        .query<{ account_id: string; platform: PushToken['platform']; token: string }>(
          'SELECT account_id, platform, token FROM push_tokens WHERE account_id = ANY($1)',
          [pushEnabledIds],
        )
        .then(async (tokensResult) => {
          if (tokensResult.rows.length === 0) return;
          // The icon badge is the truth at send time, so every push resets it, not just reminders.
          // ponytail: one listLeagues per recipient; batch into one query if sweeps grow large.
          const badges = new Map<string, number>();
          for (const id of new Set(tokensResult.rows.map((r) => r.account_id))) {
            badges.set(id, (await listLeagues(deps.pool, id, { remindingRoundId: isReminder(type) ? refs.roundId : undefined })).filter((l) => l.round?.needsAction).length);
          }
          return deps.pushChannel.send(
            tokensResult.rows.map(({ account_id, platform, token }) => ({ platform, token, badge: badges.get(account_id) })),
            payload,
          );
        }),
    );
  }

  if (emailEnabledIds.length > 0) {
    sends.push(
      deps.pool
        .query<{ email: string }>('SELECT email FROM accounts WHERE id = ANY($1)', [emailEnabledIds])
        .then((accountsResult) =>
          Promise.all(accountsResult.rows.map((row) => deps.emailChannel.send(row.email, payload))),
        ),
    );
  }

  await Promise.all(sends);
}
