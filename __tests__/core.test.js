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
      getOptedOut: jest.fn(),
    }),
  },
}));

jest.mock("mixpanel-react-native/javascript/mixpanel-network", () => ({
  MixpanelNetwork: {
    sendRequest: jest.fn(),
  },
}));

jest.mock("mixpanel-react-native/javascript/mixpanel-config", () => ({
  MixpanelConfig: {
    getInstance: jest.fn().mockReturnValue({
      getFlushInterval: jest.fn().mockReturnValue(1000),
      getFlushBatchSize: jest.fn().mockReturnValue(50),
      getServerURL: jest.fn(),
      getUseIpAddressForGeolocation: jest.fn(),
    }),
  },
}));

jest.mock("mixpanel-react-native/javascript/mixpanel-logger", () => ({
  MixpanelLogger: {
    log: jest.fn(),
    error: jest.fn(),
  },
}));

const {
  MixpanelCore,
} = require("mixpanel-react-native/javascript/mixpanel-core");

const {
  MixpanelQueueManager,
} = require("mixpanel-react-native/javascript/mixpanel-queue");

const {
  MixpanelPersistent,
} = require("mixpanel-react-native/javascript/mixpanel-persistent");

const {
  MixpanelNetwork,
} = require("mixpanel-react-native/javascript/mixpanel-network");

describe("MixpanelQueueManager", () => {
  let mixpanelPersistent;
  const token = "test-token";
  const type = MixpanelType.EVENTS;
  const data = { event: "testEvent" };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.isolateModules(() => {
      MixpanelPersistent.getInstance().getOptedOut.mockReturnValue(false);
      MixpanelQueueManager.getQueue.mockReturnValue([]);
    });
  });

  it("initializes the Mixpanel queue for events", async () => {
    await MixpanelCore().initialize(token);
    expect(MixpanelQueueManager.initialize).toHaveBeenCalledWith(
      token,
      expect.any(String)
    );
  });

  it("adds data to the Mixpanel queue if not opted out and data is valid", async () => {
    MixpanelPersistent.getInstance().getOptedOut.mockReturnValueOnce(false);
    await MixpanelCore().addToMixpanelQueue(token, type, data);
    expect(MixpanelQueueManager.enqueue).toHaveBeenCalledWith(
      token,
      type,
      expect.any(Object)
    );
  });

  it("do not add data to the Mixpanel queue if opted out", async () => {
    MixpanelPersistent.getInstance().getOptedOut.mockReturnValueOnce(true);
    await MixpanelCore().addToMixpanelQueue(token, type, data);
    expect(MixpanelQueueManager.enqueue).toHaveBeenCalledTimes(0);
  });

  it("do not add data to the Mixpanel queue if data is not valid", async () => {
    MixpanelPersistent.getInstance().getOptedOut.mockReturnValueOnce(false);
    // mock JSON.stringify to throw an error
    jest.spyOn(JSON, "stringify").mockImplementationOnce(() => {
      throw new Error("mock error");
    });
    await MixpanelCore().addToMixpanelQueue(token, type, data);
    expect(MixpanelQueueManager.enqueue).toHaveBeenCalledTimes(0);
  });

  it("flushes the queue", async () => {
    MixpanelPersistent.getInstance().getOptedOut.mockReturnValueOnce(false);
    MixpanelQueueManager.getQueue.mockImplementation((token, type) => {
      return [data];
    });
    await MixpanelCore().flush(token);
    expect(MixpanelNetwork.sendRequest).toHaveBeenCalled();
  });

  it("do not flush the queue if opted out", async () => {
    MixpanelPersistent.getInstance().getOptedOut.mockReturnValueOnce(true);
    MixpanelQueueManager.getQueue.mockImplementation((token, type) => {
      return [data];
    });
    await MixpanelCore().flush(token);
    expect(MixpanelNetwork.sendRequest).toHaveBeenCalledTimes(0);
  });

  it("not flushes the queue if there is no data", async () => {
    MixpanelPersistent.getInstance().getOptedOut.mockReturnValueOnce(false);
    MixpanelQueueManager.getQueue.mockImplementation((token, type) => {
      return [];
    });
    await MixpanelCore().flush(token);
    expect(MixpanelNetwork.sendRequest).toHaveBeenCalledTimes(0);
  });

  describe("while a request is pending", () => {
    let queue;
    let queueToken;
    let settleRequest;
    const eventSends = () =>
      MixpanelNetwork.sendRequest.mock.calls.filter(
        ([args]) =>
          args.token === queueToken && args.endpoint === MixpanelType.EVENTS
      );
    const settle = async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };

    beforeEach(() => {
      queue = [{ event: "first" }];
      // Only this token's events queue has data, so the request we hold
      // pending is the one for /track/.
      MixpanelQueueManager.getQueue.mockImplementation((t, ty) =>
        t === queueToken && ty === MixpanelType.EVENTS ? [...queue] : []
      );
      MixpanelQueueManager.spliceQueue.mockImplementation(
        async (t, ty, start, count) => {
          queue.splice(start, count);
        }
      );
      MixpanelNetwork.sendRequest.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settleRequest = { resolve, reject };
          })
      );
    });

    it("does not resend the batch from another instance, and flushes again once it settles", async () => {
      queueToken = "pending-two-instances";

      await MixpanelCore().flush(queueToken);
      await MixpanelCore().flush(queueToken);
      expect(eventSends()).toHaveLength(1);

      settleRequest.resolve();
      await settle();
      expect(queue).toHaveLength(0);

      queue.push({ event: "second" });
      await MixpanelCore().flush(queueToken);
      await settle();
      expect(eventSends()).toHaveLength(2);
      expect(eventSends()[1][0].data).toEqual([{ event: "second" }]);
      expect(queue).toHaveLength(0);
    });

    it("does not resend the batch when flush() runs during a timer flush, and retries after an error", async () => {
      queueToken = "pending-timer-flush";
      jest.useFakeTimers();
      try {
        const core = MixpanelCore();
        core.startProcessingQueue(queueToken);
        jest.advanceTimersByTime(1000);
        await settle();
        expect(eventSends()).toHaveLength(1);

        await core.flush(queueToken);
        expect(eventSends()).toHaveLength(1);

        settleRequest.reject({ code: 500 });
        await settle();
        expect(queue).toHaveLength(1);

        await core.flush(queueToken);
        await settle();
        expect(eventSends()).toHaveLength(2);
        expect(queue).toHaveLength(0);
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });
  });
});
