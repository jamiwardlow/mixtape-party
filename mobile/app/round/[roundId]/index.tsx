import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { ResourceGate, useResource } from '../../../lib/client';
import { submissionPreviewPath, usePreview } from '../../../lib/preview';
import { guessesLine, nameOf, nextStep, playbackHref, roundStatus, submitterNames, type RoundOverview } from '../../../lib/rounds';
import { BodyText, HandText, JCard, Label, Screen, ServiceBadge, Subtitle, TapeButton, TrackRow } from '../../../lib/ui';
import { DeadlineRows } from '../../../lib/deadlines';

/**
 * The canonical URL for a round, in any phase. Every other round screen is a phase — a link to
 * one is only correct until its deadline passes. This page is the link that keeps working, so it
 * deliberately does not redirect into the phase screen: that would make it a render flash rather
 * than a destination. For a finished round it links to the reveal instead of restating it.
 */
export default function RoundOverview() {
  const { roundId } = useLocalSearchParams<{ roundId: string }>();
  // Refetches on every focus: this screen stays mounted under submit/guess, so a track just sent
  // would otherwise show as missing until a remount.
  const { data: overview, error } = useResource<RoundOverview>(`/rounds/${roundId}/overview`, 'Could not load this round');
  const mine = overview?.round.you.submission;
  const { playingId, toggle } = usePreview(submissionPreviewPath, mine && [mine]);

  if (!overview) {
    return (
      <ResourceGate label="Round" error={error} ready={false}>
        {null}
      </ResourceGate>
    );
  }

  const { leagueId, leagueName, round } = overview;
  const step = nextStep(round, !!round.you.submission, round.you.guessesRemaining === 0);
  const guesses = guessesLine(round);
  const submitted = submitterNames(round);

  return (
    <Screen label={leagueName} back={{ label: `Back to ${leagueName}`, onPress: () => router.push({ pathname: '/league/[leagueId]', params: { leagueId } }) }}>
      <ScrollView style={{ margin: -6 }} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, padding: 6 }} showsVerticalScrollIndicator={false}>
        <JCard>
          <HandText>You</HandText>
          {round.you.submission ? (
            <View style={styles.row}>
              <ServiceBadge service={round.you.submission.service} />
              <TrackRow
                testID="your-submission"
                thumbnailUrl={round.you.submission.thumbnailUrl}
                title={round.you.submission.title}
                artist={round.you.submission.artist}
                href={playbackHref(round.you.submission.playback)}
                playing={playingId === round.you.submission.submissionId}
                onPlay={() => toggle(round.you.submission!.submissionId)}
              />
            </View>
          ) : (
            <BodyText testID="your-submission">You have not submitted a track</BodyText>
          )}
          {guesses && <BodyText testID="your-guesses">{guesses}</BodyText>}
        </JCard>

        <JCard>
          <HandText testID="round-heading">{`Round ${round.number}`}</HandText>
          {round.theme ? <BodyText>{round.theme}</BodyText> : <Label>Theme not set yet</Label>}
          <Subtitle>{round.subtitle}</Subtitle>
          <DeadlineRows
            submissionDeadline={new Date(round.submissionDeadline)}
            guessingDeadline={new Date(round.guessingDeadline)}
            testID="round"
          />
          <Label testID="round-phase">{roundStatus(round.phase)}</Label>
        </JCard>

        <JCard>
          <HandText>Where the round is</HandText>
          <Label testID="submitted-count">
            {`${round.submittedCount} track${round.submittedCount === 1 ? '' : 's'} in`}
          </Label>
          {submitted && (
            <View style={styles.row}>
              <Label>Submitted</Label>
              <Label testID="submitters">{submitted}</Label>
            </View>
          )}
          {round.guessedPlayers.length > 0 && (
            <View style={styles.row}>
              <Label>Finished guessing</Label>
              <Label testID="guessed-players">{round.guessedPlayers.map(nameOf).join(', ')}</Label>
            </View>
          )}
        </JCard>

        {step && <TapeButton title={step.label} onPress={() => router.push(step.href)} />}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
});
