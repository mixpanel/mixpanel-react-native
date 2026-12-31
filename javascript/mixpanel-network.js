import {MixpanelLogger} from "mixpanel-react-native/javascript/mixpanel-logger";

export class MixpanelHttpError extends Error {
  constructor(message, errorCode) {
    super(message);
    this.code = errorCode;
  }
}

// RN's fetch has no default timeout. Abort a request that hasn't settled after
// this long, so a stalled request can't hold the flush forever. The limit
// covers the whole request, upload included, so it's long enough for a full
// batch on a slow connection. A timed-out request isn't retried here, since
// the server may already have the batch; the next flush sends it again.
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

export const MixpanelNetwork = (() => {
  const sendRequest = async ({
    token,
    endpoint,
    data,
    serverURL,
    useIPAddressForGeoLocation,
    retryCount = 0,
    headers = {},
  }) => {
    retryCount = retryCount || 0;
    // Use & if endpoint already has query params, otherwise use ?
    const separator = endpoint.includes('?') ? '&' : '?';
    const url = `${serverURL}${endpoint}${separator}ip=${+useIPAddressForGeoLocation}`;
    MixpanelLogger.log(token, `Sending request to: ${url}`);

    try {
      // Determine if this is a GET or POST request based on data presence
      const isGetRequest = data === null || data === undefined;

      const fetchOptions = isGetRequest
        ? {
            method: "GET",
            headers: headers,
          }
        : {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              ...headers,
            },
            body: `data=${encodeURIComponent(JSON.stringify(data))}`,
          };

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          ...fetchOptions,
          signal: controller.signal,
        });

        // Handle GET requests differently - they return the data directly
        if (isGetRequest) {
          if (response.status === 200) {
            const responseData = await response.json();
            MixpanelLogger.log(token, `GET request successful: ${endpoint}`);
            return responseData;
          } else {
            throw new MixpanelHttpError(
              `HTTP error! status: ${response.status}`,
              response.status
            );
          }
        } else {
          // Handle POST requests (existing logic)
          const responseBody = await response.json();
          if (response.status !== 200) {
            throw new MixpanelHttpError(
              `HTTP error! status: ${response.status}`,
              response.status
            );
          }

          const message =
            responseBody === 0
              ? `${url} api rejected some items`
              : `Mixpanel batch sent successfully, endpoint: ${endpoint}, data: ${JSON.stringify(
                  data
                )}`;

          MixpanelLogger.log(token, message);
          return responseBody;
        }
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (error) {
      // Determine if this is a GET or POST request
      const isGetRequest = data === null || data === undefined;

      // For GET requests (like flags), don't retry on 404 or other client errors
      if (isGetRequest && error.code >= 400 && error.code < 500) {
        MixpanelLogger.log(token, `GET request failed with status ${error.code}, not retrying`);
        throw error;
      }

      if (error.name === "AbortError") {
        MixpanelLogger.warn(
          token,
          `API request to ${url} timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds. Not retrying.`
        );
        throw new MixpanelHttpError("Request timed out", error.code);
      }

      // For POST requests or non-client errors, handle retries
      if (error.code === 400) {
        // This indicates that the data was invalid and we should not retry
        throw new MixpanelHttpError(
          `HTTP error! status: ${error.code}`,
          error.code
        );
      }

      MixpanelLogger.warn(
        token,
        `API request to ${url} has failed with reason: ${error.message}`
      );

      // Only retry for POST requests or server errors
      if (!isGetRequest || error.code >= 500) {
        const maxRetries = 5;
        const backoff = Math.min(2 ** retryCount * 2000, 60000); // Exponential backoff
        if (retryCount < maxRetries) {
          MixpanelLogger.log(token, `Retrying in ${backoff / 1000} seconds...`);
          await new Promise((resolve) => setTimeout(resolve, backoff));
          return sendRequest({
            token,
            endpoint,
            data,
            serverURL,
            useIPAddressForGeoLocation,
            headers,
            retryCount: retryCount + 1,
          });
        }
      }

      MixpanelLogger.warn(token, `Request failed. Not retrying.`);
      throw new MixpanelHttpError(
        `HTTP error! status: ${error.code || 'unknown'}`,
        error.code
      );
    }
  };

  return {
    sendRequest,
  };
})();
