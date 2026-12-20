// Zet de gegevens voor de wind- en golfkaart klaar (map.json op de branch data).
// Draait in de GitHub-taak, maar haalt alleen nieuwe gegevens op als map.json ouder is dan 5,5 uur:
// ECMWF rekent vier keer per dag opnieuw, vaker ophalen geeft dezelfde kaart en kost Open-Meteo-aanvragen
// (het raster is ~400 punten, Open-Meteo telt elk punt als een aanvraag).
//
// Gebruik: node map_job.js <uitmap>
"use strict";
const fs = require("fs");
const path = require("path");
const K = require("./kaart/grid.js");

const outDir = process.argv[2];
const file = path.join(outDir, "map.json");
const MAX_AGE = 5.5 * 3600e3;

async function getJSON(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "golfsup-zandvoort (github actions)" }, signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error(url.split("?")[0] + " gaf " + r.status + " " + (await r.text()).slice(0, 200));
      return await r.json();
    } catch (e) { console.log("  fout (poging " + i + "): " + e.message); if (i >= tries) throw e; await new Promise((ok) => setTimeout(ok, 15000 * i)); }
  }
}

const MAX_AGE_C = 11.5 * 3600e3;   // grof raster (ver uitzoomen): twee keer per dag is genoeg

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  let old = null;
  try { old = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { /* nog geen kaart */ }
  const needFine = !old || old.v !== K.VERSION || Date.now() - old.made >= MAX_AGE;
  const needCoarse = !old || !old.c || Date.now() - old.c.made >= MAX_AGE_C;
  // Mislukt de deining, dan 3 uur niet opnieuw proberen (anders komt het grove raster nooit aan de beurt).
  const needSwell = !old || ((!old.s || Date.now() - old.s.made >= MAX_AGE) && !(old.sTry && Date.now() - old.sTry < 3 * 3600e3));
  // Per run hoogstens één van de twee ophalen, zodat de taak niet te lang duurt.
  if (needFine) {
    try {
      const P = await K.build(getJSON);
      if (P.n < 24) { console.log("Te weinig uren (" + P.n + "), map.json niet bijgewerkt."); return; }
      if (old && old.c && Date.now() - old.c.made < 36 * 3600e3) P.c = old.c;   // grof raster van een eerdere run houden
      if (old && old.s && Date.now() - old.s.made < 24 * 3600e3) P.s = old.s;   // deining ook
      fs.writeFileSync(file, JSON.stringify(P));
      console.log("map.json: " + P.n + " uren, " + Math.round(fs.statSync(file).size / 1024) + " kB");
    } catch (e) {
      console.log("Kaart niet gelukt:", e.message, "(vorige map.json blijft staan)");
    }
  } else if (needSwell) {
    try {
      const s = await K.buildSwell(getJSON);
      old.s = s; delete old.sTry;
      fs.writeFileSync(file, JSON.stringify(old));
      console.log("map.json: deining bijgewerkt, " + Math.round(fs.statSync(file).size / 1024) + " kB");
    } catch (e) {
      console.log("Deining niet gelukt:", e.message, "(vorige blijft staan)");
      old.sTry = Date.now();
      if (old.s && Date.now() - old.s.made > 24 * 3600e3) delete old.s;
      fs.writeFileSync(file, JSON.stringify(old));
    }
  } else if (needCoarse) {
    try {
      const c = await K.buildCoarse(getJSON);
      if (c.n < 24) { console.log("Grof raster: te weinig uren (" + c.n + ")."); return; }
      old.c = c;
      fs.writeFileSync(file, JSON.stringify(old));
      console.log("map.json: grof raster bijgewerkt, " + Math.round(fs.statSync(file).size / 1024) + " kB");
    } catch (e) {
      console.log("Grof raster niet gelukt:", e.message, "(vorige blijft staan)");
    }
  } else {
    console.log("map.json is nog vers (" + Math.round((Date.now() - old.made) / 6e4) + " min), niet opnieuw opgehaald.");
  }
})();
