/**
 * World Viewer – Konfiguration
 * ─────────────────────────────────────────────────────────────
 * Diese Datei wird VOR der App geladen und stellt alle
 * Einstellungen global bereit.
 *
 * ⚠️  Diese Datei nicht in ein öffentliches Git-Repository
 *     einchecken, sobald echte Keys eingetragen sind!
 *
 * Die App läuft komplett OHNE Keys:
 *   • Satellitenansicht: Esri World Imagery (frei, kein Key)
 *   • Objektbilder:      Wikipedia (frei, kein Key)
 *   • Ortsnamen:         OpenStreetMap/Nominatim (frei, kein Key)
 * Keys verbessern nur einzelne Zusatzfunktionen.
 */
window.WORLD_VIEWER_CONFIG = {

    /* ═══════════ Karten & Gelände ═══════════ */

    // Beim Start aktive Kartenansicht:
    // "satellite" | "hybrid" | "streets" | "terrain"
    defaultBasemap: "hybrid",

    // Cesium Ion Access Token
    // Bringt: echtes 3D-Gelände (Berge), weltweite OSM-3D-Gebäude und
    // die zusätzliche Kartenansicht "Bing (Ion)".
    //
    // Dieser Token gehört bewusst in den Browser – Cesium ist darauf
    // ausgelegt. Er ist an die Audience "World Viewer" gebunden.
    // Wird er einmal öffentlich gehostet: in ion.cesium.com den Token
    // auf die eigene Domain beschränken.
    cesiumIonToken: "",

    // Google Maps API Key – OPTIONAL
    // Bringt: fotorealistische 3D-Gebäude (Google-Earth-Optik)
    // Google Cloud Console → "Map Tiles API" aktivieren → Key erstellen
    googleMapsApiKey: "",

    // Google-3D-Tiles automatisch laden, sobald ein Key vorhanden ist
    useGooglePhotorealistic: true,


    /* ═══════════ KI-Assistent (Claude API) ═══════════ */

    ai: {
        // "proxy"  = sicher: Key liegt auf dem Server (server/claude-proxy.mjs)
        // "direct" = bequem: Browser ruft die API direkt auf (Key im Browser!)
        mode: "proxy",

        // Bei mode "proxy": Adresse des eigenen Endpunkts
        proxyUrl: "/api/chat",

        // Bei mode "direct": Anthropic-API-Key.
        // Leer lassen und den Key stattdessen im Chatfenster eintragen –
        // dann liegt er nur lokal im Browser und nicht in dieser Datei.
        apiKey: "",

        // Verfügbare Modelle: claude-sonnet-5 (empfohlen),
        // claude-opus-5 (stärker), claude-haiku-4-5-20251001 (schnell/günstig)
        model: "claude-sonnet-5",

        maxTokens: 1024
    },


    /* ═══════════ Sprachein- und -ausgabe ═══════════ */

    voice: {
        // Sprache für Diktat und Vorlesen
        language: "de-DE",

        // Antworten automatisch vorlesen (auch im Chatfenster umschaltbar)
        speakByDefault: false,

        // Freisprechen: Nach dem Vorlesen automatisch wieder zuhören.
        // Bequem, verbraucht aber laufend Anfragen – deshalb standardmäßig aus.
        handsFree: false,

        // Diktiertes sofort abschicken (sonst landet es nur im Eingabefeld)
        autoSend: true,

        // Stimme: leer = automatisch passend zur Sprache.
        // Verfügbare Namen in der Browserkonsole:
        //   speechSynthesis.getVoices().map(v => v.name)
        voiceName: "",

        rate: 1.05,     // Sprechtempo (0.5–2)
        pitch: 1.0,     // Tonhöhe
        volume: 1.0     // Lautstärke
    },


    /* ═══════════ Live-Flugdaten ═══════════ */

    flights: {
        // "auto" = Live-Daten nutzen, wenn der Server sie liefert,
        //          sonst automatisch die Demo-Daten
        // "demo" = immer die Beispieldaten aus data/aircraft.json
        mode: "auto",

        // Endpunkt des eigenen Servers (server/server.mjs).
        // Der Anbieter (Flightradar24 oder OpenSky) wird DORT eingestellt –
        // über Umgebungsvariablen, damit keine Zugangsdaten im Browser landen.
        apiUrl: "/api/flights",

        // Wie oft neue Positionen geholt werden (Sekunden).
        // Achtung: Bei Flightradar24 kostet jeder Abruf Guthaben.
        refreshSeconds: 20,

        // Mindestabstand zwischen zwei Anfragen beim Kameraschwenken
        minRequestGapSeconds: 3,

        // Größter abgefragter Kartenausschnitt in Grad.
        // DAS ist die eigentliche Bremse: Auch in der Weltansicht wird
        // nur ein Kasten dieser Größe um den Blickpunkt abgefragt –
        // niemals die ganze Erde.
        maxSpanDegrees: 40,

        // Ab dieser Kamerahöhe werden gar keine Live-Daten mehr geholt
        maxHeightKm: 30000,

        // Obergrenze für gleichzeitig dargestellte Flugzeuge
        maxAircraft: 400,

        // Flugzeug entfernen, wenn es so lange nicht mehr geliefert wurde
        removeAfterSeconds: 75,

        // Quelle für den Demo-Betrieb
        demoUrl: "./data/aircraft.json"
    },


    /* ═══════════ Militärflüge (WEB-90) ═══════════ */

    // Eigener Layer, getrennt vom zivilen Verkehr oben: adsb.lol/v2/mil,
    // weltweit, kein Schlüssel nötig. Kein "mode"/demoUrl – ohne Server
    // bleibt der Layer einfach leer statt mit erfundenen Daten zu füllen.
    militaryFlights: {
        // Endpunkt des eigenen Servers (server/server.mjs)
        apiUrl: "/api/flights/military",

        // Wie oft neue Positionen geholt werden (Sekunden)
        refreshSeconds: 20,

        // Mindestabstand zwischen zwei Anfragen beim Kameraschwenken
        minRequestGapSeconds: 3,

        // Größter Kartenausschnitt in Grad, auf den die (weltweit
        // geholten) Daten clientseitig zugeschnitten werden
        maxSpanDegrees: 40,

        // Ab dieser Kamerahöhe werden gar keine Live-Daten mehr geholt
        maxHeightKm: 30000,

        // Flugzeug entfernen, wenn es so lange nicht mehr geliefert wurde
        removeAfterSeconds: 90
    },


    /* ═══════════ Live-Schiffsdaten (AIS) ═══════════ */

    ships: {
        // "auto" = Live-AIS-Daten nutzen, wenn der Server einen
        //          AISSTREAM_API_KEY hat, sonst automatisch die Demo-Daten
        // "demo" = immer die Beispieldaten aus data/ships.json
        mode: "auto",

        // Endpunkt des eigenen Servers (server/server.mjs). Der hält die
        // eigentliche WebSocket-Verbindung zu AISStream.io.
        apiUrl: "/api/ships",

        // Wie oft neue Positionen geholt werden (Sekunden)
        refreshSeconds: 15,

        // Mindestabstand zwischen zwei Anfragen beim Kameraschwenken
        minRequestGapSeconds: 3,

        // Größter abgefragter Kartenausschnitt in Grad
        maxSpanDegrees: 60,

        // Ab dieser Kamerahöhe werden gar keine Live-Daten mehr geholt
        maxHeightKm: 30000,

        // Obergrenze für gleichzeitig dargestellte Schiffe
        maxShips: 600,

        // Schiff entfernen, wenn es so lange nicht mehr gemeldet wurde
        // (AIS-Meldungen kommen unregelmäßig – deshalb großzügig)
        removeAfterSeconds: 1200,

        // Quelle für den Demo-Betrieb
        demoUrl: "./data/ships.json"
    },

    // ÖPNV (Busse, Bahnen, Fähren) über GTFS-Realtime – schlüsselfrei,
    // läuft immer live über den eigenen Server (Protobuf → JSON), siehe
    // server/dataProxies.mjs. Städte sind serverseitig festgelegt
    // (aktuell Boston/MBTA und Niederlande/OVapi); hier nur Abruftakt.
    transit: {
        apiUrl: "/api/transit",

        // Wie oft neue Fahrzeugpositionen geholt werden (Sekunden)
        refreshSeconds: 20,

        // Fahrzeug entfernen, wenn es so lange nicht mehr gemeldet wurde
        removeAfterSeconds: 90
    },


    /* ═══════════ Verkehr (WEB-93) ═══════════ */

    traffic: {
        // Läuft IMMER als Simulation auf einem Straßenraster, ganz ohne
        // Schlüssel – echte OSM-Straßengeometrie scheitert aus vielen
        // Sandbox-Umgebungen an einer IP-Sperre der Overpass API (siehe
        // docs/WEB-83-...), daher der prozedurale Ersatz.
        statusUrl: "/api/traffic/status",
        flowUrl: "/api/traffic/flow",

        // Ab dieser Kamerahöhe schaltet sich die Simulation ab (reine
        // Straßenebene, auf Weltansicht sinnlos und teuer)
        maxHeightKm: 8,

        // Größter abgefragter Kartenausschnitt in Grad
        maxSpanDegrees: 0.9
    },


    /* ═══════════ Satelliten, Erdbeben, Starts, Brände ═══════════ */

    satellites: {
        // "auto" = echte Bahndaten (TLE) über den Server, sonst Beispieldaten
        mode: "auto",
        // Welche CelesTrak-Gruppen geladen werden (ohne Starlink ergibt
        // das zusammen rund 830 Objekte, GEV-Maßstab). Die "*-debris"-
        // Gruppen sind Trümmerfelder aus ASAT-Tests und Kollisionen –
        // rötlich und kleiner dargestellt, ohne Label. Zum Ausblenden
        // einfach aus der Liste entfernen.
        groups: [
            "stations", "visual", "gps-ops", "glo-ops", "galileo", "geo",
            "cosmos-1408-debris", "fengyun-1c-debris",
            "iridium-33-debris", "cosmos-2251-debris"
        ],
        // Schalter für die Starlink-Dichte: fügt zusätzlich ~10.600
        // Starlink-Objekte an (gekappt auf maxStarlinkPerGroup), ohne
        // dass "groups" angefasst werden muss. Standard: aus, damit die
        // Szene nicht zugemüllt wird.
        dense: false,
        // Obergrenzen je Gruppenart. Reguläre Gruppen (Stationen, GPS,
        // Galileo, GLONASS, geostationär, sichtbar) sind real klein
        // genug (max. ~570 bei "geo"), um praktisch unbegrenzt zu
        // bleiben. Schrott- und Starlink-Gruppen brauchen eigene,
        // engere Deckel – sie liefern sonst hunderte bis zehntausende
        // Objekte und würden die Karte zumüllen.
        maxPerGroup: 2000,
        maxDebrisPerGroup: 60,
        maxStarlinkPerGroup: 1500
    },

    earthquakes: {
        minMagnitude: 2.5,      // schwächere Beben ausblenden
        refreshSeconds: 300
    },

    volcanoes: {
        // Ampel aus Smithsonian GVP + amtlichen USGS-Warnstufen.
        // Warnstufen werden im Tagesrhythmus herausgegeben, häufigeres
        // Abrufen bringt nichts. Ohne laufenden Server greift der Layer
        // auf data/volcanoes.json zurück.
        refreshSeconds: 3600,
        maxVolcanoes: 600       // aktive Vulkane werden zuerst gezeichnet
    },

    launches: {
        apiUrl: "/api/launches",
        refreshSeconds: 900
    },

    asteroids: {
        // Erdnahe Asteroiden der nächsten 7 Tage, NASA NeoWs. Läuft ohne
        // eigenen Key mit DEMO_KEY (serverseitig, siehe .env.example).
        apiUrl: "/api/asteroids",
        refreshSeconds: 3600    // NeoWs-Feed ändert sich nur täglich
    },

    comets: {
        // Kometen mit Bahnelementen, NASA JPL Small-Body Database.
        // Braucht keinen Schlüssel. Der Browser rechnet die Positionen
        // laufend aus den Bahnelementen – der Abruf liefert nur die
        // Elemente, die sich kaum ändern.
        apiUrl: "/api/comets",
        refreshSeconds: 86400   // einmal täglich genügt
    },

    deepSpace: {
        // Aktive Raumsonden (Voyager 1/2, New Horizons, JWST, Parker Solar
        // Probe, Juno) aus NASA/JPL Horizons – echte Ephemeriden, kein Key
        // nötig. Der Server cacht 6 h und holt ein 12-Stunden-Fenster im
        // Stundenraster, damit die Anzeige zwischen den Abrufen aktuell
        // bleibt; halbstündliches Nachladen genügt deshalb (WEB-79).
        apiUrl: "/api/deepspace",
        refreshSeconds: 1800
    },

    cyclones: {
        // Aktive tropische Wirbelstürme, NOAA National Hurricane Center.
        // Zuständig nur für Atlantik/Ost-/Zentralpazifik. Außerhalb der
        // Hurrikansaison (meist) leer – das zeigt die Sidebar klar an.
        apiUrl: "/api/storms",
        refreshSeconds: 1200    // 20 Min., siehe NHC-Aktualisierungsrhythmus
    },

    tsunamiAlerts: {
        // Tsunami-Warnungen, NOAA/NWS PTWC (Honolulu) + NTWC (Palmer, AK).
        // Warnmeldung statt Routine-Datenquelle, deshalb kürzeres Intervall.
        apiUrl: "/api/tsunami",
        refreshSeconds: 120
    },

    fires: {
        apiUrl: "/api/fires",
        refreshSeconds: 900,
        maxFires: 1500          // weltweit können es zehntausende sein
    },

    events: {
        // GDELT Project GEO 2.0 API – frei, kein Key. Server-Proxy, weil
        // GDELT keine CORS-Header sendet. GDELT selbst aktualisiert seine
        // Kartendaten alle 15 Minuten, öfter abfragen bringt nichts.
        apiUrl: "/api/events",
        refreshSeconds: 900,
        maxEvents: 800
    },

    news: {
        // Nachrichten-Layer: GDELT + RSS-Portale (+ Finnhub/Alpha Vantage mit
        // Key in .env). Der Server cacht je Quelle 10–15 Min., öfter als alle
        // 5 Min. nachzufragen bringt deshalb nichts.
        apiUrl: "/api/news",
        statusUrl: "/api/news/status",
        refreshSeconds: 300,
        maxHours: 168,          // so weit zurück lädt der Browser
        maxItems: 1000
    },

    // Zeitleisten-Replay: dieselben Quellen wie oben, nur über die
    // "history"-Endpunkte (7-/30-Tage-Feeds statt nur "aktuell")
    history: {
        defaultRangeDays: 7,
        fires: { apiUrl: "/api/fires/history", maxFires: 4000 },
        launches: { apiUrl: "/api/launches/history" }
    },

    radio: {
        // Radio Browser API – frei, kein Key. Die Mirrors rotieren per
        // DNS; "all.api.radio-browser.info" reicht als fester Einstieg.
        apiUrl: "https://all.api.radio-browser.info/json/stations/search",
        userAgent: "WorldViewer/1.0",
        limit: 300,           // Sender mit Geo-Koordinaten, nach Beliebtheit
        order: "votes"
    },

    aqi: {
        // Open-Meteo Air Quality API – frei, kein Key für nicht-kommerzielle
        // Nutzung. Städteliste liegt in data/aqi-locations.json; alle
        // Koordinaten werden in EINER Anfrage abgefragt (kommaseparierte
        // Listen). Aktualisiert sich stündlich, öfter abfragen bringt nichts.
        apiUrl: "https://air-quality-api.open-meteo.com/v1/air-quality",
        refreshSeconds: 1800
    },

    radiation: {
        // Safecast API – frei, CC0, kein Key, kein Account (WEB-154).
        // Läuft über /api/radiation: Safecast sendet CORS nur für
        // "safecast.org", ein direkter Browser-Abruf scheitert daher.
        // Der Server filtert ein 6-Stunden-Zeitfenster und cacht 10 Min.
        apiUrl: "/api/radiation",
        refreshSeconds: 600
    },

    weather: {
        // Open-Meteo Forecast API – dieselbe Quelle wie der AQI-Layer,
        // frei, kein Key für nicht-kommerzielle Nutzung. Städteliste liegt
        // in data/weather-locations.json, alle Koordinaten werden in EINER
        // Anfrage abgefragt (kommaseparierte Listen).
        apiUrl: "https://api.open-meteo.com/v1/forecast",
        refreshSeconds: 900
    },

    radar: {
        // RainViewer Weather Maps API – frei, kein Account/Key nötig, CORS
        // ist laut Doku gesetzt. Liefert Kachel-URLs für die Niederschlags-
        // radar-Animation der letzten ~2 Stunden (WEB-67). Fällt die API
        // aus, bleibt der Punkt-Wetter-Layer (weather, s.o.) unberührt.
        apiUrl: "https://api.rainviewer.com/public/weather-maps.json",
        refreshSeconds: 300,    // wie oft neue Zeitschritte nachgeladen werden
        frameIntervalMs: 700    // Abspielgeschwindigkeit beim Zeitschieberegler
    },

    goesClouds: {
        // NASA GIBS WMTS – frei, kein Key, CORS freigegeben (siehe
        // GoesCloudLayer.js). Kein apiUrl-Override vorgesehen: Layer-IDs
        // und Tile-Matrix-Set sind an das konkrete GIBS-Produkt gebunden.
        refreshSeconds: 600
    },

    heatmap: {
        // Pattern-of-Life-Heatmap: reine Weiterverarbeitung der bereits
        // geladenen Live-Positionen von Aircraft/Ships, keine neue Quelle.
        windowMinutes: 30,        // rollierendes Zeitfenster für Stichproben
        sampleIntervalSeconds: 15, // wie oft Positionen ins Fenster übernommen werden
        rebuildSeconds: 5,        // wie oft das Gitter neu gezeichnet wird
        gridCells: 24             // Gitterauflösung (Zellen je Achse)
    },

    spaceWeather: {
        // NOAA Space Weather Prediction Center – öffentliche US-Regierungsdaten
        // (public domain), kein Key, CORS gesetzt (per curl verifiziert, WEB-68).
        refreshSeconds: 600
    },

    bikeshare: {
        // General Bikeshare Feed Specification (GBFS) – offener Standard,
        // kein Key. Städteliste liegt in data/bikeshare-systems.json; nur
        // Systeme mit offenem CORS und ohne Anmeldung sind aufgenommen
        // (je Stadt per curl verifiziert, WEB-70). Stationsnamen/-koordinaten
        // werden einmalig geladen, nur die Verfügbarkeit wird regelmäßig
        // neu abgefragt – 60-120s laut GBFS-Spezifikationsempfehlung.
        refreshSeconds: 90
    },


    /* ═══════════ Kameras ═══════════ */

    cameras: {
        // Öffentliche Verkehrskamera-Kataloge (TfL London, Caltrans,
        // City of Austin) über den Server mitladen – mehrere hundert
        // Kameras, die sich selbst aktuell halten.
        usePublicCatalog: true,
        catalogUrl: "/api/cctv",

        // Viele Webcam-Betreiber sperren fremde Seiten aus (Hotlink-Schutz
        // oder fehlende CORS-Header). Läuft der mitgelieferte Server, holt
        // er das Bild stattdessen serverseitig und setzt einen passenden
        // Referer. Die App versucht immer ZUERST den direkten Weg und
        // schaltet nur bei einem Fehler automatisch auf den Proxy um.
        useProxy: true,
        proxyUrl: "/api/camera"
    },


    /* ═══════════ Allsky-Kameras ═══════════ */

    allsky: {
        // Allsky-Kameras zeigen mit einem Fisheye-Objektiv den kompletten
        // Himmel von Horizont zu Horizont. Die bekannten Standorte stehen
        // in data/allsky-cameras.json und laden immer.
        //
        // Zusätzlich melden mehrere hundert Betreiber ihre Kameras an die
        // öffentliche Allsky-Karte; die holt der Server nach. Auf false
        // setzen, wenn nur die gepflegten Standorte erscheinen sollen.
        usePublicCatalog: true,
        catalogUrl: "/api/allsky"
    },


    /* ═══════════ Kennzeichenleser (ALPR, WEB-99) ═══════════ */

    alpr: {
        // Standorte aus OSM/DeFlock, nur sichtbarer Ausschnitt, über den
        // Server zwischengespeichert (/api/alpr → Overpass API). Zeigt
        // AUSSCHLIESSLICH Standorte/Gerätetags, siehe server/dataProxies.mjs.
        refreshSeconds: 10,
        minRequestGapSeconds: 4,
        maxSpanDegrees: 2.5,   // größerer Kartenausschnitt → kein Abruf
        maxHeightKm: 250       // weiter herausgezoomt → kein Abruf
    },


    /* ═══════════ Objektbilder ═══════════ */

    images: {
        // Fotos von Wikipedia laden (sonst nur generierte Illustrationen)
        useWikipedia: true,
        // Sprachreihenfolge für die Bildsuche
        wikipediaLanguages: ["de", "en"],
        // Abbruch, wenn Wikipedia zu lange braucht (ms)
        timeoutMs: 6000
    },


    /* ═══════════ Simulation ═══════════ */

    simulation: {
        defaultSpeed: 10,       // Standard-Zeitraffer
        updateIntervalMs: 100   // Takt der Positionsberechnung
    }
};
