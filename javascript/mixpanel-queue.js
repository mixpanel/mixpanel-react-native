import { MixpanelPersistent } from "./mixpanel-persistent";
import { MixpanelType } from "./mixpanel-constants";

export const MixpanelQueueManager = (() => {
  let _queues = {};
  // Incremented whenever a queue is cleared, so a request that started before
  // the clear can tell that the queue it read from is gone.
  let _generations = {};

  const bumpGeneration = (token, type) => {
    _generations[token] = {
      ..._generations[token],
      [type]: getQueueGeneration(token, type) + 1,
    };
  };

  const getQueueGeneration = (token, type) =>
    (_generations[token] && _generations[token][type]) || 0;
  let mixpanelPersistent;

  const getPersistent = () => {
    if (!mixpanelPersistent) {
      mixpanelPersistent = MixpanelPersistent.getInstance();
    }
    return mixpanelPersistent;
  };

  const initialize = async (token, type) => {
    if (!_queues[token] || !_queues[token][type]) {
      const queue = await getPersistent().loadQueue(token, type);
      _queues[token] = {
        ..._queues[token],
        [type]: queue,
      };
    }
  };

  const updateQueueInStorage = async (token, type) => {
    if (!_queues[token] || !_queues[token][type]) {
      return;
    }
    await getPersistent().saveQueue(token, type, _queues[token][type]);
  };

  const enqueue = async (token, type, data) => {
    if (!_queues[token] || !_queues[token][type]) {
      _queues[token] = {
        ..._queues[token],
        [type]: [],
      };
    }
    _queues[token][type].push(data);
    await updateQueueInStorage(token, type);
  };

  const getQueue = (token, type) => {
    if (
      !_queues[token] ||
      !_queues[token][type] ||
      (type === MixpanelType.USER && !getPersistent().isIdentified(token))
    ) {
      return [];
    }

    return [..._queues[token][type]];
  };

  const spliceQueue = async (token, type, start, deleteCount) => {
    if (!_queues[token] || !_queues[token][type]) {
      return;
    }
    _queues[token][type].splice(start, deleteCount);
    await updateQueueInStorage(token, type);
  };

  const clearQueue = async (token, type) => {
    if (!_queues[token] || !_queues[token][type]) {
      return;
    }
    _queues[token][type] = [];
    bumpGeneration(token, type);
    await updateQueueInStorage(token, type);
  };

  /**
   * Removes all queued USER records for the token, in memory and in storage.
   */
  const clearUserQueue = async (token) => {
    _queues[token] = {
      ..._queues[token],
      [MixpanelType.USER]: [],
    };
    bumpGeneration(token, MixpanelType.USER);
    await getPersistent().saveQueue(token, MixpanelType.USER, []);
  };

  /**
   * Attaches USER queue records that were queued anonymously on this device to
   * the current identity. Records already stamped with a user id are left as
   * they are, so they are only ever sent for the user they were created for.
   * Returns the updated queue (may be unchanged).
   */
  const identifyUserQueue = async (token) => {
    const persistent = getPersistent();
    const distinctId = persistent.getDistinctId(token);
    const deviceId = persistent.getDeviceId(token);
    const userId = persistent.getUserId(token);

    const userQueue = _queues[token]?.[MixpanelType.USER];
    if (!userQueue) return [];

    let changed = false;
    const updatedQueue = userQueue.map(record => {
      const queuedAnonymously =
        record.$user_id == null &&
        (record.$device_id == null || record.$device_id === deviceId);
      if (!queuedAnonymously) {
        return record;
      }
      let updated = record;
      const updateDistinctId = distinctId != null && record.$distinct_id !== distinctId;
      const updateDeviceId = deviceId != null && record.$device_id !== deviceId;
      const updateUserId = userId != null && record.$user_id !== userId;
      // Only update if there is a difference; minimize object copies
      if (updateDistinctId || updateDeviceId || updateUserId) {
        updated = { ...record }; // shallow copy only if needed
        if (updateDistinctId) updated.$distinct_id = distinctId;
        if (updateDeviceId) updated.$device_id = deviceId;
        if (updateUserId) updated.$user_id = userId;
        changed = true;
      }
      return updated;
    });

    if (changed) {
      _queues[token][MixpanelType.USER] = updatedQueue;
      await persistent.saveQueue(token, MixpanelType.USER, updatedQueue);
    }
    return updatedQueue;
  };

  return {
    initialize,
    enqueue,
    getQueue,
    spliceQueue,
    clearQueue,
    clearUserQueue,
    identifyUserQueue,
    getQueueGeneration,
  };
})();
