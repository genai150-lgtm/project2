/**
 * 지리 좌표 유틸 — 그림자 길이·폴리곤 생성
 */

const EARTH_RADIUS = 6378137;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

/** 방위각(북=0°)과 거리(m)로 목적지 좌표 계산 */
function destinationPoint(lat, lng, bearingDeg, distanceMeters) {
  const angularDistance = distanceMeters / EARTH_RADIUS;
  const bearing = toRad(bearingDeg);
  const lat1 = toRad(lat);
  const lng1 = toRad(lng);

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
      Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing)
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
      Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2)
    );

  return { lat: toDeg(lat2), lng: toDeg(lng2) };
}

/** 경계 상자 */
function boundsFromCoordinates(coordinates, paddingDeg) {
  const pad = paddingDeg || 0.002;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  coordinates.forEach(function (coord) {
    minLat = Math.min(minLat, coord.lat);
    maxLat = Math.max(maxLat, coord.lat);
    minLng = Math.min(minLng, coord.lng);
    maxLng = Math.max(maxLng, coord.lng);
  });

  return {
    minLat: minLat - pad,
    maxLat: maxLat + pad,
    minLng: minLng - pad,
    maxLng: maxLng + pad,
  };
}

/** 두 좌표 간 거리(m) */
function distanceMeters(a, b) {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLat = lat2 - lat1;
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(h));
}

/** 건물 높이 기반 지면 그림자 폴리곤 (태양 반대 방향) */
function buildingShadowPolygon(lat, lng, heightM, sunAltDeg, sunAzDeg, widthM) {
  if (sunAltDeg <= 1 || heightM <= 0) {
    return null;
  }

  const shadowLen = heightM / Math.tan(toRad(sunAltDeg));
  const shadowAz = (sunAzDeg + 180) % 360;
  const halfWidth = (widthM || 14) / 2;
  const tip = destinationPoint(lat, lng, shadowAz, shadowLen);
  const baseLeft = destinationPoint(lat, lng, shadowAz - 90, halfWidth);
  const baseRight = destinationPoint(lat, lng, shadowAz + 90, halfWidth);
  const tipLeft = destinationPoint(tip.lat, tip.lng, shadowAz - 90, halfWidth);
  const tipRight = destinationPoint(tip.lat, tip.lng, shadowAz + 90, halfWidth);

  return [baseLeft, baseRight, tipRight, tipLeft];
}

/** 원형 그늘(가로수·그늘막) — 지면 투영 반경 */
function canopyGroundRadius(heightM, canopyRadiusM, sunAltDeg) {
  if (sunAltDeg <= 1) {
    return canopyRadiusM;
  }
  const extra = heightM / Math.tan(toRad(sunAltDeg));
  return canopyRadiusM + extra * 0.35;
}

/** 점이 폴리곤 내부인지 (ray casting) */
function pointInPolygon(lat, lng, polygon) {
  if (!polygon || polygon.length < 3) {
    return false;
  }

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lng;
    const yi = polygon[i].lat;
    const xj = polygon[j].lng;
    const yj = polygon[j].lat;
    const intersect =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) {
      inside = !inside;
    }
  }
  return inside;
}

/** 점이 원형 그늘 내부인지 */
function pointInCircle(lat, lng, centerLat, centerLng, radiusM) {
  return distanceMeters({ lat, lng }, { lat: centerLat, lng: centerLng }) <= radiusM;
}

module.exports = {
  destinationPoint,
  boundsFromCoordinates,
  distanceMeters,
  buildingShadowPolygon,
  canopyGroundRadius,
  pointInPolygon,
  pointInCircle,
};
