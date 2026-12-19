/**
 * ui.js – Sidebar, Layer-Schalter, Kartenauswahl, Detailpanel.
 *
 * Zentrale Funktion: showObjectDetails(object) – generisches
 * Detailpanel für ALLE Objekttypen, inklusive:
 *   • Bild des Objekts (Wikipedia-Foto oder generierte Illustration)
 *   • bei Kameras: eingebetteter Livestream statt Standbild
 *   • Kurzbeschreibung
 *   • typspezifische Datenfelder
 */

import { InfrastructureLayer } from "./layers/InfrastructureLayer.js";
import { VolcanoLayer } from "./layers/VolcanoLayer.js";
import { FUEL_TYPES, fillBandFor } from "./layers/FuelReserveLayer.js";
import { getObjectImage, getPlaceholderImage } from "./imageProvider.js";
import { playCameraStream, playRadioStream, stopActiveStream } from "./streamPlayer.js";
import { findLinkedObjects } from "./linkAnalysis.js";
import { buildDossierText, dossierFilename, downloadTextFile } from "./dossier.js";
import { GraphView } from "./graphView.js";
import { LAYER_CATEGORIES, categoryForLayer } from "./layerCategories.js";
import { CameraViewshed } from "./cameraViewshed.js";

/** localStorage-Key für den Auf-/Zu-Zustand der Layer-Kategorien (WEB-85) */
const LAYER_CATEGORY_STATE_KEY = "wv-layer-category-open";

/**
 * Beschriftung für den Status-Punkt am Layer-Schalter (WEB-159), Fallback
 * falls der Layer selbst keinen `statusDetail`-Text setzt.
 */
const LAYER_STATUS_LABEL = {
    laden: "Lädt …",
    ok: "Daten geladen",
    leer: "Keine Objekte gefunden",
    fehler: "Datenquelle nicht erreichbar",
    schluessel_fehlt: "API-Schlüssel fehlt"
};

const fmt = new Intl.NumberFormat("de-DE");

/** Roh-Text aus nicht vertrauenswürdigen Quellen HTML-sicher machen. */
function escapeHtml(text) {
    return String(text ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
}

export const LINK_TYPE_ICONS = {
    aircraft: "✈️", ship: "🚢", satellite: "🛰️",
    camera: "📷", infrastructure: "🏗️", earthquake: "🌋",
    launch: "🚀", asteroid: "☄️", fire: "🔥", radio: "📻", cable: "🔌", aqi: "🌫️", volcano: "🗻",
    fuelReserve: "⛽", weather: "🌦️", cyclone: "🌀", event: "📰", comet: "🌠",
    worldweather: "🌡️", transit: "🚌", alpr: "🪪", vehicle: "🚗", radiation: "☢️",
    bikeshare: "🚲", tsunamiAlert: "🌊", news: "🗞️"
};

/** Formatierungs-Helfer */
const F = {
    meters: (v) => v != null ? `${fmt.format(Math.round(v))} m` : "–",
    km: (v) => v != null ? `${fmt.format(Math.round(v))} km` : "–",
    kmh: (v) => v != null ? `${fmt.format(Math.round(v))} km/h` : "–",
    knots: (v) => v != null ? `${fmt.format(v)} kn (${fmt.format(Math.round(v * 1.852))} km/h)` : "–",
    deg: (v) => v != null ? `${Math.round(v)}°` : "–",
    coord: (v) => v != null ? v.toFixed(4) : "–",
    min: (v) => v != null ? `${fmt.format(v)} min` : "–",
    text: (v) => (v != null && v !== "") ? String(v) : "–",
    vertical: (v) => {
        if (v == null || Math.abs(v) < 0.3) return "konstant";
        const fpm = Math.round(v * 196.85);          // m/s → Fuß/Minute
        return `${v > 0 ? "▲ steigt" : "▼ sinkt"} ${fmt.format(Math.abs(fpm))} ft/min`;
    }
};

/**
 * Definiert pro Objekttyp, welche Felder im Detailpanel erscheinen.
 * Neue Typen: einfach einen Eintrag ergänzen.
 */
const DETAIL_SCHEMAS = {
    aircraft: {
        badge: "Flugzeug-Details",
        title: (o) => o.metadata.callsign ?? o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Rufzeichen", F.text(m.callsign)],
                ["Flugzeugtyp", F.text(m.aircraftType ?? m.type)]
            ];
            // Militärflüge-Layer (WEB-90): adsb.lol markiert diese Zeilen
            if (m.military) rows.push(["Status", F.text("🎖️ Militär")]);
            // Diese Angaben liefert nur Flightradar24, nicht OpenSky
            if (m.registration) rows.push(["Registrierung", F.text(m.registration)]);
            if (m.flightNumber && m.flightNumber !== m.callsign) {
                rows.push(["Flugnummer", F.text(m.flightNumber)]);
            }
            if (m.airline) rows.push(["Airline", F.text(m.airline)]);
            if (m.country) rows.push(["Land", F.text(m.country)]);
            if (m.route) rows.push(["Route", F.text(m.route), true]);

            rows.push(
                ["Höhe", F.meters(o.position.altitude)],
                ["Geschwindigkeit", F.kmh(o.speed)],
                ["Kurs", F.deg(o.heading)],
                ["Steig-/Sinkrate", F.vertical(m.verticalRate)]
            );
            if (m.squawk) rows.push(["Transpondercode", F.text(m.squawk)]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    ship: {
        badge: "Schiff-Details",
        title: (o) => o.name,
        fields: (o) => [
            ["MMSI", F.text(o.metadata.mmsi)],
            ["Typ", F.text(o.metadata.shipType)],
            ["Flagge", F.text(o.metadata.flag)],
            ["Ziel", F.text(o.metadata.destination), true],
            ["Geschwindigkeit", F.knots(o.speed)],
            ["Kurs", F.deg(o.heading)],
            ["Breite", F.coord(o.position.latitude)],
            ["Länge", F.coord(o.position.longitude)]
        ]
    },
    vehicle: {
        badge: "Verkehr (Simulation)",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Straßentyp", F.text(m.roadClass)],
                ["Geschwindigkeit", F.kmh(o.speed)],
                ["Kurs", F.deg(o.heading)]
            ];
            if (m.live) {
                rows.push(
                    ["Aktuelles Tempo (TomTom)", F.kmh(m.currentSpeedKmh)],
                    ["Freie Fahrt (TomTom)", F.kmh(m.freeFlowSpeedKmh)]
                );
            }
            rows.push(
                ["Quelle", m.live
                    ? "Straßensimulation, eingefärbt mit TomTom-Live-Flussdaten"
                    : "Straßensimulation – kein echtes Fahrzeug", true],
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    transit: {
        badge: "ÖPNV-Fahrzeug",
        title: (o) => o.metadata.routeId ? `Linie ${o.metadata.routeId}` : o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Stadt", F.text(m.cityLabel)],
                ["Linie", F.text(m.routeId)]
            ];
            if (m.directionId != null) rows.push(["Richtung", `Richtung ${m.directionId}`]);
            rows.push(
                ["Status", F.text(m.currentStatusDe)],
                ["Fahrzeugtyp", F.text(m.vehicleType)]
            );
            if (m.vehicleLabel) rows.push(["Fahrzeug-Nr.", F.text(m.vehicleLabel)]);
            if (m.stopId) rows.push(["Haltestelle (ID)", F.text(m.stopId)]);
            rows.push(
                ["Geschwindigkeit", F.kmh(o.speed)],
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    bikeshare: {
        badge: "Leihrad-Station",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["System", F.text(m.systemName)],
                ["Räder verfügbar", F.text(m.bikesAvailable)]
            ];
            if (m.ebikesAvailable != null) rows.push(["davon E-Bikes", F.text(m.ebikesAvailable)]);
            rows.push(
                ["Docks frei", m.docksAvailable != null ? F.text(m.docksAvailable) : "–"],
                ["Kapazität", m.capacity != null ? F.text(m.capacity) : "–"],
                ["Status", (m.isRenting || m.isReturning) ? "In Betrieb" : "Außer Betrieb"]
            );
            if (m.reportedAt) rows.push(["Stand", new Date(m.reportedAt).toLocaleString("de-DE"), true]);
            rows.push(
                ["Stadt", `${F.text(m.city)} (${F.text(m.country)})`],
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        },
        extraHtml: (o) => o.metadata.homepage
            ? `<div class="detail-field wide"><label>Betreiber</label>
                 <span><a href="${o.metadata.homepage}" target="_blank" rel="noopener"
                    style="color:#38bdf8">Homepage öffnen ↗</a></span></div>`
            : ""
    },
    satellite: {
        badge: "Satelliten-Details",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Betreiber", F.text(m.operator)],
                ["Typ", F.text(m.satType)],
                ["Bahnhöhe", F.km(o.position.altitude / 1000)],
                ["NORAD-ID", F.text(m.noradId)]
            ];
            if (o.speed) rows.push(["Bahngeschwindigkeit", F.kmh(o.speed)]);
            if (!m.live) {
                if (m.inclination != null) rows.push(["Inklination", F.deg(m.inclination)]);
                if (m.period != null) rows.push(["Umlaufzeit", F.min(m.period)]);
            }
            rows.push(
                ["Bahndaten", m.live ? "CelesTrak (TLE, SGP4)" : "vereinfacht", true],
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    camera: {
        badge: "Kamera-Details",
        title: (o) => o.name,
        fields: (o) => [
            ["Typ", F.text(o.metadata.cameraType)],
            ["Status", F.text(o.metadata.status)],
            ["Ort", F.text(o.metadata.location), true],
            ["Breite", F.coord(o.position.latitude)],
            ["Länge", F.coord(o.position.longitude)]
        ]
    },
    alpr: {
        badge: "Kennzeichenleser (ALPR)",
        title: () => "Kennzeichenleser",
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Typ", F.text(m.surveillanceType)],
                ["Zone", F.text(m.zone)]
            ];
            if (m.manufacturer) rows.push(["Hersteller", F.text(m.manufacturer)]);
            if (m.model) rows.push(["Modell", F.text(m.model)]);
            if (m.operator) rows.push(["Betreiber", F.text(m.operator), true]);
            if (m.direction != null) rows.push(["Blickrichtung", F.deg(m.direction)]);
            if (m.startDate) rows.push(["Erfasst seit", F.text(m.startDate)]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        },
        extraHtml: (o) => {
            const m = o.metadata;
            const osmUrl = m.osmType && m.osmId
                ? `https://www.openstreetmap.org/${m.osmType}/${m.osmId}`
                : null;
            return `<div class="detail-field wide"><label>Hinweis</label>
                <span>Community-Kartierung (OSM/DeFlock) – unvollständig, nur
                Standort- und Gerätedaten, keine Kennzeichen-, Fahrzeug- oder
                Personendaten.${osmUrl
                    ? ` <a href="${osmUrl}" target="_blank" rel="noopener"
                        style="color:#38bdf8">Auf OpenStreetMap ansehen/korrigieren ↗</a>`
                    : ""}</span></div>`;
        }
    },
    allsky: {
        badge: "Allsky-Kamera",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Typ", F.text(m.cameraType)],
                ["Ort", F.text(m.location), true]
            ];
            if (m.operator) rows.push(["Betreiber", F.text(m.operator), true]);
            if (m.hardware) rows.push(["Technik", F.text(m.hardware), true]);
            if (m.note) rows.push(["Hinweis", F.text(m.note), true]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    radio: {
        badge: "Radiosender",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Genre", F.text(m.genre), true],
                ["Land", F.text(m.country)],
                ["Sprache", F.text(m.language)]
            ];
            if (m.codec) rows.push(["Format", `${m.codec}${m.bitrate ? " · " + m.bitrate + " kbps" : ""}`]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        },
        extraHtml: (o) => o.metadata.homepage
            ? `<div class="detail-field wide"><label>Webseite</label>
                 <span><a href="${o.metadata.homepage}" target="_blank" rel="noopener"
                    style="color:#38bdf8">Sender-Homepage öffnen ↗</a></span></div>`
            : ""
    },
    aqi: {
        badge: "Luftqualität",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [];
            if (m.europeanAqi != null) rows.push(["Euro-AQI", F.text(m.europeanAqi)]);
            if (m.usAqi != null) rows.push(["US-AQI", F.text(m.usAqi)]);
            rows.push(
                ["PM2.5", m.pm2_5 != null ? `${fmt.format(m.pm2_5)} µg/m³` : "–"],
                ["PM10", m.pm10 != null ? `${fmt.format(m.pm10)} µg/m³` : "–"],
                ["Ozon (O₃)", m.ozone != null ? `${fmt.format(m.ozone)} µg/m³` : "–"],
                ["Stickstoffdioxid (NO₂)", m.nitrogenDioxide != null ? `${fmt.format(m.nitrogenDioxide)} µg/m³` : "–"]
            );
            if (m.measuredAt) rows.push(["Stand", new Date(m.measuredAt).toLocaleString("de-DE"), true]);
            rows.push(
                ["Land", F.text(m.country)],
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    radiation: {
        badge: "Strahlungsmessnetz",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Messwert", m.unit === "usv" ? `${fmt.format(m.value)} µSv/h` : `${fmt.format(m.value)} CPM`]
            ];
            if (m.unit === "cpm" && m.usvEquivalent != null) {
                rows.push(["≈ Dosisleistung", `${fmt.format(m.usvEquivalent)} µSv/h (Näherung)`]);
            }
            if (m.capturedAt) rows.push(["Gemessen", new Date(m.capturedAt).toLocaleString("de-DE"), true]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    weather: {
        badge: "Wetter",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Lage", F.text(m.weatherLabel)],
                ["Temperatur", m.temperature != null ? `${Math.round(m.temperature)} °C` : "–"],
                ["Niederschlag (1h)", m.precipitation != null ? `${fmt.format(m.precipitation)} mm` : "–"],
                ["Wind", m.windSpeed != null ? `${Math.round(m.windSpeed)} km/h` : "–"],
                ["Windrichtung", m.windDirection != null ? `${Math.round(m.windDirection)}°` : "–"],
                ["Windböen", m.windGusts != null ? `${Math.round(m.windGusts)} km/h` : "–"]
            ];
            if (m.measuredAt) rows.push(["Stand", new Date(m.measuredAt).toLocaleString("de-DE"), true]);
            rows.push(
                ["Land", F.text(m.country)],
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    worldweather: {
        badge: "Weltwetter",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Temperatur", m.temperature != null ? `${Math.round(m.temperature)} °C` : "–"],
                ["Einordnung", F.text(m.tempLabel)],
                ["Lage", F.text(m.weatherLabel)],
                ["Niederschlag (1h)", m.precipitation != null ? `${fmt.format(m.precipitation)} mm` : "–"],
                ["Wind", m.windSpeed != null ? `${Math.round(m.windSpeed)} km/h` : "–"],
                ["Windrichtung", m.windDirection != null ? `${Math.round(m.windDirection)}°` : "–"],
                ["Höhe", F.meters(m.elevation)]
            ];
            if (m.measuredAt) rows.push(["Stand (UTC)", m.measuredAt.replace("T", " "), true]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    infrastructure: {
        badge: "Infrastruktur",
        title: (o) => o.name,
        fields: (o) => [
            ["Kategorie", InfrastructureLayer.categoryLabel(o.metadata.category)],
            ["Code", F.text(o.metadata.code)],
            ["Land", F.text(o.metadata.country)],
            ["Info", F.text(o.metadata.info), true],
            ["Breite", F.coord(o.position.latitude)],
            ["Länge", F.coord(o.position.longitude)]
        ]
    },
    cable: {
        badge: "Seekabel",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const points = (m.landingPoints ?? [])
                .map(p => `${p.name} (${p.country})`).join(" ↔ ");
            const rows = [
                ["Landepunkte", points, true],
                ["Betreiber", F.text(m.operators), true],
                ["In Betrieb seit", F.text(m.readyYear)]
            ];
            if (m.decommissioned) rows.push(["Stillgelegt", F.text(m.decommissioned)]);
            if (m.lengthKm) rows.push(["Länge", F.km(m.lengthKm)]);
            if (m.info) rows.push(["Info", F.text(m.info), true]);
            return rows;
        }
    },
    earthquake: {
        badge: "Erdbeben",
        title: (o) => `M ${Number(o.metadata.magnitude).toFixed(1)}`,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Magnitude", `M ${Number(m.magnitude).toFixed(1)}`],
                ["Tiefe", `${Math.round(m.depthKm)} km`],
                ["Ort", F.text(m.place), true],
                ["Zeitpunkt", m.time
                    ? new Date(m.time).toLocaleString("de-DE") : "–", true]
            ];
            if (m.felt) rows.push(["Spürbar gemeldet", `${m.felt}×`]);
            if (m.tsunami) rows.push(["Tsunami-Hinweis", "ja"]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        },
        extraHtml: (o) => o.metadata.usgsUrl
            ? `<div class="detail-field wide"><label>Quelle</label>
                 <span><a href="${o.metadata.usgsUrl}" target="_blank" rel="noopener"
                    style="color:#38bdf8">USGS-Bericht öffnen ↗</a></span></div>`
            : ""
    },
    volcano: {
        badge: "Vulkan",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Status", VolcanoLayer.statusLabel(m.status)]
            ];

            // Woher die Einstufung stammt, ist hier wichtiger als die Farbe:
            // eine amtliche USGS-Warnstufe wiegt mehr als "steht im Katalog"
            const sourceLabel = VolcanoLayer.statusSourceLabel(m.statusSource);
            if (sourceLabel) rows.push(["Einstufung laut", sourceLabel, true]);

            if (m.alertLevel) rows.push(["USGS-Warnstufe", F.text(m.alertLevel)]);
            if (m.observatory) rows.push(["Observatorium", F.text(m.observatory), true]);

            if (m.eruptionStartedAt) {
                rows.push(["Ausbruch seit",
                    new Date(m.eruptionStartedAt).toLocaleDateString("de-DE"), true]);
            } else if (m.eruptionStartYear) {
                rows.push(["Ausbruch seit", String(m.eruptionStartYear), true]);
            }
            if (m.vei != null) rows.push(["Explosivität (VEI)", String(m.vei)]);

            rows.push(
                ["Typ", F.text(m.volcanoType)],
                ["Land", F.text(m.country)],
                ["Höhe", F.meters(m.elevation)]
            );
            if (m.region) rows.push(["Region", F.text(m.region), true]);

            // Live-Daten liefern das Jahr, der Schnappschuss ggf. einen Text
            rows.push(["Letzte Eruption",
                F.text(m.lastEruptionYear ?? m.lastEruption), true]);

            if (m.synopsis) rows.push(["Lagebild", F.text(m.synopsis), true]);
            if (m.info) rows.push(["Info", F.text(m.info), true]);

            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        },
        extraHtml: (o) => {
            const m = o.metadata;
            const links = [];
            if (m.gvpUrl) links.push(`<a href="${m.gvpUrl}" target="_blank"`
                + ` rel="noopener" style="color:#38bdf8">Smithsonian GVP ↗</a>`);
            if (m.noticeUrl) links.push(`<a href="${m.noticeUrl}" target="_blank"`
                + ` rel="noopener" style="color:#38bdf8">USGS-Meldung ↗</a>`);
            if (!links.length) return "";

            return `<div class="detail-field wide"><label>Quelle</label>
                 <span>${links.join(" · ")}</span></div>`;
        }
    },
    fuelReserve: {
        badge: "Kraftstoffreserven",
        title: (o) => o.metadata.country ?? o.name,
        fields: (o) => [
            ["Land", F.text(o.metadata.country)],
            ["Breite", F.coord(o.position.latitude)],
            ["Länge", F.coord(o.position.longitude)]
        ],
        extraHtml: (o) => {
            const m = o.metadata;
            const rows = FUEL_TYPES.map(key => {
                const f = m[key];
                if (!f) return "";
                const band = fillBandFor(f.fillPercent);
                return `
                    <div class="fuel-row">
                        <div class="fuel-row-head">
                            <span class="fuel-row-label">${f.label}</span>
                            <span class="fuel-row-percent" style="color:${band.color}">
                                ${fmt.format(f.fillPercent)} %
                            </span>
                        </div>
                        <div class="fuel-bar-track">
                            <div class="fuel-bar-fill" style="width:${Math.min(100, Math.max(0, f.fillPercent))}%; background:${band.color}"></div>
                        </div>
                        <div class="fuel-row-meta">
                            <span>${fmt.format(Math.round(f.currentAmountMillionLiters))} / ${fmt.format(Math.round(f.maxAmountMillionLiters))} Mio. l</span>
                            <span>${fmt.format(f.daysOfSupply)} Tage Reichweite</span>
                        </div>
                    </div>`;
            }).join("");

            return `<div class="detail-field wide fuel-reserve-block">${rows}</div>` +
                (m.info ? `<div class="detail-field wide"><label>Info</label><span>${F.text(m.info)}</span></div>` : "");
        }
    },
    launch: {
        badge: "Raketenstart",
        title: (o) => o.metadata.name ?? o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Betreiber", F.text(m.provider)],
                ["Rakete", F.text(m.rocket)],
                ["Status", F.text(m.status)]
            ];
            if (m.net) rows.push(["Startzeit",
                new Date(m.net).toLocaleString("de-DE"), true]);
            if (m.missionName) rows.push(["Mission", F.text(m.missionName), true]);
            if (m.orbit) rows.push(["Zielbahn", F.text(m.orbit)]);
            if (m.padName) rows.push(["Startrampe", F.text(m.padName), true]);
            if (m.padLocation) rows.push(["Ort", F.text(m.padLocation), true]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        }
    },
    asteroid: {
        badge: "Erdnaher Asteroid",
        title: (o) => o.metadata.name ?? o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Einstufung", m.hazardous ? "⚠️ Potenziell gefährlich" : "Unbedenklich"],
                ["Durchmesser", (m.diameterMinM != null && m.diameterMaxM != null)
                    ? `${fmt.format(Math.round(m.diameterMinM))}–${fmt.format(Math.round(m.diameterMaxM))} m`
                    : "–"],
                ["Annäherungsdistanz", F.km(m.missDistanceKm)
                    + (m.missDistanceLunar != null ? ` (${fmt.format(Math.round(m.missDistanceLunar))} × Mondabstand)` : "")],
                ["Relativgeschwindigkeit", F.kmh(m.relativeVelocityKmh)],
                ["Vorbeiflug an", F.text(m.orbitingBody)]
            ];
            if (m.closeApproachDate) rows.push(["Zeitpunkt", m.closeApproachDate, true]);
            if (m.absoluteMagnitude != null) rows.push(["Absolute Helligkeit (H)", String(m.absoluteMagnitude)]);
            return rows;
        },
        extraHtml: (o) => {
            const m = o.metadata;
            if (!m.jplUrl) return "";
            return `<div class="detail-field wide"><label>Quelle</label>
                 <span><a href="${m.jplUrl}" target="_blank" rel="noopener"
                    style="color:#38bdf8">NASA JPL Small-Body Database ↗</a></span></div>
                 <div class="detail-field wide"><label>Hinweis</label>
                 <span>Position stilisiert (Richtung unbekannt) – nur die Distanz ist real.</span></div>`;
        }
    },
    comet: {
        badge: "Komet",
        title: (o) => o.metadata.name ?? o.name,
        fields: (o) => {
            const m = o.metadata;
            const au = (v) => v != null
                ? `${v.toFixed(3)} AE (${fmt.format(Math.round(v * 149_597_871))} km)` : "–";

            const rows = [
                ["Bahntyp", F.text(m.orbitClassLabel)],
                ["Entfernung von der Erde", au(m.distanceAU)],
                ["Entfernung von der Sonne", au(m.heliocentricAU)],
                ["Geschätzte Helligkeit", m.currentMagnitude != null
                    ? `${m.currentMagnitude.toFixed(1)} mag${m.currentMagnitude <= 6
                        ? " (mit dem bloßen Auge sichtbar)" : m.currentMagnitude <= 10
                            ? " (Fernglas)" : " (Teleskop)"}`
                    : "unbekannt"],
                ["Winkelabstand zur Sonne", F.deg(m.elongationDeg)],
                ["Umlaufzeit", m.periodYears != null
                    ? `${fmt.format(Number(m.periodYears.toFixed(m.periodYears < 100 ? 2 : 0)))} Jahre`
                    : "keine (offene Bahn)"],
                ["Exzentrizität", m.e != null ? m.e.toFixed(4) : "–"],
                ["Perihelabstand (q)", m.q != null ? `${m.q.toFixed(3)} AE` : "–"],
                // Bahnneigung auf zwei Stellen – bei Bahnelementen ist das
                // gerundete Grad von F.deg() zu grob
                ["Bahnneigung (i)", m.i != null ? `${m.i.toFixed(2)}°` : "–"]
            ];

            // Bei offenen Bahnen ist a in der SBDB negativ und als
            // "Halbachse" nicht sinnvoll lesbar – dann lieber weglassen
            if (m.a != null && m.e != null && m.e < 1) {
                rows.push(["Große Halbachse (a)", `${m.a.toFixed(3)} AE`]);
            }

            if (m.nextPerihelionMs) {
                rows.push(["Nächster Periheldurchgang",
                    new Date(m.nextPerihelionMs).toLocaleDateString("de-DE",
                        { year: "numeric", month: "long", day: "numeric" }), true]);
            }
            if (m.declinationDeg != null && m.rightAscensionDeg != null) {
                rows.push(["Am Himmel (RA/Dek)",
                    `${(m.rightAscensionDeg / 15).toFixed(2)} h / ${m.declinationDeg.toFixed(2)}°`, true]);
            }
            if (m.diameterKm != null) rows.push(["Kerndurchmesser", `${m.diameterKm} km`]);
            return rows;
        },
        extraHtml: (o) => {
            const m = o.metadata;
            const epoch = m.epochMs
                ? new Date(m.epochMs).toLocaleDateString("de-DE",
                    { year: "numeric", month: "long" })
                : null;

            return `<div class="detail-field wide"><label>Quelle</label>
                 <span><a href="${m.jplUrl}" target="_blank" rel="noopener"
                    style="color:#38bdf8">NASA JPL Small-Body Database ↗</a></span></div>
                 <div class="detail-field wide"><label>Hinweis</label>
                 <span>Der Punkt auf dem Globus ist der Zenitpunkt – dort steht der
                 Komet gerade senkrecht über der Erde. Die Richtung ist echt, die
                 Höhe über dem Globus ist gestaucht (echte Entfernung siehe oben).
                 Gerechnet wird mit einem Zweikörper-Modell ohne Planetenstörungen${epoch
                    ? `, die Bahnelemente stammen von ${epoch}` : ""}.</span></div>`;
        }
    },
    fire: {
        badge: "Brandherd",
        title: () => "Aktiver Brand",
        fields: (o) => {
            const m = o.metadata;
            return [
                ["Strahlungsleistung", m.frp ? `${Math.round(m.frp)} MW` : "–"],
                ["Konfidenz", m.confidence != null
                    ? `${Math.round(m.confidence * 100)} %` : "–"],
                ["Helligkeit", m.brightness ? `${Math.round(m.brightness)} K` : "–"],
                ["Satellit", F.text(m.satellite)],
                ["Tag/Nacht", m.dayNight === "N" ? "Nacht" : m.dayNight === "D" ? "Tag" : "–"],
                ["Erfasst", m.acquiredAt
                    ? new Date(m.acquiredAt).toLocaleString("de-DE") : "–", true],
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            ];
        }
    },
    event: {
        badge: "Ereignis",
        title: (o) => o.metadata.themeLabel ?? "Ereignis",
        fields: (o) => {
            const m = o.metadata;
            return [
                ["Thema", F.text(m.themeLabel)],
                ["Ort", F.text(m.name || o.name), true],
                ["Erwähnungen", m.count != null ? `${fmt.format(m.count)}` : "–"],
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            ];
        },
        extraHtml: (o) => {
            const m = o.metadata;
            // Titel/URL stammen von beliebigen, weltweiten Nachrichtenseiten
            // (GDELT-Crawler) – anders als bei den handverlesenen Quellen der
            // übrigen Layer ist das kein vertrauenswürdiger Absender, daher
            // hier escapen und nur http(s)-Links zulassen.
            let safeUrl = "";
            try {
                const parsed = new URL(m.articleUrl);
                if (parsed.protocol === "http:" || parsed.protocol === "https:") safeUrl = parsed.href;
            } catch { /* keine/ungültige URL */ }
            if (!safeUrl) return "";

            const label = escapeHtml(m.articleTitle || m.articleDomain || "Quelle öffnen");
            return `<div class="detail-field wide"><label>Quelle</label>
                 <span><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener"
                    style="color:#38bdf8">${label} ↗</a></span></div>`;
        }
    },
    news: {
        badge: "Nachricht",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Quelle", F.text(m.quelle)],
                ["Zeit", m.zeitpunkt
                    ? new Date(m.zeitpunkt).toLocaleString("de-DE") + (m.zeitpunktGeschaetzt ? " (ca.)" : "") : "–", true],
                ["Ort", F.text(m.ort?.name)],
                ["Sprache", F.text(m.sprache)],
                ["Sentiment", m.sentiment
                    ? `${m.sentiment.label} (${m.sentiment.wert > 0 ? "+" : ""}${m.sentiment.wert})` : "–"]
            ];
            if (m.themen?.length) rows.push(["Themen", m.themen.join(", "), true]);
            if (m.assets?.length) rows.push(["Assets", m.assets.join(", "), true]);
            if (m.anriss) rows.push(["Anriss", F.text(m.anriss), true]);
            if (m.weitereQuellen?.length) rows.push(["Auch bei", m.weitereQuellen.join(", "), true]);
            // Werte landen per innerHTML im Panel und stammen von fremden
            // Nachrichtenseiten – deshalb hier vollständig escapen.
            return rows.map(([label, value, wide]) => [label, escapeHtml(value), wide]);
        },
        extraHtml: (o) => {
            // Fremde Nachrichtenseiten: escapen und nur http(s) zulassen
            let safeUrl = "";
            try {
                const parsed = new URL(o.metadata.url);
                if (parsed.protocol === "http:" || parsed.protocol === "https:") safeUrl = parsed.href;
            } catch { /* keine/ungültige URL */ }
            if (!safeUrl) return "";
            return `<div class="detail-field wide"><label>Artikel</label>
                 <span><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer"
                    style="color:#38bdf8">${escapeHtml(o.metadata.domain || "Originalartikel öffnen")} ↗</a></span></div>`;
        }
    },
    cyclone: {
        badge: "Tropischer Wirbelsturm",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Kategorie", m.category
                    ? `Hurrikan Kat. ${m.category}` : F.text(m.classificationLabel)],
                ["Windstärke", m.intensityKt != null
                    ? `${m.intensityKt} kn (${Math.round(m.intensityKt * 1.852)} km/h)` : "–"],
                ["Luftdruck", m.pressureMb != null ? `${m.pressureMb} hPa` : "–"],
                ["Becken", F.text(m.basin)]
            ];
            if (m.movementDir != null) {
                rows.push(["Zugrichtung", `${F.deg(m.movementDir)}`
                    + (m.movementSpeedKt != null ? ` · ${m.movementSpeedKt} kn` : "")]);
            }
            if (m.advisoryNum) rows.push(["Advisory", `Nr. ${m.advisoryNum}`]);
            if (m.lastUpdate) rows.push(["Letztes Update",
                new Date(m.lastUpdate).toLocaleString("de-DE"), true]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        },
        extraHtml: (o) => o.metadata.publicAdvisoryUrl
            ? `<div class="detail-field wide"><label>Quelle</label>
                 <span><a href="${o.metadata.publicAdvisoryUrl}" target="_blank" rel="noopener"
                    style="color:#38bdf8">NHC-Bulletin öffnen ↗</a></span></div>`
            : ""
    },
    tsunamiAlert: {
        badge: "Tsunami-Warnung",
        title: (o) => o.name,
        fields: (o) => {
            const m = o.metadata;
            const rows = [
                ["Stufe", F.text(m.severityLabel)],
                ["Zentrum", F.text(m.centerName)]
            ];
            if (m.magnitude) rows.push(["Vorläufige Magnitude", F.text(m.magnitude)]);
            if (m.bulletinIssueTime) rows.push(["Bulletin-Zeit", F.text(m.bulletinIssueTime)]);
            if (m.note) rows.push(["Hinweis", F.text(m.note)]);
            rows.push(
                ["Breite", F.coord(o.position.latitude)],
                ["Länge", F.coord(o.position.longitude)]
            );
            return rows;
        },
        extraHtml: (o) => o.metadata.bulletinUrl
            ? `<div class="detail-field wide"><label>Quelle</label>
                 <span><a href="${o.metadata.bulletinUrl}" target="_blank" rel="noopener"
                    style="color:#38bdf8">Bulletin öffnen ↗</a></span></div>`
            : ""
    },
    // Fallback für unbekannte Typen
    default: {
        badge: "Objekt-Details",
        title: (o) => o.name,
        fields: (o) => [
            ["Typ", F.text(o.type)],
            ["Breite", F.coord(o.position.latitude)],
            ["Länge", F.coord(o.position.longitude)],
            ["Höhe", F.meters(o.position.altitude)]
        ]
    }
};

export class UI {

    /**
     * @param {WorldViewer} worldViewer
     * @param {LayerManager} layerManager
     */
    constructor(worldViewer, layerManager) {
        this.worldViewer = worldViewer;
        this.layerManager = layerManager;
        this.selectedObject = null;
        this.labelsVisible = true;
        this.trailsVisible = false;
        this.assistant = null;         // wird von app.js gesetzt
        this.cameraViewshed = new CameraViewshed(worldViewer);

        // Verhindert, dass ein spät eintreffendes Bild ins falsche Panel läuft
        this._mediaToken = 0;

        this._el = {
            panel: document.getElementById("detail-panel"),
            badge: document.getElementById("detail-type-badge"),
            title: document.getElementById("detail-title"),
            content: document.getElementById("detail-content"),
            mediaSlot: document.getElementById("detail-media-slot"),
            mediaCredit: document.getElementById("detail-media-credit"),
            description: document.getElementById("detail-description"),
            layerCategories: document.getElementById("layer-categories"),
            basemapList: document.getElementById("basemap-list"),
            coords: document.getElementById("coords-display"),
            statTotal: document.getElementById("stat-total"),
            statVisible: document.getElementById("stat-visible"),
            flightBadge: document.getElementById("flight-badge"),
            flightSource: document.getElementById("flight-source"),
            flightHint: document.getElementById("flight-hint"),
            flightRefresh: document.getElementById("flight-refresh"),
            swKp: document.getElementById("sw-kp"),
            swGscale: document.getElementById("sw-gscale"),
            swWind: document.getElementById("sw-wind"),
            swBz: document.getElementById("sw-bz"),
            swHint: document.getElementById("sw-hint"),
            cockpitRow: document.getElementById("detail-cockpit-row"),
            cockpitBtn: document.getElementById("detail-cockpit"),
            cockpitHud: document.getElementById("cockpit-hud"),
            cockpitCallsign: document.getElementById("cockpit-callsign"),
            cockpitType: document.getElementById("cockpit-type"),
            cockpitAlt: document.getElementById("cockpit-alt"),
            cockpitSpeed: document.getElementById("cockpit-speed"),
            cockpitHeading: document.getElementById("cockpit-heading"),
            cockpitVs: document.getElementById("cockpit-vs"),
            cockpitExit: document.getElementById("cockpit-exit"),
            links: document.getElementById("detail-links"),
            linksList: document.getElementById("detail-links-list"),
            graphPanel: document.getElementById("graph-panel"),
            graphCanvas: document.getElementById("graph-canvas"),
            graphSubtitle: document.getElementById("graph-subtitle"),
        };

        this._graphView = null;

        this.aircraftLayer = null;   // wird von app.js gesetzt
        this.cockpit = null;         // wird von app.js gesetzt

        this._bindStaticButtons();
    }

    /* ─────────── Layer-Schalter ─────────── */

    /** Erzeugt die Layer-Schalter gruppiert nach Kategorie (nach dem Laden aufrufen). */
    buildLayerToggles() {
        const root = this._el.layerCategories;
        if (!root) return;

        for (const cat of LAYER_CATEGORIES) {
            const list = root.querySelector(`[data-layer-list="${cat.id}"]`);
            if (list) list.innerHTML = "";
        }

        for (const layer of this.layerManager.getAll()) {
            const list = root.querySelector(`[data-layer-list="${categoryForLayer(layer.id)}"]`);
            if (!list) continue; // Kategorie fehlt in der Konsole – Layer überspringen statt zu werfen

            const item = document.createElement("div");
            item.className = "layer-item";

            const label = document.createElement("label");
            label.className = "layer-toggle";
            label.innerHTML = `
                <input type="checkbox" ${layer.enabled ? "checked" : ""} data-layer="${layer.id}">
                <span class="layer-switch"></span>
                <span class="layer-icon">${layer.icon}</span>
                <span class="layer-name">${layer.name}</span>
                <span class="layer-count">${layer.count}</span>`;

            label.querySelector("input").addEventListener("change", (e) => {
                e.target.checked ? layer.show() : layer.hide();
                this.updateStats();
                this._refreshLayerCategoryCounts();
                this.onLayerToggle?.(layer);
            });
            item.appendChild(label);
            this._renderLayerStatusDot(label, layer);

            // Hinweistext für saisonal leere Layer (z.B. Wirbelstürme
            // außerhalb der Hurrikansaison), statt einer stillen leeren Ebene
            const statusText = layer.statusText?.();
            if (statusText) {
                const status = document.createElement("p");
                status.className = "layer-status";
                status.textContent = statusText;
                item.appendChild(status);
            }

            list.appendChild(item);
        }

        this._restoreLayerCategoryState();
        this._refreshLayerCategoryCounts();
        this.updateStats();
        this._renderKeyBadges();
    }

    /**
     * Schlüssel-Status (von KeyStatusPanel/api/keys) auf die Layer-Konsole
     * anwenden: Layer, deren Dienst fehlt, bekommen ein 🔑-Badge mit
     * Erklärung, warum sie leer bleiben (WEB-87). Läuft die App ohne
     * Server, bleibt `statuses` leer und es erscheint einfach kein Badge.
     * @param {Array} statuses  Einträge aus /api/keys (nur Status, keine Werte)
     */
    applyKeyBadges(statuses = []) {
        this._keyStatusByLayer = {};
        for (const svc of statuses) {
            if (svc.status !== "missing") continue;
            for (const layerId of svc.layers ?? []) {
                this._keyStatusByLayer[layerId] = svc;
            }
        }
        this._renderKeyBadges();
    }

    _renderKeyBadges() {
        if (!this._keyStatusByLayer) return;
        for (const layer of this.layerManager.getAll()) {
            // Seit WEB-85 liegen die Layer in den Kategorie-Listen unter
            // #layer-categories, nicht mehr in einer flachen #layer-list.
            const toggle = this._el.layerCategories
                ?.querySelector(`.layer-toggle input[data-layer="${layer.id}"]`)
                ?.closest(".layer-toggle");
            if (!toggle) continue;

            const svc = this._keyStatusByLayer[layer.id];
            let badge = toggle.querySelector(".layer-key-badge");
            if (!svc) {
                badge?.remove();
            } else {
                if (!badge) {
                    badge = document.createElement("span");
                    badge.className = "layer-key-badge";
                    badge.textContent = "🔑";
                    badge.addEventListener("click", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        this.keyPanel?.open();
                    });
                    toggle.appendChild(badge);
                }
                badge.title = svc.layerImpact ?? `Benötigt ${svc.name} – siehe „Schlüssel & Dienste"`;
            }

            // Status-Punkt neu bewerten – ein fehlender Key überschreibt
            // den vom Layer selbst gemeldeten Status (siehe _layerStatusInfo).
            this._renderLayerStatusDot(toggle, layer);
        }
    }

    /**
     * Ermittelt Statuscode + Erklärtext für den Status-Punkt am
     * Layer-Schalter (WEB-159). Ein fehlender API-Schlüssel (aus /api/keys,
     * siehe keyStatusPanel.js) hat Vorrang vor dem vom Layer selbst
     * gemeldeten Lade-/Fehlerstatus, da er die eigentliche Ursache ist.
     */
    _layerStatusInfo(layer) {
        const svc = this._keyStatusByLayer?.[layer.id];
        if (svc) {
            return {
                code: "schluessel_fehlt",
                title: svc.layerImpact ?? `Benötigt ${svc.name} – siehe „Schlüssel & Dienste"`
            };
        }
        const code = layer.status ?? "ok";
        return { code, title: layer.statusDetail ?? LAYER_STATUS_LABEL[code] ?? "" };
    }

    /** Erzeugt/aktualisiert den Status-Punkt neben der Objektzahl eines Layer-Schalters. */
    _renderLayerStatusDot(toggleEl, layer) {
        if (!toggleEl) return;
        const { code, title } = this._layerStatusInfo(layer);
        let dot = toggleEl.querySelector(".layer-status-dot");
        if (!dot) {
            dot = document.createElement("span");
            toggleEl.appendChild(dot);
        }
        dot.className = `layer-status-dot layer-status-dot--${code}`;
        dot.title = title;
    }

    /** Zähler und Statustexte der Layer-Schalter aktuell halten (z.B. bei Live-Daten). */
    refreshLayerCounts() {
        for (const layer of this.layerManager.getAll()) {
            const item = this._el.layerCategories
                ?.querySelector(`.layer-toggle input[data-layer="${layer.id}"]`)
                ?.closest(".layer-item");
            if (!item) continue;

            const counter = item.querySelector(".layer-count");
            if (counter) counter.textContent = layer.count;

            this._renderLayerStatusDot(item.querySelector(".layer-toggle"), layer);

            const statusText = layer.statusText?.();
            let status = item.querySelector(".layer-status");
            if (statusText) {
                if (!status) {
                    status = document.createElement("p");
                    status.className = "layer-status";
                    item.appendChild(status);
                }
                status.textContent = statusText;
            } else if (status) {
                status.remove();
            }
        }
        this._refreshLayerCategoryCounts();
    }

    /** Pro Kategorie anzeigen, wie viele ihrer Layer aktuell aktiv sind (WEB-85). */
    _refreshLayerCategoryCounts() {
        const root = this._el.layerCategories;
        if (!root) return;
        for (const cat of LAYER_CATEGORIES) {
            const badge = root.querySelector(`[data-cat-count="${cat.id}"]`);
            if (!badge) continue;
            const inputs = root.querySelectorAll(`[data-layer-list="${cat.id}"] input[data-layer]`);
            const active = Array.from(inputs).filter((i) => i.checked).length;
            badge.textContent = `${active}/${inputs.length}`;
        }
    }

    /** Auf-/Zu-Zustand der Kategorien aus localStorage übernehmen (WEB-85). */
    _restoreLayerCategoryState() {
        const root = this._el.layerCategories;
        if (!root) return;

        let saved = {};
        try {
            saved = JSON.parse(localStorage.getItem(LAYER_CATEGORY_STATE_KEY)) ?? {};
        } catch {
            // korrupte/fehlende Daten – Kategorien bleiben beim Default (offen)
        }

        for (const details of root.querySelectorAll("details.layer-category")) {
            const id = details.dataset.category;
            if (id in saved) details.open = !!saved[id];

            if (details.dataset.wvBound) continue;
            details.dataset.wvBound = "1";
            details.addEventListener("toggle", () => {
                let state = {};
                try {
                    state = JSON.parse(localStorage.getItem(LAYER_CATEGORY_STATE_KEY)) ?? {};
                } catch {
                    state = {};
                }
                state[id] = details.open;
                try {
                    localStorage.setItem(LAYER_CATEGORY_STATE_KEY, JSON.stringify(state));
                } catch {
                    // z.B. privater Modus ohne Storage-Zugriff – Zustand gilt nur für die Sitzung
                }
            });
        }
    }

    /* ─────────── Kartenauswahl ─────────── */

    /** Erzeugt die Basemap-Buttons in der Sidebar. */
    buildBasemapSwitcher() {
        const manager = this.worldViewer.basemaps;
        if (!manager) return;

        this._el.basemapList.innerHTML = "";
        for (const basemap of manager.availableBasemaps()) {
            const btn = document.createElement("button");
            btn.className = "basemap-btn";
            btn.title = basemap.description;
            btn.dataset.basemap = basemap.id;
            btn.innerHTML = `<span class="bm-icon">${basemap.icon}</span>
                             <span>${basemap.name}</span>`;
            btn.classList.toggle("active", manager.currentId === basemap.id);

            btn.addEventListener("click", async () => {
                const ok = await manager.setBasemap(basemap.id);
                if (!ok) return;
                this._el.basemapList.querySelectorAll(".basemap-btn")
                    .forEach(b => b.classList.toggle("active", b === btn));
            });
            this._el.basemapList.appendChild(btn);
        }

        // 3D-Gebäude-Button nur anbieten, wenn ein passender Key vorhanden ist
        const buildingsBtn = document.getElementById("btn-buildings");
        if (!manager.hasBuildings) {
            buildingsBtn.disabled = true;
            buildingsBtn.title = "Benötigt einen Cesium-Ion-Token oder Google-Maps-Key "
                + "(siehe config.js)";
            buildingsBtn.style.opacity = "0.45";
            buildingsBtn.style.cursor = "not-allowed";
        }
    }

    updateStats() {
        const { total, visible } = this.layerManager.getStats();
        this._el.statTotal.textContent = total;
        this._el.statVisible.textContent = visible;
    }

    /* ─────────── Status der Live-Flugdaten ─────────── */

    /**
     * Zeigt an, woher die Flugzeugdaten kommen und wie aktuell sie sind.
     * @param {object} status  von AircraftLayer.getStatus()
     */
    updateFlightStatus(status) {
        const badge = this._el.flightBadge;
        const source = this._el.flightSource;
        const hint = this._el.flightHint;
        if (!badge) return;

        this._el.flightRefresh.classList.toggle("spinning", !!status.loading);

        if (status.mode === "live") {
            if (status.outOfRange) {
                badge.className = "flight-badge demo";
                badge.textContent = "PAUSIERT";
                source.textContent = status.source;
                hint.innerHTML = "Zu weit herausgezoomt – näher heranzoomen, "
                    + "dann werden die Flugzeuge im Bildausschnitt geladen.";
            } else {
                badge.className = "flight-badge live";
                badge.textContent = "● LIVE";
                const age = status.lastFetchAt
                    ? Math.round((Date.now() - status.lastFetchAt) / 1000) : null;
                source.textContent = `${status.source} · ${status.count} Flugzeuge`;
                hint.textContent = age != null
                    ? `Zuletzt aktualisiert vor ${age} s. Zwischen den Abrufen werden `
                      + "die Positionen fortgeschrieben."
                    : "";
            }
            if (status.error) {
                badge.className = "flight-badge error";
                hint.textContent = status.error;
            }
        } else if (status.mode === "demo") {
            badge.className = "flight-badge demo";
            badge.textContent = "DEMO";
            source.textContent = `Beispieldaten · ${status.count} Flugzeuge`;
            hint.innerHTML = status.error
                ? `${status.error}`
                : "Für echte Flüge den Server starten: "
                  + "<code>node server/server.mjs</code>";
        } else {
            badge.className = "flight-badge checking";
            badge.textContent = "PRÜFE …";
            source.textContent = "–";
            hint.textContent = "";
        }

        // Zähler im Layer-Schalter mitziehen
        const counter = this._el.layerCategories
            ?.querySelector('.layer-toggle input[data-layer="aircraft"]')
            ?.closest(".layer-toggle")?.querySelector(".layer-count");
        if (counter) counter.textContent = status.count;

        this.updateStats();
    }

    /* ─────────── Weltraumwetter (Kp-Index/Sonnenwind) ─────────── */

    /**
     * Zeigt Kp-Index und Sonnenwind-Kennwerte in der Sidebar an.
     * @param {object} status  von SpaceWeatherLayer.getStatus()
     */
    updateSpaceWeatherStatus(status) {
        const { swKp, swGscale, swWind, swBz, swHint } = this._el;
        if (!swKp) return;

        swKp.textContent = status.kp != null ? status.kp.toFixed(1) : "–";
        swGscale.textContent = status.gScale ?? "–";
        swGscale.className = "flight-badge "
            + (status.kp >= 5 ? "error" : status.kp >= 4 ? "demo" : "live");
        swWind.textContent = status.windSpeed != null ? `${Math.round(status.windSpeed)} km/s` : "–";
        swBz.textContent = status.bz != null ? `${status.bz.toFixed(1)} nT` : "–";

        swHint.textContent = status.error
            ? status.error
            : (status.lastFetchAt
                ? `Quelle: NOAA SWPC · aktualisiert vor `
                  + `${Math.round((Date.now() - status.lastFetchAt) / 1000)} s`
                : "–");
    }

    /* ─────────── Detailpanel ─────────── */

    /**
     * Generische Detailanzeige für JEDES Objekt im einheitlichen Datenformat.
     * @param {object} object  normalisiertes Objekt (siehe dataManager.js)
     * @param {boolean} isRefresh  true = nur Werte aktualisieren (kein Bild neu laden)
     */
    showObjectDetails(object, isRefresh = false) {
        if (!object) return;
        const changed = this.selectedObject?.id !== object.id;
        this.selectedObject = object;

        const schema = DETAIL_SCHEMAS[object.type] ?? DETAIL_SCHEMAS.default;
        this._el.badge.textContent = schema.badge;
        this._el.title.textContent = schema.title(object);

        const rows = schema.fields(object)
            .map(([label, value, wide]) => `
                <div class="detail-field${wide ? " wide" : ""}">
                    <label>${label}</label>
                    <span>${value}</span>
                </div>`)
            .join("");

        const extra = schema.extraHtml ? schema.extraHtml(object) : "";
        this._el.content.innerHTML = `<div class="detail-grid">${rows}${extra}</div>`;
        this._el.panel.classList.remove("hidden");

        // Mitfliegen gibt es nur bei Flugzeugen
        this._el.cockpitRow?.classList.toggle("hidden", object.type !== "aircraft");

        // Bild/Stream und Verknüpfungen nur beim Objektwechsel neu aufbauen,
        // nicht bei jedem Tick (Link-Analyse über alle Objekte ist nicht gratis)
        if (changed || !isRefresh) {
            this._loadMedia(object);
            this._renderLinks(object);
            this.cameraViewshed.show(object);
        }
    }

    /**
     * Zeigt verwandte Objekte (gleiche Airline/Betreiber/Flagge, räumliche
     * Nähe) unterhalb der Detailfelder – Gothams "Link Analysis" für die
     * bereits geladenen öffentlichen Daten.
     */
    _renderLinks(object) {
        const links = findLinkedObjects(object, this.layerManager);
        if (links.length === 0) {
            this._el.links.classList.add("hidden");
            return;
        }

        this._el.linksList.innerHTML = links.map(({ object: o, reason }) => `
            <li data-id="${o.id}">
                <span class="link-icon">${LINK_TYPE_ICONS[o.type] ?? "📍"}</span>
                <span class="link-name">${o.metadata?.callsign ?? o.name}</span>
                <span class="link-reason">${reason}</span>
            </li>`).join("");

        this._el.linksList.querySelectorAll("li").forEach(li => {
            li.addEventListener("click", () => {
                const entity = this.layerManager.findEntityById(li.dataset.id);
                if (entity) this.selectEntity(entity, { fly: true });
            });
        });

        this._el.links.classList.remove("hidden");
    }

    /**
     * Öffnet die Netzwerk-Graph-Ansicht der Link-Analyse für `object`
     * (Gothams "Graph"-App): Knoten = Objekte, Kanten = Verknüpfungsgrund.
     * Klick auf einen Knoten zentriert den Graphen auf das neue Objekt
     * und aktualisiert das Detailpanel im Hintergrund.
     */
    openGraphView(object) {
        if (!this._graphView) {
            this._graphView = new GraphView({
                container: this._el.graphCanvas,
                subtitleEl: this._el.graphSubtitle,
                layerManager: this.layerManager,
                onSelect: (nextObject) => this.showObjectDetails(nextObject)
            });
        }
        this._el.graphPanel.classList.remove("hidden");
        this._graphView.show(object);
    }

    closeGraphView() {
        this._el.graphPanel.classList.add("hidden");
    }

    /**
     * Lädt das Medium zum Objekt:
     *   Kameras → Livestream einbetten
     *   sonst   → Foto (Wikipedia) bzw. generierte Illustration
     */
    async _loadMedia(object) {
        const token = ++this._mediaToken;
        const slot = this._el.mediaSlot;

        stopActiveStream();
        this._el.mediaCredit.innerHTML = "";
        this._el.description.classList.add("hidden");
        this._el.description.textContent = "";

        // Kameras und Allsky-Kameras: echter Livestream
        if (object.type === "camera" || object.type === "allsky") {
            slot.classList.remove("loading");
            playCameraStream(slot, object);
            const credit = object.metadata.attribution || object.metadata.streamSource;
            if (credit) this._el.mediaCredit.innerHTML = `<span>${credit}</span>`;
            return;
        }

        // Radiosender: Livestream als Audioplayer
        if (object.type === "radio") {
            slot.classList.remove("loading");
            playRadioStream(slot, object);
            this._el.mediaCredit.innerHTML = `<span>Radio Browser (radio-browser.info)</span>`;
            return;
        }

        // Alle anderen: erst Platzhalter zeigen, dann echtes Foto nachladen
        slot.classList.add("loading");
        slot.innerHTML = `<img class="object-photo" alt="${object.name}"
                               src="${getPlaceholderImage(object)}">`;

        try {
            const image = await getObjectImage(object);
            if (token !== this._mediaToken) return;   // Nutzer hat weitergeklickt

            const img = new Image();
            img.className = "object-photo";
            img.alt = object.name;

            img.onload = () => {
                if (token !== this._mediaToken) return;
                slot.classList.remove("loading");
                slot.innerHTML = "";
                slot.appendChild(img);
            };
            img.onerror = () => {
                if (token !== this._mediaToken) return;
                slot.classList.remove("loading");   // Platzhalter bleibt stehen
            };
            img.src = image.url;

            // Bildnachweis + Wikipedia-Link
            if (image.source === "wikipedia") {
                this._el.mediaCredit.innerHTML =
                    `<span>Foto: ${image.credit}</span>` +
                    (image.pageUrl
                        ? `<a href="${image.pageUrl}" target="_blank" rel="noopener">Artikel ↗</a>`
                        : "");
            } else if (image.credit && image.source !== "illustration") {
                this._el.mediaCredit.innerHTML = `<span>${image.credit}</span>`;
            }

            // Kurzbeschreibung anzeigen und für den KI-Kontext merken
            if (image.extract) {
                object.__wikiExtract = image.extract;
                if (token === this._mediaToken) {
                    this._el.description.textContent = image.extract;
                    this._el.description.classList.remove("hidden");
                }
            }
        } catch (err) {
            console.debug("[ui] Bild konnte nicht geladen werden:", err);
            slot.classList.remove("loading");
        }
    }

    hideObjectDetails() {
        stopActiveStream();
        this._mediaToken++;
        this._el.panel.classList.add("hidden");
        this._el.mediaSlot.innerHTML = "";
        this._el.links.classList.add("hidden");
        this.closeGraphView();
        this.selectedObject = null;
        this.cameraViewshed.hide();
        this._clearHighlight();
        this.worldViewer.stopFollowing();
        this.assistant?.notifySelectionChanged();
    }

    /**
     * Wird bei laufender Simulation aufgerufen, damit sich bewegende
     * Objekte im offenen Panel live aktualisiert werden.
     */
    refreshDetailsIfOpen() {
        if (this.selectedObject && !this._el.panel.classList.contains("hidden")) {
            this.showObjectDetails(this.selectedObject, true);
        }
    }

    /* ─────────── Auswahl / Hervorhebung ─────────── */

    /** Objekt auswählen: hervorheben + Panel öffnen. */
    selectEntity(entity, { fly = false } = {}) {
        this._clearHighlight();
        if (!entity || !entity.worldViewerObject) return;

        this._highlight(entity);
        this.showObjectDetails(entity.worldViewerObject);
        if (fly) this.worldViewer.flyToEntity(entity);
        this.assistant?.notifySelectionChanged();
    }

    _highlight(entity) {
        this._highlighted = entity;
        if (entity.billboard) {
            this._prevScale = entity.billboard.scale?.getValue?.() ?? 1;
            entity.billboard.scale = 1.5;
            entity.billboard.color = Cesium.Color.CYAN;
        } else if (entity.point) {
            this._prevPixelSize = entity.point.pixelSize?.getValue?.() ?? 8;
            entity.point.pixelSize = 14;
            entity.point.color = Cesium.Color.CYAN;
        }
    }

    _clearHighlight() {
        const e = this._highlighted;
        if (!e) return;
        if (e.billboard) {
            e.billboard.scale = this._prevScale ?? 1;
            e.billboard.color = Cesium.Color.WHITE;
        } else if (e.point) {
            e.point.pixelSize = this._prevPixelSize ?? 8;
            e.point.color = Cesium.Color.fromCssColorString("#38bdf8");
        }
        this._highlighted = null;
    }

    /* ─────────── Cockpit-Ansicht ─────────── */

    /** Blendet die Cockpit-Anzeige ein bzw. aus. */
    setCockpitActive(active) {
        this._el.cockpitHud?.classList.toggle("hidden", !active);
        this._el.panel.classList.toggle("hidden", active || !this.selectedObject);

        if (active) {
            this._hudTimer = setInterval(() => this._updateCockpitHud(), 250);
            this._updateCockpitHud();
        } else if (this._hudTimer) {
            clearInterval(this._hudTimer);
            this._hudTimer = null;
        }
    }

    _updateCockpitHud() {
        const data = this.cockpit?.readout();
        if (!data) return;

        this._el.cockpitCallsign.textContent = data.callsign;
        this._el.cockpitType.textContent = data.aircraftType
            + (data.route ? ` · ${data.route}` : "");
        this._el.cockpitAlt.textContent = F.meters(data.altitude);
        this._el.cockpitSpeed.textContent = F.kmh(data.speed);
        this._el.cockpitHeading.textContent = F.deg(data.heading);
        this._el.cockpitVs.textContent = F.vertical(data.verticalRate);
    }

    /* ─────────── Statuszeile / Koordinaten ─────────── */

    updateCameraCoords() {
        const pos = this.worldViewer.getCameraPosition();
        if (!pos) return;
        const h = pos.height > 10000
            ? `${fmt.format(Math.round(pos.height / 1000))} km`
            : `${fmt.format(Math.round(pos.height))} m`;
        this._el.coords.textContent =
            `${pos.latitude.toFixed(4)}°, ${pos.longitude.toFixed(4)}°  ·  ${h}`;
    }

    /* ─────────── Statische Buttons ─────────── */

    _bindStaticButtons() {
        document.getElementById("detail-close")
            .addEventListener("click", () => this.hideObjectDetails());

        document.getElementById("detail-fly").addEventListener("click", () => {
            if (!this.selectedObject) return;
            const entity = this.layerManager.findEntityById(this.selectedObject.id);
            if (entity) this.worldViewer.flyToEntity(entity);
        });

        document.getElementById("detail-follow").addEventListener("click", (e) => {
            if (!this.selectedObject) return;
            const entity = this.layerManager.findEntityById(this.selectedObject.id);
            if (!entity) return;
            if (this.worldViewer.followedEntity === entity) {
                this.worldViewer.stopFollowing();
                e.target.classList.remove("active");
            } else {
                this.worldViewer.followEntity(entity);
                e.target.classList.add("active");
            }
        });

        // Objekt-Dossier als Textdatei herunterladen
        document.getElementById("detail-dossier").addEventListener("click", () => {
            const object = this.selectedObject;
            if (!object) return;

            const schema = DETAIL_SCHEMAS[object.type] ?? DETAIL_SCHEMAS.default;
            const rows = schema.fields(object).map(([label, value]) => [label, value]);
            const links = findLinkedObjects(object, this.layerManager);

            const text = buildDossierText({
                title: schema.title(object),
                badge: schema.badge,
                rows,
                description: object.__wikiExtract ?? "",
                links
            });
            downloadTextFile(dossierFilename(object.metadata?.callsign ?? object.name), text);
        });

        // Verknüpfungen als interaktiver Netzwerk-Graph ("Graph"-App)
        document.getElementById("detail-graph").addEventListener("click", () => {
            if (this.selectedObject) this.openGraphView(this.selectedObject);
        });
        document.getElementById("graph-close").addEventListener("click", () => this.closeGraphView());
        // Esc schließt nur noch das oberste Panel, verwaltet vom PanelDock (WEB-86)

        // "Claude dazu fragen" öffnet den Assistenten mit passender Frage
        document.getElementById("detail-ask").addEventListener("click", () => {
            if (!this.assistant) return;
            this.assistant.open();
            this.assistant.askAbout(this.selectedObject);
        });

        document.getElementById("btn-home")
            .addEventListener("click", () => this.worldViewer.flyHome());

        document.getElementById("btn-mode")
            .addEventListener("click", () => this.worldViewer.toggleSceneMode());

        document.getElementById("btn-atmosphere").addEventListener("click", (e) => {
            const on = this.worldViewer.toggleLighting();
            e.target.classList.toggle("active", on);
        });

        document.getElementById("btn-labels").addEventListener("click", (e) => {
            this.labelsVisible = !this.labelsVisible;
            this.layerManager.setLabelsVisible(this.labelsVisible);
            e.target.classList.toggle("active", !this.labelsVisible);
        });

        document.getElementById("btn-trails").addEventListener("click", (e) => {
            this.trailsVisible = !this.trailsVisible;
            this.layerManager.setTrailsVisible(this.trailsVisible);
            e.target.classList.toggle("active", this.trailsVisible);
        });

        document.getElementById("btn-buildings").addEventListener("click", async (e) => {
            e.target.disabled = true;
            const on = await this.worldViewer.basemaps.toggleBuildings();
            e.target.disabled = false;
            e.target.classList.toggle("active", on);
            if (!on && !this.worldViewer.basemaps.hasBuildings) {
                alert("Für 3D-Gebäude wird ein Cesium-Ion-Token oder ein "
                    + "Google-Maps-Key benötigt. Eintragen in config.js.");
            }
        });

        this._el.cockpitBtn?.addEventListener("click", () => {
            if (!this.selectedObject || !this.cockpit) return;
            const entity = this.layerManager.findEntityById(this.selectedObject.id);
            if (!entity) return;
            if (!this.cockpit.enter(entity)) {
                alert("In dieses Flugzeug kann gerade nicht eingestiegen werden.");
            }
        });

        this._el.cockpitExit?.addEventListener("click", () => this.cockpit?.exit());

        // Flugdaten von Hand neu laden
        this._el.flightRefresh?.addEventListener("click", () => {
            this.aircraftLayer?.refreshLive(true);
        });

        document.getElementById("btn-share").addEventListener("click", async (e) => {
            if (!this.buildShareUrl) return;
            const url = this.buildShareUrl();
            const btn = e.target;
            const original = btn.textContent;
            try {
                await navigator.clipboard.writeText(url);
                btn.textContent = "✅ Kopiert";
            } catch {
                window.prompt("Link kopieren:", url);
            }
            setTimeout(() => { btn.textContent = original; }, 1800);
        });

        document.getElementById("btn-reset-session").addEventListener("click", () => {
            if (!window.confirm("Gespeicherte Sitzung (Ebenen, Kamera, Panels) löschen und Seite neu laden?")) return;
            this.onResetSession?.();
        });

        document.getElementById("btn-sensor-style").addEventListener("click", () => {
            this.sensorStyles?.cycle();
        });

        document.getElementById("sidebar-collapse").addEventListener("click", (e) => {
            const sidebar = document.getElementById("sidebar");
            sidebar.classList.toggle("collapsed");
            e.target.textContent = sidebar.classList.contains("collapsed") ? "▶" : "◀";
        });
    }
}
