const haversine = require('haversine-distance');

const MAX_PER_DEVICE_BUFFER_METERS = 15;
const MAX_TOTAL_ACCURACY_BUFFER_METERS = 25;

const isValidCoordinatePair = (lat, lng) => {
  if (isNaN(lat) || isNaN(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  if (lat === 0 && lng === 0) return false;
  return true;
};

/**
 * Calculates distance in meters between two coordinates and checks if within maximum radius
 * plus a capped GPS accuracy tolerance buffer to absorb indoor multipath drift.
 * @param {{ lat: number, lng: number, accuracy?: number } | { latitude: number, longitude: number, accuracy?: number }} teacherLoc
 * @param {{ lat: number, lng: number, accuracy?: number } | { latitude: number, longitude: number, accuracy?: number }} studentLoc
 * @param {number} maxRadiusMeters - default is 30 meters. If 0 or negative, bypasses GPS check.
 * @returns {{ isWithinRange: boolean, distance: number, effectiveRadiusMeters: number, accuracyBuffer: number }}
 */
const checkLocation = (teacherLoc, studentLoc, maxRadiusMeters = 30) => {
  // If maxRadiusMeters is 0 or negative, teacher chose "Code-Only (No GPS)" verification
  if (maxRadiusMeters <= 0) {
    return {
      isWithinRange: true,
      distance: 0,
      effectiveRadiusMeters: 0,
      accuracyBuffer: 0
    };
  }

  if (!teacherLoc || !studentLoc) {
    return {
      isWithinRange: false,
      distance: Infinity,
      effectiveRadiusMeters: maxRadiusMeters,
      accuracyBuffer: 0
    };
  }

  // Format locations for haversine-distance package: { latitude, longitude }
  const p1 = {
    latitude: Number(teacherLoc.lat ?? teacherLoc.latitude),
    longitude: Number(teacherLoc.lng ?? teacherLoc.longitude)
  };

  const p2 = {
    latitude: Number(studentLoc.lat ?? studentLoc.latitude),
    longitude: Number(studentLoc.lng ?? studentLoc.longitude)
  };

  if (!isValidCoordinatePair(p1.latitude, p1.longitude) || !isValidCoordinatePair(p2.latitude, p2.longitude)) {
    return {
      isWithinRange: false,
      distance: Infinity,
      effectiveRadiusMeters: maxRadiusMeters,
      accuracyBuffer: 0
    };
  }

  const teacherAcc = Math.max(0, Number(teacherLoc.accuracy) || 0);
  const studentAcc = Math.max(0, Number(studentLoc.accuracy) || 0);
  const accuracyBuffer = Math.min(
    Math.min(teacherAcc, MAX_PER_DEVICE_BUFFER_METERS) +
      Math.min(studentAcc, MAX_PER_DEVICE_BUFFER_METERS),
    MAX_TOTAL_ACCURACY_BUFFER_METERS
  );
  const effectiveRadiusMeters = maxRadiusMeters + accuracyBuffer;

  const distance = haversine(p1, p2); // returns distance in meters
  const isWithinRange = distance <= effectiveRadiusMeters;

  return {
    isWithinRange,
    distance: Math.round(distance * 10) / 10, // rounded to 1 decimal place
    effectiveRadiusMeters: Math.round(effectiveRadiusMeters * 10) / 10,
    accuracyBuffer: Math.round(accuracyBuffer * 10) / 10
  };
};

module.exports = {
  checkLocation,
  isValidCoordinatePair
};

