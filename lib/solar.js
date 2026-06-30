/**
 * 한국(KST) 기준 태양 고도각·방위각 계산 (SunCalc)
 */
const SunCalc = require("suncalc");

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** KST Date 객체 생성 (오늘 날짜 + 분 단위 시각) */
function buildKstDate(minutesFromMidnight, baseDate) {
  const base = baseDate ? new Date(baseDate) : new Date();
  const kstNow = new Date(base.getTime() + KST_OFFSET_MS);
  const year = kstNow.getUTCFullYear();
  const month = kstNow.getUTCMonth();
  const day = kstNow.getUTCDate();
  const hour = Math.floor(minutesFromMidnight / 60);
  const minute = minutesFromMidnight % 60;
  const utcMs = Date.UTC(year, month, day, hour - 9, minute, 0);
  return new Date(utcMs);
}

/** 위·경도와 시각 기준 태양 위치 (고도·방위: 북=0°, 동=90°) */
function getSunPosition(lat, lng, date) {
  const position = SunCalc.getPosition(date, lat, lng);

  return {
    altitude: Math.max(0, position.altitude),
    azimuth: position.azimuth,
    zenith: 90 - position.altitude,
  };
}

function formatKstTime(minutesFromMidnight) {
  const hour = Math.floor(minutesFromMidnight / 60);
  const minute = minutesFromMidnight % 60;
  return String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
}

function getCurrentKstMinutes() {
  const kst = new Date(Date.now() + KST_OFFSET_MS);
  return kst.getUTCHours() * 60 + kst.getUTCMinutes();
}

module.exports = {
  buildKstDate,
  getSunPosition,
  formatKstTime,
  getCurrentKstMinutes,
  KST_OFFSET_MS,
};
