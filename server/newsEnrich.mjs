/**
 * newsEnrich.mjs – Anreicherung einzelner Meldungen für den News-Layer.
 *
 * Reine Funktionen ohne Netzwerk, damit sie sich leicht testen lassen
 * (test/news.test.mjs) und vom MCP-Server (server/newsMcp.mjs) mitbenutzt
 * werden können:
 *
 *   canonicalUrl / newsId   stabile ID aus der bereinigten URL
 *   titleSignature          Fingerabdruck für Dubletten mit anderer URL
 *   detectTopics            Themen per Schlagwortregeln (de/en)
 *   detectAssets            Ticker aus Firmennamen und Cashtags
 *   detectPlace / findPlace Ort aus dem Ortsverzeichnis
 *   scoreSentiment          einfaches Finanz-Lexikon, −1 … +1
 *
 * Bewusst ohne KI und ohne bezahlte API: alles läuft lokal und kostenlos.
 * Die Treffer sind Heuristiken – gut genug zum Filtern und für einen
 * ersten Überblick, aber keine verlässliche Grundlage für Handelsentscheidungen.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "..", "data");

function loadJson(file) {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), "utf8"));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Regex für einen Namen, der nur an Wortgrenzen (Unicode) trifft. */
function boundaryRegex(name, flags = "u") {
    return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, flags);
}

/* ═══════════ URL, ID, Dubletten ═══════════ */

const TRACKING_PARAMS = /^(utm_|at_|wt_|xtor|ref$|ref_|cmpid|ocid|fbclid|gclid|mc_)/i;

/** Normalisiert eine URL, damit dieselbe Meldung immer gleich aussieht. */
export function canonicalUrl(raw) {
    try {
        const u = new URL(String(raw).trim());
        if (u.protocol !== "http:" && u.protocol !== "https:") return "";
        u.protocol = "https:";
        u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
        u.hash = "";
        for (const key of [...u.searchParams.keys()]) {
            if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key);
        }
        let out = u.toString();
        if (out.endsWith("/") && u.pathname !== "/") out = out.slice(0, -1);
        return out;
    } catch {
        return "";
    }
}

export function newsId(url) {
    return crypto.createHash("sha1").update(canonicalUrl(url) || String(url)).digest("hex").slice(0, 16);
}

const STOPWORDS = new Set((
    "der die das und oder ein eine einer eines dem den des im in am an auf aus bei mit nach von vor zu zum zur "
    + "für über unter um ist sind war wird werden hat haben nicht auch als wie so noch nur mehr "
    + "the a an and or of to in on at for from by with as is are was were be has have not new after over"
).split(" "));

/** Sortierte Kernwörter des Titels – erkennt Dubletten trotz anderer URL. */
export function titleSignature(title) {
    const words = String(title ?? "")
        .toLowerCase()
        .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
        .split(/[^\p{L}\p{N}]+/u)
        .filter(w => w.length > 2 && !STOPWORDS.has(w));
    if (words.length < 3) return "";
    return [...new Set(words)].sort().slice(0, 10).join(" ");
}

/* ═══════════ Themen ═══════════ */

export const TOPICS = {
    maerkte: {
        label: "Märkte", icon: "📈",
        de: ["börse", "aktie", "anleger", "kurs", "dax", "rendite", "anleihe", "dividende", "börsengang", "quartalszahl", "bilanz", "investor"],
        en: ["stock", "shares", "market", "investor", "earnings", "dividend", "ipo", "bond", "yield", "wall street", "nasdaq", "s&p"]
    },
    wirtschaft: {
        label: "Wirtschaft", icon: "🏭",
        de: ["wirtschaft", "konjunktur", "inflation", "rezession", "bip", "arbeitslos", "industrie", "export", "import", "handel", "unternehmen", "zoll", "zölle", "insolvenz"],
        en: ["economy", "economic", "inflation", "recession", "gdp", "unemployment", "jobs report", "industry", "trade", "tariff", "exports", "imports", "bankrupt"]
    },
    geldpolitik: {
        label: "Geldpolitik", icon: "🏦",
        de: ["ezb", "notenbank", "zentralbank", "leitzins", "zinsen", "zinssenkung", "zinserhöhung", "bundesbank"],
        en: ["central bank", "federal reserve", "interest rate", "rate cut", "rate hike", "ecb", "monetary"]
    },
    energie: {
        label: "Energie", icon: "⚡",
        de: ["energie", "öl", "erdöl", "gas", "opec", "strom", "kohle", "lng", "pipeline", "atomkraft", "solar", "windkraft"],
        en: ["energy", "oil", "gas", "opec", "power grid", "electricity", "coal", "lng", "pipeline", "nuclear power", "solar", "wind power"]
    },
    rohstoffe: {
        label: "Rohstoffe", icon: "🪙",
        de: ["gold", "silber", "kupfer", "rohstoff", "weizen", "lithium", "seltene erden"],
        en: ["gold", "silver", "copper", "commodit", "wheat", "lithium", "rare earth"]
    },
    politik: {
        label: "Politik", icon: "🏛️",
        de: ["wahl", "regierung", "parlament", "bundestag", "minister", "präsident", "kanzler", "koalition", "sanktion", "gipfel", "gesetz"],
        en: ["election", "government", "parliament", "minister", "president", "congress", "senate", "sanction", "summit", "legislation"]
    },
    konflikt: {
        label: "Konflikt", icon: "⚔️",
        de: ["krieg", "angriff", "militär", "rakete", "drohne", "armee", "nato", "waffenruhe", "terror", "gefecht", "luftangriff", "soldat"],
        en: ["war", "attack", "military", "missile", "drone", "army", "nato", "ceasefire", "terror", "airstrike", "troops", "invasion"]
    },
    tech: {
        label: "Technologie", icon: "💻",
        de: ["künstliche intelligenz", "chip", "halbleiter", "software", "cyber", "hacker", "startup", "digital"],
        en: ["artificial intelligence", "chip", "semiconductor", "software", "cyber", "hacker", "startup", "tech"]
    },
    krypto: {
        label: "Krypto", icon: "₿",
        de: ["bitcoin", "krypto", "ethereum", "blockchain", "stablecoin"],
        en: ["bitcoin", "crypto", "ethereum", "blockchain", "stablecoin"]
    },
    gesundheit: {
        label: "Gesundheit", icon: "🩺",
        de: ["gesundheit", "virus", "pandemie", "impf", "krankenhaus", "ausbruch", "seuche"],
        en: ["health", "virus", "pandemic", "vaccin", "hospital", "outbreak", "epidemic"]
    },
    klima: {
        label: "Klima & Umwelt", icon: "🌱",
        de: ["klima", "emission", "co2", "umwelt", "erderwärmung"],
        en: ["climate", "emission", "carbon", "environment", "global warming"]
    },
    katastrophe: {
        label: "Katastrophe", icon: "🌪️",
        de: ["erdbeben", "flut", "hochwasser", "sturm", "hurrikan", "waldbrand", "tsunami", "vulkan", "dürre", "lawine"],
        en: ["earthquake", "flood", "storm", "hurricane", "typhoon", "wildfire", "tsunami", "volcano", "drought", "landslide"]
    }
};

const topicRegexCache = new Map();
function topicRegex(term) {
    if (!topicRegexCache.has(term)) {
        // Nur Wortanfang prüfen: "inflation" trifft auch "Inflationsrate".
        // Kurze Begriffe ("gas", "öl", "war") nur als ganzes Wort, sonst
        // trifft "gas" auch "Gast" und "öl" auch "Ölbild"-artige Zufälle.
        const tail = term.length <= 3 ? "(?![\\p{L}\\p{N}])" : "";
        topicRegexCache.set(term, new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}${tail}`, "u"));
    }
    return topicRegexCache.get(term);
}

function langsFor(lang) {
    if (lang === "de") return ["de"];
    if (lang === "en") return ["en"];
    return ["de", "en"];
}

/** Themen-IDs für einen Text. `extra` (z. B. aus der Feed-Konfiguration) wird ergänzt. */
export function detectTopics(text, lang, extra = []) {
    const lower = String(text ?? "").toLowerCase();
    const found = new Set(extra.filter(t => TOPICS[t]));
    for (const [id, topic] of Object.entries(TOPICS)) {
        if (found.has(id)) continue;
        for (const l of langsFor(lang)) {
            if (topic[l].some(term => topicRegex(term).test(lower))) { found.add(id); break; }
        }
    }
    // "KI"/"AI" nur als großgeschriebenes Einzelwort, sonst zu viele Fehltreffer
    if (/(?<![\p{L}])(KI|AI)(?![\p{L}])/u.test(String(text ?? ""))) found.add("tech");
    return [...found];
}

/* ═══════════ Assets / Ticker ═══════════ */

let assetIndex = null;
function getAssetIndex() {
    if (assetIndex) return assetIndex;
    const { assets } = loadJson("news-assets.json");
    const matchers = [];
    for (const asset of assets) {
        for (const name of asset.namen) {
            // Kleingeschriebene Namen ("oil price") ohne Rücksicht auf Groß-/Kleinschreibung
            const flags = /^\p{Ll}/u.test(name) ? "iu" : "u";
            matchers.push({ symbol: asset.symbol, len: name.length, re: boundaryRegex(name, flags) });
        }
    }
    matchers.sort((a, b) => b.len - a.len);
    const bySymbol = new Map(assets.map(a => [a.symbol.toUpperCase(), a]));
    assetIndex = { assets, matchers, bySymbol };
    return assetIndex;
}

export function listAssets() {
    return getAssetIndex().assets;
}

/**
 * Löst eine Eingabe ("SAP", "sap.de", "Siemens", "$NVDA") in ein Symbol auf.
 * Unbekannte Eingaben werden als Großbuchstaben-Symbol zurückgegeben.
 */
export function resolveAsset(input) {
    const raw = String(input ?? "").trim().replace(/^\$/, "");
    if (!raw) return "";
    const { assets, bySymbol } = getAssetIndex();
    const upper = raw.toUpperCase();
    if (bySymbol.has(upper)) return bySymbol.get(upper).symbol;
    const byName = assets.find(a => a.namen.some(n => n.toLowerCase() === raw.toLowerCase()));
    if (byName) return byName.symbol;
    const byPrefix = assets.find(a => a.symbol.toUpperCase().split(".")[0] === upper);
    return byPrefix ? byPrefix.symbol : upper;
}

/** Erwähnte Assets: Firmennamen aus news-assets.json plus Cashtags ($AAPL). */
export function detectAssets(text, extraSymbols = []) {
    const str = String(text ?? "");
    const { matchers, bySymbol } = getAssetIndex();
    const found = new Set();
    for (const sym of extraSymbols) {
        const clean = String(sym ?? "").trim().toUpperCase();
        if (clean) found.add(bySymbol.get(clean)?.symbol ?? clean);
    }
    // Längste Namen zuerst und Treffer ausblenden, damit "Siemens Energy"
    // nicht zusätzlich als "Siemens" zählt.
    let rest = str;
    for (const m of matchers) {
        const hit = m.re.exec(rest);
        if (!hit) continue;
        found.add(m.symbol);
        rest = rest.slice(0, hit.index) + " ".repeat(hit[0].length) + rest.slice(hit.index + hit[0].length);
    }
    for (const [, tag] of str.matchAll(/(?<![\p{L}\p{N}])\$([A-Z]{1,5})(?![\p{L}])/gu)) {
        found.add(bySymbol.get(tag)?.symbol ?? tag);
    }
    return [...found];
}

/* ═══════════ Orte ═══════════ */

let placeIndex = null;
function getPlaceIndex() {
    if (placeIndex) return placeIndex;
    const { orte } = loadJson("news-gazetteer.json");
    const matchers = [];
    for (const ort of orte) {
        for (const name of ort.namen) {
            matchers.push({ ort, len: name.length, re: boundaryRegex(name, "gu") });
        }
    }
    matchers.sort((a, b) => b.len - a.len);
    placeIndex = { orte, matchers };
    return placeIndex;
}

function toPlace(ort) {
    return { lat: ort.lat, lon: ort.lon, name: ort.name, genauigkeit: ort.typ };
}

/**
 * Ort aus Titel/Text. Städte schlagen Länder (genauer), bei gleichem Typ
 * gewinnt die früheste Erwähnung – der Titel steht vorne im Text.
 */
export function detectPlace(text) {
    const str = String(text ?? "");
    if (!str) return null;
    let best = null;
    for (const m of getPlaceIndex().matchers) {
        m.re.lastIndex = 0;
        const hit = m.re.exec(str);
        if (!hit) continue;
        const rank = m.ort.typ === "stadt" ? 0 : 1;
        if (!best || rank < best.rank || (rank === best.rank && hit.index < best.index)) {
            best = { rank, index: hit.index, ort: m.ort };
        }
    }
    return best ? toPlace(best.ort) : null;
}

/** Ort per Name nachschlagen (für get_news_by_region im MCP-Server). */
export function findPlace(name) {
    const needle = String(name ?? "").trim().toLowerCase();
    if (!needle) return null;
    const { orte } = getPlaceIndex();
    const ort = orte.find(o => o.name.toLowerCase() === needle)
        ?? orte.find(o => o.namen.some(n => n.toLowerCase() === needle));
    return ort ? toPlace(ort) : null;
}

/* ═══════════ Sentiment ═══════════ */

const SENTIMENT = {
    de: {
        // zusammengesetzte Wörter, die sonst falsch gezählt würden, zuerst
        neg: ["gewinnwarnung", "gewinnrückgang", "kursrutsch", "verlust", "fällt", "fiel", "sink", "sank", "einbruch", "eingebrochen", "absturz", "stürz",
            "krise", "rezession", "pleite", "insolvenz", "streik", "warn", "angst", "sorge", "krieg", "angriff", "tote", "getötet",
            "kürz", "stellenabbau", "abbau", "schwach", "minus", "crash", "sanktion", "eskal", "drohung", "droht", "rückgang", "verfehlt", "skandal", "betrug"],
        pos: ["gewinn", "steig", "stieg", "wachstum", "wächst", "erholung", "erholt", "rekord", "plus", "rally", "aufschwung", "optimis",
            "übertrifft", "übertroffen", "stark", "einigung", "frieden", "durchbruch", "erfolg", "boom", "entlast", "zuversicht", "hochgestuft"],
        negation: ["nicht", "kein", "keine", "keinen", "ohne"]
    },
    en: {
        neg: ["fall", "fell", "drop", "plunge", "slump", "tumble", "loss", "lose", "lost", "decline", "crash", "crisis", "recession", "bankrupt",
            "layoff", "cut", "weak", "fear", "warn", "war", "attack", "kill", "dead", "death", "sanction", "tariff", "downgrade", "bearish",
            "missed", "misses", "default", "strike", "conflict", "threat", "scandal", "fraud", "sell-off", "selloff", "slow"],
        pos: ["gain", "rise", "rising", "rose", "surge", "soar", "jump", "rally", "record", "beat", "growth", "grow", "recover", "upgrade",
            "boost", "profit", "strong", "optimis", "bullish", "deal", "peace", "breakthrough", "rebound", "upbeat", "rallies", "rallied"],
        negation: ["not", "no", "never", "without"]
    }
};

/**
 * Einfaches Lexikon-Sentiment. Wert in −1 … +1, dazu ein Label.
 * Bewusst grob: zählt positive und negative Wortanfänge, eine direkt
 * davorstehende Verneinung dreht das Vorzeichen.
 */
export function scoreSentiment(text, lang) {
    const tokens = String(text ?? "").toLowerCase().split(/[^\p{L}\p{N}&-]+/u).filter(Boolean);
    let pos = 0, neg = 0;
    for (const l of langsFor(lang)) {
        const lex = SENTIMENT[l];
        tokens.forEach((tok, i) => {
            let polarity = 0;
            if (lex.neg.some(s => tok.startsWith(s))) polarity = -1;
            else if (lex.pos.some(s => tok.startsWith(s))) polarity = 1;
            if (!polarity) return;
            if (i > 0 && lex.negation.includes(tokens[i - 1])) polarity = -polarity;
            if (polarity > 0) pos++; else neg++;
        });
    }
    const wert = Math.round(((pos - neg) / (pos + neg + 1)) * 100) / 100;
    return { wert, label: sentimentLabel(wert), methode: "lexikon" };
}

export function sentimentLabel(wert) {
    if (wert >= 0.15) return "positiv";
    if (wert <= -0.15) return "negativ";
    return "neutral";
}

/* ═══════════ Hilfen ═══════════ */

/** HTML-Tags und Entities entfernen, Leerraum zusammenziehen. */
export function plainText(html) {
    return decodeEntities(String(html ?? "")
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
}

export function decodeEntities(text) {
    return String(text ?? "")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");
}

export function truncate(text, max = 300) {
    const s = String(text ?? "");
    return s.length <= max ? s : `${s.slice(0, max - 1).replace(/\s+\S*$/, "")} …`;
}

/** Sprachnamen (GDELT liefert "English", "German" …) auf ISO-Codes. */
export function languageCode(raw) {
    const s = String(raw ?? "").toLowerCase();
    const map = { english: "en", german: "de", deutsch: "de", french: "fr", spanish: "es", italian: "it", russian: "ru", chinese: "zh" };
    if (map[s]) return map[s];
    return /^[a-z]{2}(-|$)/.test(s) ? s.slice(0, 2) : (s ? s : "und");
}

/**
 * Baut aus den Rohfeldern einer Quelle das einheitliche Argus-News-Schema.
 * Gibt null zurück, wenn Titel oder URL fehlen.
 */
export function normalizeItem({
    titel, url, quelle, quellenTyp, zeitpunkt, sprache, anriss = "",
    ort = null, themen = [], assets = [], sentiment = null
}) {
    const cleanTitle = plainText(titel);
    const canon = canonicalUrl(url);
    if (!cleanTitle || !canon) return null;

    const lang = languageCode(sprache);
    const summary = truncate(plainText(anriss), 300);
    const text = `${cleanTitle}. ${summary}`;
    const time = new Date(zeitpunkt);

    return {
        id: newsId(canon),
        titel: cleanTitle,
        anriss: summary,
        quelle,
        quellenTyp,
        url: canon,
        domain: new URL(canon).hostname,
        zeitpunkt: Number.isNaN(time.getTime()) ? new Date().toISOString() : time.toISOString(),
        sprache: lang,
        ort: ort ?? detectPlace(text),
        themen: detectTopics(text, lang, themen),
        assets: detectAssets(text, assets),
        sentiment: sentiment ?? scoreSentiment(text, lang)
    };
}
