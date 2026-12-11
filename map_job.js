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

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  try {
    const old = JSON.parse(fs.readFileSync(file, "utf8"));
    if (old.v === K.VERSION && Date.now() - old.made < MAX_AGE) { console.log("map.json is nog vers (" + Math.round((Date.now() - old.made) / 6e4) + " min), niet opnieuw opgehaald."); return; }
  } catch (e) { /* nog geen kaart */ }
  try {
    const P = await K.build(getJSON);
    if (P.n < 24) { console.log("Te weinig uren (" + P.n + "), map.json niet bijgewerkt."); return; }
    fs.writeFileSync(file, JSON.stringify(P));
    console.log("map.json: " + P.n + " uren, " + Math.round(fs.statSync(file).size / 1024) + " kB");
  } catch (e) {
    console.log("Kaart niet gelukt:", e.message, "(vorige map.json blijft staan)");
  }
})();
