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
