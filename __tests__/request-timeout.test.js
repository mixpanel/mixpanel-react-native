import { MixpanelType } from "mixpanel-react-native/javascript/mixpanel-constants";

jest.mock("mixpanel-react-native/javascript/mixpanel-queue", () => ({
  MixpanelQueueManager: {
    initialize: jest.fn(),
    enqueue: jest.fn(),
    getQueue: jest.fn(),
    spliceQueue: jest.fn(),
    clearQueue: jest.fn(),
  },
}));

jest.mock("mixpanel-react-native/javascript/mixpanel-persistent", () => ({
  MixpanelPersistent: {
    getInstance: jest.fn().mockReturnValue({
      getOptedOut: jest.fn().mockReturnValue(false),
    }),
  },
}));

jest.mock("mixpanel-react-native/javascript/mixpanel-config", () => ({
  MixpanelConfig: {
    getInstance: jest.fn().mockReturnValue({
      getFlushInterval: jest.fn().mockReturnValue(10000),
      getFlushBatchSize: jest.fn().mockReturnValue(50),
      getServerURL: jest.fn().mockReturnValue("https://api.example.com"),
      getUseIpAddressForGeolocation: jest.fn().mockReturnValue(true),
    }),
  },
}));

jest.mock("mixpanel-react-native/javascript/mixpanel-logger", () => ({
  MixpanelLogger: {
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const {
  MixpanelCore,
} = require("mixpanel-react-native/javascript/mixpanel-core");
const {
  MixpanelNetwork,
} = require("mixpanel-react-native/javascript/mixpanel-network");
const {
  MixpanelQueueManager,
} = require("mixpanel-react-native/javascript/mixpanel-queue");

const okResponse = () => ({ status: 200, json: async () => 1 });

// Never settles unless the request is aborted, like a stalled connection.
const hangingFetch = () =>
  jest.fn(
    (url, options) =>
      new Promise((resolve, reject) => {
        options.signal?.addEventListener("abort", () => {
          const error = new Error("Aborted");
          error.name = "AbortError";
          reject(error);
        });
      })
  );

describe("request timeout", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  it("aborts a request that never settles, and the next flush sends the batch after the retries", async () => {
    const token = "hanging-token";
    const queue = [{ event: "stuck" }];
    MixpanelQueueManager.getQueue.mockImplementation((t, type) =>
      t === token && type === MixpanelType.EVENTS ? [...queue] : []
    );
    MixpanelQueueManager.spliceQueue.mockImplementation(
      async (t, type, start, count) => {
        queue.splice(start, count);
      }
    );
    global.fetch = hangingFetch();

    await MixpanelCore().flush(token);
    // 6 attempts of 60s each, plus 2 + 4 + 8 + 16 + 32s of backoff.
    await jest.advanceTimersByTimeAsync(6 * 60000 + 62000);
    expect(global.fetch).toHaveBeenCalledTimes(6);
    expect(queue).toHaveLength(1);

    global.fetch = jest.fn(async () => okResponse());
    await MixpanelCore().flush(token);
    await jest.advanceTimersByTimeAsync(0);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(0);
  });

  it("clears the timer after a normal response, so no abort fires later", async () => {
    global.fetch = jest.fn(async () => okResponse());

    await MixpanelNetwork.sendRequest({
      token: "ok-token",
      endpoint: MixpanelType.EVENTS,
      data: [{ event: "ok" }],
      serverURL: "https://api.example.com",
      useIPAddressForGeoLocation: true,
    });

    const { signal } = global.fetch.mock.calls[0][1];
    expect(signal).toBeDefined();
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(60000);
    expect(signal.aborted).toBe(false);
  });
});
