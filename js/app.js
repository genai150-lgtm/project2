/**
 * 태양을 피하고 싶어 — 지도 클릭 출발지 + 산책 경로 + 시간별 그늘
 */
(function () {
  "use strict";

  var DEFAULT_CENTER = { lat: 37.394658, lng: 127.111716 };
  var DEFAULT_LEVEL = 4;
  var TIME_MIN = 6 * 60;
  var TIME_MAX = 20 * 60;

  var map = null;
  var startMarker = null;
  var startPoint = null;
  var isLoadingRoute = false;
  var currentRouteCoords = null;
  var shadeAnalyzeTimer = null;

  var startCoordsEl = document.getElementById("startCoords");
  var findLoopBtn = document.getElementById("findLoopBtn");
  var distanceSelect = document.getElementById("distanceSelect");
  var mapLoading = document.getElementById("mapLoading");
  var timeBar = document.getElementById("timeBar");
  var timeSlider = document.getElementById("timeSlider");
  var timeLabel = document.getElementById("timeLabel");
  var sunInfo = document.getElementById("sunInfo");
  var comfortValue = document.getElementById("comfortValue");
  var comfortLabel = document.getElementById("comfortLabel");
  var comfortDesc = document.getElementById("comfortDesc");
  var comfortBar = document.getElementById("comfortBar");
  var comfortBarFill = document.getElementById("comfortBarFill");

  init();

  function init() {
    fetch("/api/config")
      .then(function (res) {
        if (!res.ok) {
          return res.json().then(function (body) {
            throw new Error(body.error || "설정을 불러오지 못했습니다.");
          });
        }
        return res.json();
      })
      .then(function (config) {
        return loadKakaoSdk(config.kakaoMapKey);
      })
      .then(initMap)
      .then(initTimeBar)
      .catch(function (error) {
        hideMapLoading();
        startCoordsEl.textContent = error.message;
        startCoordsEl.style.color = "var(--color-comfort-low)";
      });

    findLoopBtn.addEventListener("click", findWalkRoute);
    timeSlider.addEventListener("input", onTimeSliderChange);
  }

  function loadKakaoSdk(appKey) {
    return new Promise(function (resolve, reject) {
      if (window.kakao && window.kakao.maps) {
        window.kakao.maps.load(resolve);
        return;
      }

      var script = document.createElement("script");
      script.src =
        "https://dapi.kakao.com/v2/maps/sdk.js?appkey=" +
        encodeURIComponent(appKey) +
        "&autoload=false";
      script.onload = function () {
        window.kakao.maps.load(resolve);
      };
      script.onerror = function () {
        reject(new Error("Kakao Map SDK를 불러오지 못했습니다."));
      };
      document.head.appendChild(script);
    });
  }

  function initMap() {
    var container = document.getElementById("mapContainer");
    var mapDiv = document.createElement("div");
    mapDiv.id = "map";
    container.appendChild(mapDiv);

    map = new kakao.maps.Map(mapDiv, {
      center: new kakao.maps.LatLng(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng),
      level: DEFAULT_LEVEL,
    });

    kakao.maps.event.addListener(map, "click", function (mouseEvent) {
      setStartPoint(mouseEvent.latLng);
    });

    window.addEventListener("resize", function () {
      if (map) {
        map.relayout();
      }
    });

    hideMapLoading();
    relayoutMap();
  }

  function initTimeBar() {
    return fetch(
      "/api/sun/now?lat=" +
        DEFAULT_CENTER.lat +
        "&lng=" +
        DEFAULT_CENTER.lng
    )
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        var minutes = clampTime(data.kstMinutes || 12 * 60);
        timeSlider.min = String(TIME_MIN);
        timeSlider.max = String(TIME_MAX);
        timeSlider.step = "15";
        timeSlider.value = String(minutes);
        updateTimeLabel(minutes, data.altitude, data.azimuth);
      })
      .catch(function () {
        timeSlider.value = String(12 * 60);
        updateTimeLabel(12 * 60, null, null);
      });
  }

  function onTimeSliderChange() {
    if (!currentRouteCoords || !startPoint) {
      updateTimeLabel(Number(timeSlider.value), null, null);
      return;
    }

    clearTimeout(shadeAnalyzeTimer);
    shadeAnalyzeTimer = setTimeout(function () {
      analyzeShadeForCurrentTime();
    }, 180);
  }

  function setStartPoint(latLng) {
    startPoint = { lat: latLng.getLat(), lng: latLng.getLng() };
    currentRouteCoords = null;
    window.ShadeMap.clearAll();

    if (startMarker) {
      startMarker.setMap(null);
    }

    startMarker = new kakao.maps.Marker({
      map: map,
      position: latLng,
      title: "출발지 (회귀 지점)",
    });

    startCoordsEl.textContent =
      startPoint.lat.toFixed(5) + ", " + startPoint.lng.toFixed(5);
    startCoordsEl.classList.add("is-set");
    findLoopBtn.disabled = false;
    comfortLabel.textContent = "산책 경로를 찾아보세요";
    timeBar.hidden = true;
    resetRouteSummary("—");
  }

  function findWalkRoute() {
    if (!startPoint || isLoadingRoute) {
      return;
    }

    isLoadingRoute = true;
    findLoopBtn.disabled = true;
    findLoopBtn.textContent = "경로 계산 중…";
    resetRouteSummary("계산 중…");

    fetch("/api/route/loop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lat: startPoint.lat,
        lng: startPoint.lng,
        distanceMeters: Number(distanceSelect.value),
      }),
    })
      .then(function (res) {
        return res.json().then(function (body) {
          if (!res.ok) {
            throw new Error(body.error || "경로 계산 실패");
          }
          return body;
        });
      })
      .then(function (route) {
        currentRouteCoords = route.coordinates.filter(function (coord) {
          return isValidCoordinate(coord.lat, coord.lng);
        });
        fitMapToRoute(currentRouteCoords);
        updateRouteSummary(route);
        timeBar.hidden = false;
        return analyzeShadeForCurrentTime();
      })
      .catch(function (error) {
        alert(error.message);
        resetRouteSummary("—");
        comfortLabel.textContent = "경로 계산에 실패했습니다";
      })
      .finally(function () {
        isLoadingRoute = false;
        findLoopBtn.disabled = false;
        findLoopBtn.textContent = "산책 경로 찾기";
      });
  }

  function analyzeShadeForCurrentTime() {
    if (!currentRouteCoords || !startPoint) {
      return Promise.resolve();
    }

    var kstMinutes = Number(timeSlider.value);

    return fetch("/api/shade/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        coordinates: currentRouteCoords,
        lat: startPoint.lat,
        lng: startPoint.lng,
        kstMinutes: kstMinutes,
      }),
    })
      .then(function (res) {
        return res.json().then(function (body) {
          if (!res.ok) {
            throw new Error(body.error || "그늘 분석 실패");
          }
          return body;
        });
      })
      .then(function (analysis) {
        window.ShadeMap.drawShadows(map, analysis.shadows);
        window.ShadeMap.drawRouteSegments(map, analysis.routeSegments);
        updateTimeLabel(
          kstMinutes,
          analysis.sun.altitude,
          analysis.sun.azimuth
        );
        updateShadeSummary(analysis);
        relayoutMap();
      })
      .catch(function (error) {
        console.error(error);
        comfortLabel.textContent = error.message || "그늘 분석에 실패했습니다";
      });
  }

  function fitMapToRoute(coordinates) {
    if (!coordinates || coordinates.length === 0) {
      return;
    }

    var bounds = new kakao.maps.LatLngBounds();
    coordinates.forEach(function (coord) {
      bounds.extend(new kakao.maps.LatLng(coord.lat, coord.lng));
    });
    map.setBounds(bounds, 48, 48, 48, 48);
    relayoutMap();
  }

  function updateTimeLabel(minutes, altitude, azimuth) {
    timeLabel.textContent = formatMinutes(minutes) + " (KST)";
    if (altitude == null || azimuth == null) {
      sunInfo.textContent = "태양 위치 계산 중…";
      return;
    }
    sunInfo.textContent =
      "고도 " + altitude + "° · 방위 " + Math.round(azimuth) + "°";
  }

  function updateShadeSummary(analysis) {
    document.getElementById("shadeRatio").textContent = analysis.shadeRatio + "%";
    document.getElementById("sunExposure").textContent =
      "약 " + analysis.sunExposureMinutes + "분";
    updateComfort(analysis.shadeRatio);
    comfortDesc.textContent =
      "건물 " +
      analysis.counts.buildings +
      " · 그늘막 " +
      analysis.counts.canopies +
      " · 가로수 " +
      analysis.counts.trees +
      " 기준";
  }

  function updateRouteSummary(route) {
    document.getElementById("routeDistance").textContent = formatDistance(
      route.distanceMeters
    );
    document.getElementById("routeDuration").textContent = formatDuration(
      route.durationSeconds
    );
  }

  function updateComfort(shadeRatio) {
    var score = Math.min(98, Math.max(20, Math.round(shadeRatio * 0.85 + 15)));
    var label = "보통";
    var desc = "시간대에 따라 그늘 비율이 달라집니다";
    var color = "var(--color-comfort-mid)";

    if (score >= 80) {
      label = "매우 쾌적";
      color = "var(--color-comfort-high)";
    } else if (score >= 60) {
      label = "쾌적";
      color = "var(--color-comfort-high)";
    } else if (score < 40) {
      label = "주의";
      desc = "햇볕 노출이 많은 시간대입니다";
      color = "var(--color-comfort-low)";
    }

    comfortValue.textContent = score;
    comfortValue.style.color = color;
    comfortLabel.textContent = label;
    comfortDesc.textContent = desc;
    comfortBar.setAttribute("aria-valuenow", String(score));
    comfortBarFill.style.width = score + "%";
  }

  function clampTime(minutes) {
    return Math.min(TIME_MAX, Math.max(TIME_MIN, minutes));
  }

  function formatMinutes(minutes) {
    var hour = Math.floor(minutes / 60);
    var minute = minutes % 60;
    return String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
  }

  function isValidCoordinate(lat, lng) {
    return (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= 33 &&
      lat <= 39 &&
      lng >= 124 &&
      lng <= 132
    );
  }

  function formatDistance(meters) {
    if (meters >= 1000) {
      return (meters / 1000).toFixed(1) + " km";
    }
    return meters + " m";
  }

  function formatDuration(seconds) {
    var minutes = Math.max(1, Math.round(seconds / 60));
    return "약 " + minutes + "분";
  }

  function resetRouteSummary(value) {
    document.getElementById("routeDistance").textContent = value;
    document.getElementById("routeDuration").textContent = value;
    document.getElementById("shadeRatio").textContent = value;
    document.getElementById("sunExposure").textContent = value;
  }

  function relayoutMap() {
    if (!map) {
      return;
    }
    setTimeout(function () {
      map.relayout();
    }, 0);
  }

  function hideMapLoading() {
    if (mapLoading) {
      mapLoading.classList.add("is-hidden");
    }
  }
})();
