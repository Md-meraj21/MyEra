// In-memory recent fix cache (avoids 10-16s cold GPS waits when pre-warmed)
let cachedFix = null;
let warmWatchId = null;

const isFixFresh = (fix, maxAgeMs = 20000) =>
  Boolean(fix && Date.now() - fix.timestamp <= maxAgeMs);

/**
 * Quietly pre-warms the device GPS/Fused Location in the background while the user
 * types the passcode or configures a session, so submission feels instantaneous.
 */
export const warmUpLocation = () => {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return;
  if (warmWatchId !== null) return;

  try {
    warmWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const accuracy = Math.round(pos.coords.accuracy || 0);
        const nextFix = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy,
          timestamp: Date.now()
        };
        if (
          !isFixFresh(cachedFix, 15000) ||
          accuracy <= (cachedFix?.accuracy ?? Infinity)
        ) {
          cachedFix = nextFix;
        }
        // Stop background watch once we have a crisp fix
        if (accuracy > 0 && accuracy <= 20 && warmWatchId !== null) {
          navigator.geolocation.clearWatch(warmWatchId);
          warmWatchId = null;
        }
      },
      () => {
        if (warmWatchId !== null) {
          navigator.geolocation.clearWatch(warmWatchId);
          warmWatchId = null;
        }
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 }
    );

    setTimeout(() => {
      if (warmWatchId !== null) {
        navigator.geolocation.clearWatch(warmWatchId);
        warmWatchId = null;
      }
    }, 8000);
  } catch {
    // Ignore warm-up errors silently
  }
};

/**
 * Acquires accurate GPS coordinates quickly (typically <1.5s) using fresh OS fused
 * location, pre-warmed cache, brief watchPosition settle, and fast parallel fallback.
 *
 * @param {Object} [options]
 * @param {number} [options.targetAccuracy=20] - Early-exit once accuracy (meters) is at or below this threshold.
 * @param {number} [options.settleMs=1200] - Max settle wait after first fix to let GPS refine.
 * @param {number} [options.timeoutMs=5000] - Total wait before returning best fix or failing.
 * @param {number|null} [options.maxAcceptableAccuracy=200] - Reject coarse readings above this (meters), or null to allow with warning.
 * @returns {Promise<{ lat: number, lng: number, accuracy: number }>}
 */
export const getBestLocation = ({
  targetAccuracy = 20,
  settleMs = 1200,
  timeoutMs = 5000,
  maxAcceptableAccuracy = 200
} = {}) => {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation is not supported by your browser.'));
      return;
    }

    // Instant return if pre-warmed fix is already fresh and accurate
    if (
      isFixFresh(cachedFix, 20000) &&
      cachedFix.accuracy > 0 &&
      cachedFix.accuracy <= targetAccuracy
    ) {
      resolve({
        lat: cachedFix.lat,
        lng: cachedFix.lng,
        accuracy: cachedFix.accuracy
      });
      return;
    }

    let settled = false;
    let bestReading = isFixFresh(cachedFix, 15000)
      ? { lat: cachedFix.lat, lng: cachedFix.lng, accuracy: cachedFix.accuracy }
      : null;
    let watchId = null;
    let settleTimer = null;
    let fallbackTimer = null;
    let hardTimer = null;

    const cleanup = () => {
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (hardTimer) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
    };

    const recordReading = (pos) => {
      const accuracy = Math.round(pos.coords.accuracy || 0);
      const reading = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy
      };
      cachedFix = { ...reading, timestamp: Date.now() };
      if (!bestReading || (accuracy > 0 && accuracy < bestReading.accuracy)) {
        bestReading = reading;
      }
      return reading;
    };

    const finishWithReading = (reading) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (
        maxAcceptableAccuracy !== null &&
        reading.accuracy > maxAcceptableAccuracy
      ) {
        reject(
          new Error(
            `GPS accuracy is too low (±${reading.accuracy}m, likely Wi-Fi/network). Turn on Precise Location/GPS or move near a window.`
          )
        );
        return;
      }
      resolve(reading);
    };

    const failWithGeoError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err?.code === 1) {
        reject(
          new Error(
            'Location permission denied. Click the lock icon in your address bar and allow Location.'
          )
        );
      } else if (err?.code === 2) {
        reject(
          new Error(
            'Device GPS is unavailable or turned off. Please enable Location in your phone settings.'
          )
        );
      } else {
        reject(
          new Error(
            'GPS timed out. Turn on High-Accuracy / Precise Location (or ask teacher to use No GPS).'
          )
        );
      }
    };

    const runCoarseFallback = () => {
      if (settled) return;
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (settled) return;
          recordReading(pos);
          finishWithReading(bestReading);
        },
        (err) => {
          if (settled) return;
          if (bestReading) {
            finishWithReading(bestReading);
          } else {
            failWithGeoError(err);
          }
        },
        { enableHighAccuracy: false, timeout: 3000, maximumAge: 30000 }
      );
    };

    // High-accuracy watch (allows up to 15s fresh OS fused fix so Android responds fast indoors)
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (settled) return;
        const reading = recordReading(pos);

        if (reading.accuracy > 0 && reading.accuracy <= targetAccuracy) {
          finishWithReading(bestReading);
          return;
        }

        if (!settleTimer) {
          settleTimer = setTimeout(() => {
            if (bestReading) {
              finishWithReading(bestReading);
            }
          }, settleMs);
        }
      },
      (geoErr) => {
        if (settled) return;
        if (geoErr.code === 1) {
          failWithGeoError(geoErr);
          return;
        }
        if (bestReading) {
          finishWithReading(bestReading);
          return;
        }
        runCoarseFallback();
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15000 }
    );

    // If high-accuracy has not yielded ANY fix after 2 seconds, race OS fused/Wi-Fi fallback in parallel
    fallbackTimer = setTimeout(() => {
      if (!settled && !bestReading) {
        runCoarseFallback();
      }
    }, 2000);

    // Hard cap on total wait time (~5s max instead of 16s)
    hardTimer = setTimeout(() => {
      if (settled) return;
      if (bestReading) {
        finishWithReading(bestReading);
      } else {
        failWithGeoError({ code: 3 });
      }
    }, timeoutMs);
  });
};
