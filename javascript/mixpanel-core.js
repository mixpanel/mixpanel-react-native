import { MixpanelQueueManager } from "./mixpanel-queue";
import { MixpanelNetwork } from "./mixpanel-network";
import { SessionMetadata } from "./mixpanel-utils";
import { MixpanelType } from "./mixpanel-constants";
import { MixpanelConfig } from "./mixpanel-config";
import { MixpanelPersistent } from "./mixpanel-persistent";
import { MixpanelLogger } from "./mixpanel-logger";

// Queues are shared per token, so only one flush per token and endpoint can
// send at a time, across all instances.
const flushingQueues = new Set();

// How long a flush waits for the queue's storage write after sending.
const STORAGE_WRITE_TIMEOUT_MS = 5000;

export const MixpanelCore = (storage) => {
  const mixpanelPersistent = MixpanelPersistent.getInstance(storage);
  const config = MixpanelConfig.getInstance();
  let isProcessingQueue = false;
  let processQueueInterval = null;

  const initialize = async (token) => {
    await MixpanelQueueManager.initialize(token, MixpanelType.EVENTS);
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
      await processQueue(token, MixpanelType.EVENTS);
      await processQueue(token, MixpanelType.USER);
      await processQueue(token, MixpanelType.GROUPS);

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
    await processQueue(token, MixpanelType.EVENTS);
    await processQueue(token, MixpanelType.USER);
    await processQueue(token, MixpanelType.GROUPS);
  };

  const processQueue = async (token, type) => {
    const flushKey = `${token}|${type}`;
    if (flushingQueues.has(flushKey)) {
      MixpanelLogger.log(
        token,
        `Queue for endpoint ${type} is already being flushed. Skipping.`
      );
      return;
    }
    flushingQueues.add(flushKey);
    MixpanelLogger.log(token, `Processing queue for endpoint: ${type}`);
    const processBatch = async () => {
      const queue = MixpanelQueueManager.getQueue(token, type);
      if (queue.length > 0) {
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
          await removeFromQueue(token, type, batch.length);
          // Process the next batch if there are more events in the queue
          const queue = MixpanelQueueManager.getQueue(token, type);
          if (queue.length > 0) {
            return nextTick(processBatch);
          }
        } catch (error) {
          return handleBatchError(token, error, type, processBatch);
        }
      }
    };

    // Release the flush once draining stops: queue empty, a non-400 error,
    // or an exception.
    processBatch().finally(() => flushingQueues.delete(flushKey));
  };

  // Removes sent records from the queue. The in-memory queue changes right
  // away; only the storage write is awaited, and not forever, so a write that
  // never settles can't hold the flush for this endpoint until restart.
  const removeFromQueue = (token, type, count) => {
    let timeoutId;
    const timeout = new Promise((resolve) => {
      timeoutId = setTimeout(resolve, STORAGE_WRITE_TIMEOUT_MS);
    });
    return Promise.race([
      MixpanelQueueManager.spliceQueue(token, type, 0, count),
      timeout,
    ]).finally(() => clearTimeout(timeoutId));
  };

  // Runs callback on the next tick and settles when it does.
  const nextTick = (callback) =>
    new Promise((resolve) => setTimeout(resolve, 0)).then(callback);

  const handleBatchError = (token, error, type, callback) => {
    if (error.code === 400) {
      MixpanelLogger.error(
        token,
        `Bad request received due to corrupted data within the batch. The corrupted data is now being removed from the queue...`
      );
      // Remove the corrupted data from the queue, to avoid the data loss, only remove one event at a time
      return removeFromQueue(token, type, 1).then(() => nextTick(callback));
    } else {
      MixpanelLogger.error(
        token,
        `Error sending event batch from queue, error: ${error}`
      );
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
