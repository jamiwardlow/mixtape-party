import { fetchApi } from '../api';
import { installGlobalErrorReporter, reportError } from '../crashReport';

jest.mock('../api', () => ({ fetchApi: jest.fn(() => Promise.resolve()) }));
const fetchMock = fetchApi as jest.Mock;

beforeEach(() => fetchMock.mockClear());

it('posts the error to /client-errors and swallows a failed send', async () => {
  fetchMock.mockReturnValueOnce(Promise.reject(new Error('offline')));
  reportError(new Error('boom'), { route: '/home' });
  expect(fetchMock).toHaveBeenCalledWith('/client-errors', {
    method: 'POST',
    body: expect.objectContaining({ message: 'boom', route: '/home', stack: expect.any(String) }),
  });
  await Promise.resolve(); // the rejection is caught, so the test does not fail on it
});

it('reports fatal global errors, then still hands them to the previous handler', () => {
  const previous = jest.fn();
  ErrorUtils.setGlobalHandler(previous);
  installGlobalErrorReporter();
  const err = new Error('kaboom');

  ErrorUtils.getGlobalHandler()(err, true);

  expect(fetchMock.mock.calls[0][1].body).toMatchObject({ message: 'kaboom', fatal: true });
  expect(previous).toHaveBeenCalledWith(err, true);
});
