import { MixpanelQueueManager } from "./mixpanel-queue";
import { MixpanelNetwork } from "./mixpanel-network";
import { SessionMetadata } from "./mixpanel-utils";
import { MixpanelType } from "./mixpanel-constants";
import { MixpanelConfig } from "./mixpanel-config";
import { MixpanelPersistent } from "./mixpanel-persistent";
import { MixpanelLogger } from "./mixpanel-logger";

export const MixpanelCore = (storage) => {
  const mixpanelPersistent = MixpanelPersistent.getInstance(storage);
  const config = MixpanelConfig.getInstance();
  let isProcessingQueue = false;
  let processQueueInterval = null;
  // The drain in progress for each queue, keyed by `${token}:${type}`.
  const drains = {};

  const initialize = async (token) => {
    // Load every queue, not only events. Unsent people and group updates
    // were otherwise dropped on the next launch, and the first new update
    // overwrote them in storage.
    await Promise.all([
      MixpanelQueueManager.initialize(token, MixpanelType.EVENTS),
      MixpanelQueueManager.initialize(token, MixpanelType.USER),
      MixpanelQueueManager.initialize(token, MixpanelType.GROUPS),
    ]);
  };

  const startProcessingQueue = (token) => {
    if (mixpanelPersistent.getOptedOut(token)) {
      MixpanelLogger.log(
        token,
        `User has opted out of tracking, skipping processing queue.`
      );
      return;
    }

    if (isProcessingQueue) {
      MixpanelLogger.log(
        token,
        `Queue is already being processed. Skipping new cycle.`
      );
      return;
    }

    isProcessingQueue = true;

    processQueueInterval = setInterval(async () => {
      clearInterval(processQueueInterval);
      await processAllQueues(token);

      isProcessingQueue = false;
      startProcessingQueue(token);
    }, config.getFlushInterval(token));
  };

  const isValidAndSerializable = (token, obj, depth = 1) => {
    try {
      JSON.stringify(obj);
    } catch (error) {
      MixpanelLogger.error(token, `Error in Mixpanel payload: ${error}`);
      return false;
    }
    return true;
  };

  const addToMixpanelQueue = async (token, type, data) => {
    if (mixpanelPersistent.getOptedOut(token)) {
      MixpanelLogger.log(
        token,
        `User has opted out of tracking, skipping tracking.`
      );
      return;
    }
    if (!isValidAndSerializable(token, data)) {
      MixpanelLogger.error(
        token,
        `The Mixpanel payload is not valid or not serializable.`
      );
      return;
    }
    const sessionMetadata = new SessionMetadata();
    await MixpanelQueueManager.enqueue(token, type, {
      ...sessionMetadata.toDict(type),
      ...data,
    });
    MixpanelLogger.log(
      token,
      `The mixpanel payload is added to the Mixpanel queue. Payload: '${JSON.stringify(
        {
          ...sessionMetadata.toDict(type),
          ...data,
        }
      )}' Type: '${type}' `
    );
  };

  const flush = async (token) => {
    if (mixpanelPersistent.getOptedOut(token)) {
      MixpanelLogger.log(
        token,
        `User has opted out of tracking, do not flush queue.`
      );
      return;
    }
    await processAllQueues(token);
  };

  // The queues are independent, so they are sent at the same time.
  const processAllQueues = (token) =>
    Promise.all([
      processQueue(token, MixpanelType.EVENTS),
      processQueue(token, MixpanelType.USER),
      processQueue(token, MixpanelType.GROUPS),
    ]);

  // Sends the queue, one batch at a time, until it is empty or a send fails.
  // A queue that is already being sent is not sent a second time: the caller
  // gets the promise of the drain in progress. Each extra drain used to send
  // the batch at the head of the queue again while the first drain was still
  // retrying, which duplicated `$add` increments, and each success then
  // removed a batch from the queue, dropping records that were never sent.
  const processQueue = (token, type) => {
    const key = `${token}:${type}`;
    if (!drains[key]) {
      drains[key] = drainQueue(token, type).finally(() => {
        delete drains[key];
      });
    }
    return drains[key];
  };

  const drainQueue = async (token, type) => {
    MixpanelLogger.log(token, `Processing queue for endpoint: ${type}`);
    let queue = MixpanelQueueManager.getQueue(token, type);
    while (queue.length > 0) {
      MixpanelLogger.log(token, `[Flushing queue] endpoint: ${type}`);
      MixpanelLogger.log(
        token,
        `[Flushing queue] queue: ${JSON.stringify(queue)}`
      );
      const batchSize = config.getFlushBatchSize(token);
      const batch = queue.slice(0, batchSize);
      try {
        await MixpanelNetwork.sendRequest({
          token,
          data: batch,
          endpoint: type,
          serverURL: config.getServerURL(token),
          useIPAddressForGeoLocation:
            config.getUseIpAddressForGeolocation(token),
        });
        await MixpanelQueueManager.spliceQueue(token, type, 0, batch.length);
      } catch (error) {
        if (error.code !== 400) {
          MixpanelLogger.error(
            token,
            `Error sending event batch from queue, error: ${error}`
          );
          return;
        }
        MixpanelLogger.error(
          token,
          `Bad request received due to corrupted data within the batch. The corrupted data is now being removed from the queue...`
        );
        // Remove the corrupted data from the queue, to avoid the data loss, only remove one event at a time
        await MixpanelQueueManager.spliceQueue(token, type, 0, 1);
      }
      queue = MixpanelQueueManager.getQueue(token, type);
    }
  };

  const identifyUserQueue = async (token) => {
    await MixpanelQueueManager.identifyUserQueue(token);
  };

  return {
    initialize,
    startProcessingQueue,
    addToMixpanelQueue,
    flush,
    identifyUserQueue,
  };
};
