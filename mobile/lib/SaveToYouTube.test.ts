import { youtubePlaylistUrl, youtubeResultMessage } from './SaveToYouTube';

describe('SaveToYouTube helpers', () => {
  it('maps API results to messages, and success to none', () => {
    expect(youtubeResultMessage('ok')).toBeNull();
    expect(youtubeResultMessage(undefined)).toBeNull();
    expect(youtubeResultMessage('cancelled')).toMatch(/nothing was saved/);
    expect(youtubeResultMessage('capped')).toMatch(/tomorrow/);
    expect(youtubeResultMessage('failed')).toMatch(/Try again/);
    expect(youtubeResultMessage('nochannel')).toMatch(/no YouTube channel/);
  });

  it('links the playlist on YouTube Music', () => {
    expect(youtubePlaylistUrl('PL123')).toBe('https://music.youtube.com/playlist?list=PL123');
  });
});
