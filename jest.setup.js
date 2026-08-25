/* eslint-env jest */

jest.mock('react-native-keychain', () => {
  const store = new Map();
  return {
    setGenericPassword: jest.fn(async (username, password, options = {}) => {
      store.set(options.service || 'default', { username, password });
      return { service: options.service || 'default', storage: 'mock' };
    }),
    getGenericPassword: jest.fn(async (options = {}) => {
      return store.get(options.service || 'default') || false;
    }),
    resetGenericPassword: jest.fn(async (options = {}) => {
      store.delete(options.service || 'default');
      return true;
    }),
  };
});

jest.mock('react-native-webrtc', () => ({
  registerGlobals: jest.fn(),
  RTCPeerConnection: jest.fn(),
  RTCIceCandidate: jest.fn(),
  RTCSessionDescription: jest.fn(),
  RTCView: 'RTCView',
  mediaDevices: { getUserMedia: jest.fn() },
}));

jest.mock('@dr.pogodin/react-native-fs', () => ({
  CachesDirectoryPath: '/tmp',
  DocumentDirectoryPath: '/tmp',
  exists: jest.fn(async () => false),
  unlink: jest.fn(async () => {}),
  writeFile: jest.fn(async () => {}),
  readFile: jest.fn(async () => ''),
  mkdir: jest.fn(async () => {}),
  copyFile: jest.fn(async () => {}),
  appendFile: jest.fn(async () => {}),
  downloadFile: jest.fn(() => ({ promise: Promise.resolve({ statusCode: 200 }) })),
}));

jest.mock('react-native-video', () => {
  const React = require('react');
  return { __esModule: true, default: () => React.createElement('Video') };
});

jest.mock('react-native-file-viewer', () => ({
  __esModule: true,
  default: { open: jest.fn(async () => {}) },
}));

jest.mock('react-native-image-picker', () => ({
  launchCamera: jest.fn(),
  launchImageLibrary: jest.fn(),
}));

jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(),
  keepLocalCopy: jest.fn(),
  types: { allFiles: 'allFiles' },
  errorCodes: { OPERATION_CANCELED: 'OPERATION_CANCELED' },
  isErrorWithCode: () => false,
}));

jest.mock('socket.io-client', () => ({
  io: jest.fn(() => ({
    on: jest.fn(),
    emit: jest.fn(),
    connect: jest.fn(),
    disconnect: jest.fn(),
    removeAllListeners: jest.fn(),
    connected: false,
    auth: {},
    timeout: jest.fn().mockReturnThis(),
  })),
}));
