#!/usr/bin/env python3
"""Stelt de boeivoorspelling (NOWC in engine.js) eens per week opnieuw af op de metingen van de laatste 60 dagen.

Draait in de GitHub-taak (.github/workflows/rws.yml), vóór forecast_job.js. Gebruikt alleen de standaardbibliotheek.

Gebruik: python3 nowc_fit.py <nowc.json> [--force]

Wat het doet (zelfde opzet als de oude wekelijkse herfit in het claude.ai-artefact):
- haalt 60 dagen uurgemiddelden op bij Rijkswaterstaat: Hm0 van Munitiestort 2, K14, J6 en L9, en de wind van
  Hollandse Kust Noord (snelheid en richting);
- per vooruittermijn L = 1..9 uur een lineaire regressie
      MS2(t+L) = c0 + c1*MS2 + c2*K14 + c3*J6 + c4*L9            (m, gemeten op t)
               + c5*aanlandig + c6*aflandig + c7*|langs de kust|  (kn, op t+L)
               + c8*aanlandig + c9*aflandig                       (kn, op t)
  Aanlandig/aflandig = windsnelheid x cos(richting - 280°), langs de kust = |windsnelheid x sin(...)|.
  Voor de wind op t+L gebruikt de fit de gemeten wind (in de app staat daar de ECMWF-voorspelling).
- toets eerlijk: fit op de eerste twee derde, voorspel het laatste derde (uren die de fit niet gezien heeft) en
  vergelijk met de coëfficiënten die nu in gebruik zijn en met "blijft gelijk" (persistentie);
- neemt de nieuwe fit alleen over als er genoeg uren zijn, de coëfficiënten binnen redelijke grenzen blijven en de
  nieuwe fit op het toetsdeel beter is dan de huidige. Anders blijven de huidige coëfficiënten staan.
- De fit wordt licht naar de huidige coëfficiënten getrokken (ridge, ~50 uur "voorkennis"), zodat één rare week
  de waarden niet wild laat verspringen.

Schrijft <nowc.json>: de coëfficiënten in gebruik, de toetsresultaten en een korte geschiedenis.
"""
import json
import math
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rws_fetch import fetch  # noqa: E402

DAYS = 60
EVERY_DAYS = 7          # zo vaak opnieuw fitten
RETRY_HOURS = 6         # na een mislukte poging zo lang wachten
MIN_N = 500             # minimaal aantal complete uren per termijn (ongeveer 3 weken)
MIN_TEST = 150          # minimaal aantal toetsuren per termijn
LAMBDA = 50.0           # sterkte van de trek naar de huidige coëfficiënten (in "uren")
LEADS = list(range(1, 10))
NAMES = ["constante", "MS2", "K14", "J6", "L9", "aanlandig (t+L)", "aflandig (t+L)", "langs kust (t+L)", "aanlandig (nu)", "aflandig (nu)"]

SERIES = [
    ("ms2", "ijmuiden.munitiestort.2", "Hm0", "cm", "OW"),
    ("k14", "k14", "Hm0", "cm", "OW"),
    ("j6", "j6", "Hm0", "cm", "OW"),
    ("l9", "l9", "Hm0", "cm", "OW"),
    ("ws", "hollandsekust.noord.alpha", "WINDSHD", "m/s", "LT"),
    ("wd", "hollandsekust.noord.alpha", "WINDRTG", "graad", "LT"),
]


def log(*a):
    print(*a, file=sys.stderr)


def engine_default():
    """De vaste coëfficiënten uit engine.js (startpunt als er nog geen nowc.json is)."""
    src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "engine.js"), encoding="utf8").read()
    m = re.search(r"var NOWC = (\{.*?\});", src)
    return {int(k): v for k, v in json.loads(m.group(1)).items()}


def valid_c(c):
    return isinstance(c, dict) and all(isinstance(c.get(L), list) and len(c[L]) == 10 and all(isinstance(x, (int, float)) and math.isfinite(x) for x in c[L]) for L in LEADS)


def hourly(key, pts, start_u, hours):
    """10-minutenwaarden naar uurgemiddelden (zelfde manier als rws_fetch.py)."""
    b = {}
    for t, v in pts:
        i = int(t.timestamp() // 3600) - start_u
        if 0 <= i < hours:
            b.setdefault(i, []).append(v)
    out = [None] * hours
    for i, vs in b.items():
        if key == "wd":
            sx = sum(math.cos(math.radians(v)) for v in vs)
            sy = sum(math.sin(math.radians(v)) for v in vs)
            out[i] = (math.degrees(math.atan2(sy, sx)) + 360) % 360
        elif key == "ws":
            out[i] = sum(vs) / len(vs) * 1.94384   # knopen
        else:
            out[i] = sum(vs) / len(vs) / 100.0     # meter
    return out


def get_data(now):
    end_hour = now.replace(minute=0, second=0, microsecond=0)
    start_hour = end_hour - timedelta(days=DAYS)
    start_u = int(start_hour.timestamp() // 3600)
    hours = DAYS * 24
    S = {}
    for key, loc, g, unit, comp in SERIES:
        pts, t0, fails = [], start_hour - timedelta(minutes=5), 0
        while t0 < end_hour:
            t1 = min(t0 + timedelta(days=10), end_hour)
            p = fetch(loc, g, unit, comp, t0, t1)
            if p is None:
                fails += 1
            else:
                pts += p
            t0 = t1
            time.sleep(0.3)
        S[key] = hourly(key, pts, start_u, hours)
        log(f"{key}: {sum(1 for x in S[key] if x is not None)} uren" + (f" ({fails} blokken mislukt)" if fails else ""))
    return S, start_u, hours


def comps(kn, deg):
    r = math.radians(deg - 280)
    c = kn * math.cos(r)
    return max(0.0, c), max(0.0, -c), abs(kn * math.sin(r))


def samples(S, hours, L):
    rows = []
    for t in range(hours - L):
        x = [S["ms2"][t], S["k14"][t], S["j6"][t], S["l9"][t]]
        y = S["ms2"][t + L]
        w1 = (S["ws"][t + L], S["wd"][t + L])
        w0 = (S["ws"][t], S["wd"][t])
        if y is None or None in x or None in w1 or None in w0:
            continue
        a, b = comps(*w1), comps(*w0)
        rows.append((t, [1.0] + x + [a[0], a[1], a[2], b[0], b[1]], y))
    return rows


def solve(A, b):
    n = len(b)
    M = [A[i][:] + [b[i]] for i in range(n)]
    for i in range(n):
        p = max(range(i, n), key=lambda r: abs(M[r][i]))
        if abs(M[p][i]) < 1e-12:
            raise ValueError("singuliere matrix")
        M[i], M[p] = M[p], M[i]
        for r in range(n):
            if r != i:
                f = M[r][i] / M[i][i]
                for k in range(i, n + 1):
                    M[r][k] -= f * M[i][k]
    return [M[i][n] / M[i][i] for i in range(n)]


def fit(rows, prior):
    """Kleinste kwadraten met een trek naar de huidige coëfficiënten, geschaald met de spreiding van elke variabele."""
    k = 10
    n = len(rows)
    mean = [sum(r[1][j] for r in rows) / n for j in range(k)]
    var = [sum((r[1][j] - mean[j]) ** 2 for r in rows) / n for j in range(k)]
    A = [[0.0] * k for _ in range(k)]
    b = [0.0] * k
    for _, x, y in rows:
        for i in range(k):
            b[i] += x[i] * y
            for j in range(k):
                A[i][j] += x[i] * x[j]
    for j in range(1, k):   # constante niet trekken
        lam = LAMBDA * max(var[j], 1e-6)
        A[j][j] += lam
        b[j] += lam * prior[j]
    return solve(A, b)


def pred(c, x):
    return max(0.0, sum(ci * xi for ci, xi in zip(c, x)))


def rmse(rows, f):
    return math.sqrt(sum((f(x) - y) ** 2 for _, x, y in rows) / len(rows)) if rows else None


def sane(c):
    """Redelijke grenzen: golfhoogte op zee telt positief mee en de wind heeft een bescheiden invloed."""
    buoys = c[1] + c[2] + c[3] + c[4]
    if not (0.2 <= c[1] <= 1.3 and 0.5 <= buoys <= 1.4 and abs(c[0]) <= 0.5):
        return False
    return all(abs(w) <= 0.08 for w in c[5:])   # hoogstens 8 cm per knoop


def main(path, force=False):
    now = datetime.now(timezone.utc)
    try:
        old = json.load(open(path))
    except Exception:
        old = {}
    if not force:
        made = old.get("made_ts", 0)
        tried = old.get("tried_ts", 0)
        if now.timestamp() - made < EVERY_DAYS * 86400 - 3600:
            log(f"Boeivoorspelling: laatste fit {old.get('made')}, nog niet aan de beurt.")
            return
        if now.timestamp() - tried < RETRY_HOURS * 3600:
            log("Boeivoorspelling: vorige poging was kort geleden, later opnieuw.")
            return

    cur = {int(k): v for k, v in (old.get("c") or {}).items()}
    if not valid_c(cur):
        cur = engine_default()

    out = dict(old)
    out["tried_ts"] = int(now.timestamp())
    try:
        S, start_u, hours = get_data(now)
    except Exception as e:
        log(f"Boeivoorspelling: ophalen mislukt ({e}); huidige coëfficiënten blijven.")
        json.dump(out, open(path, "w"), separators=(",", ":"))
        return

    new, test, nmin, problems = {}, {}, 10 ** 9, []
    for L in LEADS:
        rows = samples(S, hours, L)
        nmin = min(nmin, len(rows))
        if len(rows) < MIN_N:
            problems.append(f"{L} uur: maar {len(rows)} complete uren")
            continue
        cut = int(len(rows) * 2 / 3)
        train, tst = rows[:cut], rows[cut:]
        if len(tst) < MIN_TEST:
            problems.append(f"{L} uur: te weinig toetsuren")
            continue
        try:
            ct = fit(train, cur[L])
            call = fit(rows, cur[L])
        except ValueError as e:
            problems.append(f"{L} uur: {e}")
            continue
        r_old = rmse(tst, lambda x: pred(cur[L], x))
        r_new = rmse(tst, lambda x: pred(ct, x))
        r_pers = rmse(tst, lambda x: x[1])
        test[L] = {"n": len(rows), "nt": len(tst), "oud": round(r_old, 4), "nieuw": round(r_new, 4), "gelijk": round(r_pers, 4)}
        if not sane(ct) or not sane(call):
            problems.append(f"{L} uur: coëfficiënten buiten de grenzen")
            continue
        new[L] = [round(v, 4) for v in call]

    better = [L for L in test if test[L]["nieuw"] < test[L]["oud"]]
    m_old = sum(test[L]["oud"] for L in test) / len(test) if test else None
    m_new = sum(test[L]["nieuw"] for L in test) / len(test) if test else None
    take = len(new) == len(LEADS) and not problems and len(better) >= 6 and m_new < m_old
    if take:
        reason = f"nieuwe fit beter op {len(better)} van de 9 termijnen"
        out["c"] = {str(L): new[L] for L in LEADS}
    else:
        reason = "; ".join(problems) if problems else (f"nieuwe fit niet beter (beter op {len(better)} van 9 termijnen)" if test else "geen toets mogelijk")
        out["c"] = {str(L): cur[L] for L in LEADS}

    out.update({
        "v": 1,
        "made": now.strftime("%Y-%m-%dT%H:%MZ"),
        "made_ts": int(now.timestamp()),
        "days": DAYS,
        "n": nmin if nmin < 10 ** 9 else 0,
        "new": take,
        "reason": reason,
        "test": {str(L): test[L] for L in test},
        "names": NAMES,
    })
    if take:
        out["fit_made"] = out["made"]
    out["hist"] = (old.get("hist") or [])[-25:] + [{
        "made": out["made"], "new": take, "n": out["n"],
        "oud": round(m_old, 4) if m_old else None, "nieuw": round(m_new, 4) if m_new else None,
        "t3": test.get(3), "reason": reason}]
    json.dump(out, open(path, "w"), separators=(",", ":"))
    log(f"Boeivoorspelling: {'nieuwe coëfficiënten in gebruik' if take else 'huidige coëfficiënten blijven'} ({reason}).")
    for L in LEADS:
        if L in test:
            t = test[L]
            log(f"  {L} uur: toets {t['nt']} uren, fout oud {t['oud'] * 100:.1f} cm, nieuw {t['nieuw'] * 100:.1f} cm, blijft-gelijk {t['gelijk'] * 100:.1f} cm")
        if L in new:
            log("     " + ", ".join(f"{NAMES[j]} {new[L][j]:+.4f}" for j in range(10)))


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    main(args[0] if args else "nowc.json", force="--force" in sys.argv)
