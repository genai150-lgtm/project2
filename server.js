/**
 * 로컬 개발 서버
 * - 정적 파일 제공
 * - 클라이언트에 공개 가능한 Kakao Map 키만 전달
 * - T-map 도보 경로 API는 서버에서 프록시 (앱 키 노출 방지)
 */
require("dotenv").config();

const express = require("express");
const path = require("path");
const {
  buildKstDate,
  getSunPosition,
  formatKstTime,
  getCurrentKstMinutes,
} = require("./lib/solar");
const {
  fetchShadeContext,
  analyzeShadeAtTime,
  boundsFromCoordinates,
  circleToPolygon,
} = require("./lib/shade-service");

const app = express();
const PORT = process.env.PORT || 3000;

const TMAP_PEDESTRIAN_URL =
  "https://apis.openapi.sk.com/tmap/routes/pedestrian?version=1";

/** 경로별 그늘 데이터 캐시 — 시간바 조절 시 재조회 방지 */
const shadeContextCache = new Map();
const SHADE_CACHE_TTL_MS = 10 * 60 * 1000;

app.use(express.json());
app.use(express.static(path.join(__dirname)));

/** 브라우저에 노출해도 되는 공개 설정만 반환 */
app.get("/api/config", function (_req, res) {
  const kakaoMapKey = process.env.NEXT_PUBLIC_KAKAO_MAP_KEY;

  if (!kakaoMapKey) {
    return res.status(500).json({
      error: "NEXT_PUBLIC_KAKAO_MAP_KEY가 .env에 설정되지 않았습니다.",
    });
  }

  res.json({ kakaoMapKey: kakaoMapKey });
});

/** 현재 KST 시각·태양 위치 (시간바 초기값) */
app.get("/api/sun/now", function (req, res) {
  const lat = Number(req.query.lat) || 37.394658;
  const lng = Number(req.query.lng) || 127.111716;
  const kstMinutes = getCurrentKstMinutes();
  const date = buildKstDate(kstMinutes);
  const sun = getSunPosition(lat, lng, date);

  res.json({
    kstMinutes: kstMinutes,
    kstTime: formatKstTime(kstMinutes),
    altitude: Math.round(sun.altitude * 10) / 10,
    azimuth: Math.round(sun.azimuth * 10) / 10,
  });
});

/**
 * 경로 + KST 시각 기준 그늘·그림자 분석
 * 건물·그늘막·가로수 그림자와 경로의 그늘/햇볕 구간 반환
 */
app.post("/api/shade/analyze", async function (req, res) {
  const coordinates = req.body.coordinates;
  const lat = Number(req.body.lat);
  const lng = Number(req.body.lng);
  const kstMinutes = Number(req.body.kstMinutes);

  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    return res.status(400).json({ error: "경로 좌표가 필요합니다." });
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return res.status(400).json({ error: "유효한 위치가 필요합니다." });
  }
  if (!Number.isFinite(kstMinutes) || kstMinutes < 0 || kstMinutes > 1439) {
    return res.status(400).json({ error: "유효한 KST 시각(분)이 필요합니다." });
  }

  try {
    const bounds = boundsFromCoordinates(coordinates);
    const cacheKey = [
      bounds.minLat.toFixed(4),
      bounds.maxLat.toFixed(4),
      bounds.minLng.toFixed(4),
      bounds.maxLng.toFixed(4),
    ].join(":");

    let context = getCachedShadeContext(cacheKey);
    if (!context) {
      context = await fetchShadeContext(bounds);
      setCachedShadeContext(cacheKey, context);
    }

    const analysis = analyzeShadeAtTime(coordinates, context, lat, lng, kstMinutes);

    const mapShadows = {
      buildings: analysis.buildingShadows.map(function (item) {
        return {
          type: "building",
          polygon: item.polygon,
        };
      }),
      canopies: analysis.canopyShadows.map(function (item) {
        return {
          type: "canopy",
          polygon: circleToPolygon(item.lat, item.lng, item.radius),
        };
      }),
      trees: analysis.treeShadows.map(function (item) {
        return {
          type: "tree",
          polygon: circleToPolygon(item.lat, item.lng, item.radius),
        };
      }),
    };

    res.json({
      kstTime: formatKstTime(kstMinutes),
      sun: {
        altitude: Math.round(analysis.sun.altitude * 10) / 10,
        azimuth: Math.round(analysis.sun.azimuth * 10) / 10,
      },
      shadeRatio: analysis.shadeRatio,
      sunExposureMinutes: analysis.sunExposureMinutes,
      routeSegments: analysis.routeSegments,
      shadows: mapShadows,
      counts: {
        buildings: context.buildings.length,
        canopies: context.canopies.length,
        trees: context.trees.length,
      },
    });
  } catch (error) {
    console.error("[shade/analyze]", error.message);
    res.status(502).json({
      error: "그늘 분석에 실패했습니다.",
      detail: error.message,
    });
  }
});

function getCachedShadeContext(cacheKey) {
  const cached = shadeContextCache.get(cacheKey);
  if (!cached) {
    return null;
  }
  if (Date.now() - cached.at > SHADE_CACHE_TTL_MS) {
    shadeContextCache.delete(cacheKey);
    return null;
  }
  return cached.data;
}

function setCachedShadeContext(cacheKey, data) {
  shadeContextCache.set(cacheKey, { at: Date.now(), data: data });
}

/**
 * 출발점 기준 도보 회귀(루프) 경로 계산
 * 중간 경유지 3개를 원형으로 배치한 뒤 구간별 T-map 도보 경로를 이어 붙임
 */
app.post("/api/route/loop", async function (req, res) {
  const tmapKey = process.env.NEXT_PUBLIC_TMAP_KEY || process.env.TMAP_KEY;

  if (!tmapKey) {
    return res.status(500).json({
      error: "NEXT_PUBLIC_TMAP_KEY가 .env에 설정되지 않았습니다.",
    });
  }

  const lat = Number(req.body.lat);
  const lng = Number(req.body.lng);
  const distanceMeters = Number(req.body.distanceMeters) || 2000;

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return res.status(400).json({ error: "유효한 출발 좌표가 필요합니다." });
  }

  try {
    const waypoints = buildLoopWaypoints(lat, lng, distanceMeters);
    const routePoints = [ { lat, lng }, ...waypoints, { lat, lng } ];

    let totalDistance = 0;
    let totalTime = 0;
    const mergedCoordinates = [];

    for (let i = 0; i < routePoints.length - 1; i += 1) {
      const segment = await fetchPedestrianSegment(
        tmapKey,
        routePoints[i],
        routePoints[i + 1]
      );

      totalDistance += segment.distance;
      totalTime += segment.time;

      // 구간 연결 시 첫 좌표 중복 제거
      if (mergedCoordinates.length > 0) {
        segment.coordinates.shift();
      }
      mergedCoordinates.push(...segment.coordinates);
    }

    res.json({
      coordinates: mergedCoordinates,
      distanceMeters: Math.round(totalDistance),
      durationSeconds: Math.round(totalTime),
      waypointCount: waypoints.length,
    });
  } catch (error) {
    console.error("[route/loop]", error.message);
    res.status(502).json({
      error: "도보 회귀 경로를 계산하지 못했습니다.",
      detail: error.message,
    });
  }
});

/** 목표 둘레에 맞춰 원형 경유지 생성 */
function buildLoopWaypoints(centerLat, centerLng, targetDistanceMeters) {
  const waypointCount = 3;
  const radiusMeters = targetDistanceMeters / (2 * Math.PI * 0.9);
  const waypoints = [];

  for (let index = 0; index < waypointCount; index += 1) {
    const angle = ((2 * Math.PI) / waypointCount) * index;
    const latOffset = (radiusMeters / 111320) * Math.cos(angle);
    const lngOffset =
      (radiusMeters / (111320 * Math.cos((centerLat * Math.PI) / 180))) *
      Math.sin(angle);

    waypoints.push({
      lat: centerLat + latOffset,
      lng: centerLng + lngOffset,
    });
  }

  return waypoints;
}

/** T-map 도보 경로 단일 구간 조회 */
async function fetchPedestrianSegment(tmapKey, start, end) {
  const response = await fetch(TMAP_PEDESTRIAN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      appKey: tmapKey,
    },
    body: JSON.stringify({
      startX: String(start.lng),
      startY: String(start.lat),
      endX: String(end.lng),
      endY: String(end.lat),
      reqCoordType: "WGS84GEO",
      resCoordType: "WGS84GEO",
      startName: "출발",
      endName: "경유",
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error("T-map API 오류: " + response.status + " " + body);
  }

  const data = await response.json();
  const coordinates = parsePedestrianCoordinates(data);
  const summary = findPedestrianSummary(data);

  if (coordinates.length === 0) {
    throw new Error("T-map 응답에 경로 좌표가 없습니다.");
  }

  return {
    coordinates: coordinates,
    distance: Number(summary.totalDistance) || 0,
    time: Number(summary.totalTime) || 0,
  };
}

/** T-map GeoJSON에서 LineString 좌표만 추출 (첫 feature는 출발 Point인 경우가 많음) */
function parsePedestrianCoordinates(data) {
  const features = data.features || [];
  const coordinates = [];

  features.forEach(function (feature) {
    const geometry = feature.geometry;
    if (!geometry || !geometry.coordinates) {
      return;
    }

    if (geometry.type === "LineString") {
      geometry.coordinates.forEach(function (coord) {
        pushCoordinate(coordinates, coord);
      });
      return;
    }

    if (geometry.type === "MultiLineString") {
      geometry.coordinates.forEach(function (line) {
        line.forEach(function (coord) {
          pushCoordinate(coordinates, coord);
        });
      });
    }
  });

  return coordinates;
}

function pushCoordinate(target, coord) {
  if (!Array.isArray(coord) || coord.length < 2) {
    return;
  }

  const lng = Number(coord[0]);
  const lat = Number(coord[1]);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return;
  }

  target.push({ lng: lng, lat: lat });
}

/** 거리·시간 요약 — LineString feature의 properties에서 조회 */
function findPedestrianSummary(data) {
  const features = data.features || [];

  for (let index = features.length - 1; index >= 0; index -= 1) {
    const properties = features[index].properties;
    if (
      properties &&
      (properties.totalDistance != null || properties.totalTime != null)
    ) {
      return properties;
    }
  }

  return {};
}

// Vercel은 serverless로 app을 import, 로컬은 listen
module.exports = app;

if (!process.env.VERCEL) {
  app.listen(PORT, function () {
    console.log("태양을 피하고 싶어 — http://localhost:" + PORT);
  });
}
