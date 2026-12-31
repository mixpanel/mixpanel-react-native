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

  const useQueue = (token, queue) => {
    MixpanelQueueManager.getQueue.mockImplementation((t, type) =>
      t === token && type === MixpanelType.EVENTS ? [...queue] : []
    );
    MixpanelQueueManager.spliceQueue.mockImplementation(
      async (t, type, start, count) => {
        queue.splice(start, count);
      }
    );
  };

  it("aborts a request that never settles without retrying, and the next flush sends the batch", async () => {
    const token = "hanging-token";
    const queue = [{ event: "stuck" }];
    useQueue(token, queue);
    global.fetch = hangingFetch();

    await MixpanelCore().flush(token);
    await jest.advanceTimersByTimeAsync(5 * 60000);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(true);
    // No retries after the abort.
    await jest.advanceTimersByTimeAsync(10 * 60000);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(1);

    global.fetch = jest.fn(async () => okResponse());
    await MixpanelCore().flush(token);
    await jest.advanceTimersByTimeAsync(0);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(0);
  });

  it("lets a slow request finish when it takes longer than a minute", async () => {
    const token = "slow-token";
    const queue = [{ event: "slow" }];
    useQueue(token, queue);
    global.fetch = jest.fn(
      (url, options) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve(okResponse()), 70000);
          options.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          });
        })
    );

    await MixpanelCore().flush(token);
    await jest.advanceTimersByTimeAsync(70000);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    expect(queue).toHaveLength(0);
  });

  it("doesn't hold the flush when the queue's storage write never settles", async () => {
    const token = "hung-storage-token";
    const queue = [{ event: "first" }];
    MixpanelQueueManager.getQueue.mockImplementation((t, type) =>
      t === token && type === MixpanelType.EVENTS ? [...queue] : []
    );
    // The first write hangs; the in-memory splice still happens.
    MixpanelQueueManager.spliceQueue
      .mockImplementationOnce((t, type, start, count) => {
        queue.splice(start, count);
        return new Promise(() => {});
      })
      .mockImplementation(async (t, type, start, count) => {
        queue.splice(start, count);
      });
    global.fetch = jest.fn(async () => okResponse());

    await MixpanelCore().flush(token);
    await jest.advanceTimersByTimeAsync(5000);
    expect(queue).toHaveLength(0);

    queue.push({ event: "second" });
    await MixpanelCore().flush(token);
    await jest.advanceTimersByTimeAsync(0);
    expect(global.fetch).toHaveBeenCalledTimes(2);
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
