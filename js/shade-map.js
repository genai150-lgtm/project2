/**
 * 지도 위 그림자·그늘/햇볕 경로 렌더링
 */
window.ShadeMap = (function () {
  "use strict";

  var SHADOW_STYLES = {
    building: {
      fillColor: "#1b4332",
      fillOpacity: 0.35,
      strokeColor: "#1b4332",
      strokeOpacity: 0.5,
      strokeWeight: 1,
    },
    canopy: {
      fillColor: "#40916c",
      fillOpacity: 0.3,
      strokeColor: "#2d6a4f",
      strokeOpacity: 0.55,
      strokeWeight: 1,
    },
    tree: {
      fillColor: "#52b788",
      fillOpacity: 0.28,
      strokeColor: "#40916c",
      strokeOpacity: 0.5,
      strokeWeight: 1,
    },
  };

  var shadowOverlays = [];
  var routeOverlays = [];

  function clearShadows() {
    shadowOverlays.forEach(function (overlay) {
      overlay.setMap(null);
    });
    shadowOverlays = [];
  }

  function clearRoute() {
    routeOverlays.forEach(function (overlay) {
      overlay.setMap(null);
    });
    routeOverlays = [];
  }

  function toLatLng(point) {
    return new kakao.maps.LatLng(point.lat, point.lng);
  }

  /** 건물·그늘막·가로수 그림자 폴리곤 표시 */
  function drawShadows(map, shadows) {
    clearShadows();
    if (!map || !shadows) {
      return;
    }

    ["buildings", "canopies", "trees"].forEach(function (groupKey) {
      var typeKey =
        groupKey === "buildings"
          ? "building"
          : groupKey === "canopies"
            ? "canopy"
            : "tree";
      var style = SHADOW_STYLES[typeKey];
      var items = shadows[groupKey] || [];

      items.forEach(function (item) {
        if (!item.polygon || item.polygon.length < 3) {
          return;
        }

        var path = item.polygon.map(toLatLng);
        var polygon = new kakao.maps.Polygon({
          map: map,
          path: path,
          fillColor: style.fillColor,
          fillOpacity: style.fillOpacity,
          strokeColor: style.strokeColor,
          strokeOpacity: style.strokeOpacity,
          strokeWeight: style.strokeWeight,
        });
        shadowOverlays.push(polygon);
      });
    });
  }

  /** 시간대별 그늘/햇볕 구간으로 경로 색상 분리 */
  function drawRouteSegments(map, segments) {
    clearRoute();
    if (!map || !segments || segments.length === 0) {
      return;
    }

    segments.forEach(function (segment) {
      var polyline = new kakao.maps.Polyline({
        map: map,
        path: [toLatLng(segment.start), toLatLng(segment.end)],
        strokeWeight: 6,
        strokeColor: segment.shaded ? "#2d6a4f" : "#f4a261",
        strokeOpacity: segment.shaded ? 0.9 : 0.85,
        strokeStyle: "solid",
        zIndex: segment.shaded ? 2 : 1,
      });
      routeOverlays.push(polyline);
    });
  }

  function clearAll() {
    clearShadows();
    clearRoute();
  }

  return {
    drawShadows: drawShadows,
    drawRouteSegments: drawRouteSegments,
    clearAll: clearAll,
    clearShadows: clearShadows,
    clearRoute: clearRoute,
  };
})();
