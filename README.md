# Low-Poly Flight

3D-Flugsimulator für den Browser mit Vite, TypeScript und Three.js. Optimiert für das iPad mit externer Tastatur und Touch, läuft auch am Desktop.

- Drei Flugzeuge: F-15E Strike Eagle (Nachbrenner, hohe Rollrate), Airbus A320 und Boeing 747-300 (schwer, lange Startstrecke). Lackierungen sind frei erfunden, keine echten Airline-Logos
- Karrieremodus: Frachtflüge, Passagierflüge, Überführungen, Schwerlast mit der 747 sowie Aufklärung und Tiefflug-Parcours mit der F-15E. Geld, Erfahrungspunkte und Ränge, Bonus für weiche Landungen. Der Fortschritt wird im Browser gespeichert
- Luftbilder: Über das Gelände wird das echte Orthofoto von Geobasis NRW gestreamt, je nach Entfernung in passender Auflösung (abschaltbar unter Settings → Aerial photos)
- 3D-Wälder aus den OSM-Waldflächen, Gebäude mit Fenstern, Gasometer Oberhausen und Tetraeder Bottrop als eigene Formen
- Echte Karte von Gelsenkirchen und dem Ruhrgebiet (72 × 72 km) aus OpenStreetMap-Daten und SRTM-Höhen, mit rund 135.000 Gebäuden
- 4 echte Flugplätze: Düsseldorf (EDDL), Dortmund (EDLW), Essen/Mülheim (EDLE), Schwarze Heide (EDLD), dazu ein Luftstart über Gelsenkirchen
- Physik mit festem Zeitschritt: Auftrieb und Widerstand aus Fahrt, Anstellwinkel und Klappen, Strömungsabriss mit Buffet, Fahrwerksfederung, Bremsen, Bugradlenkung
- Schadensmodell: Flugzeuge zerbrechen in einzelne Bauteile (Flügel, Leitwerk, Triebwerke, Rumpfsektionen, Fahrwerk), die als Wrackteile weiterfliegen
- Crash-Replay ohne HUD mit Zeitlupe beim Aufschlag, überspringbar per SKIP (unten rechts) oder Enter
- Startmenü mit Karriere, Freiflug und Multiplayer: private Server für bis zu 8 Spieler und eine Freundesliste
- Kollisionen zwischen Spielern in der Luft, mit teilegenauem Schaden
- Live-Chat mit den Kanälen GLOBAL und FRIENDS/GROUP, immer sichtbar und minimierbar
- HUD mit IAS, ALT, VSI, Kursband und künstlichem Horizont, dazu Kompass oben links, Auftragsliste oben rechts und ein Zielmarker in der Welt
- Cockpit-Ansicht (C) mit 3D-Cockpit: Bildschirme mit Live-Anzeigen, Schubhebel zum Ziehen, Fahrwerkshebel, Klappenhebel, Triebwerksschalter und Parkbremse zum Anklicken
- Echte Flughafenanlagen: Rollwege, Vorfeld mit Parkpositionen, Terminal mit Fluggastbrücken, Tower, Hangars, abgestellte Flugzeuge. Start an der Parkposition, eine blaue Linie zeigt den Weg zur Startbahn
- Prozeduraler Sound per Web Audio

Alle 3D-Modelle werden per Skript in Blender erzeugt (`blender_scripts/`). Die fertigen `.glb`-Dateien liegen bereits in `public/models/`.

## Starten

Voraussetzung: Node.js 20.19 oder neuer.

```bash
npm install
npm run dev
```

Vite zeigt zwei Adressen an:

```
➜  Local:   http://localhost:5173/
➜  Network: http://192.168.x.y:5173/
```

Die `Network`-Adresse in Safari auf dem iPad öffnen. iPad und Rechner müssen im selben WLAN sein. Fragt macOS nach eingehenden Verbindungen für Node, zulassen.

Produktions-Build: `npm run build`, danach `npm run preview` (Port 4173).

## Steuerung

| Taste | Funktion |
|---|---|
| W / ↑ | Nase runter (in den Einstellungen umkehrbar) |
| S / ↓ | Nase hoch |
| A / D, ← / → | Rollen |
| Q / E | Seitenruder, am Boden Bugradlenkung |
| Shift, + oder Bild↑ | Schub erhöhen |
| Ctrl, − oder Bild↓ | Schub verringern |
| F | Klappen 0° / 15° / 30° |
| B (halten) | Bremsen |
| I | Triebwerk starten / abstellen |
| G | Fahrwerk |
| . | Parkbremse |
| H | Alle Instrumente ein / aus (Standard: schmale Leiste unten) |
| C | Kamera: Verfolger / Cockpit / Orbit |
| N | Navigationsziel wechseln |
| R | Flug zurücksetzen (Karriere: Auftrag neu starten) |
| P / Esc | Pause und Einstellungen |

Touch: ein Finger auf der Szene schaut sich um, zwei Finger zoomen. Links der Schubregler (ab 85 % Nachbrenner bei der F-15E), rechts FLAPS, GEAR, ENG, CAM und BRK.

Pitch und Rollen gehen nur über die Tastatur, es gibt keinen virtuellen Steuerknüppel.

Erster Start: `I` drücken, Shift halten bis etwa 100 % Schub, bei etwa 150 kt `S` halten, nach dem Abheben `G`. Die 747 vorher mit `F` auf Klappen 15° stellen.

Hinweis: In Chrome unter Windows und Linux schließt Ctrl+W den Tab. Dort für den Schub besser `+` / `−` verwenden.

## Flugmodell

Lässt man den Knüppel los, hält das Flugzeug den aktuellen Steig- oder Sinkwinkel (Auto-Trim). In Bodennähe ist die Rotation begrenzt, damit das Heck nicht aufsetzt. Beides ist eine bewusste Vereinfachung für die Tastatursteuerung, eine echte 747 hat das nicht. Durch kräftiges Ziehen lässt sich jedes Flugzeug weiterhin überziehen.

## Karte

Die Karte ist ein 72 × 72 km großer Ausschnitt um Gelsenkirchen (Mittelpunkt 51,47° N, 7,19° O). Gelände, Bodentextur und Gebäude stammen aus echten Daten:

- **Gebäude, Straßen, Flächennutzung, Gewässer, Pisten:** OpenStreetMap. Google Maps lässt sich nicht verwenden, weil die Nutzungsbedingungen das Auslesen der Kartendaten verbieten und Google keine Gebäudegrundrisse als Rohdaten anbietet.
- **Höhen:** SRTM über die Mapzen Terrain Tiles (AWS Open Data), in Gelsenkirchen mit 150 m Raster, außen 600 m.

Innerhalb der Stadtgrenze von Gelsenkirchen sind fast alle Gebäude ab 30 m² mit echtem Grundriss und Satteldächern enthalten. Im Umland sind es nur größere oder hohe Gebäude, damit Download und Speicher für das iPad tragbar bleiben. Gebäude werden zur Laufzeit in drei Detailstufen und in Kacheln gebaut, mit einem festen Zeitbudget pro Frame. Gebäude sind solide: Wer hineinfliegt, crasht.

### Luftbilder und Wälder

Die Luftbilder kommen zur Laufzeit vom WMS-Dienst von Geobasis NRW (`nw_dop_rgb`, Lizenz Datenlizenz Deutschland Zero 2.0). Ein Quadtree lädt nahe Kacheln in bis zu etwa 0,3 m pro Pixel und ferne gröber; pro Qualitätsstufe gibt es ein festes Limit für Kacheln und Texturen. Ohne Internet oder wenn der Dienst nicht antwortet, bleibt die OSM-Bodentextur sichtbar. Der Dienst erlaubt den Abruf von GitHub Pages und anderen normalen Webseiten.

Die Waldmasken (`public/models/forest_near.png`, `forest_far.png`) werden aus den Bodentexturen erzeugt: `python blender_scripts/make_forest_mask.py`.

Den Datensatz neu erzeugen (Python 3 mit `pyosmium`, `shapely`, `numpy`, `Pillow`, dazu `osmium-tool`):

```bash
python3 blender_scripts/fetch_elevation.py <tile-cache-ordner>
```

```bash
python3 blender_scripts/osm_extract.py <ruhr.osm.pbf>
```

```bash
npm run assets
```

`ruhr.osm.pbf` ist ein OSM-Extrakt für die Box 6,66–7,72° O / 51,135–51,805° N, zum Beispiel aus den Regierungsbezirken Münster, Düsseldorf und Arnsberg mit `osmium merge` und `osmium extract` zusammengesetzt.

Kartendaten © OpenStreetMap-Mitwirkende, Lizenz ODbL. Höhendaten: SRTM über Mapzen Terrain Tiles.

## Multiplayer

Unter **MULTIPLAYER** im Home-Screen:

- **Callsign und Freundescode:** Jedes Gerät bekommt beim ersten Start einen festen Freundescode (`XXXXX-XXXXX`). Den gibst du an Freunde weiter.
- **Freunde:** Code eingeben, ADD FRIEND. Der andere sieht die Anfrage und muss sie annehmen. Danach siehst du, ob er online ist, solo fliegt oder auf einem Server ist.
- **Privater Server:** CREATE SERVER erzeugt einen 6-stelligen Server-Code. Freunde können direkt über JOIN in der Freundesliste beitreten oder werden mit INVITE eingeladen. Andere brauchen den Code. Der Host wählt den Startort, jeder wählt sein Flugzeug, dann FLY.
- **Synchronisation:** Die Flugzeuge der anderen werden mit 15 Updates pro Sekunde übertragen und geglättet dargestellt. Abgerissene Teile und Crashes werden übertragen, das Wrack zerfällt bei allen.

- **Kollisionen:** Sie gelten nur, wenn beide Flugzeuge in der Luft sind. Wer rollt, startet oder gelandet ist, fliegt durch andere hindurch, damit sich niemand auf der Piste gegenseitig zerstört.
  - Jedes Bauteil hat eine Bounding-Box. Getestet wird Box gegen Box (Separating-Axis-Test), mit Unterschritten pro Frame, damit schnelle Begegnungen nicht durchtunneln.
  - Ein Treffer an Flügel, Leitwerk oder Triebwerk reißt das Teil ab, und man fliegt beschädigt weiter. Ein Rumpftreffer zerlegt das Flugzeug.
  - Beide Seiten bekommen den Schaden. Wer die Kollision zuerst erkennt, meldet sie dem anderen.

Technik und Grenzen, ehrlich gesagt:

- **Kein eigener Spielserver:** Die Seite läuft auf GitHub Pages, das kann keinen Server betreiben. Der Multiplayer läuft deshalb peer-to-peer über WebRTC ([PeerJS](https://peerjs.com)). Der „private Server“ läuft im Browser des Hosts. Schließt der Host den Tab, ist der Server weg.
- **Öffentlicher Vermittlungsdienst:** Zum Verbinden wird der kostenlose PeerJS-Cloud-Dienst (`0.peerjs.com`) benutzt, dazu dessen TURN-Server, wenn eine direkte Verbindung nicht klappt. Dafür gibt es keine Verfügbarkeitsgarantie. Übertragen werden dort nur Codes, Callsigns und Verbindungsdaten.
- **Keine Konten:** Freundesliste und Code liegen im `localStorage` des Geräts. Auf einem anderen Gerät oder nach dem Löschen der Website-Daten fängt man neu an.
- **Keine Kollisionen:** Flugzeuge können nicht miteinander kollidieren.
- **Vertrauen in andere Spieler:** Jeder Browser rechnet seine eigene Physik und meldet seine Position. Eingehende Daten werden geprüft und begrenzt, aber nicht gegen Schummeln abgesichert.
- **Pause:** Auf einem Server läuft der eigene Flug weiter, während das Menü offen ist.

## Chat

Der Chat sitzt unten links neben dem Schubregler (im Hochformat zwischen Schubregler und Knöpfen). Er ist auf jedem Bildschirm sichtbar. **HIDE** minimiert ihn zu einem Knopf mit Zähler für neue Nachrichten. **T** öffnet ihn und setzt den Cursor ins Eingabefeld, **Enter** sendet, **Esc** verlässt das Feld. Während man tippt, steuert die Tastatur das Flugzeug nicht.

- **GLOBAL:** Ein öffentlicher Kanal für alle Spieler. Er läuft über öffentliche [Nostr](https://nostr.com)-Relays (`relay.damus.io`, `nos.lol`, `relay.primal.net`) als öffentlicher Kanal nach NIP-28.
  - Jedes Gerät signiert seine Nachrichten mit einem eigenen, zufälligen Schlüssel aus dem `localStorage`. Eingehende Signaturen werden geprüft.
  - Beim Start erscheinen die letzten 40 Nachrichten.
  - **Alles im globalen Kanal ist öffentlich und dauerhaft**: Jeder kann es lesen, auch außerhalb des Spiels. Gelöscht werden kann es nicht. Es gibt keine Moderation, nur eine Längenbegrenzung (200 Zeichen) und eine Bremse gegen schnelles Senden.
- **FRIENDS/GROUP:** Nachrichten gehen peer-to-peer an alle Freunde, die gerade online sind, und an alle Spieler auf dem eigenen Server. `FRD` und `SRV` zeigen, woher eine Nachricht kam. Diese Nachrichten werden nirgends gespeichert. Wer offline ist, verpasst sie.

## Schadensmodell

Beim Laden wird jedes Flugzeugmodell in Bauteile zerlegt. Die F-15E hat 12 Teile, die 747 hat 17. Jedes Teil hat eigene Kontaktpunkte, eine Festigkeit und einen Anteil an Auftrieb oder Schub.

- Berührt ein Teil Boden oder Gebäude härter, als es aushält, reißt es ab, zusammen mit allem, was daran hängt. Ein innerer 747-Flügel nimmt zum Beispiel den Außenflügel und beide Triebwerke mit.
- Fehlende Teile ändern das Flugverhalten:
  - Ein fehlender Flügel kostet Auftrieb und erzeugt ein Rollmoment.
  - Fehlendes Höhenleitwerk macht die Längsachse instabil.
  - Ohne Seitenleitwerk fehlt die Richtungsstabilität.
  - Fehlende Triebwerke kosten Schub und erzeugen ein Giermoment.
- Leichte Kontakte rutschen mit Reibung und Funken:
  - Bauchlandung mit eingefahrenem Fahrwerk.
  - Heck- oder Flügelspitzenkontakt.
- Bei einer harten Landung zwischen 8 und 12 m/s Sinkrate bricht das Fahrwerk weg. Darüber zerbricht das Flugzeug.
- Wasserung: langsam und flach bleibt das Flugzeug ganz, schnell oder steil zerbricht es.
- Deutlich über der Höchstgeschwindigkeit (VNE) reißen Leitwerk und Flügel ab (Flattern).
- Bei einem Aufschlag zerfällt das ganze Flugzeug.
  - Die Teile fliegen als einfache Starrkörper weiter, prallen ab, rutschen, kommen zur Ruhe oder versinken im Wasser.
  - Ruhende Teile kosten keine Rechenzeit mehr.
- Feuer, Rauch, Funken, Splitter und Gischt kommen aus vier Instanced Meshes, also vier Draw Calls. Auf `low` wird die Partikeldichte halbiert.

## Modelle neu erzeugen

Benötigt Blender 4.2 LTS im `PATH`:

```bash
npm run assets
```

Das ruft `blender_scripts/build_all.py` auf. Es erzeugt `f15e.glb`, `b747.glb`, `world_map.glb`, `airports.json`, `terrain.json` und `terrain_height.bin` und prüft benannte Teile, Dreiecks-Budget und Flughafen-Daten. Die Karte baut auf den vorbereiteten Daten in `blender_scripts/data/ruhr/` auf. Bodentexturen und Gebäude (`ground_*.jpg`, `buildings.*`) erzeugt `osm_extract.py`.

| Skript | Ausgabe | Dreiecke |
|---|---|---|
| `generate_f15e.py` | `f15e.glb` | 2.404 |
| `generate_b747.py` | `b747.glb` | 4.336 |
| `generate_map.py` | `world_map.glb` + Flughafen- und Höhendaten | 81.186 |

## Aufbau

```
blender_scripts/   Blender-Generatoren (bpy) und Validierung
public/models/     exportierte Modelle und Kartendaten
src/engine/        Physik, Schaden, Wrackteile, Effekte, Replay, Rendering, Kamera, Eingabe, Audio
src/net/           Multiplayer: Protokoll, Freunde, private Server (PeerJS)
src/ui/            Home-Screen, Multiplayer-Menü, HUD, Touch-Bedienung, Menü, Dialoge
```

## Neu (Dezember 2026)

- **Schlepper am Gate:** Beim Start an einem Stand fährst du zuerst den Flugzeugschlepper (W A S D) zum Bugfahrwerk, ziehst das Flugzeug aus der Parkposition und löst die Schleppstange mit **E**. Danach führen blaue Linie und Pfeile zur Startbahn. `SKIP PUSHBACK` macht das automatisch.
- **Multiplayer zu Fuß:** Auf einem Server spawnst du als Person neben deinem Flugzeug (W/S laufen, A/D drehen, Shift rennen). An der Tür (links hinter der Nase) **E**: dein eigenes Flugzeug = Kapitän, das eines Freundes = Co-Pilot.
- **Co-Pilot:** sitzt rechts im Cockpit des Freundes, bedient Fahrwerk (G), Klappen (F), Triebwerke (I) und Parkbremse (.) für den Piloten und hat eigene Aufgaben. Aussteigen mit E, wenn das Flugzeug steht.
- **Neues Hauptmenü** im Stil eines modernen Flugsimulators.
- **Crew Jobs im Multiplayer:** Als Kapitän auf einem Server **J** (oder Button `CREW JOBS`) drücken, wenn du am Boden stehst: drei Aufträge ab dem aktuellen Flughafen. Der Co-Pilot sieht die Schritte live mit, Geld und XP landen im Karriere-Profil.
- **SKIP TO RUNWAY:** stellt dich direkt auf die Startbahn, ausgerichtet zum Start.
