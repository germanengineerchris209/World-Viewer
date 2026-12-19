#!/usr/bin/env node
/**
 * server.mjs – Server für den World Viewer.
 *
 * Er erledigt drei Dinge:
 *   1. liefert die statischen Dateien der WebApp aus
 *   2. /api/flights  – Live-Flugdaten von Flightradar24 oder OpenSky
 *   3. /api/camera   – holt Webcam-Bilder und -Streams von den Originalseiten
 *   4. /api/chat     – Claude API für den KI-Assistenten
 *   5. weitere offene Datenquellen (aus "God's Eye View", MIT):
 *      /api/celestrak/:group  Bahndaten (TLE) für echte Satellitenbahnen
 *      /api/launches          Raketenstarts der letzten 30 Tage
 *      /api/launches/history  Vergangene Starts für das Zeitleisten-Replay
 *      /api/fires             Aktive Brände (NASA FIRMS, Key nötig)
 *      /api/fires/history     Historische Brände für das Zeitleisten-Replay
 *      /api/cctv              Katalog öffentlicher Verkehrskameras
 *      /api/allsky            Allsky-Kameras (Ganzhimmel) weltweit
 *      /api/events            Globale Ereignis-Lage (GDELT GEO 2.0)
 *      /api/volcanoes         Vulkane weltweit mit Aktivitätsampel
 *      /api/storms            Aktive tropische Wirbelstürme (NOAA NHC)
 *      /api/storms/cone       Vorhersagekegel eines Sturms (KMZ → Polygon)
 *      /api/asteroids         Erdnahe Asteroiden der nächsten 7 Tage (NASA NeoWs)
 *      /api/comets            Kometen mit Bahnelementen (NASA JPL SBDB)
 *      /api/deepspace         Aktive Raumsonden (NASA JPL Horizons)
 *      /api/transit/:stadt    ÖPNV-Fahrzeugpositionen (GTFS-Realtime, Protobuf → JSON)
 *      /api/transit/status    Welche Städte sind eingerichtet?
 *      /api/alpr              ALPR-Kamerastandorte (OSM/DeFlock via Overpass,
 *                              nur sichtbarer Ausschnitt, nur Standortdaten)
 *      /api/mapillary/status  Ist ein MAPILLARY_TOKEN gesetzt?
 *      /api/mapillary/images  Street-Level-Bilder in einer bbox (Key nötig)
 *      /api/mapillary/token   Token für den eingebetteten Betrachter (Key nötig)
 *      /api/traffic/flow      TomTom-Flussgeschwindigkeiten (optional, Key nötig)
 *      /api/traffic/status    Tageskontingent des Verkehrs-Layers
 *      /api/radiation         Strahlungsmessnetz weltweit (Safecast, kein Key, WEB-154)
 *      /api/tsunami            Tsunami-Warnungen (NOAA/NWS PTWC+NTWC, Atom-Feeds)
 *      /api/news              Nachrichten aus GDELT, RSS, Finnhub, Alpha Vantage,
 *                              einheitlich normalisiert (server/newsAggregator.mjs)
 *      /api/news/status       Zustand der einzelnen News-Quellen
 *   6. /api/ships    – echte Schiffspositionen (AIS) über AISStream.io,
 *      per dauerhafter Server-WebSocket-Verbindung mit Wachhund
 *      (server/aisStream.mjs) empfangen und zwischengespeichert
 *   7. /api/flights/military – Militärflüge weltweit über adsb.lol/v2/mil,
 *      unabhängig vom zivilen FLIGHT_PROVIDER, kein Schlüssel nötig (WEB-90)
 *
 * Warum überhaupt ein Server? Weil weder Flightradar24 noch OpenSky noch
 * die Claude API CORS-Header senden – ein Browser darf sie also nicht
 * direkt aufrufen. Außerdem bleiben alle Zugangsdaten hier auf dem Server
 * und landen nie im Browser.
 *
 * ── Starten ────────────────────────────────────────────────────────
 *   Schlüssel kommen aus der Datei .env im Projektordner (nicht ins
 *   Git-Repository!) oder aus Umgebungsvariablen. Gesetzte Variablen
 *   haben Vorrang vor der .env-Datei.
 *
 *   # Live-Flugdaten von Flightradar24 (kostenpflichtiges Abo)
 *   export FR24_API_TOKEN="…"
 *
 *   # ODER kostenlos über OpenSky (Zugangsdaten optional)
 *   export OPENSKY_CLIENT_ID="…"
 *   export OPENSKY_CLIENT_SECRET="…"
 *
 *   # Optional: KI-Assistent
 *   export ANTHROPIC_API_KEY="sk-ant-…"
 *
 *   node server/server.mjs      → http://localhost:8000
 *
 * Benötigt Node.js 18+. Keine npm-Pakete nötig.
 */

// MUSS als Erstes stehen: liest .env, bevor unten process.env gelesen wird
import { loadedFromEnvFile } from "./loadEnv.mjs";

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchFlights, parseBounds, fetchAdsbLolMilitary } from "./flightProviders.mjs";
import { handleCameraProxy, buildAllowlist, getAllowlist } from "./cameraProxy.mjs";
import {
    handleCelestrak, handleLaunches, handleLaunchesHistory,
    handleFires, handleFiresHistory, handleCctvCatalog, handleAllskyCatalog, handleEvents,
    handleVolcanoes, handleStorms, handleStormCone, handleAsteroids,
    handleComets, handleAlprCameras, TLE_GROUPS, handleTransit, handleTransitStatus,
    handleMapillaryStatus, handleMapillaryToken, handleMapillaryImages, mapillaryAvailable,
    handleTrafficFlow, handleTrafficStatus, handleRadiation, handleTsunamiAlerts
} from "./dataProxies.mjs";
import { handleDeepSpace } from "./deepSpace.mjs";
import { startAisStream, getShips, getAisStatus } from "./aisStream.mjs";
import { getKeyStatuses } from "./keyRegistry.mjs";
import { handleNews, handleNewsStatus } from "./newsAggregator.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const PORT = Number(process.env.PORT ?? 8000);

/* ═══════════ Konfiguration aus Umgebungsvariablen ═══════════ */

const FR24_TOKEN = process.env.FR24_API_TOKEN ?? "";
const OPENSKY_ID = process.env.OPENSKY_CLIENT_ID ?? "";
const OPENSKY_SECRET = process.env.OPENSKY_CLIENT_SECRET ?? "";

// Anbieter: explizit gesetzt, sonst automatisch der beste verfügbare
const FLIGHT_PROVIDER = process.env.FLIGHT_PROVIDER
    ?? (FR24_TOKEN ? "fr24" : "opensky");

// Schutz vor zu vielen Abrufen: gleiche Anfrage wird für diese Zeit
// aus dem Cache beantwortet. Bei Flightradar24 kostet JEDER Abruf
// Guthaben – deshalb hier bewusst großzügig.
const MIN_FETCH_INTERVAL_MS = Number(process.env.FLIGHT_CACHE_MS
    ?? (FLIGHT_PROVIDER === "fr24" ? 30_000 : 12_000));

const MAX_AIRCRAFT = Number(process.env.FLIGHT_MAX ?? 400);

// Militärflüge (WEB-90): eigener, immer schlüsselfreier adsb.lol-Endpunkt,
// unabhängig vom zivilen FLIGHT_PROVIDER. Liefert weltweit, deshalb reicht
// ein gröberes Intervall als beim zivilen Verkehr (siehe DATENQUELLEN.md).
const MILITARY_FLIGHT_CACHE_MS = Number(process.env.MILITARY_FLIGHT_CACHE_MS ?? 20_000);

// Schiffsdaten (AIS) über AISStream.io – kostenloser Key, siehe .env.example
const AISSTREAM_API_KEY = process.env.AISSTREAM_API_KEY ?? "";
const AISSTREAM_BBOX = parseAisBbox(process.env.AISSTREAM_BBOX);
const MAX_SHIPS = Number(process.env.AISSTREAM_MAX_SHIPS ?? 1000);

function parseAisBbox(raw) {
    if (!raw) return null;
    const parts = raw.split(",").map(Number);
    if (parts.length !== 4 || parts.some(Number.isNaN)) return null;
    const [south, west, north, east] = parts;
    return { north, south, west, east };
}

const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY ?? "";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

const ALLOWED_MODELS = new Set([
    "claude-sonnet-5",
    "claude-opus-5",
    "claude-haiku-4-5-20251001"
]);

/*
 * Erlaubnisliste für den Kamera-Proxy aus den eigenen Datensätzen aufbauen:
 * data/cameras.json und data/allsky-cameras.json (WEB-80).
 *
 * Bewusst nur aus gepflegten Dateien – die über /api/cctv und /api/allsky
 * geladenen Fremdkataloge erweitern die Liste nicht, damit niemand dem
 * Proxy von außen neue Ziel-Hosts unterschieben kann.
 *
 * buildAllowlist() setzt die Liste jedes Mal neu, deshalb beide Dateien
 * in einem Aufruf übergeben.
 */
const ALLOWLIST_FILES = ["cameras.json", "allsky-cameras.json"];

function initCameraAllowlist() {
    const cameras = [];

    for (const name of ALLOWLIST_FILES) {
        try {
            const file = path.join(ROOT, "data", name);
            const entries = JSON.parse(fs.readFileSync(file, "utf8"));
            if (Array.isArray(entries)) cameras.push(...entries);
        } catch (err) {
            console.warn(`[camera] ${name} konnte nicht gelesen werden:`, err.message);
        }
    }
    return buildAllowlist(cameras, process.env.CAMERA_HOSTS ?? "");
}

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ico": "image/x-icon",
    ".md": "text/markdown; charset=utf-8"
};

/* ═══════════ Hilfsfunktionen ═══════════ */

function sendJson(res, status, data) {
    res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store"
    });
    res.end(JSON.stringify(data));
}

async function readBody(req, limit = 200_000) {
    let body = "";
    for await (const chunk of req) {
        body += chunk;
        if (body.length > limit) throw Object.assign(
            new Error("Anfrage zu groß."), { status: 413 });
    }
    return body;
}

/* ═══════════ Flugdaten ═══════════ */

/**
 * Server-Cache. Schützt das Guthaben bei Flightradar24 und das
 * Tageskontingent bei OpenSky: Mehrere Browser-Tabs oder schnelle
 * Kameraschwenks lösen nicht jedes Mal einen echten Abruf aus.
 */
const flightCache = new Map();   // key → { at, payload }

/** Bounding-Box grob runden, damit kleine Kamerabewegungen den Cache treffen. */
function cacheKey(bounds) {
    const r = (v) => Math.round(v * 2) / 2;   // halbes Grad
    return `${r(bounds.north)},${r(bounds.south)},${r(bounds.west)},${r(bounds.east)}`;
}

/** Alte Cache-Einträge aufräumen, damit der Speicher nicht wächst. */
function pruneCache() {
    const cutoff = Date.now() - 10 * 60_000;
    for (const [key, entry] of flightCache) {
        if (entry.at < cutoff) flightCache.delete(key);
    }
}

async function handleFlights(req, res, query) {
    const bounds = parseBounds(query);
    if (!bounds) {
        sendJson(res, 400, {
            error: "Ungültige Bounding-Box. Erwartet: north, south, west, east."
        });
        return;
    }

    const key = cacheKey(bounds);
    const cached = flightCache.get(key);

    if (cached && Date.now() - cached.at < MIN_FETCH_INTERVAL_MS) {
        sendJson(res, 200, { ...cached.payload, cached: true });
        return;
    }

    try {
        const limit = Math.min(
            Number(query.get("limit")) || MAX_AIRCRAFT, MAX_AIRCRAFT);

        const { source, aircraft } = await fetchFlights(FLIGHT_PROVIDER, bounds, {
            token: FR24_TOKEN,
            clientId: OPENSKY_ID,
            clientSecret: OPENSKY_SECRET,
            limit
        });

        // Die interessantesten Flugzeuge zuerst: höher fliegende zuerst,
        // damit beim Abschneiden nicht nur Rollverkehr übrig bleibt.
        const trimmed = aircraft
            .filter(a => !a.onGround)
            .sort((a, b) => b.altitude - a.altitude)
            .slice(0, limit);

        const payload = {
            provider: FLIGHT_PROVIDER,
            source,
            fetchedAt: Date.now(),
            count: trimmed.length,
            totalReceived: aircraft.length,
            aircraft: trimmed,
            cached: false
        };

        flightCache.set(key, { at: Date.now(), payload });
        pruneCache();
        sendJson(res, 200, payload);

    } catch (err) {
        console.error("[flights]", err.message);
        // Bei einem Fehler notfalls die letzten bekannten Daten ausliefern,
        // damit die Karte nicht schlagartig leer wird.
        if (cached) {
            sendJson(res, 200, {
                ...cached.payload, cached: true, stale: true, warning: err.message
            });
            return;
        }
        sendJson(res, err.status ?? 502, { error: err.message, provider: FLIGHT_PROVIDER });
    }
}

/** Was ist konfiguriert? (kostet kein Guthaben) */
function handleFlightStatus(res) {
    sendJson(res, 200, {
        provider: FLIGHT_PROVIDER,
        configured: FLIGHT_PROVIDER === "fr24"
            ? !!FR24_TOKEN
            : true,                       // OpenSky geht auch ohne Konto
        authenticated: FLIGHT_PROVIDER === "fr24"
            ? !!FR24_TOKEN
            : !!(OPENSKY_ID && OPENSKY_SECRET),
        minIntervalMs: MIN_FETCH_INTERVAL_MS,
        maxAircraft: MAX_AIRCRAFT
    });
}

/* ═══════════ Militärflüge (adsb.lol, WEB-90) ═══════════ */

// Weltweiter Feed ohne Bounding-Box → ein einzelner Cache-Eintrag reicht,
// anders als beim zivilen Verkehr mit seinem Bounding-Box-Cache.
let militaryFlightCache = { at: 0, payload: null };

async function handleMilitaryFlights(req, res) {
    if (militaryFlightCache.payload
        && Date.now() - militaryFlightCache.at < MILITARY_FLIGHT_CACHE_MS) {
        sendJson(res, 200, { ...militaryFlightCache.payload, cached: true });
        return;
    }

    try {
        const aircraft = await fetchAdsbLolMilitary();
        const payload = {
            provider: "adsblol",
            source: "adsb.lol",
            fetchedAt: Date.now(),
            count: aircraft.length,
            aircraft,
            cached: false
        };
        militaryFlightCache = { at: Date.now(), payload };
        sendJson(res, 200, payload);

    } catch (err) {
        console.error("[military]", err.message);
        if (militaryFlightCache.payload) {
            sendJson(res, 200, {
                ...militaryFlightCache.payload, cached: true, stale: true, warning: err.message
            });
            return;
        }
        sendJson(res, err.status ?? 502, { error: err.message, provider: "adsblol" });
    }
}

/** Kein Schlüssel nötig – immer verfügbar, solange adsb.lol antwortet. */
function handleMilitaryFlightStatus(res) {
    sendJson(res, 200, {
        provider: "adsblol",
        configured: true,
        authenticated: false,
        minIntervalMs: MILITARY_FLIGHT_CACHE_MS
    });
}

/* ═══════════ Schiffsdaten (AIS) ═══════════ */

function handleShips(req, res, query) {
    // Bounding-Box ist optional – ohne sie kommen alle bekannten Schiffe
    // (bis MAX_SHIPS) zurück, mit ihr nur die im Kartenausschnitt.
    const hasBoundsParams = ["north", "south", "west", "east"].some(k => query.has(k));
    const bounds = hasBoundsParams ? parseBounds(query) : null;
    if (hasBoundsParams && !bounds) {
        sendJson(res, 400, {
            error: "Ungültige Bounding-Box. Erwartet: north, south, west, east."
        });
        return;
    }

    const limit = Math.min(Number(query.get("limit")) || MAX_SHIPS, MAX_SHIPS);
    const ships = getShips(bounds, limit);

    sendJson(res, 200, {
        fetchedAt: Date.now(),
        count: ships.length,
        ships
    });
}

function handleShipsStatus(res) {
    sendJson(res, 200, getAisStatus());
}

/* ═══════════ Claude-Chat ═══════════ */

async function handleChat(req, res) {
    if (!ANTHROPIC_KEY) {
        sendJson(res, 500, {
            error: { message: "ANTHROPIC_API_KEY ist auf dem Server nicht gesetzt." }
        });
        return;
    }

    let payload;
    try {
        payload = JSON.parse(await readBody(req));
    } catch (err) {
        sendJson(res, err.status ?? 400, {
            error: { message: err.status ? err.message : "Ungültiges JSON." }
        });
        return;
    }

    const request = {
        model: ALLOWED_MODELS.has(payload.model) ? payload.model : "claude-sonnet-5",
        max_tokens: Math.min(Number(payload.max_tokens) || 1024, 4096),
        system: typeof payload.system === "string" ? payload.system.slice(0, 40_000) : undefined,
        messages: Array.isArray(payload.messages) ? payload.messages.slice(-20) : [],
        stream: true
    };

    try {
        const upstream = await fetch(ANTHROPIC_URL, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-api-key": ANTHROPIC_KEY,
                "anthropic-version": ANTHROPIC_VERSION
            },
            body: JSON.stringify(request)
        });

        if (!upstream.ok) {
            const text = await upstream.text();
            res.writeHead(upstream.status, { "content-type": "application/json" });
            res.end(text);
            return;
        }

        res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            "connection": "keep-alive",
            "x-accel-buffering": "no"
        });

        const reader = upstream.body.getReader();
        req.on("close", () => reader.cancel().catch(() => {}));

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(value);
        }
        res.end();

    } catch (err) {
        console.error("[chat]", err);
        if (!res.headersSent) {
            sendJson(res, 502, {
                error: { message: "Claude API nicht erreichbar: " + err.message }
            });
        } else {
            res.end();
        }
    }
}

/* ═══════════ Statische Dateien ═══════════ */

function serveStatic(req, res) {
    const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    let filePath = path.join(ROOT, urlPath === "/" ? "index.html" : urlPath);

    // Verzeichnis-Ausbruch verhindern (z.B. /../../etc/passwd)
    if (!filePath.startsWith(ROOT)) {
        res.writeHead(403).end("Forbidden");
        return;
    }
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, "index.html");
    }

    // config.js steht bewusst in .gitignore (sie kann persönliche Token
    // enthalten). Damit ein frisch geklontes Projekt trotzdem sofort läuft,
    // wird ersatzweise config.example.js ausgeliefert.
    if (urlPath === "/config.js" && !fs.existsSync(filePath)) {
        filePath = path.join(ROOT, "config.example.js");
    }

    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
            res.end("404 – nicht gefunden");
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        let body = data;

        // Beim Hosting sollen Token nicht in der Datei stehen, sondern als
        // Umgebungsvariable gesetzt werden. Sind sie gesetzt, werden sie hier
        // nachträglich in die ausgelieferte Konfiguration geschrieben.
        if (urlPath === "/config.js") {
            body = Buffer.concat([data, Buffer.from(configOverrideSnippet(), "utf8")]);
        }

        res.writeHead(200, { "content-type": MIME[ext] ?? "application/octet-stream" });
        res.end(body);
    });
}

/**
 * Baut ein kleines JS-Schnipsel, das Werte aus Umgebungsvariablen in
 * window.WORLD_VIEWER_CONFIG nachträgt. Leere Variablen werden ignoriert,
 * damit eine lokal gepflegte config.js nicht überschrieben wird.
 */
function configOverrideSnippet() {
    const ion = (process.env.CESIUM_ION_TOKEN ?? "").trim();
    const gmaps = (process.env.GOOGLE_MAPS_API_KEY ?? "").trim();
    const lines = [];

    if (ion) lines.push(`c.cesiumIonToken = ${JSON.stringify(ion)};`);
    if (gmaps) lines.push(`c.googleMapsApiKey = ${JSON.stringify(gmaps)};`);
    if (!lines.length) return "";

    return `\n/* vom Server aus Umgebungsvariablen ergänzt */\n`
        + `(function () { const c = window.WORLD_VIEWER_CONFIG; if (!c) return;\n`
        + lines.map(l => "  " + l).join("\n")
        + `\n})();\n`;
}

/* ═══════════ Server ═══════════ */

export function createServer() {
    return http.createServer((req, res) => {
        const url = new URL(req.url, "http://localhost");
        const { pathname, searchParams } = url;

        if (req.method === "OPTIONS" && pathname.startsWith("/api/")) {
            res.writeHead(204, {
                "access-control-allow-origin": "*",
                "access-control-allow-headers": "content-type",
                "access-control-allow-methods": "GET, POST, OPTIONS"
            });
            res.end();
            return;
        }

        // Bahndaten: /api/celestrak/<gruppe>
        if (pathname.startsWith("/api/celestrak/")) {
            if (req.method !== "GET") return res.writeHead(405).end();
            return handleCelestrak(res, pathname.slice("/api/celestrak/".length));
        }

        // ÖPNV: /api/transit/<stadt>
        if (pathname.startsWith("/api/transit/") && pathname !== "/api/transit/status") {
            if (req.method !== "GET") return res.writeHead(405).end();
            return handleTransit(res, pathname.slice("/api/transit/".length));
        }

        switch (pathname) {
            case "/api/flights":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleFlights(req, res, searchParams);

            case "/api/flights/status":
                return handleFlightStatus(res);

            case "/api/flights/military":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleMilitaryFlights(req, res);

            case "/api/flights/military/status":
                return handleMilitaryFlightStatus(res);

            case "/api/ships":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleShips(req, res, searchParams);

            case "/api/ships/status":
                return handleShipsStatus(res);

            case "/api/camera":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleCameraProxy(res, searchParams, "/api/camera");

            case "/api/camera/status":
                return sendJson(res, 200, { available: true, hosts: getAllowlist() });

            case "/api/launches":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleLaunches(res);

            case "/api/fires":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleFires(res);

            case "/api/launches/history":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleLaunchesHistory(res, searchParams.get("days"));

            case "/api/fires/history":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleFiresHistory(res, searchParams.get("days"));

            case "/api/cctv":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleCctvCatalog(res);

            case "/api/allsky":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleAllskyCatalog(res);

            case "/api/events":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleEvents(res);

            case "/api/volcanoes":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleVolcanoes(res);

            case "/api/storms":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleStorms(res);

            case "/api/storms/cone":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleStormCone(res, searchParams.get("url"));

            case "/api/asteroids":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleAsteroids(res);

            case "/api/comets":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleComets(res);

            case "/api/deepspace":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleDeepSpace(res);

            case "/api/transit/status":
                return handleTransitStatus(res);

            case "/api/alpr":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleAlprCameras(res, searchParams);

            case "/api/mapillary/status":
                return handleMapillaryStatus(res);

            case "/api/mapillary/images":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleMapillaryImages(res, searchParams);

            case "/api/mapillary/token":
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleMapillaryToken(res);

            case "/api/traffic/flow":
                // Verkehrs-Layer (WEB-93): TomTom-Flussgeschwindigkeiten,
                // nur mit TOMTOM_API_KEY. Ohne Schlüssel simuliert der
                // Layer vollständig im Browser weiter.
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleTrafficFlow(res, searchParams.get("points"));

            case "/api/traffic/status":
                // Tageskontingent fürs POWER-UP-Panel (WEB-87/U3) – kein Schlüssel nötig.
                return handleTrafficStatus(res);

            case "/api/radiation":
                // Strahlungsmessnetz (WEB-154): Safecast, kein Schlüssel nötig.
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleRadiation(res);

            case "/api/tsunami":
                // Tsunami-Warnungen (WEB-155): NOAA/NWS PTWC + NTWC, kein Schlüssel nötig.
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleTsunamiAlerts(res);

            case "/api/news":
                // News-Layer: GDELT + RSS (+ Finnhub/Alpha Vantage mit Key).
                // Auch Grundlage für den MCP-Server server/newsMcp.mjs.
                if (req.method !== "GET") return res.writeHead(405).end();
                return handleNews(res, searchParams);

            case "/api/news/status":
                return handleNewsStatus(res);

            case "/api/sources":
                // Welche Zusatzquellen sind einsatzbereit?
                return sendJson(res, 200, {
                    celestrak: true,
                    launches: true,
                    cctv: true,
                    events: true,
                    volcanoes: true,
                    asteroids: true,
                    comets: true,
                    deepspace: true,
                    alpr: true,
                    storms: true,
                    tsunami: true,
                    fires: !!process.env.FIRMS_MAP_KEY,
                    ships: !!AISSTREAM_API_KEY,
                    militaryFlights: true,
                    transit: true,
                    mapillary: mapillaryAvailable(),
                    traffic: !!process.env.TOMTOM_API_KEY,
                    radiation: true,
                    news: true,
                    newsFinnhub: !!process.env.FINNHUB_API_KEY,
                    tleGroups: TLE_GROUPS
                });

            case "/api/keys":
                // POWER-UP-Panel (WEB-87): nur Status je Dienst, NIE ein
                // Schlüsselwert. Dieselbe Logik wie "npm run doctor".
                if (req.method !== "GET") return res.writeHead(405).end();
                return sendJson(res, 200, { keys: getKeyStatuses() });

            case "/api/chat":
                if (req.method !== "POST") return res.writeHead(405).end();
                return handleChat(req, res);

            case "/api/health":
                return sendJson(res, 200, {
                    ok: true,
                    keyConfigured: !!ANTHROPIC_KEY,
                    flightProvider: FLIGHT_PROVIDER,
                    cameraProxy: true,
                    aisConfigured: !!AISSTREAM_API_KEY
                });

            default:
                return serveStatic(req, res);
        }
    });
}

/* Nur starten, wenn direkt aufgerufen (nicht beim Import in Tests) */
const isMain = process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
    const cameraHosts = initCameraAllowlist();
    startAisStream({ apiKey: AISSTREAM_API_KEY, bbox: AISSTREAM_BBOX });

    createServer().listen(PORT, () => {
        console.log(`\n  🌍 World Viewer läuft auf http://localhost:${PORT}\n`);
        if (loadedFromEnvFile.length) {
            // Nur die NAMEN ausgeben, niemals die Werte
            console.log(`  🔑 .env geladen: ${loadedFromEnvFile.join(", ")}`);
        }
        console.log(`  📷 Kamera-Proxy aktiv für ${cameraHosts.length} Hosts`);

        if (FLIGHT_PROVIDER === "fr24") {
            console.log(FR24_TOKEN
                ? "  ✈️  Flugdaten: Flightradar24 (Token erkannt)"
                : "  ⚠️  Flugdaten: Flightradar24 gewählt, aber FR24_API_TOKEN fehlt.\n"
                + "     → export FR24_API_TOKEN=\"…\"  oder  FLIGHT_PROVIDER=opensky");
        } else {
            console.log(OPENSKY_ID && OPENSKY_SECRET
                ? "  ✈️  Flugdaten: OpenSky Network (angemeldet, hohes Kontingent)"
                : "  ✈️  Flugdaten: OpenSky Network (anonym – 400 Abrufe/Tag)\n"
                + "     Mehr Kontingent: kostenloses Konto anlegen und\n"
                + "     OPENSKY_CLIENT_ID / OPENSKY_CLIENT_SECRET setzen.");
        }
        console.log(`     Abrufintervall mind. ${MIN_FETCH_INTERVAL_MS / 1000}s, max. ${MAX_AIRCRAFT} Flugzeuge`);
        console.log(`  🎖️  Militärflüge (adsb.lol, kein Schlüssel nötig): bereit, `
            + `Cache ${MILITARY_FLIGHT_CACHE_MS / 1000}s`);

        console.log("  🛰️  Bahndaten (CelesTrak) und Raketenstarts: bereit");
        console.log(process.env.NASA_API_KEY
            ? "  ☄️  Asteroiden (NASA NeoWs): eigener Schlüssel erkannt"
            : "  ☄️  Asteroiden (NASA NeoWs): bereit (DEMO_KEY, 30 Abrufe/Stunde)");
        console.log("  🌠 Kometen (JPL SBDB): bereit (ohne Schlüssel)");
        console.log(process.env.FIRMS_MAP_KEY
            ? "  🔥 Brände (NASA FIRMS): bereit"
            : "  ℹ️  Brände (NASA FIRMS): kein FIRMS_MAP_KEY – Layer bleibt leer\n"
            + "     Kostenlos: https://firms.modaps.eosdis.nasa.gov/api/map_key/");
        console.log("  📹 Verkehrskameras (TfL, Caltrans, Austin): bereit");
        console.log("  📰 Ereignisse (GDELT GEO 2.0): bereit");
        console.log(`  🗞️  Nachrichten (GDELT + RSS${process.env.FINNHUB_API_KEY ? " + Finnhub" : ""}`
            + `${process.env.ALPHAVANTAGE_API_KEY ? " + Alpha Vantage" : ""}): bereit, Abruf erst bei Bedarf`);
        console.log("  🚗 Verkehr (Simulation auf Straßenraster): bereit, kein Schlüssel nötig");
        console.log(process.env.TOMTOM_API_KEY
            ? "  🚦 Verkehrsfluss (TomTom): Key erkannt"
            : "  ℹ️  Verkehrsfluss (TomTom): kein TOMTOM_API_KEY – Verkehr bleibt reine Simulation\n"
            + "     Kostenlos: https://developer.tomtom.com");

        console.log(AISSTREAM_API_KEY
            ? "  🚢 Schiffsdaten (AISStream): Key erkannt, verbinde per WebSocket …"
            : "  ℹ️  Schiffsdaten (AISStream): kein AISSTREAM_API_KEY – Layer bleibt bei Demo-Daten\n"
            + "     Kostenlos: https://aisstream.io");

        console.log(ANTHROPIC_KEY
            ? "  ✨ KI-Assistent: bereit"
            : "  ⚠️  KI-Assistent: kein ANTHROPIC_API_KEY gesetzt");
        console.log("");
    });
}
