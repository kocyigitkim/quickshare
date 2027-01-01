/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
// Rendering the app must not start network discovery or open native sockets.
jest.mock('../src/services/filePicker', () => ({ pickFiles: jest.fn() }));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('react-native-camera-kit', () => ({ Camera: 'Camera' }));
jest.mock('../src/services/appState', () => ({
  ensureStarted: jest.fn(async () => {}),
  discovery: {},
  pairingManager: {},
}));

import App from '../App';

test('renders the initial route', async () => {
  jest.useFakeTimers();
  let view: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await ReactTestRenderer.act(async () => {
      view = ReactTestRenderer.create(<App />);
    });
    expect(view!.toJSON()).not.toBeNull();
  } finally {
    await ReactTestRenderer.act(async () => view?.unmount());
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});
