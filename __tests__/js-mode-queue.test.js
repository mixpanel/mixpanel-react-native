// JavaScript mode (useNative = false) end to end: the real MixpanelMain,
// core, queue manager and persistence over an in-memory storage, with only
// the network mocked.
import { MixpanelType } from "mixpanel-react-native/javascript/mixpanel-constants";

jest.mock("mixpanel-react-native/javascript/mixpanel-network", () => ({
  MixpanelNetwork: {
    sendRequest: jest.fn(),
  },
}));

const token = "test-token";
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const makeStorage = (backing = new Map()) => ({
  getItem: async (key) => (backing.has(key) ? backing.get(key) : null),
  setItem: async (key, value) => {
    backing.set(key, value);
  },
  removeItem: async (key) => {
    backing.delete(key);
  },
});

// A fresh module registry is a fresh app process: the singletons and the
// in-memory queues start over, and only the storage survives.
const launch = async (storage = makeStorage()) => {
  let MixpanelMain;
  let MixpanelNetwork;
  jest.isolateModules(() => {
    MixpanelMain =
      require("mixpanel-react-native/javascript/mixpanel-main").default;
    MixpanelNetwork =
      require("mixpanel-react-native/javascript/mixpanel-network").MixpanelNetwork;
  });

  const sent = [];
  const online = async ({ endpoint, data }) => {
    sent.push(...data.map((record) => ({ endpoint, ...record })));
    return 1;
  };
  const { sendRequest } = MixpanelNetwork;
  sendRequest.mockImplementation(online);

  const main = new MixpanelMain(token, false, storage);
  await main.initialize(token);
  await main.core.initialize(token);

  const networkError = () =>
    Promise.reject(new Error("Network request failed"));
  return {
    main,
    sent,
    sendRequest,
    goOffline: () => sendRequest.mockImplementation(networkError),
    goOnline: () => sendRequest.mockImplementation(online),
  };
};

const peopleUpdates = (sent, operation) =>
  sent.filter(
    (record) => record.endpoint === MixpanelType.USER && record[operation]
  );

const events = (sent) =>
  sent.filter(
    (record) =>
      record.endpoint === MixpanelType.EVENTS && record.event !== "$identify"
  );

describe("JavaScript mode queues", () => {
  beforeEach(() => {
    // Keeps the flush interval from firing on its own.
    jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("sends a people update queued before reset() as the user who made it, not as the next user", async () => {
    const { main, sent } = await launch();

    await main.identify(token, "user-A");
    await main.set(token, { gender: "female" });
    await main.reset(token);
    await main.identify(token, "user-B");
    await main.flush(token);

    const updates = peopleUpdates(sent, "$set").filter(
      (record) => record.$set.gender
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      $distinct_id: "user-A",
      $user_id: "user-A",
    });
  });

  it("keeps the previous user's identity on updates that were waiting for the network", async () => {
    const { main, sent, goOffline, goOnline } = await launch();

    await main.identify(token, "user-A");
    goOffline();
    await main.increment(token, { logins: 1 });
    await main.flush(token);
    expect(peopleUpdates(sent, "$add")).toHaveLength(0);

    await main.reset(token);
    await main.identify(token, "user-B");
    goOnline();
    await main.flush(token);

    const updates = peopleUpdates(sent, "$add");
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      $distinct_id: "user-A",
      $user_id: "user-A",
      $add: { logins: 1 },
    });
  });

  it("moves people updates made while anonymous to the user who then identifies", async () => {
    const { main, sent } = await launch();

    await main.set(token, { plan: "free" });
    await main.flush(token);
    // People updates wait in the queue until there is a user to apply them to
    expect(peopleUpdates(sent, "$set")).toHaveLength(0);

    await main.identify(token, "user-A");
    await main.flush(token);

    const updates = peopleUpdates(sent, "$set").filter(
      (record) => record.$set.plan
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      $distinct_id: "user-A",
      $user_id: "user-A",
    });
  });

  it("sends people updates that were still queued when the app was restarted", async () => {
    const storage = makeStorage();
    const first = await launch(storage);

    await first.main.identify(token, "user-A");
    first.goOffline();
    await first.main.set(token, { gender: "female" });
    await first.main.flush(token);
    expect(peopleUpdates(first.sent, "$set")).toHaveLength(0);

    const second = await launch(storage);
    await second.main.flush(token);

    const updates = peopleUpdates(second.sent, "$set").filter(
      (record) => record.$set.gender
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      $distinct_id: "user-A",
      $user_id: "user-A",
    });
  });

  it("sends a queued increment once when flushes overlap", async () => {
    const { main, sent, sendRequest, goOnline } = await launch();

    await main.identify(token, "user-A");
    await main.increment(token, { logins: 1 });

    // Hold every request until released, as a slow network would
    const online = sendRequest.getMockImplementation();
    const held = [];
    sendRequest.mockImplementation(
      (request) =>
        new Promise((resolve) => {
          held.push(() => resolve(online(request)));
        })
    );

    const flushes = [main.flush(token), main.flush(token)];
    // One request per non-empty queue: events ($identify) and people
    expect(sendRequest).toHaveBeenCalledTimes(2);

    held.forEach((release) => release());
    await Promise.all(flushes);
    goOnline();
    await main.flush(token);

    expect(sendRequest).toHaveBeenCalledTimes(2);
    expect(peopleUpdates(sent, "$add")).toHaveLength(1);
  });

  it("gives every event its own $insert_id", async () => {
    const { main, sent } = await launch();

    await main.track(token, "First Event");
    await main.track(token, "Second Event");
    await main.flush(token);

    const insertIds = events(sent).map((event) => event.properties.$insert_id);
    expect(insertIds).toHaveLength(2);
    insertIds.forEach((insertId) => expect(insertId).toMatch(UUID_V4));
    expect(insertIds[0]).not.toBe(insertIds[1]);
  });
});
