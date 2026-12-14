# Low-Poly Flight

3D-Flugsimulator für den Browser mit Vite, TypeScript und Three.js. Optimiert für das iPad mit externer Tastatur und Touch, läuft auch am Desktop.

- Zwei Flugzeuge: F-15E Strike Eagle (Nachbrenner, hohe Rollrate) und Boeing 747 (schwer, lange Startstrecke, drehende Fans)
- Echte Karte von Gelsenkirchen und dem Ruhrgebiet (72 × 72 km) aus OpenStreetMap-Daten und SRTM-Höhen, mit rund 135.000 Gebäuden
- 4 echte Flugplätze: Düsseldorf (EDDL), Dortmund (EDLW), Essen/Mülheim (EDLE), Schwarze Heide (EDLD), dazu ein Luftstart über Gelsenkirchen
- Physik mit festem Zeitschritt: Auftrieb und Widerstand aus Fahrt, Anstellwinkel und Klappen, Strömungsabriss mit Buffet, Fahrwerksfederung, Bremsen, Bugradlenkung
- Schadensmodell: Flugzeuge zerbrechen in einzelne Bauteile (Flügel, Leitwerk, Triebwerke, Rumpfsektionen, Fahrwerk), die als Wrackteile weiterfliegen
- HUD mit IAS, ALT, VSI, Kursband, künstlichem Horizont und Navigation zum nächsten Flughafen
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
| C | Kamera: Verfolger / Cockpit / Orbit |
| N | Navigationsziel wechseln |
| R | Flug zurücksetzen |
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
src/engine/        Physik, Rendering, Kamera, Eingabe, Audio
src/ui/            HUD, Touch-Bedienung, Menü, Dialoge
```
