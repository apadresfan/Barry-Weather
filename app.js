"use strict";
/* Barry Weather — standalone static version.
   Temperature, wind, wind chill, and air pressure at YOUR elevation.
   Pressure is always the actual surface pressure at the saved elevation,
   never the sea-level-adjusted number. No background checks: weather is
   fetched when the page opens or when Refresh is tapped. */

var SETTINGS_KEY = "barryWeather.settings.v1";
var CACHE_KEY = "barryWeather.cache.v1";
var INSTALL_KEY = "barryWeather.installDismissed.v1";
var HPA_TO_INHG = 0.02953;
var FT_TO_M = 0.3048;

var state = {
  settings: null,      // {name, admin, lat, lon, elevationFt, terrain}
  weather: null,       // normalized payload (see normalize functions)
  view: "main",
  setupDraft: null,    // place picked in setup, before saving
  terrain: "slope",
  loading: false
};

function $(id) { return document.getElementById(id); }
function round(n) { return n == null || isNaN(n) ? null : Math.round(n); }
function fmtTemp(n) { var r = round(n); return r == null ? "—" : r + "°"; }
function fmtPressure(n) { return n == null || isNaN(n) ? "—" : n.toFixed(2); }

var DIRS = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
function dirName(deg) {
  if (deg == null || isNaN(deg)) return "";
  return DIRS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

function trendWord(deltaInHg) {
  if (deltaInHg == null || isNaN(deltaInHg)) return "Steady";
  if (deltaInHg >= 0.02) return "Rising ↑";
  if (deltaInHg <= -0.02) return "Falling ↓";
  return "Steady";
}

function windChillF(tempF, windMph) {
  if (tempF == null || windMph == null) return tempF;
  if (tempF > 50 || windMph <= 3) return tempF;
  var v = Math.pow(windMph, 0.16);
  return 35.74 + 0.6215 * tempF - 35.75 * v + 0.4275 * tempF * v;
}

/* Sea-level pressure -> actual pressure at elevation (barometric formula). */
function pressureAtElevationInHg(seaLevelHpa, elevationM) {
  if (seaLevelHpa == null) return null;
  var factor = Math.pow(1 - 2.25577e-5 * elevationM, 5.25588);
  return seaLevelHpa * factor * HPA_TO_INHG;
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

/* ---------------- Barry artwork ---------------- */
function blobUrl(dataUri) {
  try {
    var parts = dataUri.split(",");
    var mime = parts[0].match(/:(.*?);/)[1];
    var bin = atob(parts[1]);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch (e) {
    return dataUri;
  }
}

function initBarry() {
  var assets = window.BARRY_ASSETS || {};
  var still = $("barryStill");
  var video = $("barryVideo");
  if (assets.still) still.src = assets.still;
  if (assets.icon180) {
    var link = document.querySelector('link[rel="apple-touch-icon"]');
    if (link) link.href = assets.icon180;
  }
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!assets.loop || reduced) { video.remove(); return; }
  video.poster = assets.still || "";
  video.src = blobUrl(assets.loop);
  video.addEventListener("playing", function () { video.classList.add("playing"); });
  var inView = true;
  function syncPlayback() {
    if (!document.hidden && inView) {
      var p = video.play();
      if (p && p.catch) p.catch(function () { /* poster/still stays */ });
    } else {
      video.pause();
    }
  }
  document.addEventListener("visibilitychange", syncPlayback);
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      inView = entries[0].isIntersecting;
      syncPlayback();
    }, { threshold: 0.15 }).observe(video);
  }
  syncPlayback();
}

/* ---------------- settings & cache ---------------- */
function loadSettings() {
  try {
    var s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    if (s && typeof s.lat === "number" && typeof s.lon === "number") return s;
  } catch (e) { /* ignore */ }
  return null;
}
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
}
function settingsSignature(s) {
  return [s.lat.toFixed(3), s.lon.toFixed(3), Math.round(s.elevationFt)].join("|");
}
function loadCache(settings) {
  try {
    var c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (c && c.version === 1 && c.signature === settingsSignature(settings) && c.weather) {
      return c.weather;
    }
  } catch (e) { /* ignore */ }
  return null;
}
function saveCache(settings, weather) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      version: 1, signature: settingsSignature(settings), weather: weather
    }));
  } catch (e) { /* ignore */ }
}

/* ---------------- time labels ---------------- */
function hourLabelFromHour(h) {
  var suffix = h >= 12 ? "PM" : "AM";
  var hr = h % 12; if (hr === 0) hr = 12;
  return hr + " " + suffix;
}
function dayLabel(dateStr, index) {
  if (index === 0) return "Today";
  if (index === 1) return "Tomorrow";
  var p = dateStr.split("-");
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  return d.toLocaleDateString(undefined, { weekday: "long" });
}
function daySubLabel(dateStr) {
  var p = dateStr.split("-");
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

/* ---------------- Open-Meteo ---------------- */
function fetchOpenMeteo(settings) {
  var elevationM = Math.round(settings.elevationFt * FT_TO_M);
  var url = "https://api.open-meteo.com/v1/forecast" +
    "?latitude=" + settings.lat + "&longitude=" + settings.lon +
    "&elevation=" + elevationM +
    "&current=temperature_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure" +
    "&hourly=temperature_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure" +
    "&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_min,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant" +
    "&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=7";
  return fetch(url).then(function (res) {
    if (!res.ok) throw new Error("Open-Meteo " + res.status);
    return res.json();
  }).then(function (data) {
    if (!data || !data.current || !data.hourly || !data.daily) throw new Error("Open-Meteo bad data");
    return normalizeOpenMeteo(data);
  });
}

function normalizeOpenMeteo(data) {
  var cur = data.current, h = data.hourly, d = data.daily;
  var nowStr = cur.time; // local ISO at the place, e.g. 2025-12-25T14:15
  var startIdx = 0;
  for (var i = 0; i < h.time.length; i++) {
    if (h.time[i] >= nowStr.slice(0, 13) + ":00") { startIdx = i; break; }
    startIdx = i;
  }
  function pressureAt(idx) {
    var v = h.surface_pressure[idx];
    return v == null ? null : v * HPA_TO_INHG;
  }
  var hours = [];
  for (var j = startIdx; j < Math.min(startIdx + 24, h.time.length); j++) {
    hours.push({
      timeLabel: hourLabelFromHour(+h.time[j].slice(11, 13)),
      temp: h.temperature_2m[j],
      chill: h.apparent_temperature[j],
      wind: h.wind_speed_10m[j],
      dir: h.wind_direction_10m[j],
      gust: h.wind_gusts_10m[j],
      pressure: pressureAt(j)
    });
  }
  // Tonight's low: coldest hour from now through tomorrow 8 AM.
  var tonightLow = null;
  for (var k = startIdx; k < Math.min(startIdx + 20, h.time.length); k++) {
    var hr = +h.time[k].slice(11, 13);
    if (k > startIdx && hr === 9) break;
    if (tonightLow == null || h.temperature_2m[k] < tonightLow) tonightLow = h.temperature_2m[k];
  }
  var days = [];
  for (var n = 0; n < d.time.length; n++) {
    var dateStr = d.time[n];
    var noonIdx = h.time.indexOf(dateStr + "T12:00");
    var morningIdx = h.time.indexOf(dateStr + "T06:00");
    var eveningIdx = h.time.indexOf(dateStr + "T18:00");
    var pNoon = noonIdx >= 0 ? pressureAt(noonIdx) : null;
    var trend = "Steady";
    if (morningIdx >= 0 && eveningIdx >= 0 && pressureAt(morningIdx) != null && pressureAt(eveningIdx) != null) {
      trend = trendWord(pressureAt(eveningIdx) - pressureAt(morningIdx));
    }
    days.push({
      label: dayLabel(dateStr, n),
      sub: daySubLabel(dateStr),
      high: d.temperature_2m_max[n],
      low: d.temperature_2m_min[n],
      wind: d.wind_speed_10m_max[n],
      gust: d.wind_gusts_10m_max[n],
      dir: d.wind_direction_10m_dominant[n],
      chill: d.apparent_temperature_min[n],
      pressure: pNoon,
      trend: trend
    });
  }
  var curPressure = cur.surface_pressure == null ? null : cur.surface_pressure * HPA_TO_INHG;
  var pastIdx = Math.max(0, startIdx - 3);
  var trendNow = (curPressure != null && pressureAt(pastIdx) != null)
    ? trendWord(curPressure - pressureAt(pastIdx)) : "Steady";
  return {
    source: "Open-Meteo",
    fetchedAt: Date.now(),
    current: {
      temp: cur.temperature_2m,
      chill: cur.apparent_temperature,
      wind: cur.wind_speed_10m,
      dir: cur.wind_direction_10m,
      gust: cur.wind_gusts_10m,
      pressure: curPressure,
      trend: trendNow
    },
    tonightLow: tonightLow != null ? tonightLow : (days[0] ? days[0].low : null),
    hours: hours,
    days: days
  };
}

/* ---------------- MET Norway fallback ---------------- */
function fetchMetNorway(settings) {
  var elevationM = Math.round(settings.elevationFt * FT_TO_M);
  var url = "https://api.met.no/weatherapi/locationforecast/2.0/compact" +
    "?lat=" + settings.lat.toFixed(4) + "&lon=" + settings.lon.toFixed(4) +
    "&altitude=" + elevationM;
  return fetch(url).then(function (res) {
    if (!res.ok) throw new Error("MET Norway " + res.status);
    return res.json();
  }).then(function (data) {
    var series = data && data.properties && data.properties.timeseries;
    if (!series || !series.length) throw new Error("MET Norway bad data");
    return normalizeMetNorway(series, elevationM);
  });
}

function normalizeMetNorway(series, elevationM) {
  var now = Date.now();
  var entries = series.map(function (entry) {
    var det = entry.data.instant.details;
    var tempF = det.air_temperature == null ? null : det.air_temperature * 9 / 5 + 32;
    var windMph = det.wind_speed == null ? null : det.wind_speed * 2.23694;
    var gustMph = det.wind_speed_of_gust == null ? null : det.wind_speed_of_gust * 2.23694;
    return {
      time: new Date(entry.time),
      temp: tempF,
      chill: windChillF(tempF, windMph),
      wind: windMph,
      dir: det.wind_from_direction,
      gust: gustMph,
      pressure: pressureAtElevationInHg(det.air_pressure_at_sea_level, elevationM)
    };
  }).filter(function (e) { return !isNaN(e.time.getTime()); });

  var startIdx = 0;
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].time.getTime() >= now - 30 * 60000) { startIdx = i; break; }
    startIdx = i;
  }
  var cur = entries[startIdx];
  var past = entries[Math.max(0, startIdx - 3)];
  var hours = entries.slice(startIdx, startIdx + 24).map(function (e) {
    return {
      timeLabel: hourLabelFromHour(e.time.getHours()),
      temp: e.temp, chill: e.chill, wind: e.wind,
      dir: e.dir, gust: e.gust, pressure: e.pressure
    };
  });
  var tonightLow = null;
  entries.slice(startIdx, startIdx + 20).forEach(function (e) {
    if (tonightLow == null || e.temp < tonightLow) tonightLow = e.temp;
  });
  // Group into local days for the forecast.
  var byDay = {}, order = [];
  entries.forEach(function (e) {
    var key = e.time.getFullYear() + "-" +
      String(e.time.getMonth() + 1).padStart(2, "0") + "-" +
      String(e.time.getDate()).padStart(2, "0");
    if (!byDay[key]) { byDay[key] = []; order.push(key); }
    byDay[key].push(e);
  });
  var days = order.slice(0, 7).map(function (key, idx) {
    var list = byDay[key];
    var high = null, low = null, wind = null, gust = null, chill = null, dir = null;
    list.forEach(function (e) {
      if (high == null || e.temp > high) high = e.temp;
      if (low == null || e.temp < low) low = e.temp;
      if (wind == null || e.wind > wind) { wind = e.wind; dir = e.dir; }
      if (e.gust != null && (gust == null || e.gust > gust)) gust = e.gust;
      if (chill == null || e.chill < chill) chill = e.chill;
    });
    var noon = list.reduce(function (best, e) {
      return Math.abs(e.time.getHours() - 12) < Math.abs(best.time.getHours() - 12) ? e : best;
    }, list[0]);
    var trend = "Steady";
    if (list.length > 2 && list[0].pressure != null && list[list.length - 1].pressure != null) {
      trend = trendWord(list[list.length - 1].pressure - list[0].pressure);
    }
    return {
      label: dayLabel(key, idx), sub: daySubLabel(key),
      high: high, low: low, wind: wind, gust: gust, dir: dir,
      chill: chill, pressure: noon.pressure, trend: trend
    };
  });
  return {
    source: "MET Norway",
    fetchedAt: Date.now(),
    current: {
      temp: cur.temp, chill: cur.chill, wind: cur.wind, dir: cur.dir,
      gust: cur.gust, pressure: cur.pressure,
      trend: (cur.pressure != null && past.pressure != null)
        ? trendWord(cur.pressure - past.pressure) : "Steady"
    },
    tonightLow: tonightLow,
    hours: hours,
    days: days
  };
}

/* ---------------- rendering ---------------- */
function squareHtml(kind, label, bigHtml, subHtml) {
  return '<div class="square sq-' + kind + '" data-metric="' + kind +
    '" role="button" tabindex="0" aria-label="' + label + ' — tap for last 7 days">' +
    '<div class="label">' + label + "</div>" +
    '<div class="big">' + bigHtml + "</div>" +
    (subHtml ? '<div class="sub">' + subHtml + "</div>" : "") +
    "</div>";
}

function windSub(wind, dir, gust) {
  var parts = [];
  if (dir != null && wind != null && wind >= 1) parts.push("from " + dirName(dir));
  if (gust != null && wind != null && gust >= wind + 3) parts.push("gusts " + round(gust));
  return parts.join(" · ");
}

function renderMain(w) {
  var c = w.current;
  var colder = (c.temp != null && c.chill != null) ? round(c.temp - c.chill) : null;
  $("mainSquares").innerHTML =
    squareHtml("temp", "Temperature", fmtTemp(c.temp), "") +
    squareHtml("wind", "Wind", (round(c.wind) == null ? "—" : round(c.wind)) + '<span class="unit"> mph</span>',
      esc(windSub(c.wind, c.dir, c.gust))) +
    squareHtml("chill", "Wind chill", fmtTemp(c.chill),
      colder != null && colder >= 1 ? colder + "° colder" : "") +
    squareHtml("pressure", "Air pressure",
      fmtPressure(c.pressure) + '<span class="unit"> inHg</span>', esc(c.trend));
  if (w.tonightLow != null) {
    $("tonightLow").innerHTML = "Tonight's low <span>" + fmtTemp(w.tonightLow) + "</span>";
    $("tonightLow").hidden = false;
  } else {
    $("tonightLow").hidden = true;
  }
  $("next12").innerHTML = w.hours.slice(0, 12).map(function (h) {
    return '<div class="hour-chip">' +
      '<div class="chip-time">' + esc(h.timeLabel) + "</div>" +
      '<div class="chip-temp">' + fmtTemp(h.temp) + "</div>" +
      '<div class="chip-wind">' + (round(h.wind) == null ? "—" : round(h.wind) + " mph") + "</div>" +
      "</div>";
  }).join("");
}

function renderHourly(w) {
  $("hourlyList").innerHTML = w.hours.map(function (h) {
    var gust = (h.gust != null && h.wind != null && h.gust >= h.wind + 3)
      ? '<div class="hour-gust">gusts ' + round(h.gust) + " mph</div>" : "";
    return '<div class="hour-row">' +
      '<div class="hour-time">' + esc(h.timeLabel) + "</div>" +
      '<div class="hour-main"><div class="hour-temp">' + fmtTemp(h.temp) + "</div>" +
      '<div class="hour-chill">feels ' + fmtTemp(h.chill) + "</div></div>" +
      '<div class="hour-side"><div class="hour-wind">' +
        (round(h.wind) == null ? "—" : round(h.wind) + " mph " + dirName(h.dir)) + "</div>" +
      gust +
      '<div class="hour-pressure">' + fmtPressure(h.pressure) + " inHg</div></div>" +
      "</div>";
  }).join("");
}

function renderForecast(w) {
  $("forecastList").innerHTML = w.days.map(function (d) {
    return '<h3 class="day-heading">' + esc(d.label) + " · " + esc(d.sub) + "</h3>" +
      '<div class="squares">' +
      squareHtml("temp", "Temperature", fmtTemp(d.high), "low " + fmtTemp(d.low)) +
      squareHtml("wind", "Wind", (round(d.wind) == null ? "—" : round(d.wind)) + '<span class="unit"> mph</span>',
        esc(windSub(d.wind, d.dir, d.gust))) +
      squareHtml("chill", "Wind chill", fmtTemp(d.chill), "coldest feel") +
      squareHtml("pressure", "Air pressure",
        fmtPressure(d.pressure) + '<span class="unit"> inHg</span>', esc(d.trend)) +
      "</div>";
  }).join("");
}

function renderWeather() {
  var w = state.weather;
  if (!w) return;
  renderMain(w);
  renderHourly(w);
  renderForecast(w);
  $("sourceLine").textContent = "Weather from " + w.source +
    " · figured at " + Math.round(state.settings.elevationFt).toLocaleString() + " ft";
  $("updatedLine").textContent = "Updated " +
    new Date(w.fetchedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function showView(view) {
  state.view = view;
  ["main", "hourly", "forecast"].forEach(function (v) {
    $(v + "View").hidden = v !== view || !state.weather;
  });
  document.querySelectorAll(".tab").forEach(function (tab) {
    tab.classList.toggle("is-active", tab.dataset.view === view);
  });
}

function setStatus(text) {
  var bar = $("statusBar");
  if (text) { bar.textContent = text; bar.hidden = false; }
  else bar.hidden = true;
}

function updateHeader() {
  if (state.settings) {
    $("placeName").textContent = state.settings.name;
    $("placeSub").textContent = Math.round(state.settings.elevationFt).toLocaleString() +
      " ft · " + state.settings.terrain;
  } else {
    $("placeName").textContent = "Barry Weather";
    $("placeSub").textContent = "Temperature, Wind & Pressure";
  }
}

/* ---------------- loading weather ---------------- */
function loadWeather() {
  if (!state.settings || state.loading) return;
  state.loading = true;
  $("refreshBtn").classList.add("spinning");
  if (!state.weather) setStatus("Barry is checking the sky…");
  fetchOpenMeteo(state.settings)
    .catch(function () { return fetchMetNorway(state.settings); })
    .then(function (weather) {
      state.weather = weather;
      saveCache(state.settings, weather);
      $("errorView").hidden = true;
      $("tabs").hidden = false;
      setStatus("");
      renderWeather();
      showView(state.view);
    })
    .catch(function () {
      if (state.weather) {
        setStatus("Couldn't refresh — showing the last saved numbers.");
      } else {
        setStatus("");
        $("errorText").textContent =
          "Both weather services were unreachable. Check your connection and try again.";
        $("errorView").hidden = false;
      }
    })
    .then(function () {
      state.loading = false;
      $("refreshBtn").classList.remove("spinning");
    });
}

/* ---------------- setup ---------------- */
var searchTimer = null;
function searchPlaces(query) {
  var url = "https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=" +
    encodeURIComponent(query);
  return fetch(url).then(function (res) {
    if (!res.ok) throw new Error("geocoding " + res.status);
    return res.json();
  }).then(function (data) { return (data && data.results) || []; });
}

function openSetup(isFirst) {
  $("setupView").hidden = false;
  $("tabs").hidden = true;
  ["mainView", "hourlyView", "forecastView", "errorView"].forEach(function (id) { $(id).hidden = true; });
  $("setupTitle").textContent = isFirst
    ? "Meet Barry — set up your weather" : "Your place & elevation";
  $("cancelSetupBtn").hidden = isFirst;
  $("setupError").hidden = true;
  $("placeResults").innerHTML = "";
  if (state.settings) {
    state.setupDraft = {
      name: state.settings.name, admin: state.settings.admin || "",
      lat: state.settings.lat, lon: state.settings.lon
    };
    $("placeSearch").value = state.settings.name;
    $("elevationFt").value = Math.round(state.settings.elevationFt);
    setTerrain(state.settings.terrain || "slope");
    showChosenPlace();
  } else {
    state.setupDraft = null;
    $("placeSearch").value = "";
    $("elevationFt").value = "";
    setTerrain("slope");
    $("chosenPlace").hidden = true;
  }
  window.scrollTo(0, 0);
}

function closeSetup() {
  $("setupView").hidden = true;
  if (state.weather) {
    $("tabs").hidden = false;
    showView(state.view);
  }
}

function setTerrain(terrain) {
  state.terrain = terrain;
  document.querySelectorAll(".terrain-btn").forEach(function (btn) {
    var active = btn.dataset.terrain === terrain;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
  });
}

function showChosenPlace() {
  var box = $("chosenPlace");
  if (!state.setupDraft) { box.hidden = true; return; }
  box.textContent = "✓ " + state.setupDraft.name +
    (state.setupDraft.admin ? ", " + state.setupDraft.admin : "");
  box.hidden = false;
}

function setupError(text) {
  var box = $("setupError");
  box.textContent = text;
  box.hidden = !text;
}

function detectLocation() {
  var btn = $("detectBtn");
  if (!navigator.geolocation) {
    setupError("This browser can't detect location — type your town instead.");
    return;
  }
  btn.disabled = true;
  btn.textContent = "◎ Finding you…";
  setupError("");
  navigator.geolocation.getCurrentPosition(function (pos) {
    var lat = pos.coords.latitude, lon = pos.coords.longitude;
    // Elevation for these exact coordinates (meters), plus a place name.
    var elevP = fetch("https://api.open-meteo.com/v1/elevation?latitude=" + lat +
      "&longitude=" + lon).then(function (r) { return r.json(); })
      .then(function (d) { return d && d.elevation && d.elevation[0]; })
      .catch(function () { return null; });
    var nameP = fetch("https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=" +
      lat + "&longitude=" + lon + "&localityLanguage=en")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        return {
          name: (d && (d.city || d.locality)) || "My location",
          admin: [d && d.principalSubdivision, d && d.countryName].filter(Boolean).join(", ")
        };
      }).catch(function () { return { name: "My location", admin: "" }; });
    Promise.all([elevP, nameP]).then(function (vals) {
      var elevM = vals[0], place = vals[1];
      state.setupDraft = { name: place.name, admin: place.admin, lat: lat, lon: lon };
      $("placeSearch").value = place.name;
      $("placeResults").innerHTML = "";
      if (elevM != null) $("elevationFt").value = Math.round(elevM / FT_TO_M);
      showChosenPlace();
      btn.disabled = false;
      btn.textContent = "◎ Detect my location";
      if (elevM == null) {
        setupError("Found you — now enter your elevation in feet.");
      }
    });
  }, function (err) {
    btn.disabled = false;
    btn.textContent = "◎ Detect my location";
    setupError(err && err.code === 1
      ? "Location is blocked for this site. In Safari tap aA in the address bar → Website Settings → Location → Allow, then tap Detect again. Or type your town instead."
      : "Couldn't detect your location — type your town instead.");
  }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
}

function initSetup() {
  $("detectBtn").addEventListener("click", detectLocation);
  $("placeSearch").addEventListener("input", function (e) {
    var query = e.target.value.trim();
    clearTimeout(searchTimer);
    if (query.length < 2) { $("placeResults").innerHTML = ""; return; }
    searchTimer = setTimeout(function () {
      searchPlaces(query).then(function (results) {
        $("placeResults").innerHTML = results.map(function (r, i) {
          var where = [r.admin1, r.country].filter(Boolean).join(", ");
          return '<button type="button" class="place-result" data-idx="' + i + '">' +
            esc(r.name) + "<small>" + esc(where) + "</small></button>";
        }).join("") || '<div class="place-result">No matches — try another spelling.</div>';
        document.querySelectorAll(".place-result[data-idx]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var r = results[+btn.dataset.idx];
            state.setupDraft = {
              name: r.name,
              admin: [r.admin1, r.country].filter(Boolean).join(", "),
              lat: r.latitude, lon: r.longitude
            };
            $("placeSearch").value = r.name;
            $("placeResults").innerHTML = "";
            if (r.elevation != null) {
              $("elevationFt").value = Math.round(r.elevation / FT_TO_M);
            }
            setupError("");
            showChosenPlace();
          });
        });
      }).catch(function () {
        $("placeResults").innerHTML =
          '<div class="place-result">Place search is unreachable right now — check your connection.</div>';
      });
    }, 350);
  });

  document.querySelectorAll(".terrain-btn").forEach(function (btn) {
    btn.addEventListener("click", function () { setTerrain(btn.dataset.terrain); });
  });

  $("saveSetupBtn").addEventListener("click", function () {
    if (!state.setupDraft) {
      setupError("Pick your town from the list first.");
      return;
    }
    var elevationFt = parseFloat($("elevationFt").value);
    if (isNaN(elevationFt)) {
      setupError("Enter your elevation in feet — it sets your air pressure number.");
      return;
    }
    state.settings = {
      name: state.setupDraft.name,
      admin: state.setupDraft.admin,
      lat: state.setupDraft.lat,
      lon: state.setupDraft.lon,
      elevationFt: elevationFt,
      terrain: state.terrain
    };
    saveSettings(state.settings);
    state.weather = loadCache(state.settings);
    updateHeader();
    closeSetup();
    if (state.weather) { $("tabs").hidden = false; renderWeather(); showView("main"); }
    loadWeather();
  });

  $("cancelSetupBtn").addEventListener("click", closeSetup);
  $("settingsBtn").addEventListener("click", function () { openSetup(!state.settings); });
}

/* ---------------- install card ---------------- */
function initInstall() {
  var dismissed = false;
  try { dismissed = localStorage.getItem(INSTALL_KEY) === "1"; } catch (e) { /* ignore */ }
  var standalone = window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
  $("installCard").hidden = dismissed || standalone;
  function dismiss() {
    $("installCard").hidden = true;
    try { localStorage.setItem(INSTALL_KEY, "1"); } catch (e) { /* ignore */ }
  }
  $("installClose").addEventListener("click", dismiss);
  $("installGotIt").addEventListener("click", dismiss);
  $("installLink").addEventListener("click", function () {
    $("installCard").hidden = false;
    $("installCard").scrollIntoView({ behavior: "smooth", block: "center" });
  });
}


/* ---------------- box history: last 7 days ---------------- */
var HISTORY_META = {
  temp:     { title: "Temperature — last 7 days", color: "#e63946", unit: "°",
              fmt: function (v) { return fmtTemp(v); } },
  wind:     { title: "Wind — last 7 days", color: "#5b8cff", unit: " mph",
              fmt: function (v) { return round(v) + " mph"; } },
  chill:    { title: "Wind chill — last 7 days", color: "#38bdf8", unit: "°",
              fmt: function (v) { return fmtTemp(v); } },
  pressure: { title: "Air pressure — last 7 days", color: "#ffd60a", unit: " inHg",
              fmt: function (v) { return fmtPressure(v) + " inHg"; } }
};
var historyCache = { signature: null, data: null };

function fetchHistory(settings) {
  var sig = settingsSignature(settings);
  if (historyCache.signature === sig && historyCache.data) {
    return Promise.resolve(historyCache.data);
  }
  var elevationM = Math.round(settings.elevationFt * FT_TO_M);
  var url = "https://api.open-meteo.com/v1/forecast" +
    "?latitude=" + settings.lat + "&longitude=" + settings.lon +
    "&elevation=" + elevationM +
    "&hourly=temperature_2m,apparent_temperature,wind_speed_10m,surface_pressure" +
    "&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto" +
    "&past_days=7&forecast_days=1";
  return fetch(url).then(function (res) {
    if (!res.ok) throw new Error("Open-Meteo " + res.status);
    return res.json();
  }).then(function (data) {
    if (!data || !data.hourly || !data.hourly.time) throw new Error("bad history data");
    var h = data.hourly;
    var now = new Date();
    var rows = [];
    for (var i = 0; i < h.time.length; i++) {
      var t = new Date(h.time[i]);
      if (t > now) break;
      rows.push({
        time: h.time[i],
        temp: h.temperature_2m[i],
        chill: h.apparent_temperature[i],
        wind: h.wind_speed_10m[i],
        pressure: h.surface_pressure[i] == null ? null : h.surface_pressure[i] * HPA_TO_INHG
      });
    }
    historyCache = { signature: sig, data: rows };
    return rows;
  });
}

function historyChartSvg(rows, metric, meta) {
  var vals = rows.map(function (r) { return r[metric]; })
    .filter(function (v) { return v != null && !isNaN(v); });
  if (!vals.length) return "";
  var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
  if (max - min < 1) { max += 0.5; min -= 0.5; }
  var W = 640, H = 240, pad = 14;
  var pts = [];
  rows.forEach(function (r, i) {
    var v = r[metric];
    if (v == null || isNaN(v)) return;
    var x = pad + (W - pad * 2) * i / Math.max(1, rows.length - 1);
    var y = pad + (H - pad * 2) * (1 - (v - min) / (max - min));
    pts.push(x.toFixed(1) + "," + y.toFixed(1));
  });
  return '<svg class="history-chart" viewBox="0 0 ' + W + " " + H +
    '" preserveAspectRatio="none" aria-hidden="true">' +
    '<polyline points="' + pts.join(" ") + '" fill="none" stroke="' + meta.color +
    '" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/></svg>' +
    '<div class="history-range"><span>Low ' + esc(meta.fmt(min)) +
    "</span><span>High " + esc(meta.fmt(max)) + "</span></div>";
}

function renderHistory(metric, rows) {
  var meta = HISTORY_META[metric];
  $("historyTitle").textContent = meta.title;
  var byDay = {};
  var order = [];
  rows.forEach(function (r) {
    var day = r.time.slice(0, 10);
    if (!byDay[day]) { byDay[day] = []; order.push(day); }
    if (r[metric] != null && !isNaN(r[metric])) byDay[day].push(r[metric]);
  });
  var dayRows = order.slice(-7).map(function (day) {
    var vals = byDay[day];
    if (!vals.length) return "";
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
    var detail = metric === "wind"
      ? "avg " + esc(meta.fmt(avg)) + " · strongest " + esc(meta.fmt(hi))
      : esc(meta.fmt(lo)) + " – " + esc(meta.fmt(hi));
    return '<div class="history-day"><span>' + esc(daySubLabel(day)) +
      "</span><strong>" + detail + "</strong></div>";
  }).join("");
  $("historyBody").innerHTML = historyChartSvg(rows, metric, meta) +
    '<div class="history-days">' + dayRows + "</div>" +
    '<p class="history-note">Hour by hour at ' +
    Math.round(state.settings.elevationFt).toLocaleString() +
    " ft, from Open-Meteo. Pressure is at your elevation.</p>";
}

function openHistory(metric) {
  if (!state.settings || !HISTORY_META[metric]) return;
  $("historyTitle").textContent = HISTORY_META[metric].title;
  $("historyBody").innerHTML = '<p class="history-note">Barry is looking back over the week…</p>';
  $("historyOverlay").hidden = false;
  fetchHistory(state.settings).then(function (rows) {
    if (!$("historyOverlay").hidden) renderHistory(metric, rows);
  }).catch(function () {
    $("historyBody").innerHTML =
      '<p class="history-note">Barry couldn\'t reach the history right now. Check your connection and tap the box again.</p>';
  });
}
function closeHistory() { $("historyOverlay").hidden = true; }

function initHistory() {
  document.addEventListener("click", function (e) {
    var sq = e.target.closest ? e.target.closest(".square[data-metric]") : null;
    if (sq) openHistory(sq.dataset.metric);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeHistory();
    if ((e.key === "Enter" || e.key === " ") && e.target.classList &&
        e.target.classList.contains("square")) {
      e.preventDefault();
      openHistory(e.target.dataset.metric);
    }
  });
  $("historyClose").addEventListener("click", closeHistory);
  $("historyOverlay").addEventListener("click", function (e) {
    if (e.target === $("historyOverlay")) closeHistory();
  });
}

/* ---------------- boot ---------------- */
function init() {
  initBarry();
  initSetup();
  initInstall();
  initHistory();
  document.querySelectorAll(".tab").forEach(function (tab) {
    tab.addEventListener("click", function () { showView(tab.dataset.view); });
  });
  $("refreshBtn").addEventListener("click", loadWeather);
  $("retryBtn").addEventListener("click", function () {
    $("errorView").hidden = true;
    loadWeather();
  });

  state.settings = loadSettings();
  updateHeader();
  if (!state.settings) {
    openSetup(true);
  } else {
    state.weather = loadCache(state.settings);
    if (state.weather) {
      $("tabs").hidden = false;
      renderWeather();
      showView("main");
    }
    loadWeather();
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js?v=18").catch(function () { /* shell still works */ });
  }
}

document.addEventListener("DOMContentLoaded", init);
