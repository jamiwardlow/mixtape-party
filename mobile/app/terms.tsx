import { CONTACT_EMAIL, LegalPage } from '../lib/legal';

export default function Terms() {
  return (
    <LegalPage
      label="Terms of Use"
      sections={[
        {
          title: 'The deal',
          body: ['By using Mixtape Party you agree to these terms. If you don’t, please don’t use it.'],
        },
        {
          title: 'Your account',
          body: ['Keep your sign-in details to yourself. You’re responsible for what happens under your account.'],
        },
        {
          title: 'Be good to your league',
          body: [
            'No harassment, hate, or anything illegal in names, photos or comments.',
            'Only submit music links you’re allowed to share. Tracks play from their own services (YouTube Music, Bandcamp); we don’t host the music. Apple Music is used to find songs and to add a playlist to your own library, and you need your own Apple Music subscription for that.',
            'Saving a playlist to YouTube uses YouTube API Services, so the YouTube Terms of Service (youtube.com/t/terms) also apply to that.',
            'We may remove content or accounts that break these rules.',
          ],
        },
        {
          title: 'Your content',
          body: [
            'You keep what you post. You let us store and show it to your league so the game works.',
          ],
        },
        {
          title: 'Third-party services',
          body: [
            'YouTube Music, Bandcamp and Apple Music are run by other companies, and their terms apply when you use them. Playlists we help you add to your Apple Music library belong to your account, so you can edit or delete them. We aren’t responsible for those services changing or going down.',
          ],
        },
        {
          title: 'No guarantees',
          body: [
            'Mixtape Party is a hobby project provided as is. It may break, change, or go away, and we aren’t liable for losses from using it, to the extent the law allows.',
          ],
        },
        {
          title: 'Contact',
          body: [`Questions? Email ${CONTACT_EMAIL}.`],
        },
      ]}
    />
  );
}
