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
      if (mixpanelPersistent.getOptedOut(token)) {
        // Tracking was turned off after this cycle was scheduled. Stop here;
        // optInTracking() starts a new cycle.
        isProcessingQueue = false;
        return;
      }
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
    MixpanelLogger.log(token, `Processing queue for endpoint: ${type}`);
    const processBatch = async () => {
      if (mixpanelPersistent.getOptedOut(token)) {
        MixpanelLogger.log(
          token,
          `User has opted out of tracking, do not send queued data.`
        );
        return;
      }
      const queue = MixpanelQueueManager.getQueue(token, type);
      if (queue.length > 0) {
        MixpanelLogger.log(token, `[Flushing queue] endpoint: ${type}`);
        MixpanelLogger.log(
          token,
          `[Flushing queue] queue: ${JSON.stringify(queue)}`
        );
        const batchSize = config.getFlushBatchSize(token);
        const batch = queue.slice(0, batchSize);
        const generation = MixpanelQueueManager.getQueueGeneration(token, type);
        try {
          await MixpanelNetwork.sendRequest({
            token,
            data: batch,
            endpoint: type,
            serverURL: config.getServerURL(token),
            useIPAddressForGeoLocation:
              config.getUseIpAddressForGeolocation(token),
          });
          if (
            MixpanelQueueManager.getQueueGeneration(token, type) !== generation
          ) {
            // The queue was cleared while this batch was in flight. Its
            // current contents were not part of this request.
            return;
          }
          await MixpanelQueueManager.spliceQueue(token, type, 0, batch.length);
          // Process the next batch if there are more events in the queue
          const queue = MixpanelQueueManager.getQueue(token, type);
          if (queue.length > 0) {
            setTimeout(processBatch, 0);
          }
        } catch (error) {
          handleBatchError(token, error, type, processBatch, generation);
        }
      }
    };

    processBatch();
  };

  const handleBatchError = (token, error, type, callback, generation) => {
    if (error.code === 400) {
      if (
        MixpanelQueueManager.getQueueGeneration(token, type) !== generation
      ) {
        return;
      }
      MixpanelLogger.error(
        token,
        `Bad request received due to corrupted data within the batch. The corrupted data is now being removed from the queue...`
      );
      // Remove the corrupted data from the queue, to avoid the data loss, only remove one event at a time
      MixpanelQueueManager.spliceQueue(token, type, 0, 1).then(() => {
        setTimeout(callback, 0);
      });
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

  const clearUserQueue = async (token) => {
    await MixpanelQueueManager.clearUserQueue(token);
  };

  return {
    initialize,
    startProcessingQueue,
    addToMixpanelQueue,
    flush,
    identifyUserQueue,
    clearUserQueue,
  };
};
