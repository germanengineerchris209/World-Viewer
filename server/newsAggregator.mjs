/**
 * newsAggregator.mjs – Nachrichten aus mehreren kostenlosen Quellen,
 * normalisiert in ein einheitliches Schema (siehe server/newsEnrich.mjs).
 *
 * Quellen (alle 0 €):
 *   gdelt-doc     GDELT DOC 2.0 (Artikelliste), kein Schlüssel
 *   gdelt-geo     GDELT GEO 2.0 (geokodierte Artikel), kein Schlüssel
 *   rss           RSS-/Atom-Feeds aus data/news-feeds.json oder NEWS_RSS_FEEDS
 *   finnhub       Finnhub Free (allgemeine + Firmen-News), nur mit FINNHUB_API_KEY
 *   alphavantage  Alpha Vantage NEWS_SENTIMENT, nur mit ALPHAVANTAGE_API_KEY
 *                 (25 Abrufe/Tag, deshalb nur alle 2 Stunden)
 *
 * Abrufe passieren nur, wenn jemand /api/news (oder den MCP-Server) fragt:
 * jede Anfrage prüft, welche Quellen veraltet sind, und frischt diese im
 * Hintergrund auf. Läuft niemand mit dem Layer, entsteht auch kein Verkehr.
 *
 * Schutzmechanismen:
 *   - Cache je Quelle mit eigener Lebensdauer (TTL)
 *   - Drosselung je Host (GDELT verlangt ≥ 5 s zwischen Anfragen)
 *   - Exponentielles Pausieren einer Quelle nach Fehlern/Rate-Limits
 *   - Deduplizierung über bereinigte URL und Titel-Fingerabdruck
 *   - Schlüssel nur aus process.env (.env), nie in Antworten oder Logs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    normalizeItem, titleSignature, plainText, decodeEntities, languageCode,
    sentimentLabel, resolveAsset, TOPICS
} from "./newsEnrich.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "..", "data");

const UA = "argus-world-viewer/news (+https://github.com/)";
const MINUTE = 60_000;

/* ═══════════ Parser (exportiert für Tests) ═══════════ */

function tagContent(xml, tag) {
    const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
    return m ? m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1").trim() : "";
}

/** RSS 2.0, RSS 1.0 (RDF, z. B. DW) und Atom. */
export function parseRss(xml, feed) {
    const items = [];
    const blocks = [...String(xml).matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)];
    for (const [, kind, block] of blocks) {
        let link = tagContent(block, "link");
        if (!link || kind.toLowerCase() === "entry") {
            const href = block.match(/<link\b[^>]*rel="alternate"[^>]*href="([^"]+)"/i)?.[1]
                ?? block.match(/<link\b[^>]*href="([^"]+)"/i)?.[1];
            if (href) link = href;
        }
        if (!link) link = tagContent(block, "guid");

        const when = tagContent(block, "pubDate") || tagContent(block, "dc:date")
            || tagContent(block, "updated") || tagContent(block, "published");

        const item = normalizeItem({
            titel: decodeEntities(tagContent(block, "title")),
            url: decodeEntities(link),
            anriss: tagContent(block, "description") || tagContent(block, "summary") || tagContent(block, "content"),
            quelle: feed.id,
            quellenTyp: "rss",
            zeitpunkt: when || Date.now(),
            sprache: feed.sprache,
            themen: feed.themen ?? []
        });
        if (item) items.push(item);
    }
    return items;
}

function gdeltDate(raw) {
    // "20261219T134500Z" → ISO
    const m = String(raw ?? "").match(/^(\d{4})(\d{2})(\d{2})T?(\d{2})(\d{2})(\d{2})Z?$/);
    return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : Date.now();
}

/** GDELT DOC 2.0, mode=artlist, format=json. */
export function parseGdeltDoc(json, query) {
    const articles = Array.isArray(json?.articles) ? json.articles : [];
    return articles.map(a => normalizeItem({
        titel: a.title,
        url: a.url,
        quelle: a.domain ? `gdelt:${a.domain}` : "gdelt",
        quellenTyp: "gdelt",
        zeitpunkt: gdeltDate(a.seendate),
        sprache: languageCode(a.language),
        themen: query?.themen ?? []
    })).filter(Boolean);
}

/**
 * GDELT GEO 2.0, format=geojson. Jedes Feature ist ein Ort mit bis zu
 * fünf Artikel-Links im HTML-Schnipsel – jeder Link wird eine Meldung
 * mit genau diesem Ort.
 */
export function parseGdeltGeo(geojson, query) {
    const features = Array.isArray(geojson?.features) ? geojson.features : [];
    const items = [];
    for (const feature of features) {
        const [lon, lat] = feature.geometry?.coordinates ?? [];
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const props = feature.properties ?? {};
        const placeName = plainText(props.name).split(",")[0] || "GDELT-Ort";
        for (const [, href, title] of String(props.html ?? "").matchAll(/<a[^>]+href="([^"]+)"[^>]*>([^<]*)<\/a>/gi)) {
            let domain = "gdelt";
            try { domain = new URL(href).hostname.replace(/^www\./, ""); } catch { /* egal */ }
            const item = normalizeItem({
                titel: decodeEntities(title),
                url: decodeEntities(href),
                quelle: `gdelt:${domain}`,
                quellenTyp: "gdelt",
                zeitpunkt: Date.now(),
                sprache: query?.sprache ?? "en",
                ort: { lat, lon, name: placeName, genauigkeit: "gdelt" },
                themen: query?.themen ?? []
            });
            if (item) {
                // GEO liefert keinen Zeitstempel je Artikel – als "ungefähr jetzt" markieren
                item.zeitpunktGeschaetzt = true;
                items.push(item);
            }
        }
    }
    return items;
}

/** Finnhub /news und /company-news. */
export function parseFinnhub(list, symbol = null) {
    if (!Array.isArray(list)) return [];
    return list.map(n => normalizeItem({
        titel: n.headline,
        url: n.url,
        anriss: n.summary,
        quelle: n.source ? `finnhub:${String(n.source).toLowerCase()}` : "finnhub",
        quellenTyp: "finnhub",
        zeitpunkt: Number(n.datetime) ? Number(n.datetime) * 1000 : Date.now(),
        sprache: "en",
        themen: ["maerkte"],
        assets: [symbol, ...String(n.related ?? "").split(",")].filter(Boolean)
    })).filter(Boolean);
}

/** Alpha Vantage NEWS_SENTIMENT. */
export function parseAlphaVantage(json) {
    if (json?.Information || json?.Note) {
        const err = new Error(`Alpha Vantage: ${json.Information ?? json.Note}`);
        err.rateLimited = true;
        throw err;
    }
    const feed = Array.isArray(json?.feed) ? json.feed : [];
    return feed.map(a => {
        const wert = Math.max(-1, Math.min(1, Number(a.overall_sentiment_score) || 0));
        return normalizeItem({
            titel: a.title,
            url: a.url,
            anriss: a.summary,
            quelle: a.source ? `alphavantage:${String(a.source).toLowerCase()}` : "alphavantage",
            quellenTyp: "alphavantage",
            zeitpunkt: gdeltDate(a.time_published),
            sprache: "en",
            themen: ["maerkte"],
            assets: (a.ticker_sentiment ?? []).map(t => String(t.ticker ?? "").replace(/^CRYPTO:/, "").replace(/^FOREX:/, "")),
            sentiment: { wert: Math.round(wert * 100) / 100, label: sentimentLabel(wert), methode: "alphavantage" }
        });
    }).filter(Boolean);
}

/* ═══════════ Konfiguration ═══════════ */

const GDELT_DOC_BASE = "https://api.gdeltproject.org/api/v2/doc/doc";
const GDELT_GEO_BASE = "https://api.gdeltproject.org/api/v2/geo/geo";

const GDELT_DOC_QUERIES = [
    { id: "finanzen-en", themen: ["maerkte"], q: '(stocks OR "stock market" OR earnings OR "central bank" OR inflation OR "interest rates") sourcelang:english' },
    { id: "geo-wirtschaft-en", themen: ["wirtschaft"], q: '(sanctions OR tariffs OR opec OR "oil prices" OR "supply chain") sourcelang:english' },
    { id: "wirtschaft-de", themen: ["wirtschaft"], q: "(Börse OR Aktien OR Wirtschaft OR Inflation OR Zinsen) sourcelang:german" }
];
const GDELT_GEO_QUERIES = [
    { id: "wirtschaft-geo", sprache: "en", themen: ["wirtschaft"], q: '(economy OR markets OR sanctions OR tariffs OR "oil prices") sourcelang:english' },
    { id: "politik-geo", sprache: "en", themen: ["politik"], q: "(election OR government OR summit OR sanctions) sourcelang:english" }
];

const DEFAULT_FINNHUB_SYMBOLS = ["AAPL", "MSFT", "NVDA", "AMZN", "TSLA"];

/**
 * RSS-Feeds: NEWS_RSS_FEEDS überschreibt die Liste aus data/news-feeds.json.
 * Format: "id|url|sprache;id|url|sprache" (Sprache optional).
 */
export function loadFeeds(env = process.env) {
    const raw = env.NEWS_RSS_FEEDS?.trim();
    if (raw) {
        return raw.split(";").map(s => s.trim()).filter(Boolean).map((entry, i) => {
            const [id, url, sprache] = entry.split("|").map(x => x?.trim());
            return url ? { id: id || `feed-${i}`, name: id || url, url, sprache: sprache || "und" }
                : { id: `feed-${i}`, name: id, url: id, sprache: "und" };
        });
    }
    try {
        return JSON.parse(fs.readFileSync(path.join(DATA_DIR, "news-feeds.json"), "utf8")).feeds ?? [];
    } catch (err) {
        console.warn(`[news] data/news-feeds.json nicht lesbar: ${err.message}`);
        return [];
    }
}

/* ═══════════ Aggregator ═══════════ */

/**
 * @param {object} [opts]
 * @param {Function} [opts.fetchImpl]  fetch-Ersatz (Tests)
 * @param {object}   [opts.env]        Umgebungsvariablen
 * @param {Function} [opts.now]        Uhr (Tests)
 * @param {object}   [opts.throttle]   Mindestabstand je Host in ms
 */
export function createNewsAggregator({
    fetchImpl = globalThis.fetch,
    env = process.env,
    now = Date.now,
    throttle = { "api.gdeltproject.org": 5500, default: 300 }
} = {}) {

    const maxAgeMs = Number(env.NEWS_MAX_AGE_HOURS ?? 72) * 60 * MINUTE;
    const maxItems = Number(env.NEWS_MAX_ITEMS ?? 5000);
    const finnhubKey = (env.FINNHUB_API_KEY ?? "").trim();
    const alphaKey = (env.ALPHAVANTAGE_API_KEY ?? "").trim();
    const finnhubSymbols = (env.NEWS_FINNHUB_SYMBOLS ?? "").split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
    const feeds = loadFeeds(env);

    const items = new Map();          // id → Meldung
    const bySignature = new Map();    // Titel-Fingerabdruck → id
    const hostQueue = new Map();      // host → Promise: wann der nächste Abruf starten darf

    /* ── Netzwerk mit Drosselung ── */

    async function throttledFetch(url, options = {}, timeoutMs = 15_000) {
        // Anfragen an denselben Host starten im Abstand von mindestens `gap` ms
        const host = new URL(url).hostname;
        const gap = throttle[host] ?? throttle.default ?? 0;
        const slot = hostQueue.get(host) ?? Promise.resolve();
        hostQueue.set(host, slot.then(() => new Promise(r => setTimeout(r, gap))));
        await slot;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetchImpl(url, {
                ...options,
                signal: controller.signal,
                headers: { "User-Agent": UA, ...(options.headers ?? {}) }
            });
            if (res.status === 429) {
                const err = new Error(`${host}: Rate-Limit (429)`);
                err.rateLimited = true;
                throw err;
            }
            if (!res.ok) throw new Error(`${host} antwortete mit ${res.status}`);
            return res;
        } finally {
            clearTimeout(timer);
        }
    }

    async function gdeltJson(url) {
        const res = await throttledFetch(url, {}, 20_000);
        const text = await res.text();
        try {
            return JSON.parse(text);
        } catch {
            const err = new Error(`GDELT: ${text.slice(0, 120).trim() || "leere Antwort"}`);
            if (/limit requests/i.test(text)) err.rateLimited = true;
            throw err;
        }
    }

    /* ── Quellen ── */

    const sources = [
        {
            id: "gdelt-doc", name: "GDELT DOC 2.0", ttlMs: 15 * MINUTE, enabled: () => env.NEWS_GDELT !== "off",
            async load() {
                const out = [];
                for (const query of GDELT_DOC_QUERIES) {
                    const url = `${GDELT_DOC_BASE}?query=${encodeURIComponent(query.q)}`
                        + "&mode=artlist&format=json&maxrecords=100&timespan=12h&sort=datedesc";
                    out.push(...parseGdeltDoc(await gdeltJson(url), query));
                }
                return out;
            }
        },
        {
            id: "gdelt-geo", name: "GDELT GEO 2.0", ttlMs: 15 * MINUTE, enabled: () => env.NEWS_GDELT !== "off",
            async load() {
                const out = [];
                for (const query of GDELT_GEO_QUERIES) {
                    const url = `${GDELT_GEO_BASE}?query=${encodeURIComponent(query.q)}`
                        + "&format=geojson&timespan=360&maxpoints=150&sortby=date";
                    out.push(...parseGdeltGeo(await gdeltJson(url), query));
                }
                return out;
            }
        },
        {
            id: "rss", name: `RSS (${feeds.length} Feeds)`, ttlMs: 10 * MINUTE, enabled: () => feeds.length > 0,
            async load(state) {
                const settled = await Promise.allSettled(feeds.map(async (feed) => {
                    const res = await throttledFetch(feed.url, {
                        headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" }
                    });
                    return parseRss(await res.text(), feed);
                }));
                const out = [];
                const failures = [];
                settled.forEach((s, i) => {
                    if (s.status === "fulfilled") out.push(...s.value);
                    else failures.push(`${feeds[i].id}: ${s.reason.message}`);
                });
                state.warnungen = failures;
                if (!out.length && failures.length === feeds.length) throw new Error(failures.join("; "));
                return out;
            }
        },
        {
            id: "finnhub", name: "Finnhub Free", ttlMs: 10 * MINUTE, enabled: () => !!finnhubKey,
            async load() {
                const headers = { "X-Finnhub-Token": finnhubKey };
                const out = [];
                const general = await throttledFetch("https://finnhub.io/api/v1/news?category=general", { headers });
                out.push(...parseFinnhub(await general.json()));

                const to = new Date(now()).toISOString().slice(0, 10);
                const from = new Date(now() - 2 * 24 * 60 * MINUTE).toISOString().slice(0, 10);
                for (const symbol of (finnhubSymbols.length ? finnhubSymbols : DEFAULT_FINNHUB_SYMBOLS)) {
                    const res = await throttledFetch(
                        `https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}`,
                        { headers });
                    out.push(...parseFinnhub((await res.json()).slice?.(0, 30) ?? [], symbol));
                }
                return out;
            }
        },
        {
            id: "alphavantage", name: "Alpha Vantage", ttlMs: 120 * MINUTE, enabled: () => !!alphaKey,
            async load() {
                const res = await throttledFetch("https://www.alphavantage.co/query?function=NEWS_SENTIMENT"
                    + `&topics=financial_markets&sort=LATEST&limit=50&apikey=${encodeURIComponent(alphaKey)}`);
                return parseAlphaVantage(await res.json());
            }
        }
    ];

    const state = new Map(sources.map(s => [s.id, {
        letzterAbruf: 0, letzterErfolg: 0, fehler: null, anzahl: 0, pausiertBis: 0, fehlversuche: 0, laeuft: null, warnungen: []
    }]));

    /* ── Speicher und Deduplizierung ── */

    function mergeInto(existing, incoming) {
        existing.themen = [...new Set([...existing.themen, ...incoming.themen])];
        existing.assets = [...new Set([...existing.assets, ...incoming.assets])];
        if (!existing.ort && incoming.ort) existing.ort = incoming.ort;
        else if (existing.ort?.genauigkeit === "land" && incoming.ort && incoming.ort.genauigkeit !== "land") existing.ort = incoming.ort;
        if (incoming.sentiment?.methode === "alphavantage") existing.sentiment = incoming.sentiment;
        if (!existing.anriss && incoming.anriss) existing.anriss = incoming.anriss;
        if (existing.zeitpunktGeschaetzt && !incoming.zeitpunktGeschaetzt) {
            existing.zeitpunkt = incoming.zeitpunkt;
            delete existing.zeitpunktGeschaetzt;
        }
        if (incoming.quelle !== existing.quelle) {
            existing.weitereQuellen = [...new Set([...(existing.weitereQuellen ?? []), incoming.quelle])];
        }
    }

    function ingest(list) {
        let added = 0;
        for (const item of list) {
            const sig = titleSignature(item.titel);
            const existingId = items.has(item.id) ? item.id : (sig && bySignature.get(sig));
            const existing = existingId && items.get(existingId);
            if (existing) { mergeInto(existing, item); continue; }
            items.set(item.id, item);
            if (sig) bySignature.set(sig, item.id);
            added++;
        }
        prune();
        return added;
    }

    function prune() {
        const cutoff = now() - maxAgeMs;
        for (const [id, item] of items) {
            if (Date.parse(item.zeitpunkt) < cutoff) items.delete(id);
        }
        if (items.size > maxItems) {
            const sorted = [...items.values()].sort((a, b) => Date.parse(a.zeitpunkt) - Date.parse(b.zeitpunkt));
            for (const item of sorted.slice(0, items.size - maxItems)) items.delete(item.id);
        }
        for (const [sig, id] of bySignature) if (!items.has(id)) bySignature.delete(sig);
    }

    /* ── Abrufen ── */

    async function refreshSource(source) {
        const st = state.get(source.id);
        if (st.laeuft) return st.laeuft;
        st.laeuft = (async () => {
            st.letzterAbruf = now();
            try {
                const list = await source.load(st);
                ingest(list);
                st.anzahl = list.length;
                st.letzterErfolg = now();
                st.fehler = null;
                st.fehlversuche = 0;
                st.pausiertBis = 0;
            } catch (err) {
                st.fehler = err.message;
                st.fehlversuche++;
                // 2, 4, 8 … Minuten, höchstens 60; Rate-Limits mindestens 15 Minuten
                const pause = Math.min(60, 2 ** st.fehlversuche) * MINUTE;
                st.pausiertBis = now() + (err.rateLimited ? Math.max(pause, 15 * MINUTE) : pause);
                console.warn(`[news] ${source.id}: ${err.message}`);
            } finally {
                st.laeuft = null;
            }
        })();
        return st.laeuft;
    }

    function dueSources(force = false) {
        const t = now();
        return sources.filter(s => {
            if (!s.enabled()) return false;
            const st = state.get(s.id);
            if (st.laeuft) return false;
            if (!force && st.pausiertBis > t) return false;
            return force || t - st.letzterAbruf >= s.ttlMs;
        });
    }

    /** Veraltete Quellen auffrischen. Gibt ein Promise zurück, das auf alle wartet. */
    function refresh({ force = false } = {}) {
        return Promise.allSettled(dueSources(force).map(refreshSource));
    }

    /**
     * Für Anfragen: im Hintergrund auffrischen. Nur beim allerersten Abruf
     * (leerer Speicher) bis zu `waitMs` auf erste Ergebnisse warten.
     */
    async function ensureFresh(waitMs = 12_000) {
        const pending = refresh();
        const running = [...state.values()].map(st => st.laeuft).filter(Boolean);
        if (items.size === 0 && running.length) {
            // Warten, bis die erste Quelle etwas liefert (RSS ist meist am schnellsten)
            let timer;
            await Promise.race([
                Promise.any(running.map(p => p.then(() => { if (items.size === 0) throw new Error("leer"); }))).catch(() => {}),
                new Promise(r => { timer = setTimeout(r, waitMs); })
            ]);
            clearTimeout(timer);
        }
        return pending;
    }

    /* ── Abfragen ── */

    function query(params = {}) {
        const t = now();
        let since = 0;
        if (params.since) since = Date.parse(params.since) || 0;
        if (params.hours) since = Math.max(since, t - Number(params.hours) * 60 * MINUTE);

        const topics = toList(params.topic ?? params.topics);
        const sourcesFilter = toList(params.source);
        const langs = toList(params.lang);
        const words = String(params.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const asset = params.asset ? resolveAsset(params.asset).toUpperCase() : "";
        const bbox = parseBbox(params.bbox);
        const near = parseNear(params.near, params.radiusKm);
        const geoOnly = params.geo === "only" || params.geo === "nur" || params.geo === true;
        const sentiment = params.sentiment ? String(params.sentiment) : "";
        const limit = Math.max(1, Math.min(1000, Number(params.limit) || 200));

        const result = [];
        for (const item of items.values()) {
            const ts = Date.parse(item.zeitpunkt);
            if (since && ts < since) continue;
            if (topics.length && !item.themen.some(x => topics.includes(x))) continue;
            if (sourcesFilter.length && !sourcesFilter.some(s => item.quelle === s || item.quellenTyp === s || item.quelle.startsWith(`${s}:`))) continue;
            if (langs.length && !langs.includes(item.sprache)) continue;
            if (asset && !item.assets.some(a => a.toUpperCase() === asset || a.toUpperCase().split(".")[0] === asset)) continue;
            if (sentiment && item.sentiment?.label !== sentiment) continue;
            if ((geoOnly || bbox || near) && !item.ort) continue;
            if (bbox && !inBbox(item.ort, bbox)) continue;
            if (near && distanceKm(item.ort, near) > near.km) continue;
            if (words.length) {
                const hay = `${item.titel} ${item.anriss}`.toLowerCase();
                if (!words.every(w => hay.includes(w))) continue;
            }
            result.push(item);
        }
        result.sort((a, b) => Date.parse(b.zeitpunkt) - Date.parse(a.zeitpunkt));
        return { total: result.length, items: result.slice(0, limit) };
    }

    function status() {
        return sources.map(s => {
            const st = state.get(s.id);
            return {
                id: s.id,
                name: s.name,
                aktiv: s.enabled(),
                ttlMinuten: s.ttlMs / MINUTE,
                letzterAbruf: st.letzterAbruf ? new Date(st.letzterAbruf).toISOString() : null,
                letzterErfolg: st.letzterErfolg ? new Date(st.letzterErfolg).toISOString() : null,
                anzahl: st.anzahl,
                fehler: st.fehler,
                pausiertBis: st.pausiertBis > now() ? new Date(st.pausiertBis).toISOString() : null,
                ...(st.warnungen?.length ? { warnungen: st.warnungen } : {})
            };
        });
    }

    return { refresh, ensureFresh, query, status, ingest, size: () => items.size, feeds };
}

/* ═══════════ Hilfen ═══════════ */

function toList(v) {
    if (!v) return [];
    return (Array.isArray(v) ? v : String(v).split(",")).map(x => String(x).trim()).filter(Boolean);
}

/** "west,south,east,north" */
export function parseBbox(raw) {
    if (!raw) return null;
    const parts = (Array.isArray(raw) ? raw : String(raw).split(",")).map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return null;
    const [west, south, east, north] = parts;
    return { west, south, east, north };
}

function inBbox(ort, b) {
    if (ort.lat < b.south || ort.lat > b.north) return false;
    // Über die Datumsgrenze (west > east) korrekt behandeln
    return b.west <= b.east ? (ort.lon >= b.west && ort.lon <= b.east) : (ort.lon >= b.west || ort.lon <= b.east);
}

/** "lat,lon" plus Radius in km (Standard 500). */
function parseNear(raw, radiusKm) {
    if (!raw) return null;
    const [lat, lon] = (Array.isArray(raw) ? raw : String(raw).split(",")).map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return { lat, lon, km: Number(radiusKm) > 0 ? Number(radiusKm) : 500 };
}

function distanceKm(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/* ═══════════ HTTP-Endpunkte für server.mjs ═══════════ */

let shared = null;
/** Gemeinsame Instanz für den Server (Cache wird von allen Anfragen geteilt). */
export function getNewsAggregator() {
    shared ??= createNewsAggregator();
    return shared;
}

function sendJson(res, status, data) {
    res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "access-control-allow-origin": "*"
    });
    res.end(JSON.stringify(data));
}

const QUERY_KEYS = ["topic", "since", "hours", "bbox", "near", "radiusKm", "asset", "q", "lang", "source", "limit", "geo", "sentiment"];

/** GET /api/news */
export async function handleNews(res, searchParams) {
    const agg = getNewsAggregator();
    try {
        await agg.ensureFresh();
        const params = Object.fromEntries(QUERY_KEYS.filter(k => searchParams.has(k)).map(k => [k, searchParams.get(k)]));
        const { total, items } = agg.query(params);
        sendJson(res, 200, {
            fetchedAt: Date.now(),
            count: items.length,
            total,
            gespeichert: agg.size(),
            items,
            quellen: agg.status().map(s => ({ id: s.id, aktiv: s.aktiv, fehler: s.fehler, letzterErfolg: s.letzterErfolg }))
        });
    } catch (err) {
        sendJson(res, 500, { error: `News nicht verfügbar: ${err.message}` });
    }
}

/** GET /api/news/status */
export function handleNewsStatus(res) {
    const agg = getNewsAggregator();
    sendJson(res, 200, {
        gespeichert: agg.size(),
        quellen: agg.status(),
        themen: Object.entries(TOPICS).map(([id, t]) => ({ id, label: t.label, icon: t.icon }))
    });
}
