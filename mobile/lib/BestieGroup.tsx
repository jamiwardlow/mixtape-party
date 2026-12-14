import { Avatar } from './Avatar';
import { PlayerLink } from './PlayerLink';
import { nameOf } from './rounds';
import { BodyText, Label, LeaderboardRow } from './ui';

export interface Bestie {
  accountId: string;
  displayName: string | null;
  avatarUrl?: string | null;
  count: number;
}

export function BestieGroup({ caption, besties }: { caption: string; besties: Bestie[] }) {
  return (
    <>
      <Label>{caption}</Label>
      {besties.length === 0 && <BodyText>No correct guesses yet</BodyText>}
      {besties.map((b) => (
        <PlayerLink key={b.accountId} accountId={b.accountId}>
          <LeaderboardRow name={nameOf(b)} points={b.count} avatar={<Avatar size={28} label="" url={b.avatarUrl} initial={nameOf(b)[0]} />} />
        </PlayerLink>
      ))}
    </>
  );
}
