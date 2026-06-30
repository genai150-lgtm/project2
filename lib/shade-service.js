/**
 * VWorld·경기데이터드림 연동 및 경로 그늘 분석
 */
const {
  boundsFromCoordinates,
  distanceMeters,
  buildingShadowPolygon,
  canopyGroundRadius,
  pointInPolygon,
  pointInCircle,
  destinationPoint,
} = require("./geo");
const { getSunPosition, buildKstDate } = require("./solar");

const VWORLD_DATA_URL = "https://api.vworld.kr/req/data";
const GYEONGGI_API_BASE = "https://openapi.gg.go.kr";
const EXTERNAL_FETCH_TIMEOUT_MS = 8000;
const EXTERNAL_FETCH_RETRIES = 1;

/** VWorld domain — Vercel에서 localhost가 복사된 경우 배포 URL로 대체 */
function getVworldDomain() {
  const configured = process.env.VWORLD_DOMAIN;
  const isLocalDomain =
    configured && /localhost|127\.0\.0\.1/i.test(configured);

  // Vercel에 로컬 도메인이 그대로 들어가면 VWorld가 건물 조회를 거부함
  if (configured && !(process.env.VERCEL && isLocalDomain)) {
    return configured;
  }
  if (process.env.VERCEL_URL) {
    return "https://" + process.env.VERCEL_URL;
  }
  if (configured) {
    return configured;
  }
  return "http://localhost:3000";
}

/** 외부 API 타임아웃·재시도 — Vercel에서 간헐적 fetch failed 시 전체 분석이 죽지 않게 */
async function fetchJsonWithRetry(url, label) {
  let lastError = null;

  for (let attempt = 0; attempt <= EXTERNAL_FETCH_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        console.warn("[" + label + "] HTTP " + response.status);
        return null;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      console.warn(
        "[" + label + "] attempt " + (attempt + 1) + " failed:",
        error.message
      );
    }
  }

  if (lastError) {
    console.warn("[" + label + "] all attempts failed:", lastError.message);
  }
  return null;
}

/** 경로 주변 그늘 데이터(건물·그늘막·가로수) 조회 — 한 소스 실패해도 나머지는 계속 */
async function fetchShadeContext(bounds) {
  const [buildings, canopies, trees] = await Promise.all([
    fetchBuildings(bounds),
    fetchCanopies(bounds),
    fetchTrees(bounds),
  ]);

  return { buildings, canopies, trees };
}

async function fetchBuildings(bounds) {
  const vworldKey = process.env.VWORLD_API_KEY;
  const domain = getVworldDomain();
  if (!vworldKey) {
    return [];
  }

  const box = [
    bounds.minLng,
    bounds.minLat,
    bounds.maxLng,
    bounds.maxLat,
  ].join(",");

  const url =
    VWORLD_DATA_URL +
    "?service=data&request=GetFeature&data=LT_C_BLDGINFO" +
    "&key=" + encodeURIComponent(vworldKey) +
    "&domain=" + encodeURIComponent(domain) +
    "&format=json&size=80&geometry=true" +
    "&geomFilter=BOX(" + box + ")" +
    "&columns=height,grnd_flr,buld_nm";

  const data = await fetchJsonWithRetry(url, "vworld-buildings");
  if (!data) {
    return [];
  }

  if (data.response && data.response.status === "ERROR") {
    const vworldError = data.response.error || {};
    console.warn(
      "[vworld-buildings]",
      vworldError.code || "ERROR",
      vworldError.text || vworldError.message || ""
    );
    return [];
  }

  const features =
    (data.response &&
      data.response.result &&
      data.response.result.featureCollection &&
      data.response.result.featureCollection.features) ||
    [];

  return features
    .map(function (feature) {
      const height = Number(feature.properties && feature.properties.height) || 0;
      if (height <= 0) {
        return null;
      }

      const center = extractFeatureCenter(feature);
      if (!center) {
        return null;
      }

      return {
        lat: center.lat,
        lng: center.lng,
        height: height,
        name: (feature.properties && feature.properties.buld_nm) || "",
      };
    })
    .filter(Boolean);
}

function extractFeatureCenter(feature) {
  const geometry = feature.geometry;
  if (!geometry) {
    return null;
  }

  if (geometry.type === "Point") {
    return { lng: geometry.coordinates[0], lat: geometry.coordinates[1] };
  }

  var ring = null;
  if (geometry.type === "Polygon" && geometry.coordinates[0]) {
    ring = geometry.coordinates[0];
  }
  // VWorld LT_C_BLDGINFO는 MultiPolygon으로 반환되는 경우가 많음
  if (geometry.type === "MultiPolygon" && geometry.coordinates[0] && geometry.coordinates[0][0]) {
    ring = geometry.coordinates[0][0];
  }

  if (!ring) {
    return null;
  }

  var sumLat = 0;
  var sumLng = 0;
  ring.forEach(function (coord) {
    sumLng += coord[0];
    sumLat += coord[1];
  });
  return { lng: sumLng / ring.length, lat: sumLat / ring.length };
}

async function fetchCanopies(bounds) {
  const apiKey = process.env.SEONGNAM_API_KEY;
  const service = process.env.GG_SHADE_API_SERVICE || "CanopyInstlStus";
  if (!apiKey) {
    return [];
  }

  const url =
    GYEONGGI_API_BASE + "/" + service +
    "?KEY=" + encodeURIComponent(apiKey) +
    "&Type=json&pIndex=1&pSize=1000";

  const data = await fetchJsonWithRetry(url, "gyeonggi-canopies");
  if (!data) {
    return [];
  }

  const rows = extractGyeonggiRows(data, service);

  return rows
    .map(function (row) {
      const lat = Number(row.REFINE_WGS84_LAT);
      const lng = Number(row.REFINE_WGS84_LOGT);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return null;
      }
      if (!inBounds(lat, lng, bounds)) {
        return null;
      }

      return {
        lat: lat,
        lng: lng,
        height: Number(row.HG_VL) || 3.5,
        radius: (Number(row.DMTR_LENG_VL) || 4) / 2,
        label: row.INSTL_PLC || "그늘막",
      };
    })
    .filter(Boolean);
}

async function fetchTrees(bounds) {
  const apiKey = process.env.SEONGNAM_API_KEY;
  const service = process.env.GG_TREE_API_SERVICE || "TBGGROADSTREETTREEM";
  if (!apiKey) {
    return [];
  }

  const url =
    GYEONGGI_API_BASE + "/" + service +
    "?KEY=" + encodeURIComponent(apiKey) +
    "&Type=json&pIndex=1&pSize=1000";

  const data = await fetchJsonWithRetry(url, "gyeonggi-trees");
  if (!data) {
    return [];
  }

  const rows = extractGyeonggiRows(data, service);
  const trees = [];

  rows.forEach(function (row) {
    const treeCount = Number(row.NUM) || 1;
    const height = 6 + Math.min(treeCount, 10) * 0.4;
    const radius = 2.5 + Math.min(treeCount, 12) * 0.25;

    addTreePoint(trees, row.GEO_LTTD_ST, row.GEO_LGTD_ST, height, radius, bounds);
    addTreePoint(trees, row.GEO_LTTD_ED, row.GEO_LGTD_ED, height, radius, bounds);

    const latSt = Number(row.GEO_LTTD_ST);
    const lngSt = Number(row.GEO_LGTD_ST);
    const latEd = Number(row.GEO_LTTD_ED);
    const lngEd = Number(row.GEO_LGTD_ED);

    if (
      Number.isFinite(latSt) &&
      Number.isFinite(lngSt) &&
      Number.isFinite(latEd) &&
      Number.isFinite(lngEd)
    ) {
      const steps = Math.min(treeCount, 5);
      for (let step = 1; step < steps; step += 1) {
        const ratio = step / steps;
        addTreePoint(
          trees,
          latSt + (latEd - latSt) * ratio,
          lngSt + (lngEd - lngSt) * ratio,
          height,
          radius,
          bounds
        );
      }
    }
  });

  return trees;
}

function addTreePoint(list, lat, lng, height, radius, bounds) {
  const latNum = Number(lat);
  const lngNum = Number(lng);
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
    return;
  }
  if (!inBounds(latNum, lngNum, bounds)) {
    return;
  }
  list.push({ lat: latNum, lng: lngNum, height: height, radius: radius });
}

function extractGyeonggiRows(data, service) {
  const block = data[service];
  if (!Array.isArray(block) || block.length < 2) {
    return [];
  }
  const rows = block[1].row;
  return Array.isArray(rows) ? rows : rows ? [rows] : [];
}

function inBounds(lat, lng, bounds) {
  return (
    lat >= bounds.minLat &&
    lat <= bounds.maxLat &&
    lng >= bounds.minLng &&
    lng <= bounds.maxLng
  );
}

/** 시각·태양각 기준 그림자 폴리곤 및 경로 그늘 분석 */
function analyzeShadeAtTime(coordinates, context, lat, lng, kstMinutes) {
  const date = buildKstDate(kstMinutes);
  const sun = getSunPosition(lat, lng, date);

  const buildingShadows = context.buildings
    .map(function (building) {
      const polygon = buildingShadowPolygon(
        building.lat,
        building.lng,
        building.height,
        sun.altitude,
        sun.azimuth
      );
      if (!polygon) {
        return null;
      }
      return {
        type: "building",
        polygon: polygon,
        source: building,
      };
    })
    .filter(Boolean);

  const canopyShadows = context.canopies.map(function (canopy) {
    const groundRadius = canopyGroundRadius(
      canopy.height,
      canopy.radius,
      sun.altitude
    );
    return {
      type: "canopy",
      lat: canopy.lat,
      lng: canopy.lng,
      radius: groundRadius,
      label: canopy.label,
    };
  });

  const treeShadows = context.trees.map(function (tree) {
    const groundRadius = canopyGroundRadius(tree.height, tree.radius, sun.altitude);
    return {
      type: "tree",
      lat: tree.lat,
      lng: tree.lng,
      radius: groundRadius,
    };
  });

  const routeAnalysis = analyzeRouteShade(
    coordinates,
    buildingShadows,
    canopyShadows,
    treeShadows,
    sun.altitude
  );

  return {
    sun: sun,
    kstMinutes: kstMinutes,
    buildingShadows: buildingShadows,
    canopyShadows: canopyShadows,
    treeShadows: treeShadows,
    routeSegments: routeAnalysis.segments,
    shadeRatio: routeAnalysis.shadeRatio,
    sunExposureMinutes: routeAnalysis.sunExposureMinutes,
  };
}

function analyzeRouteShade(
  coordinates,
  buildingShadows,
  canopyShadows,
  treeShadows,
  sunAltitude
) {
  if (coordinates.length < 2) {
    return { segments: [], shadeRatio: 0, sunExposureMinutes: 0 };
  }

  const samples = sampleRoute(coordinates, 25);
  let shadedDistance = 0;
  let totalDistance = 0;
  const segments = [];

  for (let index = 0; index < samples.length - 1; index += 1) {
    const start = samples[index];
    const end = samples[index + 1];
    const mid = {
      lat: (start.lat + end.lat) / 2,
      lng: (start.lng + end.lng) / 2,
    };
    const segmentDistance = distanceMeters(start, end);
    totalDistance += segmentDistance;

    const shaded = isPointShaded(mid.lat, mid.lng, buildingShadows, canopyShadows, treeShadows, sunAltitude);
    if (shaded) {
      shadedDistance += segmentDistance;
    }

    segments.push({
      start: start,
      end: end,
      shaded: shaded,
    });
  }

  const shadeRatio = totalDistance > 0 ? shadedDistance / totalDistance : 0;
  const walkingSpeedMps = 1.25;
  const sunExposureMinutes = Math.round(
    ((totalDistance - shadedDistance) / walkingSpeedMps) / 60
  );

  return {
    segments: segments,
    shadeRatio: Math.round(shadeRatio * 100),
    sunExposureMinutes: Math.max(0, sunExposureMinutes),
  };
}

function sampleRoute(coordinates, stepMeters) {
  if (coordinates.length === 0) {
    return [];
  }

  const samples = [coordinates[0]];
  let carry = 0;

  for (let index = 1; index < coordinates.length; index += 1) {
    const prev = coordinates[index - 1];
    const current = coordinates[index];
    const segmentLen = distanceMeters(prev, current);
    let moved = 0;

    while (carry + segmentLen - moved >= stepMeters) {
      moved += stepMeters - carry;
      carry = 0;
      const ratio = moved / segmentLen;
      samples.push({
        lat: prev.lat + (current.lat - prev.lat) * ratio,
        lng: prev.lng + (current.lng - prev.lng) * ratio,
      });
    }

    carry += segmentLen - moved;
  }

  const last = coordinates[coordinates.length - 1];
  const tail = samples[samples.length - 1];
  if (tail.lat !== last.lat || tail.lng !== last.lng) {
    samples.push(last);
  }

  return samples;
}

function isPointShaded(lat, lng, buildingShadows, canopyShadows, treeShadows, sunAltitude) {
  if (sunAltitude <= 0) {
    return true;
  }

  for (let index = 0; index < buildingShadows.length; index += 1) {
    if (pointInPolygon(lat, lng, buildingShadows[index].polygon)) {
      return true;
    }
  }

  for (let index = 0; index < canopyShadows.length; index += 1) {
    const canopy = canopyShadows[index];
    if (pointInCircle(lat, lng, canopy.lat, canopy.lng, canopy.radius)) {
      return true;
    }
  }

  for (let index = 0; index < treeShadows.length; index += 1) {
    const tree = treeShadows[index];
    if (pointInCircle(lat, lng, tree.lat, tree.lng, tree.radius)) {
      return true;
    }
  }

  return false;
}

/** 원형 그늘을 지도 표시용 다각형으로 변환 */
function circleToPolygon(lat, lng, radiusM, segments) {
  const count = segments || 16;
  const polygon = [];
  for (let index = 0; index < count; index += 1) {
    const bearing = (360 / count) * index;
    polygon.push(destinationPoint(lat, lng, bearing, radiusM));
  }
  return polygon;
}

module.exports = {
  fetchShadeContext,
  analyzeShadeAtTime,
  boundsFromCoordinates,
  circleToPolygon,
};
