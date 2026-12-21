import { fireEvent, render, screen } from '@testing-library/react-native';
import { Reactions } from '../Reactions';

it('long-pressing a reaction lists who used it, you first', async () => {
  const onToggle = jest.fn();
  await render(
    <Reactions
      onToggle={onToggle}
      reactions={[{ emoji: '❤️', count: 2, mine: true, reactors: [{ accountId: 'k', displayName: 'Krissy' }] }]}
    />,
  );
  await fireEvent(screen.getByText('❤️ 2 ✓'), 'longPress');
  expect(screen.getByText('You')).toBeTruthy();
  expect(screen.getByText('Krissy')).toBeTruthy();
  expect(onToggle).not.toHaveBeenCalled();
});
