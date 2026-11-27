/**
 * Acquires the most accurate GPS coordinates by sampling watchPosition briefly
 * to avoid cold-start single-shot location jumps and stale cached fixes.
 *
 * @param {Object} [options]
 * @param {number} [options.targetAccuracy=15] - Early-exit once accuracy (meters) is at or below this threshold.
 * @param {number} [options.settleMs=3500] - Maximum wait window to refine high-accuracy readings once a fix arrives.
 * @param {number} [options.timeoutMs=10000] - Total high-accuracy timeout before fallback.
 * @param {number|null} [options.maxAcceptableAccuracy=150] - Reject coarse network/IP readings exceeding this accuracy (meters), or null to only warn.
 * @returns {Promise<{ lat: number, lng: number, accuracy: number }>}
 */
export const getBestLocation = ({
  targetAccuracy = 15,
  settleMs = 3500,
  timeoutMs = 10000,
  maxAcceptableAccuracy = 150
} = {}) => {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation is not supported by your browser.'));
      return;
    }

    let settled = false;
    let bestReading = null;
    let watchId = null;
    let settleTimer = null;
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
      if (hardTimer) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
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
            `GPS accuracy is too low (±${reading.accuracy}m, likely Wi-Fi/network). Please turn on Precise Location/GPS or step near a window.`
          )
        );
        return;
      }
      resolve(reading);
    };

    const runFreshCoarseFallback = () => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const reading = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: Math.round(pos.coords.accuracy || 0)
          };
          finishWithReading(reading);
        },
        (finalErr) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (finalErr.code === 1) {
            reject(
              new Error(
                'Location permission denied. Please allow Location access in your browser settings.'
              )
            );
          } else if (finalErr.code === 2) {
            reject(
              new Error(
                'Device GPS is unavailable or turned off. Please enable Location / GPS in your device settings.'
              )
            );
          } else {
            reject(
              new Error(
                'GPS timed out. Please enable High-Accuracy Location or try near a window.'
              )
            );
          }
        },
        { enableHighAccuracy: false, timeout: 6000, maximumAge: 0 }
      );
    };

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (settled) return;
        const accuracy = Math.round(pos.coords.accuracy || 0);
        const reading = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy
        };

        if (!bestReading || accuracy < bestReading.accuracy) {
          bestReading = reading;
        }

        // Stop early as soon as a crisp satellite fix is received
        if (accuracy > 0 && accuracy <= targetAccuracy) {
          finishWithReading(bestReading);
          return;
        }

        // Start settle window after the first fix to let A-GPS converge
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
          settled = true;
          cleanup();
          reject(
            new Error(
              'Location permission denied. Click the lock icon in your address bar and allow Location.'
            )
          );
          return;
        }
        // If we already captured at least one fix before an error/timeout, use the best one
        if (bestReading) {
          finishWithReading(bestReading);
          return;
        }
        cleanup();
        runFreshCoarseFallback();
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
    );

    hardTimer = setTimeout(() => {
      if (settled) return;
      if (bestReading) {
        finishWithReading(bestReading);
      } else {
        cleanup();
        runFreshCoarseFallback();
      }
    }, timeoutMs);
  });
};
