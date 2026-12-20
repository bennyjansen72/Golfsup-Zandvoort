// Wind- en golfkaart: gekleurde laag (golfhoogte of windkracht), bewegende windstreepjes, plekken met
// golfhoogte en wind, en een tijdbalk met afspeelknop. Gegevens: map.json (GitHub-taak), anders zelf bij Open-Meteo.
(function () {
  "use strict";
  var RAW = "https://raw.githubusercontent.com/bennyjansen72/Golfsup-Zandvoort/data/";
  var TZ = "Europe/Amsterdam";
  var COMP = ["N", "NNO", "NO", "ONO", "O", "OZO", "ZO", "ZZO", "Z", "ZZW", "ZW", "WZW", "W", "WNW", "NW", "NNW"];
  // Kleuren: golven in m (0,8 m = alertgrens, groen), wind in knopen.
  var SCALES = {
    waves: { unit: "m", max: 6, ticks: [0, 0.3, 0.8, 1.2, 2, 3, 4, 6],
      stops: [[0, "#24457a"], [0.4, "#2b6fae"], [0.65, "#2a9fb8"], [0.8, "#2fbf8f"], [1.1, "#7fd35a"], [1.5, "#e9d43e"], [2, "#f29a2e"], [3, "#dc4a3c"], [4.2, "#a8287f"], [6, "#e6a6e4"]] },
    swell: null,
    current: { unit: "kn", max: 3, ticks: [0, 0.2, 0.5, 1, 1.5, 2, 3],
      stops: [[0, "#1d2b5e"], [0.2, "#26509a"], [0.5, "#2a8fc0"], [0.8, "#33bfae"], [1.1, "#8fd14f"], [1.5, "#e9d43e"], [2, "#f29a2e"], [3, "#dc4a3c"]] },
    wind: { unit: "kn", max: 50, ticks: [0, 5, 10, 15, 20, 30, 40, 50],
      stops: [[0, "#3c4f9e"], [5, "#3a86c0"], [10, "#3fb08e"], [15, "#87cc4f"], [20, "#e8cf3c"], [25, "#f2952c"], [30, "#d9453a"], [40, "#a6267f"], [50, "#e6a6e4"]] }
  };
  SCALES.swell = SCALES.waves;   // deining: zelfde kleuren als golven
  var LVL = { zv: 4, dh: 6, sc: 6, ep: 6, k13: 6, eg: 8, nw: 8, hh: 8, ij: 9, wz: 9, pe: 9 };

  var D = null;          // uitgepakte kaartgegevens
  var WF = null;         // golfhoogte, aan de kust een rasterpunt doorgetrokken (voor de kleur)
  var CUF = null, CVF = null;   // stroming u/v (kn, waarheen), aan de kust doorgetrokken
  var WU = null, WV = null;     // golfrichting als vector (waarheen), lengte naar de periode: streepjes in de stand Golven
  var SHF = null, SU = null, SV = null, SPF = null, SDF = null;   // deining (GFS), op de tijdas van het fijne raster
  var KL = null;         // Claude-voorspelling Zandvoort (forecast.json), per uur
  var layer = "waves", tf = 0, playing = false, lastT = 0, sel = null, tapMarker = null, spotMarkers = [];
  var land = null, landPath = null;

  var $ = function (id) { return document.getElementById(id); };
  function nf(x, d) { return x.toFixed(d).replace(".", ","); }
  function comp(deg) { return COMP[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16]; }
  function hex(c) { return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]; }

  // ---------- Kleurtabellen ----------
  var LUT = {};
  Object.keys(SCALES).forEach(function (k) {
    var S = SCALES[k], n = 512, t = new Uint8Array(n * 3);
    for (var i = 0; i < n; i++) {
      var q = i / (n - 1), v = q * q * S.max, j = 0;   // wortelschaal: lage waarden krijgen meer kleur
      while (j < S.stops.length - 2 && v > S.stops[j + 1][0]) j++;
      var a = S.stops[j], b = S.stops[j + 1], f = Math.max(0, Math.min(1, (v - a[0]) / (b[0] - a[0]))), ca = hex(a[1]), cb = hex(b[1]);
      for (var c = 0; c < 3; c++) t[i * 3 + c] = Math.round(ca[c] + f * (cb[c] - ca[c]));
    }
    LUT[k] = t;
  });

  // ---------- Kaart ----------
  var map = L.map("map", { zoomControl: false, attributionControl: true, minZoom: 4, maxZoom: 11, worldCopyJump: false,
    maxBounds: [[40.0, -16.0], [67.0, 22.0]], maxBoundsViscosity: 0.8 }).setView([52.55, 4.0], window.innerWidth < 600 ? 7 : 8);
  L.control.zoom({ position: "topright" }).addTo(map);
  map.createPane("veld").style.zIndex = 300;
  map.createPane("labels").style.zIndex = 450;
  map.getPane("labels").style.pointerEvents = "none";
  // Ondergrond: Esri Dark Gray Canvas (gratis, zonder sleutel); plaatsnamen in een aparte laag boven de kleuren.
  var ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/";
  var ATTR = 'Kaart &copy; Esri, HERE, Garmin, &copy; OpenStreetMap · <a href="https://open-meteo.com/">Open-Meteo</a> (ECMWF)';
  L.tileLayer(ESRI + "World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", { maxZoom: 11, attribution: ATTR }).addTo(map);
  L.tileLayer(ESRI + "World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", { maxZoom: 11, pane: "labels" }).addTo(map);

  var pane = map.getPane("veld");
  var fc = document.createElement("canvas"), pc = document.createElement("canvas");
  pane.appendChild(fc); pane.appendChild(pc);
  var fctx = fc.getContext("2d"), pctx = pc.getContext("2d");
  var off = document.createElement("canvas"), octx = off.getContext("2d");
  var SC = 3;   // de kleurlaag wordt op 1/3 van de schermresolutie uitgerekend en vloeiend opgeschaald
  var W = 0, H = 0, dpr = 1, rowLat = null, colLon = null;

  function layout() {
    var s = map.getSize(); W = s.x; H = s.y; dpr = Math.min(window.devicePixelRatio || 1, 2);
    [fc, pc].forEach(function (c) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); c.style.width = W + "px"; c.style.height = H + "px"; });
    off.width = Math.ceil(W / SC); off.height = Math.ceil(H / SC);
    var tl = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(fc, tl); L.DomUtil.setPosition(pc, tl);
    rowLat = new Float32Array(H + 1); colLon = new Float32Array(W + 1);
    for (var y = 0; y <= H; y++) rowLat[y] = map.containerPointToLatLng([0, y]).lat;
    for (var x = 0; x <= W; x++) colLon[x] = map.containerPointToLatLng([x, 0]).lng;
    landPath = null;
  }

  // ---------- Bemonsteren ----------
  // Waarde op (lat, lon) op tijd t (uren, met fractie). Ontbrekende hoekpunten tellen niet mee.
  // Buiten het fijne raster het grove raster (ver uitzoomen), met zijn eigen begintijd.
  function sample(arr, lat, lon, t) {
    var g = D.g, fy = (lat - g.lat0) / g.d, fx = (lon - g.lon0) / g.d;
    if (fy < 0 || fx < 0 || fy > g.ny - 1 || fx > g.nx - 1) {
      var ca = COARSE.get(arr);
      return ca ? sampleG(D.c, ca, lat, lon, (t + (D.t0 - D.c.t0) / 3600) / D.c.dt) : NaN;
    }
    return sampleG(D, arr, lat, lon, t);
  }
  function sampleG(G, arr, lat, lon, t) {
    var g = G.g, fy = (lat - g.lat0) / g.d, fx = (lon - g.lon0) / g.d;
    if (fy < 0 || fx < 0 || fy > g.ny - 1 || fx > g.nx - 1) return NaN;
    var iy = Math.min(Math.floor(fy), g.ny - 2), ix = Math.min(Math.floor(fx), g.nx - 2), dy = fy - iy, dx = fx - ix;
    var k0 = Math.max(0, Math.min(G.n - 1, Math.floor(t))), k1 = Math.min(G.n - 1, k0 + 1), dt = Math.max(0, Math.min(1, t - k0));
    var N = g.nx * g.ny, b = iy * g.nx + ix;
    return lerpT(arr, k0 * N + b, k1 * N + b, g.nx, dx, dy, dt);
  }
  var COARSE = new Map();   // veld in het fijne raster -> zelfde veld in het grove raster
  function bil(arr, o, nx, dx, dy) {
    var a = arr[o], b = arr[o + 1], c = arr[o + nx], d = arr[o + nx + 1];
    var wa = (1 - dx) * (1 - dy), wb = dx * (1 - dy), wc = (1 - dx) * dy, wd = dx * dy, s = 0, w = 0;
    if (a === a) { s += a * wa; w += wa; } if (b === b) { s += b * wb; w += wb; }
    if (c === c) { s += c * wc; w += wc; } if (d === d) { s += d * wd; w += wd; }
    return w > 0.05 ? s / w : NaN;
  }
  function lerpT(arr, o0, o1, nx, dx, dy, dt) {
    var a = bil(arr, o0, nx, dx, dy);
    if (dt === 0 || o0 === o1) return a;
    var b = bil(arr, o1, nx, dx, dy);
    if (a !== a) return b; if (b !== b) return a;
    return a + (b - a) * dt;
  }
  // Golfhoogte een rasterpunt de kust in doortrekken, zodat de kleur tot aan de kustlijn loopt (land wordt daarna weggeknipt).
  function extendWaves(arr, G) {
    G = G || D;
    var g = G.g, N = g.nx * g.ny, out = new Float32Array(arr || D.wh);
    for (var pass = 0; pass < 2; pass++) {
      var src = new Float32Array(out);
      for (var k = 0; k < G.n; k++) for (var iy = 0; iy < g.ny; iy++) for (var ix = 0; ix < g.nx; ix++) {
        var o = k * N + iy * g.nx + ix; if (src[o] === src[o]) continue;
        var s = 0, c = 0;
        for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) {
          var y = iy + a, x = ix + b; if (y < 0 || x < 0 || y >= g.ny || x >= g.nx) continue;
          var v = src[k * N + y * g.nx + x]; if (v === v) { s += v; c++; }
        }
        if (c) out[o] = s / c;
      }
    }
    return out;
  }

  // ---------- Kleurlaag ----------
  function drawField() {
    if (!D) return;
    var ow = off.width, oh = off.height, img = octx.createImageData(ow, oh), px = img.data, lut = LUT[layer], S = SCALES[layer];
    var g = D.g, N = g.nx * g.ny, k0 = Math.max(0, Math.min(D.n - 1, Math.floor(tf))), k1 = Math.min(D.n - 1, k0 + 1), dt = tf - k0;
    var fxs = new Float32Array(ow), fys = new Float32Array(oh);
    for (var x = 0; x < ow; x++) fxs[x] = (colLon[Math.min(W, x * SC + 1)] - g.lon0) / g.d;
    for (var y = 0; y < oh; y++) fys[y] = (rowLat[Math.min(H, y * SC + 1)] - g.lat0) / g.d;
    var alpha = layer === "wind" ? 190 : 215, HF = layer === "swell" ? SHF : WF;
    for (y = 0; y < oh; y++) {
      var fy = fys[y], rowIn = fy >= 0 && fy <= g.ny - 1;
      if (!rowIn && !D.c) continue;
      var iy = Math.min(Math.max(0, Math.floor(fy)), g.ny - 2), dy = fy - iy;
      for (x = 0; x < ow; x++) {
        var fx = fxs[x], v;
        if (!rowIn || fx < 0 || fx > g.nx - 1) {   // buiten het fijne raster: grof raster
          if (!D.c || layer === "current") continue;
          var la = rowLat[Math.min(H, y * SC + 1)], lo = colLon[Math.min(W, x * SC + 1)];
          if (layer === "waves" || layer === "swell") v = sample(HF, la, lo, tf);
          else { var u2 = sample(D.u, la, lo, tf), w2 = sample(D.v, la, lo, tf); v = Math.sqrt(u2 * u2 + w2 * w2); }
          if (v !== v) continue;
          var i2 = Math.min(511, Math.max(0, Math.round(Math.sqrt(Math.max(0, v) / S.max) * 511))) * 3, p2 = (y * ow + x) * 4;
          px[p2] = lut[i2]; px[p2 + 1] = lut[i2 + 1]; px[p2 + 2] = lut[i2 + 2]; px[p2 + 3] = alpha;
          continue;
        }
        var ix = Math.min(Math.floor(fx), g.nx - 2), dx = fx - ix, b = iy * g.nx + ix;
        if (layer === "waves" || layer === "swell") v = lerpT(HF, k0 * N + b, k1 * N + b, g.nx, dx, dy, dt);
        else if (layer === "current") { var cu = lerpT(CUF, k0 * N + b, k1 * N + b, g.nx, dx, dy, dt), cv = lerpT(CVF, k0 * N + b, k1 * N + b, g.nx, dx, dy, dt); v = Math.sqrt(cu * cu + cv * cv); }
        else { var u = lerpT(D.u, k0 * N + b, k1 * N + b, g.nx, dx, dy, dt), w = lerpT(D.v, k0 * N + b, k1 * N + b, g.nx, dx, dy, dt); v = Math.sqrt(u * u + w * w); }
        if (v !== v) continue;
        var i = Math.min(511, Math.max(0, Math.round(Math.sqrt(Math.max(0, v) / S.max) * 511))) * 3, p = (y * ow + x) * 4;
        px[p] = lut[i]; px[p + 1] = lut[i + 1]; px[p + 2] = lut[i + 2]; px[p + 3] = alpha;
      }
    }
    octx.putImageData(img, 0, 0);
    fctx.setTransform(1, 0, 0, 1, 0, 0);
    fctx.clearRect(0, 0, fc.width, fc.height);
    fctx.imageSmoothingEnabled = true;
    fctx.drawImage(off, 0, 0, ow * SC * dpr, oh * SC * dpr);
    if (land) {
      fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!landPath) landPath = makeLandPath();
      if (layer !== "wind") { fctx.globalCompositeOperation = "destination-out"; fctx.fill(landPath, "evenodd"); fctx.globalCompositeOperation = "source-over"; }
      var bg = (D.c && D.c.g) || D.g, a = map.latLngToContainerPoint([bg.lat0, bg.lon0]), b = map.latLngToContainerPoint([bg.lat0 + (bg.ny - 1) * bg.d, bg.lon0 + (bg.nx - 1) * bg.d]);
      fctx.save(); fctx.beginPath(); fctx.rect(Math.min(a.x, b.x) + 2, Math.min(a.y, b.y) + 2, Math.abs(b.x - a.x) - 4, Math.abs(b.y - a.y) - 4); fctx.clip();
      fctx.strokeStyle = "rgba(255,255,255,0.45)"; fctx.lineWidth = 1; fctx.stroke(landPath); fctx.restore();
    }
  }
  function makeLandPath() {
    var p = new Path2D();
    land.forEach(function (poly) { poly.forEach(function (ring) {
      ring.forEach(function (c, i) { var pt = map.latLngToContainerPoint([c[1], c[0]]); if (i) p.lineTo(pt.x, pt.y); else p.moveTo(pt.x, pt.y); });
      p.closePath();
    }); });
    return p;
  }

  // ---------- Windstreepjes ----------
  var P = [], animOn = false, SPD = 0.055;
  function seed() {
    var n = Math.max(250, Math.min(2000, Math.round(W * H / 380)));
    P = [];
    for (var i = 0; i < n; i++) P.push({ x: Math.random() * W, y: Math.random() * H, a: Math.floor(Math.random() * 80) });
    pctx.setTransform(1, 0, 0, 1, 0, 0); pctx.clearRect(0, 0, pc.width, pc.height);
  }
  function stepParticles() {
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.globalCompositeOperation = "destination-in";
    pctx.fillStyle = "rgba(0,0,0,0.9)"; pctx.fillRect(0, 0, pc.width, pc.height);
    pctx.globalCompositeOperation = "source-over";
    pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    pctx.lineWidth = 1.2; pctx.strokeStyle = layer === "waves" || layer === "swell" ? "rgba(255,255,255,0.8)" : "rgba(255,255,255,0.9)";
    pctx.beginPath();
    for (var i = 0; i < P.length; i++) {
      var p = P[i];
      if (++p.a > 90 || p.x < 0 || p.y < 0 || p.x >= W || p.y >= H) { respawn(p); continue; }
      var lat = rowLat[p.y | 0], lon = colLon[p.x | 0];
      var cur = layer === "current", fu = cur ? CUF : layer === "waves" ? WU : layer === "swell" ? SU : D.u, fv = cur ? CVF : layer === "waves" ? WV : layer === "swell" ? SV : D.v;
      var u = sample(fu, lat, lon, tf), v = sample(fv, lat, lon, tf);
      if (cur) { u *= 10; v *= 10; }   // stroming is veel trager dan wind: streepjes 10× zo snel laten lopen
      if (u !== u || v !== v) { respawn(p); continue; }
      var nx = p.x + u * SPD, ny = p.y - v * SPD;
      pctx.moveTo(p.x, p.y); pctx.lineTo(nx, ny);
      p.x = nx; p.y = ny;
    }
    pctx.stroke();
  }
  function respawn(p) { p.x = Math.random() * W; p.y = Math.random() * H; p.a = Math.floor(Math.random() * 30); }

  var lastField = 0, lastLabel = -1;
  function frame(ts) {
    if (!animOn) return;
    if (playing) {
      if (lastT) tf += (ts - lastT) / 380;   // ongeveer 2,6 uur per seconde
      if (tf > D.n - 1) tf = 0;
      $("slider").value = tf;
    }
    lastT = ts;
    if (playing && ts - lastField > 90) { drawField(); lastField = ts; }
    var hr = Math.round(tf);
    if (hr !== lastLabel) { lastLabel = hr; updateTime(); }
    stepParticles();
    requestAnimationFrame(frame);
  }
  function startAnim() { if (animOn || !D) return; animOn = true; lastT = 0; requestAnimationFrame(frame); }
  function stopAnim() { animOn = false; }

  map.on("movestart zoomstart", function () { stopAnim(); fc.style.visibility = pc.style.visibility = "hidden"; });
  map.on("moveend", function () { layout(); fc.style.visibility = pc.style.visibility = ""; drawField(); seed(); updateSpots(); startAnim(); });
  map.on("resize", function () { layout(); drawField(); seed(); });
  map.on("zoomend", updateSpots);
  document.addEventListener("visibilitychange", function () { if (document.hidden) stopAnim(); else startAnim(); });

  // ---------- Tijd ----------
  function hourU(k) { return D.t0 + Math.round(k) * 3600; }
  function fmtT(u, o) { return new Date(u * 1000).toLocaleString("nl-NL", Object.assign({ timeZone: TZ }, o)); }
  function updateTime() {
    var u = hourU(tf);
    $("tlabel").textContent = fmtT(u, { weekday: "short", day: "numeric", month: "short" }) + " " + fmtT(u, { hour: "2-digit", minute: "2-digit" });
    var d = Math.floor((u * 1000 - Date.now()) / 36e5) + 1;
    $("tsub").textContent = d === 0 ? "nu" : d > 0 ? "over " + d + " uur" : d + " uur geleden";
    updateSpots(); updateBuoys(); renderInfo();
  }
  function nowIndex() { return Math.max(0, Math.min(D.n - 1, Math.floor((Date.now() / 1000 - D.t0) / 3600))); }
  function buildDays() {
    var el = $("days"); el.innerHTML = "";
    for (var k = 0; k < D.n; k++) {
      var u = hourU(k);
      if (fmtT(u, { hour: "2-digit", hourCycle: "h23" }) !== "00" && k !== 0) continue;
      if (k === 0 && fmtT(u, { hour: "2-digit", hourCycle: "h23" }) > "18") continue;
      var s = document.createElement("span");
      s.style.left = (k / (D.n - 1) * 100) + "%";
      s.textContent = fmtT(u, { weekday: "short", day: "numeric" });
      el.appendChild(s);
    }
  }
  var ICON_PLAY = '<svg viewBox="0 0 20 20"><path d="M5 3l12 7-12 7z" fill="currentColor"/></svg>';
  var ICON_PAUSE = '<svg viewBox="0 0 20 20"><path d="M4 3h4v14H4zM12 3h4v14h-4z" fill="currentColor"/></svg>';
  function setPlay(on) { playing = on; $("play").innerHTML = on ? ICON_PAUSE : ICON_PLAY; $("play").setAttribute("aria-label", on ? "Pauze" : "Afspelen"); if (!on) { tf = Math.round(tf); $("slider").value = tf; drawField(); updateTime(); } }
  $("play").innerHTML = ICON_PLAY;
  $("play").onclick = function () { if (D) setPlay(!playing); };
  $("nowbtn").onclick = function () { if (!D) return; setPlay(false); tf = nowIndex(); $("slider").value = tf; drawField(); updateTime(); };
  $("slider").addEventListener("input", function () { if (!D) return; if (playing) setPlay(false); tf = Math.round(+this.value); drawField(); updateTime(); });

  // ---------- Legenda en lagen ----------
  function legend() {
    var S = SCALES[layer];
    $("lunit").textContent = S.unit;
    $("lbar").style.background = "linear-gradient(to right," + S.stops.map(function (s) { return s[1] + " " + (Math.sqrt(s[0] / S.max) * 100).toFixed(1) + "%"; }).join(",") + ")";
    $("lticks").innerHTML = S.ticks.map(function (t) { return '<span style="left:' + (Math.sqrt(t / S.max) * 100) + '%">' + String(t).replace(".", ",") + "</span>"; }).join("");
  }
  Array.prototype.forEach.call(document.querySelectorAll(".seg button"), function (b) {
    b.onclick = function () {
      layer = b.dataset.layer;
      Array.prototype.forEach.call(document.querySelectorAll(".seg button"), function (x) { x.classList.toggle("on", x === b); });
      legend(); drawField(); updateSpots(); renderInfo();
    };
  });

  // ---------- Plekken ----------
  function arrow(deg, color) {   // pijl in de richting waar de wind heen waait
    return '<svg class="arr" viewBox="0 0 12 12" style="transform:rotate(' + Math.round(deg + 180) + 'deg)"><path d="M6 1l4 9-4-2.4L2 10z" fill="' + (color || "#fff") + '"/></svg>';
  }
  function spotSwell(s, k) {
    if (!D.s || !D.s.spots) return null;
    var ss = D.s.spots.filter(function (x) { return x.id === s.id; })[0], j = Math.round(k + (D.t0 - D.s.t0) / 3600);
    return ss && j >= 0 && j < ss.sh.length && ss.sh[j] != null ? { sh: ss.sh[j], sd: ss.sd[j], sp: ss.sp[j] } : null;
  }
  function spotAt(s, k) { k = Math.round(k); return { wh: s.wh[k], wp: s.wp[k], wd: s.wd[k], ws: s.ws[k], wdir: s.wdir[k], gu: s.gu[k], cs: s.cs ? s.cs[k] : null, cd: s.cd ? s.cd[k] : null }; }
  // Stroming langs de kust (kust ≈ 20°): positief = noordwaarts (vloed).
  function curTxt(cs, cd, coast) {
    var t = nf(cs, 1) + " kn naar " + comp(cd);
    if (!coast) return t;
    var al = cs * Math.cos((cd - 20) * Math.PI / 180);
    return t + " · " + (al > 0.1 ? "noordwaarts (vloed)" : al < -0.1 ? "zuidwaarts (eb)" : "bijna stil (kentering)");
  }
  function curArrow(deg) { return arrow(deg + 180, "#7FE7D8"); }   // pijl wijst waar het water heen stroomt
  function makeSpots() {
    spotMarkers.forEach(function (m) { map.removeLayer(m); });
    spotMarkers = D.spots.map(function (s) {
      var m = L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "spot" + (s.main ? " main" : ""), html: "", iconSize: [0, 0] }), keyboard: false, riseOnHover: true });
      m.spot = s;
      m.on("click", function (e) { L.DomEvent.stopPropagation(e); select({ spot: s }); });
      return m;
    });
    updateSpots();
  }
  function updateSpots() {
    if (!D) return;
    var z = map.getZoom();
    spotMarkers.forEach(function (m) {
      var s = m.spot, show = z >= (LVL[s.id] || 9) && !(s.sea && showBuoys && R);
      if (!show) { if (map.hasLayer(m)) map.removeLayer(m); return; }
      if (!map.hasLayer(m)) m.addTo(map);
      var v = spotAt(s, tf), el = m.getElement(); if (!el) return;
      var wv = v.wh == null ? "–" : nf(v.wh, 1) + " m";
      if (layer === "swell") { var sw = spotSwell(s, tf); wv = sw ? nf(sw.sh, 1) + " m" : "–"; }
      var wn = layer === "swell" ? (sw && sw.sp != null ? arrow(sw.sd, "#9FD8FF") + nf(sw.sp, 0) + " s" : "") : layer === "current" && v.cs != null ? curArrow(v.cd) + nf(v.cs, 1) + " kn" : v.ws == null ? "–" : arrow(v.wdir) + Math.round(v.ws) + " kn";
      el.innerHTML = '<div class="pin"></div><div class="pill"><b>' + s.name + '</b><span class="wv">' + wv + '</span><span class="wn">' + wn + "</span></div>";
      if (s.main) m.setZIndexOffset(1000);
    });
  }

  // ---------- Boeien (metingen Rijkswaterstaat uit rws.json) ----------
  // Coördinaten komen uit rws.json (loc, door rws_fetch.py uit het antwoord van RWS); anders deze benaderingen.
  var BUOYS = [
    { k: "ms2", code: "ijmuiden.munitiestort.2", name: "Munitiestort 2", short: "MS2", ll: [52.55, 4.06], tm: "ms2_tm02", tm10: "ms2_tm10", fp: "ms2_fp", main: true },
    { k: "hkn", code: "hollandsekust.noord.alpha", name: "Hollandse Kust Noord", short: "HKN", ll: [52.71, 4.25] },
    { k: "hkw", code: "hollandsekust.west.alpha", name: "Hollandse Kust West", short: "HKW", ll: [52.84, 3.73], tm: "hkw_tm02", tm10: "hkw_tm10" },
    { k: "k13a", code: "k13a.1", name: "K13a", short: "K13a", ll: [53.22, 3.22], dir: "k13a_dir" },
    { k: "k14", code: "k14", name: "K14", short: "K14", ll: [53.27, 3.63], tm: "k14_tm02", tm10: "k14_tm10", fp: "k14_fp", dir: "k14_dir", ws: "k14_ws", wd: "k14_wd" },
    { k: "j6", code: "j6", name: "J6", short: "J6", ll: [53.82, 2.95], tm: "j6_tm02", tm10: "j6_tm10" },
    { k: "l9", code: "l9", name: "L9", short: "L9", ll: [53.61, 4.96], tm: "l9_tm02", tm10: "l9_tm10", fp: "l9_fp", dir: "l9_dir" },
    { k: "eg", code: "eierlandsegat", name: "Eierlandse Gat", short: "EG", ll: [53.28, 4.66], tm: "eg_tm02", tm10: "eg_tm10", fp: "eg_fp", dir: "eg_dir" },
    { k: "ep", code: "europlatform", name: "Europlatform", short: "EPL", ll: [52.00, 3.28], tm: "ep_tm02", tm10: "ep_tm10" },
    { k: "ijm", code: "ijmuiden.havenhoofd.zuid", name: "Pier IJmuiden (wind)", short: "Pier", ll: [52.464, 4.555], ws: "ijm_ws", wd: "ijm_wd", wg: "ijm_wg", windOnly: true }
  ];
  var R = null, buoyMarkers = [], showBuoys = true;
  function rv(key, i) { var a = key && R && R.s[key]; return a && i >= 0 && i < a.length && a[i] != null ? a[i] : null; }
  function fpPeriod(f) { return f == null || f <= 0 ? null : f > 1 ? 1000 / f : 1 / f; }   // Fp komt binnen als mHz
  // Meting op uur u (unix s); voor uren na de laatste meting de laatste meting (latest = true).
  function buoyAt(b, u) {
    var main = b.windOnly ? b.ws : b.k, i = Math.round(u / 3600) - R.start, n = R.s[main] ? R.s[main].length : 0, latest = false;
    if (i >= n || rv(main, i) == null) { if (Math.round(u / 3600) < R.start + n - 1 && i >= 0 && i < n) return null; latest = true; for (i = n - 1; i >= 0 && rv(main, i) == null; i--); }
    if (i < 0) return null;
    var h = rv(b.windOnly ? null : b.k, i);
    return { i: i, u: (R.start + i) * 3600, latest: latest, h: h == null ? null : h / 100, tm: rv(b.tm, i), tm10: rv(b.tm10, i), tp: fpPeriod(rv(b.fp, i)), dir: rv(b.dir, i), ws: rv(b.ws, i), wd: rv(b.wd, i), wg: b.wg ? rv(b.wg, i) : null };
  }
  function makeBuoys() {
    buoyMarkers.forEach(function (m) { map.removeLayer(m); });
    buoyMarkers = [];
    if (!R || !R.s) return;
    BUOYS.forEach(function (b) {
      var ll = (R.loc && R.loc[b.code]) || b.ll;
      if (!R.s[b.windOnly ? b.ws : b.k]) return;
      var m = L.marker(ll, { icon: L.divIcon({ className: "buoy" + (b.main ? " main" : ""), html: "", iconSize: [0, 0] }), keyboard: false, zIndexOffset: 500 });
      m.buoy = b; m.ll = ll;
      m.on("click", function (e) { L.DomEvent.stopPropagation(e); select({ buoy: b, ll2: ll }); });
      buoyMarkers.push(m);
    });
    updateBuoys();
  }
  function updateBuoys() {
    if (!R || !D) return;
    var u = hourU(tf), z = map.getZoom();
    buoyMarkers.forEach(function (m) {
      var b = m.buoy, show = showBuoys && (z >= 7 || b.main || !b.windOnly) && !(b.windOnly && z < 9) && (z >= 6 || b.main);
      if (!show) { if (map.hasLayer(m)) map.removeLayer(m); return; }
      if (!map.hasLayer(m)) m.addTo(map);
      var v = buoyAt(b, u), el = m.getElement(); if (!el) return;
      // Uitgezoomd: minder belangrijke boeien alleen als ruitje (tik voor de meting), de rest zonder periode.
      if (z < 8 && (b.k === "k13a" || b.k === "hkw" || b.k === "hkn")) { el.innerHTML = '<div class="pin"></div>'; return; }
      if (z < 8 && v) v = { h: v.h, ws: b.windOnly ? v.ws : null, wd: v.wd, latest: v.latest };
      var txt = !v ? "–" : b.windOnly ? (v.ws == null ? "–" : arrow(v.wd) + Math.round(v.ws) + " kn") :
        '<span class="wv">' + (v.h == null ? "–" : nf(v.h, 1) + " m") + "</span>" + (v.tm != null ? "<span>" + Math.round(v.tm) + " s</span>" : "") + (v.ws != null ? '<span class="wn">' + arrow(v.wd) + Math.round(v.ws) + " kn</span>" : "");
      el.innerHTML = '<div class="pin"></div><div class="pill' + (v && v.latest ? " old" : "") + '"><b>' + b.short + "</b>" + txt + "</div>";
    });
  }
  function sparkSvg(b, uSel) {   // golfhoogte (of wind) gemeten, laatste 48 uur
    var key = b.windOnly ? b.ws : b.k, a = R.s[key], n = a.length, from = Math.max(0, n - 48), pts = [], mx = 0, mn = 1e9;
    for (var i = from; i < n; i++) if (a[i] != null) { var y = b.windOnly ? a[i] : a[i] / 100; pts.push([i, y]); mx = Math.max(mx, y); mn = Math.min(mn, y); }
    if (pts.length < 3) return "";
    var W2 = 300, H2 = 54, lo = Math.min(0, mn), hi = mx * 1.1 || 1;
    var X = function (i) { return (i - from) / (n - 1 - from) * W2; }, Y = function (y) { return H2 - 4 - (y - lo) / (hi - lo) * (H2 - 10); };
    var d = pts.map(function (p, j) { return (j ? "L" : "M") + X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1); }).join("");
    var lim = b.windOnly ? "" : '<line x1="0" x2="' + W2 + '" y1="' + Y(0.8).toFixed(1) + '" y2="' + Y(0.8).toFixed(1) + '" stroke="#2fbf8f" stroke-dasharray="3 3" stroke-width="1"/>';
    var iSel = Math.round(uSel / 3600) - R.start, mark = iSel >= from && iSel < n ? '<line x1="' + X(iSel).toFixed(1) + '" x2="' + X(iSel).toFixed(1) + '" y1="0" y2="' + H2 + '" stroke="#fff" stroke-opacity="0.5"/>' : "";
    return '<svg class="spark" viewBox="0 0 ' + W2 + " " + H2 + '" preserveAspectRatio="none">' + lim + mark + '<path d="' + d + '" fill="none" stroke="#9FE7F5" stroke-width="2"/></svg>' +
      '<div class="sparklbl"><span>48 uur geleden</span><span>' + (b.windOnly ? "wind, max " + Math.round(mx) + " kn" : "golfhoogte, max " + nf(mx, 1) + " m") + "</span><span>nu</span></div>";
  }
  function buoyInfo(b, ll) {
    var k = Math.round(tf), u = hourU(k), v = buoyAt(b, u), h = '<button class="x" type="button" aria-label="Sluiten">×</button><h3>' + b.name + ' <small class="tag">meting</small></h3>';
    if (!v) return h + '<div class="note">Geen meting op dit uur.</div>';
    if (!b.windOnly) h += '<div class="row"><span>Golven</span><span>' + (v.h == null ? "–" : '<span class="big">' + nf(v.h, 2) + " m</span>") + (v.tm != null ? " · Tm02 " + nf(v.tm, 1) + " s" : "") + (v.tm10 != null ? " · Tm-1,0 " + nf(v.tm10, 1) + " s" : "") + "</span></div>";
    if (v.tp != null || v.dir != null) h += '<div class="row"><span>Deining</span><span>' + (v.tp != null ? "piek " + nf(v.tp, 1) + " s" : "") + (v.tp != null && v.dir != null ? " · " : "") + (v.dir != null ? "uit " + comp(v.dir) + " (" + Math.round(v.dir) + "°)" : "") + "</span></div>";
    if (v.ws != null) h += '<div class="row"><span>Wind</span><span><span class="big">' + Math.round(v.ws) + " kn</span> " + (v.wd != null ? arrow(v.wd, "#A9C4CF") + " uit " + comp(v.wd) : "") + "</span></div>";
    if (v.wg != null) h += '<div class="row"><span>Stoten</span><span><span class="big">' + Math.round(v.wg) + " kn</span> hoogste van dat uur</span></div>";
    if (!b.windOnly) {
      var e = sample(D.wh, ll[0], ll[1], k);
      if (e === e) h += '<div class="row"><span>ECMWF</span><span>' + nf(e, 1) + " m voorspeld voor " + fmtT(u, { weekday: "short", hour: "2-digit", minute: "2-digit" }) + "</span></div>";
    }
    h += sparkSvg(b, u);
    h += '<div class="note">' + (v.latest ? "Laatste meting: " : "Gemeten ") + fmtT(v.u, { weekday: "long", day: "numeric", month: "long" }) + " " + fmtT(v.u, { hour: "2-digit", minute: "2-digit" }) + " (uurgemiddelde) · Rijkswaterstaat" + (b.k === "hkn" ? ". De windmeter van HKN staat er niet bij: die gaf de laatste tijd te lage waarden." : "") + "</div>";
    return h;
  }
  var BuoyCtl = L.Control.extend({ options: { position: "topright" }, onAdd: function () {
    var bt = L.DomUtil.create("button", "buoyctl on"); bt.type = "button"; bt.textContent = "Boeien";
    L.DomEvent.disableClickPropagation(bt);
    bt.onclick = function () { showBuoys = !showBuoys; bt.classList.toggle("on", showBuoys); updateBuoys(); updateSpots(); };
    return bt;
  } });
  new BuoyCtl().addTo(map);
  map.on("zoomend", updateBuoys);

  // ---------- Info bij tikken ----------
  map.on("click", function (e) { select({ ll: e.latlng }); });
  function select(x) {
    sel = x;
    if (tapMarker) { map.removeLayer(tapMarker); tapMarker = null; }
    if (x.ll) tapMarker = L.marker(x.ll, { icon: L.divIcon({ className: "tap", html: "<div></div>", iconSize: [0, 0] }), interactive: false }).addTo(map);
    renderInfo();
  }
  function renderInfo() {
    var el = $("info");
    if (!sel || !D) { el.hidden = true; return; }
    var k = Math.round(tf), u = hourU(k), h, title, note, v = {};
    if (sel.buoy) {
      if (!R) { el.hidden = true; return; }
      el.innerHTML = buoyInfo(sel.buoy, sel.ll2); el.hidden = false;
      el.querySelector(".x").onclick = function () { sel = null; el.hidden = true; };
      return;
    }
    if (sel.spot) {
      var s = sel.spot; v = spotAt(s, k); title = s.name;
      note = s.sea ? "ECMWF bij dit platform op zee." : "ECMWF op zee voor de kust (dichtstbijzijnde zeepunt van het model)." + (s.main ? " Claude is de voorspelling van de app voor het strand van Zandvoort." : "");
    } else {
      var lat = sel.ll.lat, lon = sel.ll.lng, uu = sample(D.u, lat, lon, k), vv = sample(D.v, lat, lon, k);
      v.wh = sample(D.wh, lat, lon, k); v.wp = sample(D.wp, lat, lon, k); v.wd = dirSample(lat, lon, k);
      if (uu === uu) { v.ws = Math.sqrt(uu * uu + vv * vv); v.wdir = (Math.atan2(-uu, -vv) * 180 / Math.PI + 360) % 360; }
      if (D.cu) { var cu = sample(D.cu, lat, lon, k), cv = sample(D.cv, lat, lon, k); if (cu === cu) { v.cs = Math.sqrt(cu * cu + cv * cv); v.cd = (Math.atan2(cu, cv) * 180 / Math.PI + 360) % 360; } }
      title = nf(lat, 2) + "° N, " + nf(lon, 2) + "° O";
      note = v.wh !== v.wh || v.wh == null ? "Geen golfgegevens hier (land of te dicht bij de kust voor het golfmodel)." : "Tussen de rasterpunten van ECMWF in geschat (raster ~" + Math.round(D.g.d * 68) + " × " + Math.round(D.g.d * 111) + " km).";
      if (v.wh !== v.wh) v.wh = null;
    }
    h = '<button class="x" type="button" aria-label="Sluiten">×</button><h3>' + title + ' <small class="tag fc">voorspelling</small></h3>';
    h += '<div class="row"><span>Golven</span><span>' + (v.wh == null ? "–" : '<span class="big">' + nf(v.wh, 1) + " m</span>" +
      (v.wp == null || v.wp !== v.wp ? "" : " · " + nf(v.wp, 1) + " s") + (v.wd == null || v.wd !== v.wd ? "" : " · uit " + comp(v.wd))) + "</span></div>";
    h += '<div class="row"><span>Wind</span><span>' + (v.ws == null ? "–" : '<span class="big">' + Math.round(v.ws) + " kn</span> " + arrow(v.wdir, "#A9C4CF") + " uit " + comp(v.wdir) +
      (v.gu == null ? "" : " · stoten " + Math.round(v.gu) + " kn")) + "</span></div>";
    var sw2 = sel.spot ? spotSwell(sel.spot, k) : swellAt(sel.ll.lat, sel.ll.lng, k);
    if (sw2) h += '<div class="row"><span>Deining</span><span>' + (layer === "swell" ? '<span class="big">' + nf(sw2.sh, 1) + " m</span>" : nf(sw2.sh, 1) + " m") + (sw2.sp != null ? " · " + nf(sw2.sp, 1) + " s" : "") + (sw2.sd != null ? " · uit " + comp(sw2.sd) : "") + ' <small class="mut">GFS</small></span></div>';
    if (v.cs != null && v.cs === v.cs) h += '<div class="row"><span>Stroming</span><span>' + curArrow(v.cd) + " " + curTxt(v.cs, v.cd, sel.spot && !sel.spot.sea) + "</span></div>";
    if (sel.spot && sel.spot.main && KL) {
      var c = KL[String(Math.round(u / 3600))];
      if (c) h += '<div class="row"><span>Claude</span><span><span class="claude">' + nf(c.h, 1) + " m</span> richting strand" + (c.p ? " · " + nf(c.p, 1) + " s" : "") + "</span></div>";
    }
    h += '<div class="note">' + fmtT(u, { weekday: "long", day: "numeric", month: "long" }) + " " + fmtT(u, { hour: "2-digit", minute: "2-digit" }) + " · " + note + "</div>";
    el.innerHTML = h; el.hidden = false;
    el.querySelector(".x").onclick = function () { sel = null; if (tapMarker) { map.removeLayer(tapMarker); tapMarker = null; } el.hidden = true; };
  }
  function swellAt(lat, lon, k) {
    if (!SHF) return null;
    var hh = sample(SHF, lat, lon, k), u = sample(SU, lat, lon, k), w = sample(SV, lat, lon, k), pp = sample(SPF, lat, lon, k);
    if (hh !== hh || u !== u) return null;
    return { sh: hh, sp: pp === pp ? pp : null, sd: (Math.atan2(-u, -w) * 180 / Math.PI + 360) % 360 };
  }
  function dirSample(lat, lon, k) {   // golfrichting als gemiddelde van vectoren (geen 350° + 10° = 180°)
    var g = D.g, fy = Math.round((lat - g.lat0) / g.d), fx = Math.round((lon - g.lon0) / g.d), sx = 0, sy = 0, c = 0, N = g.nx * g.ny;
    for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) {
      var y = fy + a, x = fx + b; if (y < 0 || x < 0 || y >= g.ny || x >= g.nx) continue;
      var d = D.wd[k * N + y * g.nx + x]; if (d !== d) continue;
      var w = (a === 0 && b === 0) ? 2 : 1; sx += w * Math.cos(d * Math.PI / 180); sy += w * Math.sin(d * Math.PI / 180); c++;
    }
    return c ? (Math.atan2(sy, sx) * 180 / Math.PI + 360) % 360 : NaN;
  }

  // Richting (waar golven vandaan komen) naar een vector waarheen ze lopen; lengte groeit met de periode,
  // zodat lange deining sneller over de kaart trekt (zoals echte golfgroepen).
  function dirVec(dir, per) {
    var U = new Float32Array(dir.length), V = new Float32Array(dir.length);
    for (var i = 0; i < dir.length; i++) {
      var d = dir[i]; if (d !== d) { U[i] = V[i] = NaN; continue; }
      var p = per && per[i] === per[i] ? per[i] : 8, m = 3 + 1.1 * p, r = d * Math.PI / 180;
      U[i] = -m * Math.sin(r); V[i] = -m * Math.cos(r);
    }
    return [U, V];
  }
  // Tijdas verschuiven: bron met eigen begintijd naar de uren van de kaart (ontbrekend = NaN).
  function shift(src, N, nSrc, off, nDst) {
    var out = new Float32Array(nDst * N).fill(NaN);
    for (var k = 0; k < nDst; k++) { var j = k + off; if (j < 0 || j >= nSrc) continue; out.set(src.subarray(j * N, (j + 1) * N), k * N); }
    return out;
  }

  // ---------- Laden ----------
  function getJSON(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function start(P, fromApp) {
    D = KGRID.decode(P); WF = extendWaves();
    COARSE = new Map();
    if (D.c) { [["u", D.u], ["v", D.v], ["wh", D.wh], ["wp", D.wp]].forEach(function (x) { COARSE.set(x[1], D.c[x[0]]); }); COARSE.set(WF, extendWaves(D.c.wh, D.c)); }
    var wv = dirVec(D.wd, D.wp); WU = wv[0]; WV = wv[1];
    if (D.c) { var wc = dirVec(D.c.wd, D.c.wp); COARSE.set(WU, wc[0]); COARSE.set(WV, wc[1]); }
    SHF = SU = SV = SPF = null;
    if (D.s) {
      var N = D.g.nx * D.g.ny, off = Math.round((D.t0 - D.s.t0) / 3600);
      var sh = shift(D.s.sh, N, D.s.n, off, D.n), sd = shift(D.s.sd, N, D.s.n, off, D.n);
      SPF = shift(D.s.sp, N, D.s.n, off, D.n); SHF = extendWaves(sh);
      var sv = dirVec(sd, SPF); SU = sv[0]; SV = sv[1];
      if (D.c && D.s.c) {
        var Nc = D.c.g.nx * D.c.g.ny, oc = Math.round((D.c.t0 - D.s.c.t0) / 3600 / D.c.dt);
        var csh = shift(D.s.c.sh, Nc, D.s.c.n, oc, D.c.n), csp = shift(D.s.c.sp, Nc, D.s.c.n, oc, D.c.n), cv2 = dirVec(shift(D.s.c.sd, Nc, D.s.c.n, oc, D.c.n), csp);
        COARSE.set(SHF, extendWaves(csh, D.c)); COARSE.set(SPF, csp); COARSE.set(SU, cv2[0]); COARSE.set(SV, cv2[1]);
      }
    }
    var sb = document.querySelector('[data-layer="swell"]'); if (sb) sb.hidden = !SHF;
    if (D.cu) { CUF = extendWaves(D.cu); CVF = extendWaves(D.cv); }
    else { var cb = document.querySelector('[data-layer="current"]'); if (cb) cb.hidden = true; }
    $("msg").hidden = true;
    $("src").textContent = "ECMWF · berekend " + fmtT(Math.round(P.made / 1000), { weekday: "short", hour: "2-digit", minute: "2-digit" }) + (fromApp ? "" : " (zelf opgehaald)");
    $("slider").max = D.n - 1; tf = nowIndex(); $("slider").value = tf;
    buildDays(); legend(); layout(); makeSpots(); makeBuoys(); drawField(); seed(); updateTime(); startAnim();
  }
  getJSON("land.json").then(function (l) { land = l; landPath = null; if (D) drawField(); }).catch(function () {});
  getJSON(RAW + "rws.json?t=" + Math.floor(Date.now() / 3e5)).catch(function () { return getJSON("../data/rws.json"); })
    .then(function (r) { R = r; if (D) { makeBuoys(); updateSpots(); } }).catch(function () {});
  getJSON(RAW + "forecast.json").then(function (F) { KL = F && F.KL; renderInfo(); }).catch(function () {});
  getJSON(RAW + "map.json?t=" + Math.floor(Date.now() / 6e5))
    .then(function (P) { if (!P || !P.n || /zelf/.test(location.search) || Date.now() - P.made > 12 * 36e5 || (Date.now() / 1000 - P.t0) / 3600 > P.n - 24) throw new Error("oud"); start(P, true); })
    .catch(function () {
      $("msg").textContent = "Kaart zelf ophalen bij Open-Meteo… (een paar seconden)";
      KGRID.build(getJSON, { pause: 1500, step: 2 }).then(function (P) { start(P, false); })
        .catch(function (e) { $("msg").textContent = "De kaart kon niet geladen worden (" + e.message + "). Probeer het later opnieuw."; });
    });
})();
