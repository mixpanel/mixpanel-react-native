// Uses the real MixpanelConfig (main.test.js mocks it) to check which
// serverURL JavaScript mode ends up with after init().

const EU = "https://api-eu.mixpanel.com";
const US = "https://api.mixpanel.com";

const createStorage = () => {
  const items = new Map();
  return {
    getItem: async (key) => (items.has(key) ? items.get(key) : null),
    setItem: async (key, value) => {
      items.set(key, value);
    },
    removeItem: async (key) => {
      items.delete(key);
    },
  };
};

// The SDK starts a flush timer, so use fake timers and fresh modules per test.
beforeEach(() => {
  jest.resetModules();
  jest.useFakeTimers();
  global.fetch = jest.fn(async () => ({status: 200, json: async () => 1}));
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

let token = 0;
const setup = () => {
  const {Mixpanel} = require("mixpanel-react-native");
  const {MixpanelConfig} = require("mixpanel-react-native/javascript/mixpanel-config");
  const projectToken = `server-url-token-${++token}`;
  const mixpanel = new Mixpanel(projectToken, false, false, createStorage());
  const serverURL = () => MixpanelConfig.getInstance().getServerURL(projectToken);
  return {mixpanel, serverURL};
};

describe("serverURL in JavaScript mode", () => {
  it("keeps a serverURL set before init() when opted out by default", async () => {
    const {mixpanel, serverURL} = setup();
    mixpanel.setServerURL(EU);
    await mixpanel.init(true);
    expect(serverURL()).toBe(EU);
  });

  it("keeps a serverURL set before init() when opted in", async () => {
    const {mixpanel, serverURL} = setup();
    mixpanel.setServerURL(EU);
    await mixpanel.init(false);
    expect(serverURL()).toBe(EU);
  });

  it("uses the serverURL passed to init() when opted out by default", async () => {
    const {mixpanel, serverURL} = setup();
    await mixpanel.init(true, {}, EU);
    expect(serverURL()).toBe(EU);
  });

  it("falls back to the US host when no serverURL is set", async () => {
    const {mixpanel, serverURL} = setup();
    await mixpanel.init(false);
    expect(serverURL()).toBe(US);
  });
});
