import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView } from 'react-native';
import { ResourceGate, useApi, useResource } from '../../../lib/client';
import { confirmDestructive } from '../../../lib/confirm';
import { ThemeIdeas } from '../../../lib/ThemeIdeas';
import {
  ErrorNote,
  HandText,
  JCard,
  Label,
  Screen,
  TapeButton,
  TapeInput,
  Subtitle,
} from '../../../lib/ui';
import { SUBTITLE_MAX } from '../../../lib/rounds';
import { DeadlineRows, TapeDateField } from '../../../lib/deadlines';

/** One round of the season, as `GET /leagues/:leagueId/rounds` serializes it. */
interface Round {
  id: string;
  number: number;
  /** Null until someone names it — #74 schedules the season before its themes exist. */
  theme: string | null;
  subtitle?: string | null;
  submissionDeadline: string;
  guessingDeadline: string;
}

interface Draft {
  /** What the round looked like when the host opened it, so the patch can name only what moved. */
  original: Round;
  theme: string;
  subtitle: string;
  submissionDeadline: Date;
  guessingDeadline: Date;
  /** False once the submission window has shut: PATCH 409s a deadline that has already passed. */
  canMoveSubmission: boolean;
}

const later = (a: Date, b: Date | undefined) => (b && b > a ? b : a);

export default function LeagueSchedule() {
  const { leagueId } = useLocalSearchParams<{ leagueId: string }>();
  const api = useApi();
  const { data, error: loadError, setData } = useResource<{ rounds: Round[]; isHost: boolean }>(
    `/leagues/${leagueId}/rounds`,
    'Could not load this season’s schedule',
  );
  const rounds = data?.rounds ?? null;
  const isHost = data?.isHost ?? false;
  const setRounds = (update: (prev: Round[]) => Round[]) => setData((d) => ({ ...d, rounds: update(d.rounds) }));
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? loadError;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!draft) return;
    // maximumDate stops the host crossing the two over but still lets them meet, and the API
    // wants strictly ordered deadlines. Say so here instead of spending a round trip on it.
    if (draft.canMoveSubmission && draft.submissionDeadline >= draft.guessingDeadline) {
      setError('Guessing deadline must be after the submission deadline');
      return;
    }
    const theme = draft.theme.trim();
    const subtitle = draft.subtitle.trim();
    const submissionDeadline = draft.submissionDeadline.toISOString();
    const guessingDeadline = draft.guessingDeadline.toISOString();
    setSaving(true);
    try {
      const res = await api<{ rounds: Round[] }>(`/rounds/${draft.original.id}`, {
        method: 'PATCH',
        fallback: 'Could not save this round',
        // Only what the host actually moved: PATCH validates a deadline only when the body names
        // it, so echoing one back unchanged turns the preset schedule's own resting state into a
        // 400 or a 409. A shut submission window has no field to move, so it can never differ.
        // An empty theme is the absence of a change, not a change to blank — the API rejects those.
        body: {
          ...(theme && theme !== draft.original.theme ? { theme } : {}),
          // Unlike a theme, blank is a real value here: it clears the note.
          ...(subtitle !== (draft.original.subtitle ?? '') ? { subtitle } : {}),
          ...(submissionDeadline !== draft.original.submissionDeadline ? { submissionDeadline } : {}),
          ...(guessingDeadline !== draft.original.guessingDeadline ? { guessingDeadline } : {}),
        },
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      // Moving a round's guessing deadline slides every round after it (#79), so the response
      // carries every round the patch actually wrote -- redraw all of them, not just this one.
      const { rounds: moved } = res.data;
      setRounds((prev) => prev.map((r) => moved.find((m) => m.id === r.id) ?? r));
      setError(null);
      setDraft(null);
    } finally {
      setSaving(false);
    }
  }

  function confirmDelete(round: Round) {
    const remove = async () => {
      setSaving(true);
      try {
        const res = await api(`/rounds/${round.id}`, { method: 'DELETE', fallback: 'Could not delete this round' });
        if (!res.ok) {
          setError(res.error);
          return;
        }
        // The API renumbers the rounds after it; mirror that rather than refetching.
        setRounds((prev) => prev.filter((r) => r.id !== round.id).map((r, i) => ({ ...r, number: i + 1 })));
        setError(null);
        setDraft(null);
      } finally {
        setSaving(false);
      }
    };
    const msg = 'Its tracks and guesses will be deleted, and later rounds move up a number.';
    confirmDestructive(`Delete round ${round.number}?`, msg, 'Delete', remove);
  }

  // Read once per render rather than per round, so the whole list agrees on where "now" falls.
  const now = new Date();
  // ResourceGate below never renders the list until this is non-null; the fallback is for the types.
  const season = rounds ?? [];

  return (
    <ResourceGate label="Season schedule" error={rounds === null ? error : null} ready={rounds !== null}>
      <Screen label="Season schedule" back={{ label: 'Back to season', onPress: () => router.replace({ pathname: '/league/[leagueId]', params: { leagueId } }) }}>
        {error && <ErrorNote>{error}</ErrorNote>}
        <ScrollView style={{ margin: -6 }} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, padding: 6 }} showsVerticalScrollIndicator={false}>
          {season.map((round, index) => {
            const submissionAt = new Date(round.submissionDeadline);
            const guessingAt = new Date(round.guessingDeadline);
            const previous = season[index - 1];
            const editing = draft?.original.id === round.id;

            return (
              <JCard key={round.id}>
                <HandText testID={`round-${round.number}-heading`}>{`Round ${round.number}`}</HandText>
                {editing ? (
                  <>
                    <TapeInput
                      placeholder="Theme"
                      value={draft.theme}
                      onChangeText={(theme) => setDraft({ ...draft, theme })}
                    />
                    <ThemeIdeas
                      taken={season.filter((r) => r.id !== round.id && r.theme).map((r) => r.theme as string)}
                      onPick={(theme) => setDraft({ ...draft, theme })}
                    />
                    <TapeInput
                      placeholder="Subtitle or note (optional)"
                      testID={`round-${round.number}-subtitle-field`}
                      value={draft.subtitle}
                      onChangeText={(subtitle) => setDraft({ ...draft, subtitle })}
                      maxLength={SUBTITLE_MAX}
                    />
                    {/* Bounded below by the round before it, which the API refuses to cross (#75), and
                        by now — a deadline in the past retro-closes a phase people are still in. */}
                    {draft.canMoveSubmission && (
                      <TapeDateField
                        label="Submissions due"
                        testID={`round-${round.number}-submission-field`}
                        value={draft.submissionDeadline}
                        onChange={(submissionDeadline) => setDraft({ ...draft, submissionDeadline })}
                        minimumDate={later(now, previous && new Date(previous.guessingDeadline))}
                        maximumDate={draft.guessingDeadline}
                      />
                    )}
                    <TapeDateField
                      label="Guesses due"
                      testID={`round-${round.number}-guessing-field`}
                      value={draft.guessingDeadline}
                      onChange={(guessingDeadline) => setDraft({ ...draft, guessingDeadline })}
                      // No upper bound: pushing this boundary back slides the rest of the
                      // season with it (#79), so there is no next round left to cross.
                      minimumDate={later(now, draft.canMoveSubmission ? draft.submissionDeadline : undefined)}
                    />
                    <TapeButton title={saving ? 'Saving…' : 'Save'} onPress={save} disabled={saving} />
                    <TapeButton title="Cancel" onPress={() => setDraft(null)} variant="secondary" disabled={saving} />
                    {season.length > 1 && (
                      <TapeButton title="Delete round" onPress={() => confirmDelete(round)} variant="danger" disabled={saving} />
                    )}
                  </>
                ) : (
                  <>
                    {round.theme ? (
                      <HandText>{round.theme}</HandText>
                    ) : (
                      <Label>{isHost ? 'Set a theme' : 'Theme not set yet'}</Label>
                    )}
                    <Subtitle>{round.subtitle}</Subtitle>
                    <DeadlineRows
                      submissionDeadline={submissionAt}
                      guessingDeadline={guessingAt}
                      testID={`round-${round.number}`}
                    />
                    {/* A finished round is frozen (#75 409s it), so it gets no affordance at all
                        — and says why, rather than leaving the host hunting for the missing one. */}
                    {guessingAt <= now ? (
                      <Label testID={`round-${round.number}-closed`}>Closed — this round is over</Label>
                    ) : (
                      isHost && (
                        <TapeButton
                          title={`Edit round ${round.number}`}
                          variant="secondary"
                          onPress={() =>
                            setDraft({
                              original: round,
                              theme: round.theme ?? '',
                              subtitle: round.subtitle ?? '',
                              submissionDeadline: submissionAt,
                              guessingDeadline: guessingAt,
                              canMoveSubmission: submissionAt > now,
                            })
                          }
                        />
                      )
                    )}
                  </>
                )}
              </JCard>
            );
          })}
        </ScrollView>
      </Screen>
    </ResourceGate>
  );
}
