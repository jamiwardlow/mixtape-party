export type NotificationType = 'submission_reminder' | 'guessing_reminder' | 'submission_last_call' | 'guessing_last_call' | 'guessing_open' | 'results_ready' | 'season_concluded' | 'comment_reply' | 'comment_reaction';

export interface NotificationPayload {
  title: string;
  body: string;
  /** Optional URL; emailed under the body. Push ignores it. */
  link?: string;
  /** Email button text for `link`; defaults to "Open playlist". */
  linkLabel?: string;
  /** Optional link to the app itself; emailed under `link`. Push ignores it. */
  appLink?: string;
  /** Email button text for `appLink`; defaults to "Open Mixtape Party". */
  appLinkLabel?: string;
  /** Optional deep-link data; push delivers it to the app's tap handler. Email ignores it. */
  /** `focus` is the comment or reply (or track) the results screen should scroll to. */
  data?: { roundId: string; screen?: 'results' | 'guess' | 'submit'; focus?: string } | { leagueId: string; screen: 'final' };
}

export interface PushToken {
  platform: 'expo' | 'web';
  token: string;
  /** iOS app-icon badge to set with this push: the account's rounds waiting on them. */
  badge?: number;
}

/** Delivers a notification to every device an account has registered (Seam: notification channel). */
export interface PushChannel {
  send(tokens: PushToken[], payload: NotificationPayload): Promise<void>;
  /** Prunes tokens the push service reports as dead, once its receipts are ready. Run by the sweep. */
  checkReceipts?(): Promise<void>;
}

/** Delivers a notification by email, as the fallback channel alongside push. */
export interface EmailChannel {
  send(email: string, payload: NotificationPayload): Promise<void>;
}
