import * as Linking from 'expo-linking';
import { useState } from 'react';
import { ScrollView, Share, View } from 'react-native';
import { router } from 'expo-router';
import { useApi } from '../lib/client';
import { ThemeIdeas } from '../lib/ThemeIdeas';
import { pickIdeas } from '../lib/themeSuggestions';
import {
  BodyText,
  ErrorNote,
  HandText,
  JCard,
  Chip,
  Label,
  Screen,
  Sprocket,
  TapeButton,
  TapeInput,
} from '../lib/ui';
import { DeadlineRows, TapeDateField } from '../lib/deadlines';
import { SUBTITLE_MAX } from '../lib/rounds';

const DAY_MS = 24 * 60 * 60 * 1000;

// Mirrors MAX_SEASON_LENGTH in `api/src/routes/leagues.ts` -- the preview must not draw rows the
// API would refuse to create.
const MAX_SEASON_LENGTH = 52;

const inDays = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS);

// A week out, on the hour. Round 1's two dates seed the whole season schedule (#74), so the
// form opens on a window that already works instead of on an empty field.
function defaultSubmissionDeadline(): Date {
  const deadline = inDays(new Date(), 7);
  deadline.setMinutes(0, 0, 0);
  return deadline;
}

/**
 * The season the API will derive from round 1's two deadlines and the moment of creation,
 * computed here so the host sees it before they agree to it. With W the gap between the two
 * deadlines and I the gap from `now` to the first submission deadline, round N >= 2 takes
 * submissions for W after round N-1's guessing closes, then guessing for I -- no overlap.
 *
 * Kept in step with the INSERT in `api/src/routes/leagues.ts` by hand: a preview that drifts from
 * the rule is worse than no preview.
 */
function derivedSchedule(now: Date, submissionDeadline: Date, guessingDeadline: Date, rounds: number) {
  const submitMs = guessingDeadline.getTime() - submissionDeadline.getTime();
  // A first deadline already past leaves no interval to copy; the API falls back the same way.
  const guessMs = Math.max(submissionDeadline.getTime() - now.getTime(), submitMs);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_SEASON_LENGTH || submitMs <= 0) return [];
  // Round 1 is the form above; the preview starts at 2.
  return Array.from({ length: rounds - 1 }, (_, i) => {
    const guessingEnd = guessingDeadline.getTime() + (i + 1) * (submitMs + guessMs);
    return {
      number: i + 2,
      submissionDeadline: new Date(guessingEnd - guessMs),
      guessingDeadline: new Date(guessingEnd),
    };
  });
}

export default function CreateLeague() {
  const api = useApi();
  const [name, setName] = useState('');
  const [seasonLength, setSeasonLength] = useState('8');
  const [theme, setTheme] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [laterSubtitles, setLaterSubtitles] = useState<Record<number, string>>({});
  // Themes for rounds 2..N, keyed by round number. Sparse on purpose: a round nobody named stays
  // unthemed, which the schedule screen can fill in later.
  const [laterThemes, setLaterThemes] = useState<Record<number, string>>({});
  // Read once: the API derives the guessing period from it, so a ticking clock would make the
  // preview drift. It is posted as `now` so the saved schedule matches what the host saw.
  const [openedAt] = useState(() => new Date());
  const [submissionDeadline, setSubmissionDeadline] = useState(defaultSubmissionDeadline);
  // null means "derive it" -- the host has not overridden the default week of guessing time.
  const [chosenGuessingDeadline, setChosenGuessingDeadline] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // Both arrive together from POST /leagues; the success screen shares one and links to the other.
  const [created, setCreated] = useState<{
    leagueId: string;
    inviteCode: string;
  } | null>(null);

  const guessingDeadline = chosenGuessingDeadline ?? inDays(submissionDeadline, 7);
  // Rounds 2..N, as the API will derive them.
  const laterRounds = derivedSchedule(openedAt, submissionDeadline, guessingDeadline, Number(seasonLength));

  // Every round's theme as the form holds it now, round 1 first.
  const allThemes = [theme, ...laterRounds.map((r) => laterThemes[r.number] ?? '')];
  // Themes on every round but `number`, so a round's own text does not shuffle its chips.
  const othersThemes = (number: number) => allThemes.filter((t, i) => i !== number - 1 && t.trim());

  // Fills only the blank rounds; anything the host typed stays.
  function surprise() {
    const blanks = allThemes.flatMap((t, i) => (t.trim() ? [] : [i + 1]));
    const ideas = pickIdeas(blanks.length, allThemes);
    blanks.forEach((n, i) => {
      if (!ideas[i]) return;
      if (n === 1) setTheme(ideas[i]);
      else setLaterThemes((prev) => ({ ...prev, [n]: ideas[i] }));
    });
  }

  async function submit() {
    // Number('') is 0 and Number('two') is NaN -- both used to be posted straight through.
    const rounds = Number(seasonLength);
    if (!Number.isInteger(rounds) || rounds < 1) {
      setError('Season length must be a whole number of rounds');
      return;
    }
    // The guessing field's minimumDate is only an affordance -- Android bounds the date dialog
    // but not the time one, and a DOM `min` outside a <form> isn't enforced. Moving the
    // submission deadline past an already-chosen guessing deadline gets past both. The API 400s
    // on the inverted pair; say so here instead of spending a round trip on it.
    if (guessingDeadline <= submissionDeadline) {
      setError('Guessing deadline must be after the submission deadline');
      return;
    }
    setError(null);
    setCreating(true);
    const res = await api<{ leagueId: string; inviteCode: string }>('/leagues', {
      method: 'POST',
      fallback: 'Could not create the season',
      body: {
        name,
        seasonLength: rounds,
        theme,
        // themes[n - 1] is round n's theme; round 1's is the `theme` field above.
        themes: Array.from({ length: rounds }, (_, i) => laterThemes[i + 1] ?? null),
        // Optional note under the theme, same shape: round 1 on its own, the rest parallel to themes.
        subtitle,
        subtitles: Array.from({ length: rounds }, (_, i) => laterSubtitles[i + 1] ?? null),
        submissionDeadline: submissionDeadline.toISOString(),
        guessingDeadline: guessingDeadline.toISOString(),
        now: openedAt.toISOString(),
      },
    });
    setCreating(false);
    if (!res.ok) return setError(res.error);
    setCreated({ leagueId: res.data.leagueId, inviteCode: res.data.inviteCode });
  }

  async function shareInvite() {
    if (!created) return;
    const url = Linking.createURL(`join/${created.inviteCode}`);
    await Share.share({ message: `Join my Mixtape Party! ${url}` });
  }

  if (created) {
    return (
      <Screen label="Season created!">
        <BodyText>Invite code: {created.inviteCode}</BodyText>
        <TapeButton title="Share invite" onPress={shareInvite} />
        <TapeButton
          title="View the schedule"
          onPress={() =>
            router.push({
              pathname: '/league/[leagueId]/schedule',
              params: { leagueId: created.leagueId },
            })
          }
          variant="secondary"
        />
        <TapeButton title="Done" onPress={() => router.replace('/home')} variant="secondary" />
      </Screen>
    );
  }

  return (
    <Screen label="Create a season">
      <ScrollView style={{ margin: -6 }} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, padding: 6 }} showsVerticalScrollIndicator={false}>
        <TapeInput placeholder="Season name" value={name} onChangeText={setName} />
        <TapeInput
          placeholder="Season length (rounds)"
          keyboardType="number-pad"
          value={seasonLength}
          onChangeText={setSeasonLength}
        />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {['4', '8', '12'].map((n) => (
            <Chip key={n} label={`${n} rounds`} selected={seasonLength === n} onPress={() => setSeasonLength(n)} />
          ))}
        </View>
        <Sprocket />
        <TapeButton title="Surprise me with themes" onPress={surprise} />
        <HandText>Round 1</HandText>
        <TapeInput placeholder="Theme" value={theme} onChangeText={setTheme} />
        <ThemeIdeas taken={othersThemes(1)} onPick={setTheme} />
        <TapeInput
          placeholder="Subtitle or note (optional)"
          testID="round-1-subtitle"
          value={subtitle}
          onChangeText={setSubtitle}
          maxLength={SUBTITLE_MAX}
        />
        <TapeDateField
          label="Submission deadline"
          testID="submission-deadline"
          value={submissionDeadline}
          onChange={setSubmissionDeadline}
        />
        <TapeDateField
          label="Guessing deadline"
          testID="guessing-deadline"
          value={guessingDeadline}
          onChange={setChosenGuessingDeadline}
          minimumDate={submissionDeadline}
        />
        {laterRounds.length > 0 && (
          <>
            <Sprocket />
            <HandText>The rest of the season</HandText>
            <Label>
              Each round opens as the one before it closes. You can change any of this
              later.
            </Label>
            {laterRounds.map((round) => (
              <JCard key={round.number}>
                <HandText>Round {round.number}</HandText>
                <TapeInput
                  placeholder="Theme"
                  testID={`preview-round-${round.number}-theme`}
                  value={laterThemes[round.number] ?? ''}
                  onChangeText={(text) => setLaterThemes((prev) => ({ ...prev, [round.number]: text }))}
                />
                <ThemeIdeas
                  taken={othersThemes(round.number)}
                  onPick={(text) => setLaterThemes((prev) => ({ ...prev, [round.number]: text }))}
                />
                <TapeInput
                  placeholder="Subtitle or note (optional)"
                  testID={`preview-round-${round.number}-subtitle`}
                  value={laterSubtitles[round.number] ?? ''}
                  onChangeText={(text) => setLaterSubtitles((prev) => ({ ...prev, [round.number]: text }))}
                  maxLength={SUBTITLE_MAX}
                />
                <DeadlineRows
                  submissionDeadline={round.submissionDeadline}
                  guessingDeadline={round.guessingDeadline}
                  testID={`preview-round-${round.number}`}
                />
              </JCard>
            ))}
          </>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        <TapeButton title={creating ? 'Creating…' : 'Create season'} onPress={submit} disabled={creating} />
        <TapeButton title="Cancel" onPress={() => (router.canGoBack() ? router.back() : router.replace('/home'))} variant="secondary" />
      </ScrollView>
    </Screen>
  );
}
