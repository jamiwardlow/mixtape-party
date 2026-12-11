import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Screen } from '../../lib/ui';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
let mockSession: { token: string | null; profile: { email: string; displayName?: string | null } | null };
jest.mock('../../lib/session', () => ({ useSession: () => mockSession }));

beforeEach(() => jest.clearAllMocks());

it('shows an avatar that opens My Account when signed in', async () => {
  mockSession = { token: 't', profile: { email: 'z@x.com', displayName: 'Ada' } };
  await render(<Screen label="Hi">{null}</Screen>);
  expect(screen.getByText('A')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('My Account'));
  expect(router.push).toHaveBeenCalledWith('/account');
});

it('falls back to the email initial', async () => {
  mockSession = { token: 't', profile: { email: 'zed@x.com', displayName: null } };
  await render(<Screen label="Hi">{null}</Screen>);
  expect(screen.getByText('Z')).toBeTruthy();
});

it('has no avatar on the account screen or when signed out', async () => {
  mockSession = { token: 't', profile: { email: 'a@x.com' } };
  await render(<Screen label="Hi" noAccount>{null}</Screen>);
  expect(screen.queryByLabelText('My Account')).toBeNull();
  mockSession = { token: null, profile: null };
  await render(<Screen label="Hi">{null}</Screen>);
  expect(screen.queryByLabelText('My Account')).toBeNull();
});

it('back chevron uses its label and handler', async () => {
  mockSession = { token: null, profile: null };
  const onPress = jest.fn();
  await render(<Screen label="Hi" back={{ label: 'Back to home', onPress }}>{null}</Screen>);
  fireEvent.press(screen.getByLabelText('Back to home'));
  expect(onPress).toHaveBeenCalled();
});
