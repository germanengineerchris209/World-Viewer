/**
 * NewsLayer.js – Nachrichten aus Portalen und Finanzquellen auf dem Globus.
 *
 * Quelle: eigener Server-Endpunkt /api/news (server/newsAggregator.mjs),
 * der GDELT, RSS-Feeds (tagesschau, DW, BBC, Handelsblatt, CNBC,
 * MarketWatch) und optional Finnhub/Alpha Vantage zusammenführt.
 *
 * Unterschied zum Ereignis-Layer (EventLayer.js): Der zeigt nur GDELTs
 * Lagebild zu Konflikt/Protest/Katastrophe. Dieser Layer zeigt einzelne
 * Meldungen mit Quelle, Themen, Assets und Sentiment – die Grundlage für
 * spätere Auswertungen über den MCP-Server (server/newsMcp.mjs).
 *
 * Darstellung:
 *   - Punktfarbe = Sentiment (grün positiv, grau neutral, rot negativ)
 *   - nahe Punkte werden zu Clustern gebündelt
 *   - Meldungen ohne Ort erscheinen nur in der Liste (js/newsPanel.js)
 *
 * Filter (Thema, Zeitraum, Suche, nur Kartenausschnitt) wirken im Browser
 * auf die einmal geladene Liste – der Server wird dafür nicht erneut gefragt.
 */

import { BaseLayer } from "./BaseLayer.js";
import { normalizeRecord } from "../dataManager.js";

const CFG = () => window.WORLD_VIEWER_CONFIG?.news ?? {};

export const SENTIMENT_COLOR = {
    positiv: "#22c55e",
    neutral: "#94a3b8",
    negativ: "#ef4444"
};

/** Feste, kleine Verschiebung je Meldung, damit Meldungen am selben Ort
 *  (z. B. Ländermittelpunkt) nicht exakt übereinander liegen. */
function jitter(id, spreadDeg) {
    let h = 0;
    for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) | 0;
    const a = ((h & 0xffff) / 0xffff) * 2 * Math.PI;
    const r = (((h >>> 16) & 0xffff) / 0xffff) * spreadDeg;
    return [Math.cos(a) * r, Math.sin(a) * r];
}

export class NewsLayer extends BaseLayer {

    constructor(worldViewer) {
        super(worldViewer, {
            id: "news",
            name: "Nachrichten",
            icon: "🗞️",
            type: "news",
            dataUrl: null
        });

        this.items = [];                 // alle geladenen Meldungen (auch ohne Ort)
        this.filtered = [];              // nach Filter, neueste zuerst
        this.topics = [];                // [{ id, label, icon }] vom Server
        this.sources = [];
        this.filters = { topic: "", hours: 24, query: "", viewOnly: false };
        this.lastError = "";
        this.fetchedAt = 0;
        this.onUpdate = null;            // vom NewsPanel gesetzt

        this.enableClustering({ pixelRange: 45, minimumClusterSize: 4, color: "#38bdf8" });

        this.viewer.camera.moveEnd.addEventListener(() => {
            if (this.filters.viewOnly && this.enabled) this.applyFilters();
        });
    }

    async load() {
        this.status = "laden";
        await Promise.all([this.refresh(), this._loadTopics()]);
        const seconds = CFG().refreshSeconds ?? 300;
        this.startTimer("poll", seconds * 1000, () => this.refresh());
    }

    async _loadTopics() {
        try {
            const res = await fetch(CFG().statusUrl || "/api/news/status");
            if (!res.ok) return;
            const data = await res.json();
            this.topics = data.themen ?? [];
            this.onUpdate?.();
        } catch { /* Themenliste ist nur Komfort */ }
    }

    async refresh() {
        if (!this.enabled) return;
        try {
            const url = new URL(CFG().apiUrl || "/api/news", window.location.origin);
            url.searchParams.set("hours", String(CFG().maxHours ?? 168));
            url.searchParams.set("limit", String(CFG().maxItems ?? 1000));

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 30_000);
            const res = await fetch(url, { signal: controller.signal });
            clearTimeout(timer);

            const data = await res.json();
            if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);

            this.items = data.items ?? [];
            this.sources = data.quellen ?? [];
            this.fetchedAt = data.fetchedAt ?? Date.now();
            this.lastError = "";
            this.applyFilters();
        } catch (err) {
            this.lastError = err.message;
            this.status = this.items.length ? "ok" : "fehler";
            this.statusDetail = err.message;
            console.info("[Nachrichten] nicht verfügbar:", err.message);
            this.onUpdate?.();
        }
    }

    setFilters(patch) {
        Object.assign(this.filters, patch);
        this.applyFilters();
    }

    _viewRectangle() {
        const rect = this.viewer.camera.computeViewRectangle(this.viewer.scene.globe.ellipsoid);
        if (!rect) return null;
        const deg = Cesium.Math.toDegrees;
        return { west: deg(rect.west), south: deg(rect.south), east: deg(rect.east), north: deg(rect.north) };
    }

    _matches(item, since, words, rect) {
        if (since && Date.parse(item.zeitpunkt) < since) return false;
        if (this.filters.topic && !item.themen?.includes(this.filters.topic)) return false;
        if (words.length) {
            const hay = `${item.titel} ${item.anriss ?? ""} ${(item.assets ?? []).join(" ")}`.toLowerCase();
            if (!words.every(w => hay.includes(w))) return false;
        }
        if (rect) {
            if (!item.ort) return false;
            const { lat, lon } = item.ort;
            if (lat < rect.south || lat > rect.north) return false;
            const inLon = rect.west <= rect.east
                ? lon >= rect.west && lon <= rect.east
                : lon >= rect.west || lon <= rect.east;
            if (!inLon) return false;
        }
        return true;
    }

    applyFilters() {
        const since = this.filters.hours ? Date.now() - this.filters.hours * 3_600_000 : 0;
        const words = this.filters.query.toLowerCase().split(/\s+/).filter(Boolean);
        const rect = this.filters.viewOnly ? this._viewRectangle() : null;

        this.filtered = this.items
            .filter(item => this._matches(item, since, words, rect))
            .sort((a, b) => Date.parse(b.zeitpunkt) - Date.parse(a.zeitpunkt));

        this._rebuild(this.filtered.filter(item => item.ort));
        this.status = this.items.length === 0 ? "leer" : "ok";
        this.statusDetail = null;
        this.onUpdate?.();
    }

    _rebuild(geoItems) {
        this.dataSource.entities.suspendEvents();
        this.dataSource.entities.removeAll();
        this.entityById.clear();
        this.objects = [];

        for (const item of geoItems) {
            const spread = item.ort.genauigkeit === "land" ? 1.2 : item.ort.genauigkeit === "gdelt" ? 0.05 : 0.15;
            const [dLon, dLat] = jitter(item.id, spread);
            const obj = normalizeRecord({
                ...item,
                id: `news-${item.id}`,
                newsId: item.id,
                name: item.titel,
                // Themen-IDs → lesbare Namen fürs Detail-Panel
                themen: (item.themen ?? []).map(id => this.topics.find(t => t.id === id)?.label ?? id),
                latitude: item.ort.lat + dLat,
                longitude: item.ort.lon + dLon,
                altitude: 0
            }, "news");

            const entity = this.createEntity(obj);
            entity.worldViewerObject = obj;
            this.entityById.set(obj.id, entity);
            this.objects.push(obj);
        }
        this.dataSource.entities.resumeEvents();
    }

    createEntity(obj) {
        const label = obj.metadata.sentiment?.label ?? "neutral";
        const color = Cesium.Color.fromCssColorString(SENTIMENT_COLOR[label] ?? SENTIMENT_COLOR.neutral);
        const title = obj.name.length > 60 ? `${obj.name.slice(0, 59)}…` : obj.name;

        return this.dataSource.entities.add({
            id: obj.id,
            position: Cesium.Cartesian3.fromDegrees(obj.position.longitude, obj.position.latitude, 0),
            point: {
                pixelSize: 9,
                color: color.withAlpha(0.9),
                outlineColor: Cesium.Color.BLACK.withAlpha(0.7),
                outlineWidth: 1.5,
                scaleByDistance: new Cesium.NearFarScalar(1e5, 1.3, 2e7, 0.6),
                disableDepthTestDistance: Number.POSITIVE_INFINITY
            },
            label: {
                ...this._makeLabel(title, color),
                // Titel erst beim Heranzoomen, sonst wird der Globus unlesbar
                scaleByDistance: new Cesium.NearFarScalar(2e5, 1.0, 2.5e6, 0.0)
            }
        });
    }

    /** Entity zu einer Meldungs-ID (für Klicks in der Liste). */
    entityForNews(newsId) {
        return this.entityById.get(`news-${newsId}`) ?? null;
    }

    statusText() {
        if (this.lastError && !this.items.length) return `Nicht verfügbar: ${this.lastError}`;
        if (!this.items.length) return null;
        const geo = this.objects.length;
        return `${this.filtered.length} Meldungen, ${geo} mit Ort`;
    }

    clear() {
        this.stopTimer("poll");
        super.clear();
    }
}
