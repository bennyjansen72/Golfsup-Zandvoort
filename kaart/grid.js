// Gegevens voor de wind- en golfkaart: een raster over de zuidelijke Noordzee plus een paar vaste plekken.
// Gedeeld door de GitHub-taak (map_job.js, Node) en de kaartpagina (als reserve als map.json ontbreekt of oud is).
// Bron: Open-Meteo, ECMWF IFS (wind) en ECMWF WAM (golven), allebei 0,25°; het raster valt precies op hun rasterpunten.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.KGRID = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  // Raster: 51,0–55,0 °N en 1,0–7,0 °O, elke 0,25° (ongeveer 17 × 28 km).
  var G = { lat0: 51.0, lon0: 1.0, d: 0.25, ny: 17, nx: 25 };
  var HOURS = 120;   // 5 dagen vooruit
  // Grof raster voor ver uitzoomen: 44–64 °N, 10 °W–16 °O, elke 1° (wind en golven, geen stroming).
  var GC = { lat0: 44.0, lon0: -10.0, d: 1.0, ny: 21, nx: 27 };
  var SPOTS = [
    { id: "zv", name: "Zandvoort", lat: 52.375, lon: 4.525, main: true },
    { id: "ij", name: "IJmuiden", lat: 52.463, lon: 4.555 },
    { id: "wz", name: "Wijk aan Zee", lat: 52.495, lon: 4.592 },
    { id: "eg", name: "Egmond aan Zee", lat: 52.620, lon: 4.623 },
    { id: "pe", name: "Petten", lat: 52.770, lon: 4.652 },
    { id: "dh", name: "Den Helder", lat: 52.955, lon: 4.720 },
    { id: "nw", name: "Noordwijk", lat: 52.243, lon: 4.418 },
    { id: "sc", name: "Scheveningen", lat: 52.110, lon: 4.270 },
    { id: "hh", name: "Hoek van Holland", lat: 51.985, lon: 4.110 },
    { id: "ep", name: "Europlatform", lat: 51.998, lon: 3.275, sea: true },
    { id: "k13", name: "K13a", lat: 53.218, lon: 3.219, sea: true }
  ];
  var W_URL = "https://api.open-meteo.com/v1/forecast?models=ecmwf_ifs025&wind_speed_unit=kn&timeformat=unixtime&forecast_days=6&hourly=wind_speed_10m,wind_direction_10m";
  var M_URL = "https://marine-api.open-meteo.com/v1/marine?models=ecmwf_wam&timeformat=unixtime&forecast_days=6&hourly=wave_height,wave_direction,wave_peak_period";
  // Stroming (getij + wind + golven): Météo-France SMOC (~8 km), richting = waarheen. Op land geen waarde (cell_selection=nearest).
  var C_URL = "https://marine-api.open-meteo.com/v1/marine?timeformat=unixtime&forecast_days=6&wind_speed_unit=kn&hourly=ocean_current_velocity,ocean_current_direction";
  // Deining (swell): GFS Wave 0,25°, eerste deiningsdeel; dezelfde bron als de deining in de app. ECMWF WAM levert geen deining apart.
  var S_URL = "https://marine-api.open-meteo.com/v1/marine?models=ncep_gfswave025&timeformat=unixtime&forecast_days=6&hourly=swell_wave_height,swell_wave_direction,swell_wave_period";
  var VERSION = 2;

  // step 2 = elk tweede rasterpunt (0,5°): lichter, voor als de kaartpagina zelf moet ophalen.
  function grid(step) { step = step || 1; return { lat0: G.lat0, lon0: G.lon0, d: G.d * step, ny: Math.floor((G.ny - 1) / step) + 1, nx: Math.floor((G.nx - 1) / step) + 1 }; }
  function points(g) {
    g = g || G; var p = [];
    for (var iy = 0; iy < g.ny; iy++) for (var ix = 0; ix < g.nx; ix++) p.push([+(g.lat0 + iy * g.d).toFixed(2), +(g.lon0 + ix * g.d).toFixed(2)]);
    return p;
  }
  function sleep(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }

  // Haalt een lijst punten op in stukken van 100. Open-Meteo telt elk punt als een aanvraag en staat er hoogstens
  // 600 per minuut toe, dus met een pauze tussen de stukken.
  async function fetchMany(getJSON, base, pts, extra, pause) {
    var out = [];
    for (var i = 0; i < pts.length; i += 100) {
      var part = pts.slice(i, i + 100);
      var url = base + (extra || "") + "&latitude=" + part.map(function (x) { return x[0]; }).join(",") + "&longitude=" + part.map(function (x) { return x[1]; }).join(",");
      var t1 = Date.now(), r = await getJSON(url);
      if (typeof process !== "undefined" && process.stdout) console.log("  " + base.split("?")[0].split("/").pop() + " punten " + (i + 1) + "–" + (i + part.length) + ": " + ((Date.now() - t1) / 1000).toFixed(1) + " s");
      if (!Array.isArray(r)) r = [r];
      if (r.length !== part.length) throw new Error("onverwacht antwoord van Open-Meteo");
      out = out.concat(r);
      if (i + 100 < pts.length && pause) await sleep(pause);
    }
    return out;
  }

  // Ontbrekende uren (ECMWF is verder vooruit 3-uurlijks) lineair opvullen; geen gegevens aan de randen laten staan.
  function fillTime(a, deg) {
    var n = a.length, last = -1;
    for (var i = 0; i < n; i++) {
      if (a[i] == null) continue;
      if (last >= 0 && i - last > 1 && i - last <= 6) {
        for (var j = last + 1; j < i; j++) {
          var f = (j - last) / (i - last), x = a[last], y = a[i];
          if (deg) { var dd = ((y - x + 540) % 360) - 180; a[j] = (x + f * dd + 360) % 360; }
          else a[j] = x + f * (y - x);
        }
      }
      last = i;
    }
    return a;
  }

  function b64(u8) {
    if (typeof Buffer !== "undefined") return Buffer.from(u8).toString("base64");
    var s = ""; for (var i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
    return btoa(s);
  }
  function unb64(s) {
    if (typeof Buffer !== "undefined" && typeof window === "undefined") return new Uint8Array(Buffer.from(s, "base64"));
    var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u;
  }
  // Codering per waarde in één byte; 255 = geen gegevens.
  var ENC = {
    wh: function (x) { return x == null ? 255 : Math.max(0, Math.min(254, Math.round(x / 0.05))); },       // golfhoogte, 5 cm
    wd: function (x) { return x == null ? 255 : Math.round(((x % 360) + 360) % 360 / 2) % 180; },             // golfrichting, 2°
    wp: function (x) { return x == null ? 255 : Math.max(0, Math.min(254, Math.round(x * 10))); },            // piekperiode, 0,1 s
    uv: function (x) { return x == null ? 255 : Math.max(0, Math.min(254, Math.round(x * 2) + 127)); },       // wind u/v, 0,5 kn
    cur: function (x) { return x == null ? 255 : Math.max(0, Math.min(254, Math.round(x * 40) + 127)); }      // stroming u/v, 0,025 kn
  };
  var DEC = {
    wh: function (b) { return b === 255 ? NaN : b * 0.05; },
    wd: function (b) { return b === 255 ? NaN : b * 2; },
    wp: function (b) { return b === 255 ? NaN : b / 10; },
    uv: function (b) { return b === 255 ? NaN : (b - 127) / 2; },
    cur: function (b) { return b === 255 ? NaN : (b - 127) / 40; }
  };
  function r1(x) { return x == null ? null : Math.round(x * 10) / 10; }
  function r2(x) { return x == null ? null : Math.round(x * 100) / 100; }
  function r0(x) { return x == null ? null : Math.round(x); }

  // Alles ophalen en compact verpakken. getJSON(url) moet de JSON teruggeven (of een fout gooien).
  async function build(getJSON, opt) {
    opt = opt || {};
    var pause = opt.pause == null ? 12000 : opt.pause;
    var g = grid(opt.step), pts = points(g);
    var W = await fetchMany(getJSON, W_URL, pts, "", pause);
    if (pause) await sleep(pause);
    var M = await fetchMany(getJSON, M_URL, pts, "", pause);
    var sp = SPOTS.map(function (s) { return [s.lat, s.lon]; });
    var SW = await fetchMany(getJSON, W_URL.replace("hourly=", "hourly=wind_gusts_10m,"), sp, "&cell_selection=sea", 0);
    var SM = await fetchMany(getJSON, M_URL, sp, "&cell_selection=sea", 0);
    // Stroming is een extra: lukt het niet, dan de kaart zonder stroming.
    var C = null, SC = null;
    try {
      if (pause) await sleep(pause);
      C = await fetchMany(getJSON, C_URL, pts, "&cell_selection=nearest", pause);
      SC = await fetchMany(getJSON, C_URL, sp, "&cell_selection=sea", 0);
    } catch (e) { C = SC = null; if (typeof console !== "undefined") console.log("Stroming niet gelukt:", e.message); }

    var now = Math.floor(Date.now() / 3600000) * 3600;
    var times = W[0].hourly.time, i0 = times.indexOf(now);
    if (i0 < 0) i0 = times.findIndex(function (t) { return t >= now; });
    if (i0 < 0) throw new Error("geen uren vooruit");
    var t0 = times[i0];
    function idx(json) { var tt = json.hourly.time; return function (k) { return tt.indexOf(t0 + k * 3600); }; }
    function series(json, key, deg) {
      var at = idx(json), a = [];
      for (var k = 0; k < HOURS; k++) { var j = at(k); a.push(j < 0 ? null : json.hourly[key][j]); }
      return fillTime(a, deg);
    }
    // Hoeveel uren hebben echt wind (aan het eind kan ECMWF ophouden).
    var n = HOURS, ws0 = series(W[0], "wind_speed_10m");
    while (n > 0 && ws0[n - 1] == null) n--;
    var N = pts.length, L = n * N;
    var U = new Uint8Array(L), V = new Uint8Array(L), WH = new Uint8Array(L), WD = new Uint8Array(L), WP = new Uint8Array(L), CU = new Uint8Array(L), CV = new Uint8Array(L);
    for (var p = 0; p < N; p++) {
      var ws = series(W[p], "wind_speed_10m"), wd = series(W[p], "wind_direction_10m", true);
      var h = series(M[p], "wave_height"), d = series(M[p], "wave_direction", true), per = series(M[p], "wave_peak_period");
      for (var k = 0; k < n; k++) {
        var o = k * N + p, u = null, v = null;
        if (ws[k] != null && wd[k] != null) { var rad = wd[k] * Math.PI / 180; u = -ws[k] * Math.sin(rad); v = -ws[k] * Math.cos(rad); }
        U[o] = ENC.uv(u); V[o] = ENC.uv(v);
        WH[o] = ENC.wh(h[k]); WD[o] = ENC.wd(h[k] == null ? null : d[k]); WP[o] = ENC.wp(h[k] == null ? null : per[k]);
      }
      if (C) {
        var cs = series(C[p], "ocean_current_velocity"), cd = series(C[p], "ocean_current_direction", true);
        for (k = 0; k < n; k++) {
          o = k * N + p; var cu = null, cv = null;
          if (cs[k] != null && cd[k] != null) { var r = cd[k] * Math.PI / 180; cu = cs[k] * Math.sin(r); cv = cs[k] * Math.cos(r); }
          CU[o] = ENC.cur(cu); CV[o] = ENC.cur(cv);
        }
      }
    }
    var spots = SPOTS.map(function (s, i) {
      return { id: s.id, name: s.name, lat: s.lat, lon: s.lon, main: s.main || undefined, sea: s.sea || undefined,
        ws: series(SW[i], "wind_speed_10m").slice(0, n).map(r1), wdir: series(SW[i], "wind_direction_10m", true).slice(0, n).map(r0), gu: series(SW[i], "wind_gusts_10m").slice(0, n).map(r1),
        wh: series(SM[i], "wave_height").slice(0, n).map(r2), wd: series(SM[i], "wave_direction", true).slice(0, n).map(r0), wp: series(SM[i], "wave_peak_period").slice(0, n).map(r1),
        cs: SC ? series(SC[i], "ocean_current_velocity").slice(0, n).map(r2) : undefined, cd: SC ? series(SC[i], "ocean_current_direction", true).slice(0, n).map(r0) : undefined };
    });
    return { v: VERSION, made: Date.now(), t0: t0, n: n, g: g, src: "ECMWF IFS (wind), ECMWF WAM (golven) en Météo-France SMOC (stroming) via Open-Meteo",
      u: b64(U), vv: b64(V), wh: b64(WH), wd: b64(WD), wp: b64(WP), cu: C ? b64(CU) : undefined, cv: C ? b64(CV) : undefined, spots: spots };
  }

  // Grof raster (alleen wind en golven), apart ververst omdat het minder vaak hoeft.
  async function buildCoarse(getJSON, opt) {
    opt = opt || {};
    var pause = opt.pause == null ? 12000 : opt.pause, g = GC, pts = points(g);
    var W = await fetchMany(getJSON, W_URL, pts, "", pause);
    if (pause) await sleep(pause);
    var M = await fetchMany(getJSON, M_URL, pts, "", pause);
    var now = Math.floor(Date.now() / 3600000) * 3600, times = W[0].hourly.time, i0 = times.indexOf(now);
    if (i0 < 0) i0 = times.findIndex(function (t) { return t >= now; });
    if (i0 < 0) throw new Error("geen uren vooruit");
    var t0 = times[i0];
    function series(json, key, deg) {
      var tt = json.hourly.time, a = [];
      for (var k = 0; k < HOURS; k++) { var j = tt.indexOf(t0 + k * 3600); a.push(j < 0 ? null : json.hourly[key][j]); }
      return fillTime(a, deg);
    }
    var n = HOURS, ws0 = series(W[0], "wind_speed_10m");
    while (n > 0 && ws0[n - 1] == null) n--;
    var DT = 3, nn = Math.ceil(n / DT), N = pts.length, L = nn * N;   // elke 3 uur: genoeg voor ver uitgezoomd, 3× kleiner
    var U = new Uint8Array(L), V = new Uint8Array(L), WH = new Uint8Array(L), WD = new Uint8Array(L), WP = new Uint8Array(L);
    for (var p = 0; p < N; p++) {
      var ws = series(W[p], "wind_speed_10m"), wd = series(W[p], "wind_direction_10m", true);
      var h = series(M[p], "wave_height"), d = series(M[p], "wave_direction", true), per = series(M[p], "wave_peak_period");
      for (var kk = 0; kk < nn; kk++) {
        var k = kk * DT, o = kk * N + p, u = null, v = null;
        if (ws[k] != null && wd[k] != null) { var rad = wd[k] * Math.PI / 180; u = -ws[k] * Math.sin(rad); v = -ws[k] * Math.cos(rad); }
        U[o] = ENC.uv(u); V[o] = ENC.uv(v);
        WH[o] = ENC.wh(h[k]); WD[o] = ENC.wd(h[k] == null ? null : d[k]); WP[o] = ENC.wp(h[k] == null ? null : per[k]);
      }
    }
    return { made: Date.now(), t0: t0, n: nn, dt: DT, g: g, u: b64(U), vv: b64(V), wh: b64(WH), wd: b64(WD), wp: b64(WP) };
  }

  // Deining voor het fijne en het grove raster plus de plekken, apart ververst (eigen run).
  async function buildSwell(getJSON, opt) {
    opt = opt || {};
    var pause = opt.pause == null ? 12000 : opt.pause, pf = points(G), pc = points(GC);
    var F = await fetchMany(getJSON, S_URL, pf, "", pause);
    if (pause) await sleep(pause);
    var C = await fetchMany(getJSON, S_URL, pc, "", pause);
    var SS = await fetchMany(getJSON, S_URL, SPOTS.map(function (x) { return [x.lat, x.lon]; }), "&cell_selection=sea", 0);
    var now = Math.floor(Date.now() / 3600000) * 3600, times = F[0].hourly.time, i0 = times.indexOf(now);
    if (i0 < 0) i0 = times.findIndex(function (t) { return t >= now; });
    if (i0 < 0) throw new Error("geen uren vooruit");
    var t0 = times[i0];
    function series(json, key, deg) {
      var tt = json.hourly.time, a = [];
      for (var k = 0; k < HOURS; k++) { var j = tt.indexOf(t0 + k * 3600); a.push(j < 0 ? null : json.hourly[key][j]); }
      return fillTime(a, deg);
    }
    function pack(R, dt) {
      var nn = Math.ceil(HOURS / dt), N = R.length, H = new Uint8Array(nn * N), D2 = new Uint8Array(nn * N), P2 = new Uint8Array(nn * N);
      for (var p = 0; p < N; p++) {
        var h = series(R[p], "swell_wave_height"), d = series(R[p], "swell_wave_direction", true), per = series(R[p], "swell_wave_period");
        for (var kk = 0; kk < nn; kk++) {
          var k = kk * dt, o = kk * N + p, ok = h[k] != null && d[k] != null;
          H[o] = ENC.wh(ok ? h[k] : null); D2[o] = ENC.wd(ok ? d[k] : null); P2[o] = ENC.wp(ok ? per[k] : null);
        }
      }
      return { n: nn, sh: b64(H), sd: b64(D2), sp: b64(P2) };
    }
    var f = pack(F, 1), c = pack(C, 3);
    var got = 0; for (var p = 0; p < F.length; p++) if (F[p].hourly.swell_wave_height.some(function (x) { return x != null; })) got++;
    if (!got) throw new Error("geen deining in het antwoord");
    return { made: Date.now(), t0: t0, n: f.n, g: G, sh: f.sh, sd: f.sd, sp: f.sp,
      c: { t0: t0, n: c.n, dt: 3, g: GC, sh: c.sh, sd: c.sd, sp: c.sp },
      spots: SPOTS.map(function (x, i) { return { id: x.id, sh: series(SS[i], "swell_wave_height").map(r2), sd: series(SS[i], "swell_wave_direction", true).map(r0), sp: series(SS[i], "swell_wave_period").map(r1) }; }) };
  }

  // Uitpakken naar Float32Arrays (NaN = geen gegevens).
  function decode(P) {
    function f(s, dec) { var u = unb64(s), a = new Float32Array(u.length); for (var i = 0; i < u.length; i++) a[i] = dec(u[i]); return a; }
    return { t0: P.t0, n: P.n, g: P.g, made: P.made, src: P.src, spots: P.spots,
      u: f(P.u, DEC.uv), v: f(P.vv, DEC.uv), wh: f(P.wh, DEC.wh), wd: f(P.wd, DEC.wd), wp: f(P.wp, DEC.wp),
      cu: P.cu ? f(P.cu, DEC.cur) : null, cv: P.cv ? f(P.cv, DEC.cur) : null,
      c: P.c ? { t0: P.c.t0, n: P.c.n, dt: P.c.dt || 1, g: P.c.g, made: P.c.made, u: f(P.c.u, DEC.uv), v: f(P.c.vv, DEC.uv), wh: f(P.c.wh, DEC.wh), wd: f(P.c.wd, DEC.wd), wp: f(P.c.wp, DEC.wp) } : null,
      s: P.s ? { t0: P.s.t0, n: P.s.n, g: P.s.g, made: P.s.made, spots: P.s.spots, sh: f(P.s.sh, DEC.wh), sd: f(P.s.sd, DEC.wd), sp: f(P.s.sp, DEC.wp),
        c: { t0: P.s.c.t0, n: P.s.c.n, dt: P.s.c.dt, g: P.s.c.g, sh: f(P.s.c.sh, DEC.wh), sd: f(P.s.c.sd, DEC.wd), sp: f(P.s.c.sp, DEC.wp) } } : null };
  }

  return { G: G, SPOTS: SPOTS, HOURS: HOURS, VERSION: VERSION, GC: GC, build: build, buildCoarse: buildCoarse, buildSwell: buildSwell, decode: decode, points: points };
});
