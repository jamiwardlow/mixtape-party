import { CONTACT_EMAIL, LegalPage } from '../lib/legal';

export default function Privacy() {
  return (
    <LegalPage
      label="Privacy Policy"
      sections={[
        {
          title: 'The short version',
          body: [
            'Mixtape Party is a game for friends. We collect what the game needs to run, we don’t sell it, and we don’t show ads.',
          ],
        },
        {
          title: 'What we collect',
          body: [
            'Your email address, and a password (stored hashed) if you sign up with one.',
            'Your display name and profile photo, if you add them. Your season sees these on rosters, guesses and results.',
            'Your Expo push token, if you allow notifications, so we can send round reminders.',
            'What you do in the game: the tracks you submit, your guesses, comments and reactions, and your favorites.',
            'If you link Apple Music, your Apple Music account stays on your device. Mixtape Party never sees or stores your Music User Token.',
          ],
        },
        {
          title: 'Who else handles it',
          body: [
            'Google: if you choose “Continue with Google”, Google tells us your email address and name.',
            'YouTube: if you link YouTube (from “Open my playlist in” or My Account), we ask Google for permission to manage your YouTube account and keep an encrypted token so “Save to my YouTube” can create private playlists of a round’s tracks in your library. We use it only for that, never read anything else from your account, and never share it. Unlink in My Account to delete the token and revoke the permission at Google; you can also revoke it any time at myaccount.google.com/permissions.',
            'Apple: if you choose “Continue with Apple”, Apple tells us your email address (possibly a private relay address) and, the first time, your name.',
            'Resend sends our emails (sign-in links, password resets, reminders).',
            'Expo delivers push notifications to your device.',
            'Neon and Google Cloud host our database and servers.',
            'Apple Music: if you link your account, your device talks to Apple directly to add a playlist to your own library. The access token Apple issues stays on your device and is never sent to our servers. We also search Apple’s public catalog for song matches. Those searches don’t include your account.',
            'We don’t share your data with anyone else.',
          ],
        },
        {
          title: 'YouTube',
          body: [
            'Saving to YouTube uses YouTube API Services. By using it you agree to the YouTube Terms of Service (youtube.com/t/terms), and Google’s Privacy Policy (policies.google.com/privacy) applies to what Google does with your data.',
            'You can remove Mixtape Party’s access to your Google account any time at myaccount.google.com/permissions.',
          ],
        },
        {
          title: 'How we protect your data',
          body: [
            'Sensitive data means your password and, if you link YouTube, the Google access token we hold for you. Passwords are stored only as salted hashes, never in plain text. The YouTube token is encrypted with AES-256-GCM before it is saved, and the encryption key lives in Google Cloud Secret Manager, separate from the database.',
            'All traffic between the app and our servers uses HTTPS (TLS). Our database and server hosts encrypt stored data at rest.',
            'Only the developer who runs Mixtape Party has access to production systems, and only to operate and fix the service. Secrets are kept out of our source code. We use the YouTube token only to create playlists you ask for, and we never use it to read your YouTube data.',
            'Unlinking YouTube, or deleting your account, deletes the stored token.',
          ],
        },
        {
          title: 'Who sees what',
          body: [
            'Players in your seasons see your display name, photo, guesses, comments and reactions. Submissions stay anonymous until results are revealed.',
          ],
        },
        {
          title: 'Your choices',
          body: [
            'Change your name or photo, or turn off push and email notifications, any time from My Account.',
            'You can unlink Apple Music any time from Settings. To revoke the access entirely, go to Settings → Privacy & Security → Media & Apple Music on your iPhone.',
            `You can delete your account from My Account, or see mixtape-party.com/delete-account. Your email, password, name, photo and notification data are removed; your submitted songs and guesses stay in your seasons, no longer linked to you. If you can’t sign in, email ${CONTACT_EMAIL} from the address you signed up with.`,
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
