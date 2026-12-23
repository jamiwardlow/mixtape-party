import * as Linking from 'expo-linking';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { Avatar } from '../../../lib/Avatar';
import { ResourceGate, useApi, useResource } from '../../../lib/client';
import { PlayerLink } from '../../../lib/PlayerLink';
import { hasSubmitted, nameOf, nextStep, seasonEntry, submissionMark, type Player, type RoundSummary, type SeasonResult } from '../../../lib/rounds';
import { useSession } from '../../../lib/session';
import { useTheme } from '../../../lib/theme';
import { StandingRows, WinnersRow } from '../../../lib/Standings';
import {
  BodyText,
  HandText,
  JCard,
  Label,
  Screen,
  Sprocket,
  TapeButton,
  focusRing,
  type WebState,
  Subtitle,
} from '../../../lib/ui';
import { DeadlineRows } from '../../../lib/deadlines';

/** One round of the season, as `GET /leagues/:leagueId/overview` describes it. */
interface OverviewRound extends RoundSummary {
  isCurrent: boolean;
}

interface Overview extends SeasonResult {
  league: SeasonResult['league'] & {
    seasonLength: number;
    inviteCode: string;
    isHost: boolean;
  };
  host: Player;
  members: Array<Player & { joinedAt: string }>;
  /** Host only (#272): players the invite link refuses. */
  blocked?: Player[];
  scoredRoundCount: number;
  rounds: OverviewRound[];
}

/** Quiet link at the end of the page; one tap opens an inline confirm card (#183). The host deletes, a player leaves. */
function ExitLeague({ verb, name, body, onConfirm }: { verb: 'Delete' | 'Leave'; name: string; body: string; onConfirm: () => void }) {
  const t = useTheme();
  const [confirming, setConfirming] = useState(false);
  return (
    <View style={{ gap: 12, marginTop: 12 }}>
      <View style={{ borderTopWidth: 2, borderStyle: 'dashed', borderColor: t.ink, opacity: 0.25 }} />
      {confirming ? (
        <JCard>
          <HandText>{verb} "{name}"?</HandText>
          <BodyText>{body}</BodyText>
          <View style={styles.inline}>
            <TapeButton title={verb === 'Delete' ? 'Keep it' : 'Stay'} variant="secondary" onPress={() => setConfirming(false)} />
            <TapeButton title={verb} variant="danger" onPress={onConfirm} />
          </View>
        </JCard>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${verb} season`}
          onPress={() => setConfirming(true)}
          style={({ focused }: WebState) => [
            { minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 8 },
            focusRing(t, focused),
          ]}
        >
          <Text style={{ color: t.ink, opacity: 0.75, fontFamily: t.font.body, fontSize: 14, textDecorationLine: 'underline' }}>
            {verb} season
          </Text>
        </Pressable>
      )}
    </View>
  );
}

export default function LeagueOverview() {
  const { leagueId } = useLocalSearchParams<{ leagueId: string }>();
  const { profile } = useSession();
  const api = useApi();
  // Refetches on every focus: coming back from submit leaves this screen mounted, so it'd show stale state.
  const { data: overview, error, reload } = useResource<Overview>(`/leagues/${leagueId}/overview`, 'Could not load this season');

  if (!overview) {
    return (
      <ResourceGate label="Season" error={error} ready={false}>
        {null}
      </ResourceGate>
    );
  }

  const { league, members, standings, scoredRoundCount, winners, rounds } = overview;
  // The API marks exactly one round current, and keeps marking the last one between seasons.
  const current = rounds.find((round) => round.isCurrent);
  const step = current && nextStep(current, hasSubmitted(current, profile?.id), current.guessedPlayers.some((g) => g.accountId === profile?.id));

  return (
    <Screen label={league.name} wide back={{ label: 'Back to home', onPress: () => router.replace('/home') }}>
      <ScrollView style={{ margin: -6 }} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, padding: 6 }} showsVerticalScrollIndicator={false}>
        <View style={styles.cols}>
        <View style={styles.col}>
        <JCard>
          <Label testID="season-progress">
            {league.concluded ? 'Season complete' : `Round ${current?.number ?? 1} of ${league.seasonLength}`}
          </Label>
          {league.concluded && (
            <TapeButton
              title="Season wrap-up"
              onPress={() => router.push({ pathname: '/league/[leagueId]/final', params: { leagueId: league.id } })}
            />
          )}
          {league.concluded && <WinnersRow winners={winners} />}
        </JCard>

        {current && (
          <JCard>
            <HandText testID="current-round-heading">{`Round ${current.number}`}</HandText>
            {current.theme ? (
              <BodyText>{current.theme}</BodyText>
            ) : (
              <Label>{league.isHost ? 'Set a theme' : 'Theme not set yet'}</Label>
            )}
            <Subtitle>{current.subtitle}</Subtitle>
            <DeadlineRows
              submissionDeadline={new Date(current.submissionDeadline)}
              guessingDeadline={new Date(current.guessingDeadline)}
              testID="current-round"
            />
            {step && <TapeButton title={step.label} onPress={() => router.push(step.href)} />}
          </JCard>
        )}

        <JCard>
          <HandText>Standings</HandText>
          {/* A table of zeroes reads as a result. Nothing has been scored, so say that instead. */}
          {scoredRoundCount === 0 && !league.concluded ? (
            <Label>No rounds have been scored yet.</Label>
          ) : (
            <>
              {/* Mid-season standings are a snapshot; say what they count so nobody reads them as final. */}
              <Label testID="standings-caption">
                {league.concluded ? 'Final standings' : `After ${scoredRoundCount} of ${league.seasonLength} rounds`}
              </Label>
              <StandingRows standings={standings} />
            </>
          )}
        </JCard>

        </View>
        <View style={styles.col}>
        <JCard>
          <HandText>Players</HandText>
          {current && (
            <Label testID="submitted-count">{`${current.submittedCount} of ${members.length} submitted`}</Label>
          )}
          {members.map((member) => {
            const mark = current && submissionMark(current, member.accountId);
            const guessed = current?.guessedPlayers.some((g) => g.accountId === member.accountId);
            return (
              <View key={member.accountId} testID={`roster-${member.accountId}`} style={styles.row}>
                <View style={styles.inline}>
                  <PlayerLink accountId={member.accountId} removeFrom={league.isHost && member.accountId !== overview.host.accountId ? league.id : undefined}>
                    <View style={styles.inline}>
                      <Avatar size={28} label="" url={member.avatarUrl} initial={nameOf(member)[0]} />
                      <BodyText>{nameOf(member)}</BodyText>
                    </View>
                  </PlayerLink>
                  {member.accountId === overview.host.accountId && <Label>host</Label>}
                </View>
                <View style={styles.inline}>
                  {mark && <Label>{mark}</Label>}
                  {guessed && <Label>Guessed</Label>}
                </View>
              </View>
            );
          })}
        </JCard>
        </View>
        </View>

        <Sprocket />
        <HandText>The season</HandText>
        {/* Current and upcoming rounds in order, then past rounds newest first. */}
        {[...rounds.filter((r) => r.phase !== 'results'), ...rounds.filter((r) => r.phase === 'results').reverse()].map((round) => {
          const entry = seasonEntry(round);
          return (
            <JCard key={round.id}>
              <HandText>{`Round ${round.number}`}</HandText>
              {entry === 'see above' ? (
                <Label>In progress — see above</Label>
              ) : (
                <>
                  {round.theme ? (
                    <BodyText>{round.theme}</BodyText>
                  ) : (
                    <Label>{league.isHost ? 'Set a theme' : 'Theme not set yet'}</Label>
                  )}
                  <Subtitle>{round.subtitle}</Subtitle>
                  {entry === 'details' && (
                    <DeadlineRows
                      submissionDeadline={new Date(round.submissionDeadline)}
                      guessingDeadline={new Date(round.guessingDeadline)}
                      testID={`round-${round.number}`}
                    />
                  )}
                  {entry === 'no tracks' && <Label>No tracks were submitted</Label>}
                  {entry === 'results' && (
                    <TapeButton
                      title={`Round ${round.number} results`}
                      variant="secondary"
                      onPress={() => router.push({ pathname: '/round/[roundId]/results', params: { roundId: round.id } })}
                    />
                  )}
                </>
              )}
            </JCard>
          );
        })}

        <Sprocket />
        <JCard>
          <BodyText>Invite code: {league.inviteCode}</BodyText>
          <TapeButton
            title="Share invite"
            onPress={() =>
              Share.share({
                message: `Join my Mixtape Party! ${Linking.createURL(`join/${league.inviteCode}`)}`,
              })
            }
          />
        </JCard>

        {/* schedule.tsx already refuses a non-host its edit buttons; the way in should agree. */}
        {league.isHost && (
          <TapeButton
            title="Edit the season schedule"
            variant="secondary"
            onPress={() =>
              router.push({ pathname: '/league/[leagueId]/schedule', params: { leagueId: league.id } })
            }
          />
        )}

        {overview.blocked && overview.blocked.length > 0 && (
          <JCard>
            <HandText>Blocked</HandText>
            <BodyText>The invite link won't let these players back in.</BodyText>
            {overview.blocked.map((player) => (
              <View key={player.accountId} style={styles.row}>
                <BodyText>{nameOf(player)}</BodyText>
                <TapeButton
                  title="Unblock"
                  variant="secondary"
                  onPress={async () => {
                    if ((await api(`/leagues/${league.id}/blocked/${player.accountId}`, { method: 'DELETE' })).ok) reload();
                  }}
                />
              </View>
            ))}
          </JCard>
        )}

        {league.isHost ? (
          <ExitLeague
            verb="Delete"
            name={league.name}
            body={`${rounds.length} ${rounds.length === 1 ? 'round' : 'rounds'} and all submissions go with it. This can't be undone.`}
            onConfirm={async () => {
              if ((await api(`/leagues/${league.id}`, { method: 'DELETE' })).ok) router.replace('/home');
            }}
          />
        ) : profile && (
          <ExitLeague
            verb="Leave"
            name={league.name}
            body="Your tracks and guesses from finished rounds stay; any in the current round are removed. You can rejoin with the invite link and pick up where you left off."
            onConfirm={async () => {
              if ((await api(`/leagues/${league.id}/members/${profile.id}`, { method: 'DELETE' })).ok) router.replace('/home');
            }}
          />
        )}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  cols: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  // flexShrink: on a 320pt screen (iPhone mini, Display Zoom) the basis is wider than the screen.
  col: { flexGrow: 1, flexShrink: 1, flexBasis: 320, gap: 12 },
  // flexWrap: a long name drops the marks to the next line instead of pushing them off a narrow screen.
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
});
