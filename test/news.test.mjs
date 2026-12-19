/**
 * Tests für den News-Aggregator, ohne Netzwerk (feste Beispielantworten).
 *   npm test
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
    parseRss, parseGdeltDoc, parseGdeltGeo, parseFinnhub, parseAlphaVantage,
    createNewsAggregator, loadFeeds, parseBbox
} from "../server/newsAggregator.mjs";
import {
    canonicalUrl, newsId, titleSignature, detectAssets, detectPlace, detectTopics,
    scoreSentiment, resolveAsset, findPlace
} from "../server/newsEnrich.mjs";
import { handleMessage } from "../server/newsMcp.mjs";

const RSS2 = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
<item><title><![CDATA[EZB senkt Leitzins – DAX steigt auf Rekord]]></title>
<link>https://www.tagesschau.de/wirtschaft/ezb-123.html?utm_source=rss</link>
<description><![CDATA[<p>Die Europäische Zentralbank in Frankfurt senkt die Zinsen.</p>]]></description>
<pubDate>Fri, 19 Dec 2026 13:00:00 +0100</pubDate></item>
<item><title>Ohne Link</title></item>
</channel></rss>`;

const RDF = `<rdf:RDF><item rdf:about="https://www.dw.com/de/a-1"><title>Streik bei Lufthansa in München</title>
<link>https://www.dw.com/de/a-1</link><description>Flüge fallen aus.</description><dc:date>2026-12-19T10:00:00Z</dc:date></item></rdf:RDF>`;

const ATOM = `<feed><entry><title>Nvidia shares jump on record chip demand</title>
<link rel="alternate" href="https://example.com/nvda"/><updated>2026-12-19T12:00:00Z</updated>
<summary>Strong growth in Taiwan.</summary></entry></feed>`;

const NOW = Date.parse("2026-12-19T14:00:00Z");

test("canonicalUrl entfernt Tracking, www und Fragment", () => {
    assert.equal(canonicalUrl("http://www.Example.com/a/?utm_source=x&id=3#top"), "https://example.com/a/?id=3");
    assert.equal(canonicalUrl("javascript:alert(1)"), "");
    assert.equal(newsId("https://a.de/x?utm_medium=1"), newsId("http://www.a.de/x"));
});

test("RSS 2.0, RDF und Atom werden gelesen und angereichert", () => {
    const [ezb, ...rest] = parseRss(RSS2, { id: "tagesschau", sprache: "de", themen: ["wirtschaft"] });
    assert.equal(rest.length, 0, "Meldung ohne Link wird verworfen");
    assert.equal(ezb.titel, "EZB senkt Leitzins – DAX steigt auf Rekord");
    assert.equal(ezb.url, "https://tagesschau.de/wirtschaft/ezb-123.html");
    assert.equal(ezb.quelle, "tagesschau");
    assert.equal(ezb.sprache, "de");
    assert.equal(ezb.zeitpunkt, "2026-12-19T12:00:00.000Z");
    assert.equal(ezb.ort.name, "Frankfurt");
    assert.ok(ezb.themen.includes("wirtschaft") && ezb.themen.includes("geldpolitik"));
    assert.ok(ezb.assets.includes("^GDAXI"));
    assert.equal(ezb.sentiment.label, "positiv");
    assert.ok(!ezb.anriss.includes("<p>"));

    const [dw] = parseRss(RDF, { id: "dw-de", sprache: "de" });
    assert.equal(dw.ort.name, "München");
    assert.deepEqual(dw.assets, ["LHA.DE"]);
    assert.equal(dw.sentiment.label, "negativ");

    const [nv] = parseRss(ATOM, { id: "x", sprache: "en" });
    assert.equal(nv.url, "https://example.com/nvda");
    assert.deepEqual(nv.assets, ["NVDA"]);
    assert.equal(nv.ort.name, "Taiwan");
    assert.ok(nv.themen.includes("tech") && nv.themen.includes("maerkte"));
});

test("GDELT DOC und GEO", () => {
    const doc = parseGdeltDoc({ articles: [
        { url: "https://news.example/a", title: "Oil prices surge as OPEC cuts output", seendate: "20261219T130000Z", domain: "news.example", language: "English" }
    ] }, { themen: ["maerkte"] });
    assert.equal(doc.length, 1);
    assert.equal(doc[0].zeitpunkt, "2026-12-19T13:00:00.000Z");
    assert.equal(doc[0].sprache, "en");
    assert.ok(doc[0].assets.includes("BZ=F"));
    assert.ok(doc[0].themen.includes("energie"));

    const geo = parseGdeltGeo({ features: [{
        geometry: { coordinates: [13.4, 52.5] },
        properties: { name: "Berlin, Germany", html: '<a href="https://x.de/1" title="">Koalition einigt sich</a><br><a href="https://y.de/2">Wahl in Berlin</a>' }
    }] }, { sprache: "de", themen: ["politik"] });
    assert.equal(geo.length, 2);
    assert.deepEqual(geo[0].ort, { lat: 52.5, lon: 13.4, name: "Berlin", genauigkeit: "gdelt" });
    assert.ok(geo[0].zeitpunktGeschaetzt);
});

test("Finnhub und Alpha Vantage", () => {
    const fh = parseFinnhub([{ headline: "Apple beats estimates", url: "https://f.example/1", datetime: 1766149200, source: "Reuters", related: "AAPL", summary: "s" }], "AAPL");
    assert.equal(fh[0].quelle, "finnhub:reuters");
    assert.deepEqual(fh[0].assets, ["AAPL"]);

    const av = parseAlphaVantage({ feed: [{ title: "Bitcoin rallies", url: "https://a.example/1", time_published: "20261219T120000",
        overall_sentiment_score: 0.42, ticker_sentiment: [{ ticker: "CRYPTO:BTC" }] }] });
    assert.equal(av[0].sentiment.methode, "alphavantage");
    assert.equal(av[0].sentiment.wert, 0.42);
    assert.ok(av[0].assets.includes("BTC-USD"));

    assert.throws(() => parseAlphaVantage({ Information: "rate limit" }), (err) => err.rateLimited === true);
});

test("Anreicherung: Assets, Orte, Themen, Sentiment", () => {
    assert.deepEqual(detectAssets("Siemens Energy hebt Prognose"), ["ENR.DE"]);
    assert.deepEqual(detectAssets("Kaufen? $TSLA und $XYZ"), ["TSLA", "XYZ"]);
    assert.equal(detectPlace("Gastronomie leidet")?.name, undefined);
    assert.deepEqual(detectTopics("Gastronomie leidet", "de"), []);
    assert.equal(detectPlace("Taiwan: Chips aus Taipeh")?.name, "Taipeh");
    assert.equal(scoreSentiment("Kein Rückgang beim Umsatz", "de").label, "positiv");
    assert.equal(resolveAsset("siemens"), "SIE.DE");
    assert.equal(resolveAsset("sap"), "SAP.DE");
    assert.equal(resolveAsset("$nvda"), "NVDA");
    assert.equal(findPlace("Germany").name, "Deutschland");
    assert.equal(titleSignature("Fed cuts rates"), "cuts fed rates");
});

test("Dubletten über URL und Titel werden zusammengeführt", () => {
    const agg = createNewsAggregator({ env: { NEWS_GDELT: "off", NEWS_RSS_FEEDS: "" }, now: () => NOW, throttle: { default: 0 } });
    const [a] = parseRss(RSS2, { id: "tagesschau", sprache: "de" });
    const b = { ...a, id: "andere-id", url: "https://other.example/ezb", quelle: "dw-de", ort: { lat: 1, lon: 1, name: "X", genauigkeit: "stadt" } };
    agg.ingest([a]);
    agg.ingest([a, b]);
    assert.equal(agg.size(), 1);
    const [only] = agg.query({}).items;
    assert.deepEqual(only.weitereQuellen, ["dw-de"]);
    assert.equal(only.ort.name, "Frankfurt", "genauer Ort bleibt erhalten");
});

test("Abfrage-Filter: Zeit, Thema, Asset, bbox, Umkreis, Suche", () => {
    const agg = createNewsAggregator({ env: { NEWS_GDELT: "off" }, now: () => NOW, throttle: { default: 0 } });
    agg.ingest([
        ...parseRss(RSS2, { id: "tagesschau", sprache: "de" }),
        ...parseRss(RDF, { id: "dw-de", sprache: "de" }),
        ...parseRss(ATOM, { id: "x", sprache: "en" })
    ]);
    assert.equal(agg.query({}).total, 3);
    assert.equal(agg.query({ hours: 3 }).total, 2, "DW-Meldung von 10 Uhr fällt raus");
    assert.equal(agg.query({ topic: "konflikt" }).total, 0);
    assert.equal(agg.query({ asset: "nvidia" }).total, 1);
    assert.equal(agg.query({ asset: "LHA" }).total, 1);
    assert.equal(agg.query({ bbox: "5,47,16,55" }).total, 2, "Frankfurt und München");
    assert.equal(agg.query({ near: "48.1,11.6", radiusKm: 50 }).total, 1);
    assert.equal(agg.query({ q: "lufthansa münchen" }).total, 1);
    assert.equal(agg.query({ lang: "en" }).total, 1);
    assert.equal(agg.query({ source: "dw-de" }).total, 1);
    assert.equal(agg.query({ sentiment: "negativ" }).total, 1);
    const sorted = agg.query({}).items.map(i => i.zeitpunkt);
    assert.deepEqual(sorted, [...sorted].sort().reverse(), "neueste zuerst");
    assert.deepEqual(parseBbox("170,-10,-170,10"), { west: 170, south: -10, east: -170, north: 10 });
});

test("Abruf über fetch, Cache und Pause nach Rate-Limit", async () => {
    let clock = NOW;
    const calls = [];
    let respond429 = false;
    const fetchImpl = async (url) => {
        calls.push(url);
        if (respond429) return new Response("too many", { status: 429 });
        return new Response(RSS2, { status: 200 });
    };
    const agg = createNewsAggregator({
        fetchImpl, now: () => clock, throttle: { default: 0 },
        env: { NEWS_GDELT: "off", NEWS_RSS_FEEDS: "ts|https://feed.example/rss|de" }
    });

    await agg.ensureFresh();
    await agg.refresh();
    assert.equal(calls.length, 1, "zweiter Aufruf kommt aus dem Cache");
    assert.equal(agg.size(), 1);

    clock += 11 * 60_000;
    respond429 = true;
    await agg.refresh();
    const rss = agg.status().find(s => s.id === "rss");
    assert.match(rss.fehler, /Rate-Limit|ts:/);
    assert.ok(rss.pausiertBis, "Quelle pausiert");
    assert.equal(agg.size(), 1, "alte Meldungen bleiben erhalten");

    clock += 60_000;
    await agg.refresh();
    assert.equal(calls.length, 2, "während der Pause kein neuer Abruf");
});

test("Finnhub-Schlüssel wird als Header gesendet, nie in der URL", async () => {
    const seen = [];
    const fetchImpl = async (url, opts) => {
        seen.push({ url, token: opts.headers["X-Finnhub-Token"] });
        return new Response("[]", { status: 200 });
    };
    const agg = createNewsAggregator({
        fetchImpl, now: () => NOW, throttle: { default: 0 },
        env: { NEWS_GDELT: "off", NEWS_RSS_FEEDS: "", FINNHUB_API_KEY: "geheim", NEWS_FINNHUB_SYMBOLS: "AAPL" }
    });
    await agg.refresh();
    const finnhubCalls = seen.filter(c => c.url.includes("finnhub"));
    assert.equal(finnhubCalls.length, 2);
    assert.ok(finnhubCalls.every(c => c.token === "geheim" && !c.url.includes("geheim")));
});

test("Standard-Feedliste ist gültig", () => {
    const feeds = loadFeeds({});
    assert.ok(feeds.length >= 5);
    for (const f of feeds) {
        assert.ok(f.id && f.url.startsWith("https://") && f.sprache, `Feed ${f.id}`);
    }
});

test("MCP: initialize, tools/list und unbekannte Methode", async () => {
    const init = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "argus-news");

    const list = await handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.result.tools.map(t => t.name);
    for (const n of ["get_latest_news", "search_news", "get_news_by_asset", "get_news_by_region", "get_news_sources_status"]) {
        assert.ok(names.includes(n), n);
    }
    assert.equal(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
    const unknown = await handleMessage({ jsonrpc: "2.0", id: 3, method: "resources/list" });
    assert.equal(unknown.error.code, -32601);
});
