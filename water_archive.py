#!/usr/bin/env python3
"""Houdt de gemeten zeewatertemperatuur van de laatste 2 maanden bij, voor het grafiekje onder de tegel Water.

Draait in de GitHub-taak (.github/workflows/rws.yml), na rws_fetch.py. Gebruikt alleen de standaardbibliotheek.

Gebruik: python3 water_archive.py <rws.json> <watertemp.json>

Elke run worden de uurwaarden uit rws.json (laatste 8 dagen) bijgeschreven. Ontbreken er stukken van de laatste
62 dagen (de eerste keer), dan worden die met een tijdslimiet bij Rijkswaterstaat aangevuld; de rest volgt bij een
volgende run. Uitvoer: {"v":1, "start": uur, "s": {"ijb": [...], "ms1": [...]}}, per uur in °C (null = geen meting).
"""
import json
import os
import sys
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rws_fetch import fetch  # noqa: E402

DAYS = 62
BUDGET = 60        # seconden om ontbrekende stukken bij Rijkswaterstaat aan te vullen
CHUNK_DAYS = 10
# sleutel, sleutel in rws.json, locatie
SERIES = [("ijb", "ijb_tw", "ijmuiden.buitenhaven"), ("ms1", "ms1_tw", "ijmuiden.munitiestort.1")]


def log(*a):
    print(*a, file=sys.stderr)


def despike(a):
    """Losse uitschieters weghalen (bijv. 19 nov buitenhaven 2,7 ° tussen 7,5 en 7,6 °): meer dan 1,5 ° naast de mediaan van ±3 uur."""
    out = list(a)
    for i, v in enumerate(a):
        if v is None:
            continue
        w = sorted(x for x in a[max(0, i - 3):i + 4] if x is not None)
        if len(w) >= 4 and abs(v - w[len(w) // 2]) > 1.5:
            out[i] = None
    return out


def main(rws_path, out_path):
    now_u = int(time.time() // 3600)
    first = now_u - DAYS * 24
    A = {k: {} for k, *_ in SERIES}
    try:
        old = json.load(open(out_path))
        for k in A:
            for i, v in enumerate(old["s"].get(k) or []):
                if v is not None:
                    A[k][old["start"] + i] = v
    except Exception:
        pass
    try:
        R = json.load(open(rws_path))
        for k, rk, _ in SERIES:
            for i, v in enumerate((R.get("s") or {}).get(rk) or []):
                if v is not None:
                    A[k][R["start"] + i] = v
    except Exception as e:
        log(f"rws.json niet gelezen: {e}")

    t0 = time.time()
    for k, _, loc in SERIES:
        u0 = first
        while u0 < now_u - 24 * 8:   # de laatste 8 dagen komen uit rws.json
            u1 = min(u0 + CHUNK_DAYS * 24, now_u)
            if sum(1 for u in range(u0, u1) if u not in A[k]) > 12 and time.time() - t0 < BUDGET:
                b = datetime.fromtimestamp(u0 * 3600, timezone.utc)
                e = datetime.fromtimestamp(u1 * 3600, timezone.utc)
                pts = fetch(loc, "T", "oC", "OW", b, e) or []
                bk = {}
                for t, v in pts:
                    bk.setdefault(int(t.timestamp() // 3600), []).append(v)
                for u, vs in bk.items():
                    A[k].setdefault(u, round(sum(vs) / len(vs), 1))
                log(f"{k}: {b:%d-%m} t/m {e:%d-%m} aangevuld, {len(bk)} uren")
                time.sleep(0.3)
            u0 = u1

    out = {"v": 1, "start": first, "s": {k: despike([A[k].get(u) for u in range(first, now_u + 1)]) for k in A}}
    json.dump(out, open(out_path, "w"), separators=(",", ":"))
    log("watertemp: " + ", ".join(f"{k} {sum(1 for v in out['s'][k] if v is not None)} uren" for k in A))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
