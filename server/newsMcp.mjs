#!/usr/bin/env node
/**
 * newsMcp.mjs – MCP-Server (Model Context Protocol) für die Argus-News.
 *
 * Damit können andere Agenten (Claude Desktop, Claude Code, später ein
 * Trading-Agent) die normalisierten Nachrichten abfragen, ohne die
 * Quellen selbst zu kennen.
 *
 * Transport: stdio, JSON-RPC 2.0, eine Nachricht pro Zeile. Bewusst ohne
 * npm-Paket geschrieben, wie der Rest von Argus. Alles, was nicht
 * Protokoll ist, geht nach stderr – stdout gehört allein dem Protokoll.
 *
 * Datenweg:
 *   1. Läuft Argus (ARGUS_URL, Standard http://localhost:8000), fragt der
 *      MCP-Server dessen /api/news ab. Cache und Rate-Limits werden geteilt.
 *   2. Ist Argus nicht erreichbar, startet er den Aggregator im eigenen
 *      Prozess und ruft die Quellen selbst ab.
 *
 * Einbinden (Claude Code):
 *   claude mcp add argus-news -- node /pfad/zu/world-viewer/server/newsMcp.mjs
 *
 * Einbinden (Claude Desktop, claude_desktop_config.json):
 *   { "mcpServers": { "argus-news": {
 *       "command": "node",
 *       "args": ["C:\\pfad\\zu\\world-viewer\\server\\newsMcp.mjs"],
 *       "env": { "ARGUS_URL": "http://localhost:8000" } } } }
 *
 * Tools: get_latest_news, search_news, get_news_by_asset,
 *        get_news_by_region, get_news_sources_status
 */

import "./loadEnv.mjs";
import readline from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createNewsAggregator } from "./newsAggregator.mjs";
import { findPlace, resolveAsset, TOPICS } from "./newsEnrich.mjs";

const SERVER_INFO = { name: "argus-news", version: "1.0.0" };
const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const ARGUS_URL = (process.env.ARGUS_URL ?? "http://localhost:8000").replace(/\/+$/, "");
const TOPIC_IDS = Object.keys(TOPICS);

const log = (...args) => console.error("[argus-news]", ...args);

/* ═══════════ Datenzugriff ═══════════ */

let local = null;               // eigener Aggregator, falls Argus nicht läuft
let remoteDownUntil = 0;        // nach Fehlschlag 60 s nicht erneut probieren

async function fetchNews(params) {
    if (Date.now() >= remoteDownUntil) {
        try {
            const qs = new URLSearchParams(Object.entries(params)
                .filter(([, v]) => v !== undefined && v !== null && v !== "")
                .map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : String(v)]));
            const res = await fetch(`${ARGUS_URL}/api/news?${qs}`, { signal: AbortSignal.timeout(25_000) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            return { modus: "argus-server", total: data.total, items: data.items, quellen: data.quellen };
        } catch (err) {
            log(`Argus unter ${ARGUS_URL} nicht erreichbar (${err.message}) – rufe Quellen selbst ab.`);
            remoteDownUntil = Date.now() + 60_000;
        }
    }
    local ??= createNewsAggregator();
    await local.ensureFresh(20_000);
    const { total, items } = local.query(params);
    return { modus: "lokal", total, items, quellen: local.status() };
}

async function fetchStatus() {
    try {
        const res = await fetch(`${ARGUS_URL}/api/news/status`, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return { modus: "argus-server", ...(await res.json()) };
    } catch {
        local ??= createNewsAggregator();
        return { modus: "lokal", gespeichert: local.size(), quellen: local.status() };
    }
}

/** Schlanke Darstellung für Agenten: alles Wichtige, nichts Doppeltes. */
function compact(item) {
    return {
        id: item.id,
        titel: item.titel,
        anriss: item.anriss || undefined,
        quelle: item.quelle,
        url: item.url,
        zeitpunkt: item.zeitpunkt,
        sprache: item.sprache,
        ort: item.ort ?? undefined,
        themen: item.themen,
        assets: item.assets.length ? item.assets : undefined,
        sentiment: item.sentiment
    };
}

function clampLimit(v, def = 20) {
    return Math.max(1, Math.min(100, Number(v) || def));
}

/* ═══════════ Tools ═══════════ */

const commonProps = {
    hours: { type: "number", description: "Nur Meldungen der letzten N Stunden." },
    limit: { type: "integer", minimum: 1, maximum: 100, description: "Höchstzahl Meldungen (Standard 20)." },
    topic: { type: "string", enum: TOPIC_IDS, description: "Nur ein Thema." },
    lang: { type: "string", description: "Sprachcode, z. B. de oder en." }
};

const TOOLS = [
    {
        name: "get_latest_news",
        title: "Neueste Nachrichten",
        description: "Neueste normalisierte Meldungen aus GDELT, RSS-Portalen (tagesschau, DW, BBC, Handelsblatt, CNBC, MarketWatch) "
            + "und optional Finnhub/Alpha Vantage. Jede Meldung hat Titel, Quelle, URL, Zeitpunkt, Sprache, Ort (falls bekannt), "
            + "Themen, erwähnte Assets/Ticker und ein Sentiment von -1 bis +1.",
        inputSchema: {
            type: "object",
            properties: {
                ...commonProps,
                sentiment: { type: "string", enum: ["positiv", "neutral", "negativ"] },
                geo_only: { type: "boolean", description: "Nur Meldungen mit Ort." }
            }
        },
        run: (a) => fetchNews({
            hours: a.hours ?? 24, limit: clampLimit(a.limit), topic: a.topic, lang: a.lang,
            sentiment: a.sentiment, geo: a.geo_only ? "only" : undefined
        })
    },
    {
        name: "search_news",
        title: "Nachrichten durchsuchen",
        description: "Volltextsuche in Titel und Anriss. Alle Suchwörter müssen vorkommen (Groß-/Kleinschreibung egal).",
        inputSchema: {
            type: "object",
            properties: { query: { type: "string", description: "Suchwörter, z. B. 'EZB Zinsen'." }, ...commonProps },
            required: ["query"]
        },
        run: (a) => fetchNews({ q: a.query, hours: a.hours ?? 72, limit: clampLimit(a.limit), topic: a.topic, lang: a.lang })
    },
    {
        name: "get_news_by_asset",
        title: "Nachrichten zu einem Asset",
        description: "Meldungen, die ein Wertpapier, einen Index, Rohstoff, eine Währung oder Kryptowährung erwähnen. "
            + "Akzeptiert Ticker (NVDA, SAP.DE, BTC-USD) oder Namen (Siemens, Gold, Bitcoin).",
        inputSchema: {
            type: "object",
            properties: {
                asset: { type: "string", description: "Ticker oder Name." },
                hours: commonProps.hours,
                limit: commonProps.limit
            },
            required: ["asset"]
        },
        run: async (a) => {
            const symbol = resolveAsset(a.asset);
            const result = await fetchNews({ asset: symbol, hours: a.hours ?? 72, limit: clampLimit(a.limit) });
            return { ...result, asset: symbol };
        }
    },
    {
        name: "get_news_by_region",
        title: "Nachrichten aus einer Region",
        description: "Meldungen mit Ortsbezug. Entweder einen Orts-/Ländernamen (z. B. 'Deutschland', 'Taiwan', 'Frankfurt'), "
            + "eine Bounding-Box [west, süd, ost, nord] oder lat/lon mit Radius angeben.",
        inputSchema: {
            type: "object",
            properties: {
                region: { type: "string", description: "Orts- oder Ländername (de oder en)." },
                bbox: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "[west, süd, ost, nord] in Grad." },
                lat: { type: "number" },
                lon: { type: "number" },
                radius_km: { type: "number", description: "Radius um den Ort in km (Standard: Stadt 150, Land 800)." },
                hours: commonProps.hours,
                limit: commonProps.limit,
                topic: commonProps.topic
            }
        },
        run: async (a) => {
            const base = { hours: a.hours ?? 24, limit: clampLimit(a.limit), topic: a.topic };
            if (Array.isArray(a.bbox) && a.bbox.length === 4) return fetchNews({ ...base, bbox: a.bbox });
            let center = Number.isFinite(a.lat) && Number.isFinite(a.lon) ? { lat: a.lat, lon: a.lon } : null;
            let radius = a.radius_km;
            if (!center && a.region) {
                const place = findPlace(a.region);
                if (!place) throw new Error(`Ort „${a.region}“ ist im Argus-Ortsverzeichnis unbekannt. Bitte bbox oder lat/lon angeben.`);
                center = place;
                radius ??= place.genauigkeit === "stadt" ? 150 : 800;
            }
            if (!center) throw new Error("Bitte region, bbox oder lat/lon angeben.");
            const result = await fetchNews({ ...base, near: [center.lat, center.lon], radiusKm: radius ?? 500 });
            return { ...result, zentrum: center, radiusKm: radius ?? 500 };
        }
    },
    {
        name: "get_news_sources_status",
        title: "Status der News-Quellen",
        description: "Welche Quellen aktiv sind, wann sie zuletzt erfolgreich waren und ob eine wegen Rate-Limit pausiert.",
        inputSchema: { type: "object", properties: {} },
        run: () => fetchStatus()
    }
];

async function callTool(name, args = {}) {
    const tool = TOOLS.find(t => t.name === name);
    if (!tool) return { content: [{ type: "text", text: `Unbekanntes Tool: ${name}` }], isError: true };
    try {
        const result = await tool.run(args ?? {});
        const payload = result.items
            ? { ...result, anzahl: result.items.length, items: result.items.map(compact) }
            : result;
        return {
            content: [{ type: "text", text: JSON.stringify(payload) }],
            structuredContent: payload
        };
    } catch (err) {
        return { content: [{ type: "text", text: `Fehler: ${err.message}` }], isError: true };
    }
}

/* ═══════════ JSON-RPC über stdio ═══════════ */

function send(msg) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
}

export async function handleMessage(msg) {
    const { id, method, params } = msg ?? {};
    const isRequest = id !== undefined && id !== null;

    switch (method) {
        case "initialize": {
            const requested = params?.protocolVersion;
            return {
                id,
                result: {
                    protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0],
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: SERVER_INFO,
                    instructions: "Argus-News: normalisierte Weltnachrichten mit Ort, Themen, Assets und Sentiment. "
                        + "Sentiment und Asset-Erkennung sind einfache Heuristiken, keine Anlageberatung."
                }
            };
        }
        case "ping":
            return { id, result: {} };
        case "tools/list":
            return {
                id,
                result: { tools: TOOLS.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema })) }
            };
        case "tools/call":
            return { id, result: await callTool(params?.name, params?.arguments) };
        default:
            if (!isRequest) return null;   // Benachrichtigungen (notifications/*) brauchen keine Antwort
            return { id, error: { code: -32601, message: `Methode nicht unterstützt: ${method}` } };
    }
}

const isMain = process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
    const rl = readline.createInterface({ input: process.stdin });
    const pending = new Set();
    rl.on("line", (line) => {
        const task = handleLine(line);
        pending.add(task);
        task.finally(() => pending.delete(task));
    });
    // Erst beenden, wenn alle offenen Antworten geschrieben sind
    rl.on("close", () => Promise.allSettled([...pending]).then(() => process.exit(0)));
    log(`bereit (Argus: ${ARGUS_URL})`);
}

async function handleLine(line) {
    if (!line.trim()) return;
    let msg;
    try {
        msg = JSON.parse(line);
    } catch {
        send({ id: null, error: { code: -32700, message: "Ungültiges JSON" } });
        return;
    }
    try {
        const reply = await handleMessage(msg);
        if (reply && msg.id !== undefined && msg.id !== null) send(reply);
    } catch (err) {
        if (msg.id !== undefined && msg.id !== null) send({ id: msg.id, error: { code: -32603, message: err.message } });
    }
}
