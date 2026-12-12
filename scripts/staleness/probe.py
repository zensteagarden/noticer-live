#!/usr/bin/env python3
"""Noticer Staleness probe (research only, read-only).

Fetches public feeds that make an explicit freshness claim and records the
data's own timestamp next to the time we fetched it. Standard library only.
Each source is requested once per run (the catalog scan pages a few times).
Results are written to a JSON file; the workflow encrypts it before saving.
"""
import email.utils
import gzip
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta
from xml.etree import ElementTree as ET

UA = "NoticerFreshnessCheck/0.1 (read-only freshness research; +https://noticer-live.vercel.app)"
KEEP_HEADERS = ["date", "last-modified", "etag", "cache-control", "age", "expires",
                "x-cache", "cf-cache-status", "server", "content-type", "x-served-by"]


def now():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if dt else None


def parse_ts(v):
    """Parse many timestamp shapes into aware UTC datetimes."""
    if v is None:
        return None
    if isinstance(v, (int, float)):
        x = float(v)
        if x > 1e12:
            x /= 1000.0
        return datetime.fromtimestamp(x, timezone.utc)
    s = str(v).strip()
    if re.fullmatch(r"\d{10,13}", s):
        return parse_ts(int(s))
    try:
        d = email.utils.parsedate_to_datetime(s)
        if d:
            return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except Exception:
        pass
    s2 = s.replace("Z", "+00:00")
    for fmt in (None, "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%Y-%m-%dT%H:%M",
                "%m/%d/%Y %I:%M:%S %p", "%m/%d/%Y %H:%M:%S"):
        try:
            d = datetime.fromisoformat(s2) if fmt is None else datetime.strptime(s, fmt)
            return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
        except Exception:
            continue
    return None


def fetch(url, accept="*/*", timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept,
                                               "Accept-Encoding": "gzip"})
    t0 = time.time()
    rec = {"url": url, "fetched_at": iso(now())}
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            if r.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            rec["status"] = r.status
            rec["headers"] = {k: r.headers.get(k) for k in KEEP_HEADERS if r.headers.get(k)}
    except urllib.error.HTTPError as e:
        rec["status"] = e.code
        rec["headers"] = {k: e.headers.get(k) for k in KEEP_HEADERS if e.headers.get(k)}
        body = e.read()[:2000]
    except Exception as e:
        rec["status"] = None
        rec["error"] = f"{type(e).__name__}: {e}"[:300]
        body = b""
    rec["elapsed_ms"] = int((time.time() - t0) * 1000)
    rec["bytes"] = len(body)
    return rec, body


def jget(obj, path):
    for p in path:
        if obj is None:
            return None
        if isinstance(p, int):
            obj = obj[p] if isinstance(obj, list) and len(obj) > abs(p) - (1 if p < 0 else 0) else None
        else:
            obj = obj.get(p) if isinstance(obj, dict) else None
    return obj


# ---------- extractors: body -> (data_timestamp, raw_value_string) ----------

def ex_json_path(*path):
    def f(body, rec):
        v = jget(json.loads(body), list(path))
        return parse_ts(v), v
    return f


def ex_json_max(list_path, field_path):
    def f(body, rec):
        lst = jget(json.loads(body), list(list_path)) or []
        best = None
        raw = None
        for it in lst:
            v = jget(it, list(field_path))
            d = parse_ts(v)
            if d and (best is None or d > best):
                best, raw = d, v
        return best, raw
    return f


def ex_swpc_table(body, rec):
    rows = json.loads(body)
    last = rows[-1]
    return parse_ts(last[0]), last[0]


def ex_ndbc(body, rec):
    for line in body.decode("utf-8", "replace").splitlines():
        if line.startswith("#") or not line.strip():
            continue
        p = line.split()
        d = datetime(int(p[0]), int(p[1]), int(p[2]), int(p[3]), int(p[4]), tzinfo=timezone.utc)
        return d, " ".join(p[:5])
    return None, None


def ex_rss_newest(body, rec):
    root = ET.fromstring(body)
    best, raw = None, None
    for el in root.iter():
        tag = el.tag.split("}")[-1]
        if tag in ("pubDate", "updated", "published", "date", "lastBuildDate") and el.text:
            d = parse_ts(el.text)
            if d and (best is None or d > best):
                best, raw = d, el.text
    return best, raw


def ex_ecb(body, rec):
    m = re.search(rb"time=['\"](\d{4}-\d{2}-\d{2})['\"]", body)
    v = m.group(1).decode() if m else None
    return parse_ts(v), v


def ex_header_last_modified(body, rec):
    v = rec.get("headers", {}).get("last-modified")
    return parse_ts(v), v


def ex_hn(body, rec):
    mx = json.loads(body)
    r2, b2 = fetch(f"https://hacker-news.firebaseio.com/v0/item/{mx}.json")
    item = json.loads(b2) if b2 else {}
    return parse_ts(item.get("time")), f"item {mx} time={item.get('time')}"


def ex_bart(body, rec):
    root = json.loads(body)["root"]
    v = f"{root.get('date')} {root.get('time')}"
    # BART reports Pacific local time with a zone suffix like "PST"
    m = re.match(r"(\d{2}/\d{2}/\d{4}) (\d{2}:\d{2}:\d{2} [AP]M) (P[SD]T)", v)
    if not m:
        return None, v
    d = datetime.strptime(f"{m.group(1)} {m.group(2)}", "%m/%d/%Y %I:%M:%S %p")
    off = -8 if m.group(3) == "PST" else -7
    return d.replace(tzinfo=timezone(timedelta(hours=off))), v


def ex_npm_tag(tag):
    def f(body, rec):
        j = json.loads(body)
        ver = j.get("dist-tags", {}).get(tag)
        v = j.get("time", {}).get(ver)
        return parse_ts(v), f"{tag}={ver} published {v}"
    return f


def ex_open_meteo(body, rec):
    j = json.loads(body)
    v = j["current"]["time"]  # GMT because timezone=GMT
    return parse_ts(v), v


def ex_metar(body, rec):
    j = json.loads(body)
    v = j[0].get("reportTime") or j[0].get("obsTime")
    return parse_ts(v), v


def ex_carbon(body, rec):
    j = json.loads(body)
    v = j["data"][0]["from"]
    return parse_ts(v), f"window {j['data'][0]['from']} to {j['data'][0]['to']}"


def ex_mempool(body, rec):
    j = json.loads(body)
    return parse_ts(j[0]["timestamp"]), f"height {j[0]['height']} ts {j[0]['timestamp']}"


def ex_fiscal(body, rec):
    j = json.loads(body)
    v = j["data"][0]["record_date"]
    return parse_ts(v), v


def ex_tides(body, rec):
    j = json.loads(body)
    v = j["data"][0]["t"]
    return parse_ts(v), v


# claim_s = the cadence the publisher states; claim_text = their words (paraphrased)
SOURCES = [
    # --- hazards / science ---
    dict(id="usgs_all_hour", name="USGS earthquakes, past hour feed",
         url="https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson",
         claim_s=60, claim_text="USGS: summary feeds updated every minute", ex=ex_json_path("metadata", "generated")),
    dict(id="usgs_all_day", name="USGS earthquakes, past day feed",
         url="https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson",
         claim_s=60, claim_text="USGS: summary feeds updated every minute", ex=ex_json_path("metadata", "generated")),
    dict(id="emsc_latest", name="EMSC Seismic Portal latest event",
         url="https://www.seismicportal.eu/fdsnws/event/1/query?limit=1&format=json&orderby=time",
         claim_s=3600, claim_text="EMSC: real-time earthquake information (events occur many times per hour worldwide)",
         ex=ex_json_max(["features"], ["properties", "time"])),
    dict(id="nws_alerts", name="US National Weather Service active alerts",
         url="https://api.weather.gov/alerts/active?status=actual",
         claim_s=300, claim_text="NWS API: real-time alerts", ex=ex_json_path("updated")),
    dict(id="swpc_kp_1m", name="NOAA SWPC planetary K-index (1-minute)",
         url="https://services.swpc.noaa.gov/json/planetary_k_index_1m.json",
         claim_s=60, claim_text="SWPC: 1-minute estimated Kp", ex=ex_json_max([], ["time_tag"])),
    dict(id="swpc_solarwind", name="NOAA SWPC solar wind plasma (real-time)",
         url="https://services.swpc.noaa.gov/products/solar-wind/plasma-5-minute.json",
         claim_s=60, claim_text="SWPC: real-time solar wind, 1-minute data", ex=ex_swpc_table),
    dict(id="noaa_tides_sf", name="NOAA Tides & Currents water level, San Francisco",
         url="https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=latest&station=9414290&product=water_level&datum=MLLW&time_zone=gmt&units=metric&format=json&application=NoticerFreshnessCheck",
         claim_s=360, claim_text="CO-OPS: 6-minute water level observations", ex=ex_tides),
    dict(id="ndbc_46026", name="NOAA NDBC buoy 46026 real-time obs",
         url="https://www.ndbc.noaa.gov/data/realtime2/46026.txt",
         claim_s=3600, claim_text="NDBC: real-time data updated hourly", ex=ex_ndbc),
    dict(id="metar_kjfk", name="AviationWeather METAR KJFK",
         url="https://aviationweather.gov/api/data/metar?ids=KJFK&format=json",
         claim_s=3600, claim_text="METARs issued hourly", ex=ex_metar),
    dict(id="open_meteo_berlin", name="Open-Meteo current conditions, Berlin",
         url="https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.41&current=temperature_2m&timezone=GMT",
         claim_s=900, claim_text="Open-Meteo: 15-minutely current conditions", ex=ex_open_meteo),
    dict(id="uk_carbon", name="UK National Grid carbon intensity (current half hour)",
         url="https://api.carbonintensity.org.uk/intensity",
         claim_s=1800, claim_text="Carbon Intensity API: half-hourly", ex=ex_carbon),
    dict(id="celestrak_stations", name="CelesTrak space stations orbital elements",
         url="https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json",
         claim_s=6 * 3600, claim_text="CelesTrak: GP data updated several times a day", ex=ex_header_last_modified),
    # --- transit ---
    dict(id="mbta_red_vehicles", name="MBTA Red Line vehicle positions",
         url="https://api-v3.mbta.com/vehicles?filter[route]=Red",
         claim_s=60, claim_text="MBTA V3 API: real-time vehicle positions",
         ex=ex_json_max(["data"], ["attributes", "updated_at"])),
    dict(id="bart_etd_12th", name="BART real-time departures, 12th St Oakland",
         url="https://api.bart.gov/api/etd.aspx?cmd=etd&orig=12th&key=MW9S-E7SL-26DU-VV8V&json=y",
         claim_s=60, claim_text="BART API: real-time estimated departures", ex=ex_bart),
    dict(id="tfl_oxford_circus", name="TfL arrivals, Oxford Circus",
         url="https://api.tfl.gov.uk/StopPoint/940GZZLUOXC/Arrivals",
         claim_s=60, claim_text="TfL Unified API: live arrivals", ex=ex_json_max([], ["timestamp"])),
    # --- finance / government stats ---
    dict(id="ecb_eurofxref", name="ECB euro foreign exchange reference rates",
         url="https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
         claim_s=86400, claim_text="ECB: published around 16:00 CET on TARGET working days", ex=ex_ecb, business_days=True),
    dict(id="treasury_dts", name="US Treasury Daily Treasury Statement (operating cash)",
         url="https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance?sort=-record_date&page[size]=1",
         claim_s=86400, claim_text="Fiscal Data: Daily Treasury Statement, published daily (business days, next day)",
         ex=ex_fiscal, business_days=True),
    dict(id="coingecko_btc", name="CoinGecko BTC price",
         url="https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_last_updated_at=true",
         claim_s=60, claim_text="CoinGecko public API: price cache ~60 seconds",
         ex=ex_json_path("bitcoin", "last_updated_at")),
    dict(id="mempool_tip", name="mempool.space latest Bitcoin block",
         url="https://mempool.space/api/v1/blocks",
         claim_s=600, claim_text="Bitcoin: ~10 minute average block time", ex=ex_mempool),
    # --- software / registries ---
    dict(id="npm_typescript_next", name="TypeScript nightly on npm (typescript@next)",
         url="https://registry.npmjs.org/typescript",
         claim_s=86400, claim_text="TypeScript: nightly builds published to npm as @next", ex=ex_npm_tag("next")),
    dict(id="npm_next_canary", name="Next.js canary on npm",
         url="https://registry.npmjs.org/next",
         claim_s=86400, claim_text="Next.js: canary released frequently", ex=ex_npm_tag("canary")),
    dict(id="pypi_updates_rss", name="PyPI latest updates RSS",
         url="https://pypi.org/rss/updates.xml",
         claim_s=600, claim_text="PyPI: newest package updates feed", ex=ex_rss_newest),
    dict(id="hn_maxitem", name="Hacker News API newest item",
         url="https://hacker-news.firebaseio.com/v0/maxitem.json",
         claim_s=300, claim_text="HN API: real-time (Firebase)", ex=ex_hn),
    dict(id="wikipedia_rc", name="English Wikipedia recent changes",
         url="https://en.wikipedia.org/w/api.php?action=query&list=recentchanges&rclimit=1&rcprop=timestamp&format=json",
         claim_s=300, claim_text="MediaWiki API: live recent changes",
         ex=ex_json_max(["query", "recentchanges"], ["timestamp"])),
    # --- status pages (no cadence claim: updated_at only moves on incidents) ---
    dict(id="status_github", name="GitHub status page JSON",
         url="https://www.githubstatus.com/api/v2/status.json",
         claim_s=None, claim_text="no cadence claim", ex=ex_json_path("page", "updated_at")),
    dict(id="status_anthropic", name="Anthropic status page JSON",
         url="https://status.anthropic.com/api/v2/status.json",
         claim_s=None, claim_text="no cadence claim", ex=ex_json_path("page", "updated_at")),
    dict(id="status_openai", name="OpenAI status page JSON",
         url="https://status.openai.com/api/v2/status.json",
         claim_s=None, claim_text="no cadence claim", ex=ex_json_path("page", "updated_at")),
]

SOCRATA_DOMAINS = ["data.cityofnewyork.us", "data.cityofchicago.org", "data.sfgov.org",
                   "data.lacity.org", "data.seattle.gov", "data.ny.gov", "data.austintexas.gov",
                   "data.cdc.gov", "data.wa.gov", "data.texas.gov"]

FREQ_SECONDS = [
    (r"\b(real[- ]?time|continuous|streaming|every few minutes|hourly|several times (a|per) day|multiple times (a|per) day)\b", 3600),
    (r"\b(daily|every day|nightly|each day|weekdays?|business days?)\b", 86400),
    (r"\bweekly\b|\bevery week\b", 7 * 86400),
]


def freq_to_seconds(text):
    t = (text or "").lower()
    for pat, sec in FREQ_SECONDS:
        if re.search(pat, t):
            return sec
    return None


def socrata_scan(domain, max_pages=6):
    out, pages = [], []
    offset = 0
    for _ in range(max_pages):
        q = urllib.parse.urlencode({"domains": domain, "search_context": domain, "only": "dataset",
                                    "limit": 1000, "offset": offset})
        rec, body = fetch(f"https://api.us.socrata.com/api/catalog/v1?{q}", accept="application/json")
        pages.append({k: rec.get(k) for k in ("url", "fetched_at", "status", "error", "elapsed_ms", "bytes")})
        if rec.get("status") != 200:
            break
        j = json.loads(body)
        res = j.get("results", [])
        for r in res:
            res_ = r.get("resource", {})
            meta = r.get("classification", {}).get("domain_metadata", []) or []
            freq_fields = {m.get("key"): m.get("value") for m in meta
                           if re.search(r"freq|update|automat|cadence|refresh", str(m.get("key")), re.I)}
            freq_text = " | ".join(f"{k}={v}" for k, v in freq_fields.items() if v)
            out.append({
                "domain": domain, "id": res_.get("id"), "name": res_.get("name"),
                "attribution": res_.get("attribution"),
                "data_updated_at": res_.get("data_updated_at"),
                "metadata_updated_at": res_.get("metadata_updated_at"),
                "updatedAt": res_.get("updatedAt"), "createdAt": res_.get("createdAt"),
                "page_views_last_month": (res_.get("page_views") or {}).get("page_views_last_month"),
                "download_count": res_.get("download_count"),
                "freq_fields": freq_fields, "claim_s": freq_to_seconds(" ".join(str(v) for v in freq_fields.values())),
                "permalink": r.get("permalink"),
            })
        offset += len(res)
        if len(res) < 1000:
            break
        time.sleep(1.0)
    return out, pages


def ckan_datagov_scan():
    """catalog.data.gov: datasets whose publisher metadata declares daily accrual."""
    out, pages = [], []
    for start in range(0, 3000, 1000):
        q = urllib.parse.urlencode({"fq": 'accrualPeriodicity:"R/P1D"', "rows": 1000, "start": start,
                                    "fl": "id,name,title,organization,extras,metadata_modified"})
        rec, body = fetch(f"https://catalog.data.gov/api/3/action/package_search?{q}", accept="application/json")
        pages.append({k: rec.get(k) for k in ("url", "fetched_at", "status", "error", "elapsed_ms", "bytes")})
        if rec.get("status") != 200:
            break
        try:
            j = json.loads(body)
        except Exception as e:
            pages[-1]["parse_error"] = str(e)[:200]
            break
        res = j.get("result", {}).get("results", [])
        for p in res:
            extras = {e.get("key"): e.get("value") for e in (p.get("extras") or [])}
            out.append({"id": p.get("name"), "title": p.get("title"),
                        "org": (p.get("organization") or {}).get("title"),
                        "accrualPeriodicity": extras.get("accrualPeriodicity"),
                        "modified": extras.get("modified"),
                        "metadata_modified": p.get("metadata_modified")})
        if len(res) < 1000:
            break
        time.sleep(1.0)
    return out, pages


def run_sources(only=None):
    rows = []
    for s in SOURCES:
        if only and s["id"] not in only:
            continue
        rec, body = fetch(s["url"])
        row = {"id": s["id"], "name": s["name"], "claim_s": s["claim_s"], "claim_text": s["claim_text"],
               "business_days": s.get("business_days", False), **rec}
        try:
            if body and rec.get("status") == 200:
                d, raw = s["ex"](body, rec)
                row["data_ts"] = iso(d)
                row["raw_value"] = str(raw)[:300]
                if d:
                    row["age_s"] = int((parse_ts(rec["fetched_at"]) - d).total_seconds())
            else:
                row["body_head"] = body[:300].decode("utf-8", "replace") if body else None
        except Exception as e:
            row["extract_error"] = f"{type(e).__name__}: {e}"[:300]
            row["body_head"] = body[:300].decode("utf-8", "replace") if body else None
        rows.append(row)
        time.sleep(0.5)
    return rows


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else "probe-out.json"
    mode = os.environ.get("PROBE_MODE", "full")
    only = set(filter(None, os.environ.get("PROBE_ONLY", "").split(",")))
    result = {"run_started": iso(now()), "runner": os.environ.get("RUNNER_NAME"),
              "github_run_id": os.environ.get("GITHUB_RUN_ID"), "mode": mode, "user_agent": UA}
    result["sources"] = run_sources(only or None)
    if mode == "full":
        result["socrata"] = {}
        for dom in SOCRATA_DOMAINS:
            rows, pages = socrata_scan(dom)
            result["socrata"][dom] = {"pages": pages, "datasets": rows}
        rows, pages = ckan_datagov_scan()
        result["datagov"] = {"pages": pages, "datasets": rows}
    recheck = os.environ.get("RECHECK_SOCRATA", "")
    if recheck:
        result["socrata_recheck"] = []
        for item in recheck.split(","):
            dom, fid = item.split("/")
            rec, body = fetch(f"https://{dom}/api/views/{fid}.json", accept="application/json")
            row = {"domain": dom, "id": fid, **{k: rec.get(k) for k in ("fetched_at", "status", "headers", "error")}}
            try:
                j = json.loads(body)
                row.update({k: j.get(k) for k in ("name", "rowsUpdatedAt", "viewLastModified", "indexUpdatedAt",
                                                    "publicationDate", "createdAt")})
                row["custom_fields"] = (j.get("metadata") or {}).get("custom_fields")
                row["displayType"] = j.get("displayType"); row["viewType"] = j.get("viewType")
                row["description_head"] = (j.get("description") or "")[:4000]
                cols = [c for c in (j.get("columns") or [])
                        if c.get("dataTypeName") in ("calendar_date", "floating_timestamp", "fixed_timestamp")
                        and not str(c.get("fieldName", "")).startswith(":")][:3]
                row["max_dates"] = {}
                for c in cols:
                    fn = c["fieldName"]
                    q = urllib.parse.urlencode({"$select": f"max({fn}) as m"})
                    r2, b2 = fetch(f"https://{dom}/resource/{fid}.json?{q}", accept="application/json")
                    try:
                        row["max_dates"][fn] = {"name": c.get("name"), "max": json.loads(b2)[0].get("m"),
                                                "status": r2.get("status"), "fetched_at": r2.get("fetched_at")}
                    except Exception as e:
                        row["max_dates"][fn] = {"name": c.get("name"), "status": r2.get("status"), "err": str(e)[:120]}
                    time.sleep(0.5)
            except Exception as e:
                row["parse_error"] = str(e)[:200]
            result["socrata_recheck"].append(row)
            time.sleep(0.7)
    result["run_finished"] = iso(now())
    with open(out_path, "w") as f:
        json.dump(result, f)
    ok = sum(1 for r in result["sources"] if r.get("data_ts"))
    print(f"sources probed={len(result['sources'])} with_timestamp={ok}")
    for dom, v in (result.get("socrata") or {}).items():
        print(f"socrata {dom}: datasets={len(v['datasets'])} pages={len(v['pages'])}")
    if "datagov" in result:
        print(f"datagov datasets={len(result['datagov']['datasets'])}")


if __name__ == "__main__":
    main()
