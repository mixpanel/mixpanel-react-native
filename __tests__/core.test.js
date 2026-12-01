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

  it("initializes the events, user and groups queues", async () => {
    await MixpanelCore().initialize(token);
    expect(MixpanelQueueManager.initialize).toHaveBeenCalledTimes(3);
    expect(MixpanelQueueManager.initialize).toHaveBeenCalledWith(
      token,
      MixpanelType.EVENTS
    );
    expect(MixpanelQueueManager.initialize).toHaveBeenCalledWith(
      token,
      MixpanelType.USER
    );
    expect(MixpanelQueueManager.initialize).toHaveBeenCalledWith(
      token,
      MixpanelType.GROUPS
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
    // The queue is empty again once the batch has been sent
    MixpanelQueueManager.getQueue.mockReturnValueOnce([data]);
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
});

describe("MixpanelCore - sending the queue", () => {
  const token = "test-token";
  const type = MixpanelType.EVENTS;
  let records;

  // Backs the mocked queue manager with an array, so a successful send
  // removes the batch from the queue as the real one does.
  const useQueue = (count) => {
    records = Array.from({ length: count }, (_, i) => ({ event: `event${i}` }));
    MixpanelQueueManager.getQueue.mockImplementation((_token, queueType) =>
      queueType === type ? [...records] : []
    );
    MixpanelQueueManager.spliceQueue.mockImplementation(
      async (_token, _type, start, deleteCount) => {
        records.splice(start, deleteCount);
      }
    );
  };

  const batchesSent = () =>
    MixpanelNetwork.sendRequest.mock.calls.map(([request]) => request.data);

  beforeEach(() => {
    jest.clearAllMocks();
    MixpanelNetwork.sendRequest.mockReset();
    MixpanelQueueManager.getQueue.mockReset();
    MixpanelQueueManager.spliceQueue.mockReset();
    MixpanelPersistent.getInstance().getOptedOut.mockReturnValue(false);
  });

  it("sends the queue in batches until it is empty", async () => {
    useQueue(120);

    await MixpanelCore().flush(token);

    expect(batchesSent().map((batch) => batch.length)).toEqual([50, 50, 20]);
    expect(records).toEqual([]);
  });

  it("does not send a queue again while it is still being sent", async () => {
    useQueue(1);
    let finishSend;
    MixpanelNetwork.sendRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSend = resolve;
      })
    );
    const core = MixpanelCore();

    const first = core.flush(token);
    const second = core.flush(token);
    expect(MixpanelNetwork.sendRequest).toHaveBeenCalledTimes(1);

    finishSend();
    await Promise.all([first, second]);

    expect(MixpanelNetwork.sendRequest).toHaveBeenCalledTimes(1);
    expect(MixpanelQueueManager.spliceQueue).toHaveBeenCalledTimes(1);
    expect(records).toEqual([]);
  });

  it("keeps the queue after a failed send and sends it on the next flush", async () => {
    useQueue(2);
    MixpanelNetwork.sendRequest.mockRejectedValueOnce(
      Object.assign(new Error("HTTP error! status: 503"), { code: 503 })
    );
    const core = MixpanelCore();

    await core.flush(token);
    expect(MixpanelQueueManager.spliceQueue).not.toHaveBeenCalled();
    expect(records).toHaveLength(2);

    await core.flush(token);
    expect(batchesSent()).toHaveLength(2);
    expect(batchesSent()[1]).toHaveLength(2);
    expect(records).toEqual([]);
  });

  it("drops the first record of a batch rejected with 400 and sends the rest", async () => {
    useQueue(3);
    MixpanelNetwork.sendRequest.mockRejectedValueOnce(
      Object.assign(new Error("HTTP error! status: 400"), { code: 400 })
    );

    await MixpanelCore().flush(token);

    expect(MixpanelQueueManager.spliceQueue).toHaveBeenNthCalledWith(1, token, type, 0, 1);
    expect(batchesSent()[1]).toEqual([{ event: "event1" }, { event: "event2" }]);
    expect(MixpanelQueueManager.spliceQueue).toHaveBeenNthCalledWith(2, token, type, 0, 2);
    expect(records).toEqual([]);
  });
});
