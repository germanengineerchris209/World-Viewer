/**
 * newsPanel.js – Sidebar-Bereich "Nachrichten": Filter und Meldungsliste
 * für den News-Layer (js/layers/NewsLayer.js).
 *
 * Klick auf eine Meldung mit Ort → Globus fliegt hin und öffnet das
 * Detail-Panel. Meldungen ohne Ort öffnen direkt den Originalartikel.
 *
 * Titel, Anrisse und URLs kommen von fremden Nachrichtenseiten. Deshalb
 * wird hier ausschließlich mit textContent gearbeitet und nur http(s)-
 * Links werden geöffnet.
 */

import { SENTIMENT_COLOR } from "./layers/NewsLayer.js";

const MAX_LIST = 40;

function safeUrl(raw) {
    try {
        const u = new URL(raw);
        return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
    } catch {
        return "";
    }
}

function relativeTime(iso) {
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    if (!Number.isFinite(minutes)) return "";
    if (minutes < 1) return "jetzt";
    if (minutes < 60) return `vor ${minutes} Min.`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `vor ${hours} Std.`;
    return `vor ${Math.round(hours / 24)} Tagen`;
}

export class NewsPanel {

    /**
     * @param {NewsLayer} layer
     * @param {UI} ui
     */
    constructor(layer, ui) {
        this.layer = layer;
        this.ui = ui;

        this._el = {
            section: document.getElementById("news-section"),
            topic: document.getElementById("news-topic"),
            hours: document.getElementById("news-hours"),
            search: document.getElementById("news-search"),
            viewOnly: document.getElementById("news-view-only"),
            status: document.getElementById("news-status"),
            list: document.getElementById("news-list")
        };
        if (!this._el.section) return;

        this._el.topic.addEventListener("change", () => layer.setFilters({ topic: this._el.topic.value }));
        this._el.hours.addEventListener("change", () => layer.setFilters({ hours: Number(this._el.hours.value) }));
        this._el.viewOnly.addEventListener("change", () => layer.setFilters({ viewOnly: this._el.viewOnly.checked }));

        let debounce = null;
        this._el.search.addEventListener("input", () => {
            clearTimeout(debounce);
            debounce = setTimeout(() => layer.setFilters({ query: this._el.search.value.trim() }), 250);
        });
        // Tastenkürzel der App sollen beim Tippen nicht auslösen
        this._el.search.addEventListener("keydown", (e) => e.stopPropagation());

        layer.onUpdate = () => this.render();
        this.render();
    }

    _renderTopics() {
        const select = this._el.topic;
        if (select.options.length > 1 || !this.layer.topics.length) return;
        for (const t of this.layer.topics) {
            const opt = document.createElement("option");
            opt.value = t.id;
            opt.textContent = `${t.icon} ${t.label}`;
            select.appendChild(opt);
        }
        select.value = this.layer.filters.topic;
    }

    render() {
        if (!this._el.section) return;
        this._renderTopics();

        const { filtered, items, lastError, sources } = this.layer;
        const failing = sources.filter(s => s.aktiv && s.fehler).map(s => s.id);
        let status;
        if (lastError && !items.length) status = `Nicht verfügbar: ${lastError}`;
        else if (!items.length) status = "Lade Meldungen …";
        else {
            const geo = filtered.filter(i => i.ort).length;
            status = `${filtered.length} Meldungen · ${geo} auf dem Globus`;
            if (failing.length) status += ` · gestört: ${failing.join(", ")}`;
        }
        this._el.status.textContent = status;
        this._el.status.title = status;

        const list = this._el.list;
        list.replaceChildren();
        for (const item of filtered.slice(0, MAX_LIST)) {
            list.appendChild(this._row(item));
        }
        if (items.length && !filtered.length) {
            const empty = document.createElement("li");
            empty.className = "watchlist-empty";
            empty.textContent = "Keine Meldung passt zu den Filtern.";
            list.appendChild(empty);
        }
    }

    _row(item) {
        const li = document.createElement("li");
        li.className = "news-item";
        li.style.borderLeftColor = SENTIMENT_COLOR[item.sentiment?.label] ?? SENTIMENT_COLOR.neutral;
        li.tabIndex = 0;

        const title = document.createElement("div");
        title.className = "news-title";
        title.textContent = item.titel;

        const meta = document.createElement("div");
        meta.className = "news-meta";
        const parts = [
            item.quelle.replace(/^(gdelt|finnhub|alphavantage):/, ""),
            relativeTime(item.zeitpunkt),
            item.ort ? `📍 ${item.ort.name}` : null,
            item.assets?.length ? item.assets.slice(0, 3).join(" ") : null
        ].filter(Boolean);
        meta.textContent = parts.join(" · ");

        li.append(title, meta);
        li.title = item.anriss || item.titel;

        const open = () => {
            const entity = item.ort ? this.layer.entityForNews(item.id) : null;
            if (entity && this.layer.enabled) {
                this.ui.selectEntity(entity, { fly: true });
            } else {
                const url = safeUrl(item.url);
                if (url) window.open(url, "_blank", "noopener");
            }
        };
        li.addEventListener("click", open);
        li.addEventListener("keydown", (e) => {
            if (e.key === "Enter") { e.stopPropagation(); open(); }
        });
        return li;
    }
}
