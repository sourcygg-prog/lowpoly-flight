# Low-Poly Flight

3D-Flugsimulator für den Browser mit Vite, TypeScript und Three.js. Optimiert für das iPad mit externer Tastatur und Touch, läuft auch am Desktop.

- Zwei Flugzeuge: F-15E Strike Eagle (Nachbrenner, hohe Rollrate) und Boeing 747 (schwer, lange Startstrecke, drehende Fans)
- Kontinent mit Alpen, Küsten, Flüssen, Seen und 5 Flughäfen
- Physik mit festem Zeitschritt: Auftrieb und Widerstand aus Fahrt, Anstellwinkel und Klappen, Strömungsabriss mit Buffet, Fahrwerksfederung, Bremsen, Bugradlenkung, Crash-Erkennung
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

## Modelle neu erzeugen

Benötigt Blender 4.2 LTS im `PATH`:

```bash
npm run assets
```

Das ruft `blender_scripts/build_all.py` auf. Es erzeugt `f15e.glb`, `b747.glb`, `world_map.glb`, `airports.json`, `terrain.json` und `terrain_height.bin` und prüft benannte Teile, Dreiecks-Budget und Flughafen-Daten.

| Skript | Ausgabe | Dreiecke |
|---|---|---|
| `generate_f15e.py` | `f15e.glb` | 2.404 |
| `generate_b747.py` | `b747.glb` | 4.336 |
| `generate_map.py` | `world_map.glb` + Flughafen- und Höhendaten | 47.829 |

## Aufbau

```
blender_scripts/   Blender-Generatoren (bpy) und Validierung
public/models/     exportierte Modelle und Kartendaten
src/engine/        Physik, Rendering, Kamera, Eingabe, Audio
src/ui/            HUD, Touch-Bedienung, Menü, Dialoge
```
