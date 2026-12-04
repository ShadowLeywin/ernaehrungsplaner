# Datenmodell

Stand: Schema-Version 9 (App 1.0.0). Maßgeblich im Code: `js/logik/schema.js` und `js/db.js`.

## Grundsätze

- Alle Nutzerdaten liegen in der IndexedDB des Browsers, Datenbank `elan`.
- Ein Speicher (Object Store) je Entität, jeder Satz hat ein Schlüsselfeld.
- Mitgelieferte Zutaten sind eine Datei (`data/zutaten-basis.json`), nicht Teil der Datenbank. App-Updates können sie verbessern, ohne Nutzerdaten anzufassen.
- Nährwerte gelten immer je 100 g.
- Darstellung (hell/dunkel) liegt je Gerät im `localStorage` und gehört nicht ins Backup.

## Entitäten heute (Version 9)

| Speicher | Schlüssel | Felder | Index |
|---|---|---|---|
| `zutaten` | `id` | `name`, `marke`, `kategorie`, `quelle` (`eigen`, `off`), `quelleId`, `je100` (Nährwerte), `portionen` [{`name`, `gramm`}], `unvollstaendig`, `geaendert` | – |
| `eintraege` | `id` | `datum` (JJJJ-MM-TT), `slot`, `zutatId`, `name`, `marke`, `gramm`, `je100` (Kopie), `erstellt`; bei Rezepten zusätzlich `rezeptId` | `datum` |
| `tage` | `datum` | `tagestyp` (nur bei Abweichung vom Wochenplan), `supplements` (Kennungen der an diesem Tag genommenen) | – |
| `messungen` (ab 5) | `id` | `datum`, `art` (`gewicht`, `wasser`, `schlaf`, `schritte`, Körpermaße `mass:hals` … `mass:wade-rechts`, `mass:eigen1/2`, Körperwerte `ruhepuls`, `koerperfett`, `hrv` (ms, Tagesschnitt), Check-in `energie`, `stimmung`, `stress` (je 1 bis 5)), `wert`; freiwillig `erstellt` (Zeitpunkt der Eingabe, seit 15.11.2026) und `quelle` (`healthconnect` bei übernommenen Werten). Kennung `<art>\|<datum>` bei einem Wert je Tag, bei Wasser mit Zufallsteil. Neue Felder brauchen keine neue Schema-Version: Ältere Einträge ohne sie bleiben gültig | `datum` |
| `supplements` (ab 5) | `id` | `name`, `dosis` | – |
| `labor` (ab 6) | `id` | `name`, `wert`, `einheit`, `datum`, freiwillig `refMin`, `refMax`, `notiz` | – |
| `angebote` (ab 7) | `id` | `zutatId`, `zutatName`, `markt`, `preis`, `quelle` (`hand`, `datei`); freiwillig `menge`, `gueltigVon`, `gueltigBis`, `notiz` | – |
| `maerkte` (ab 9) | `id` | `osm:<typ>/<nummer>` aus OpenStreetMap oder `eigen:<uuid>`; `name`, freiwillig `marke` (Kette), `strasse`, `ort`, `lat`, `lon`, `quelle` (`osm`, `eigen`), `erstellt` | – |
| `preise` (ab 9) | `id` | Kennung `<zutatId>\|<marktId>` (ein Preis je Zutat und Markt); `zutatId`, `marktId`, `preis` (Euro je Packung), `packungGramm`, `datum` | – |
| `symptome` (ab 6) | `id` | `art`, `staerke` (1 bis 5), `datum`, freiwillig `zeit`, `notiz`; `eintragIds` (zugeordnete Tagebuch-Einträge) | `datum` |
| `einstellungen` | `schluessel` | `wert`; Schlüssel: `ziele`, `woche`, `slotAnteile` (Prozent je Slot, Summe 100), `gesundheit` (Wochenziel Gewicht, Wasser, Schlaf, Schritte), `referenzgruppe` (`geschlecht`, `alter`), `letztesBackup` | – |
| `plan` (ab 3) | `id` | wie `eintraege` (`datum`, `slot`, `zutatId`, `name`, `gramm`, `je100`, `rezeptId`), dazu `uebernommen`; freiwillig `gericht` (seit 03.12.2026: Name eines importierten Rezepts, das nicht gespeichert wurde und deshalb als Zutaten im Plan steht) | `datum` |
| `einkauf` (ab 3) | `id` | `zeitraum` (ab 8: `<von>..<bis>`, z. B. `2026-11-23..2026-11-29`; bis 7: `woche` = Datum des Montags); Häkchen: `schluessel`, `erledigt`, Kennung `<zeitraum>\|<zutatId>`; eigener Posten: `eigen`, `name`, `erledigt` | `zeitraum` (bis 7: `woche`) |
| `rezepte` (ab 2) | `id` | `name`, `portionen`, `zutaten` [{`zutatId`, `name`, `marke`, `gramm`, `je100` (Kopie)}], `schritte` [{`text`, `prinzip`}], `erstellt`, `geaendert`; freiwillig fürs Vorkochen: `gewichtGekocht`, `haltbarTage`, `einfrierbar` | – |
| `vorlieben` (ab 4) | `zutatId` | `mag` (J, R, K, N, S), `notiz` | – |

Kennungen: Basis-Zutaten `basis:<name>`, eigene `eigen:<uuid>`, Open Food Facts `off:<barcode>`. Ein Rezept erscheint im Tagebuch als `rezept:<id>`.

## Beziehungen

```
Zutat (Datei oder Speicher) 1 ── n Eintrag n ── 1 Tag (über datum)
Zutat n ── m Rezept (über rezepte.zutaten), Rezept 1 ── n Eintrag (über rezeptId)
Plan-Posten ── wird zu ── Eintrag (Kopie beim Übernehmen, Posten bekommt uebernommen = true)
Einkaufsliste = berechnet aus Plan-Posten eines Zeitraums (Woche, Monat, frei, höchstens 62 Tage); gespeichert sind nur Häkchen und eigene Posten je Zeitraum
Zutat 1 ── n Angebot (über zutatId); abgelaufene Angebote bleiben gespeichert, werden aber nicht mehr gezeigt
Markt 1 ── n gemerkter Preis (über marktId); Angebot ── Markt über den Namen der Kette (`passtZuMarkt`) oder freiwillig `marktId`
Preis eines Postens = günstigstes gültiges Angebot des Markts mit Packungsgröße, sonst gemerkter Preis, sonst unbekannt (`js/logik/preise.js`)
Symptom n ── m Eintrag (über symptome.eintragIds); gelöschte Einträge fallen in der Anzeige still weg
Tagestyp (gym | calisthenics | rest) ── Ziel (in einstellungen.ziele)
Wochentag ── Tagestyp (in einstellungen.woche), Tag kann abweichen
```

**Roh oder gekocht?** Ohne `gewichtGekocht` gilt das Rohgewicht der Zutaten. Mit `gewichtGekocht` rechnen Portion und Werte je 100 g mit dem Gewicht nach dem Kochen; die Einkaufsliste rechnet von dort auf Rohware zurück.

**Wie rechnet ein Rezept?** `rezeptWerte()` in `js/logik/rezepte.js` summiert die Zutaten und teilt durch die Portionen. Für das Tagebuch wird das Rezept wie eine Zutat verpackt (`rezeptAlsZutat()`): Werte je 100 g plus eine Portion in Gramm.

**Warum speichert ein Eintrag eine Kopie der Nährwerte?** Wer eine Zutat später ändert oder löscht, verändert sonst rückwirkend alte Tage. Mit der Kopie bleibt die Vergangenheit stabil. Preis: etwas mehr Speicher je Eintrag.

## Feste Listen im Code

| Liste | Ort | Inhalt |
|---|---|---|
| Nährstoffe | `js/logik/naehrwerte.js` | 8 Makro-Felder, 22 Mikronährstoffe mit Einheit (Achtung: Omega-3 in g, EPA + DHA in mg) |
| Slots | `js/logik/ziele.js` | 6 Mahlzeiten mit Anteil am Tagesziel |
| Tagestypen | `js/logik/ziele.js` | Gym, Calisthenics, Rest |
| Arten von Messungen | `js/logik/gesundheit.js` | Gewicht, Wasser, Schlaf, Schritte, fünf Körpermaße; je mit Einheit und Grenzen |
| Kategorien | `js/logik/zutat.js` | 11 Zutaten-Kategorien |

## Schema-Version und Migration

- `SCHEMA_VERSION` ist eine ganze Zahl. Sie ist zugleich die Versionsnummer der IndexedDB.
- `MIGRATIONEN` in `js/db.js` enthält eine Funktion je Version. Beim Öffnen laufen nur die fehlenden Schritte (`oldVersion` bis `SCHEMA_VERSION`).
- Bestehende Migrationen werden nie geändert, nur neue angehängt.
- Jedes Backup trägt `schemaVersion`. Ältere Backups hebt `BACKUP_MIGRATIONEN` in `js/logik/backup.js` Schritt für Schritt an. Neuere Backups lehnt die App ab.
- Ein Test prüft, dass es genau eine Migration je Version gibt.

**Ablauf einer Schemaänderung:** `SCHEMA_VERSION` erhöhen → Migration anhängen → Backup-Migration ergänzen → diese Datei nachziehen → Test mit einem Backup der alten Version.

## Migration 7 → 8 (23.11.2026)

Die Einkaufsliste galt je Woche, ab 8 je Zeitraum. `migriereEinkaufSatz` (`js/logik/zeitraum.js`) macht aus `woche: '2026-11-09'` den Zeitraum `2026-11-09..2026-11-15`; Häkchen bekommen die Kennung `<zeitraum>|<zutatId>`, eigene Posten behalten ihre. Dieselbe Funktion läuft in der Datenbank (`MIGRATIONEN[7]` in `js/db.js`) und für alte Backups (`BACKUP_MIGRATIONEN[7]`). Plan-Posten ändern sich nicht. Geprüft von `test/zeitraum.test.js` und im Browsertest „Migration 7 → 8“.

## Migration 8 → 9 (23.11.2026)

Neue, leere Speicher `maerkte` und `preise`; nichts Bestehendes ändert sich. Alte Backups bekommen zwei leere Listen (`BACKUP_MIGRATIONEN[8]`).

## Backup-Format

```json
{ "app": "elan", "schemaVersion": 9, "erstelltAm": "2026-11-13T10:00:00.000Z",
  "daten": { "zutaten": [], "eintraege": [], "tage": [], "einstellungen": [], "rezepte": [], "plan": [], "einkauf": [], "vorlieben": [], "messungen": [], "supplements": [], "labor": [], "symptome": [], "angebote": [] } }
```

Einspielen ersetzt alle Speicher in einer einzigen Transaktion. Bricht sie ab, bleibt der alte Stand vollständig.

## Geplante Entitäten

| Modul | Speicher (geplant) | Kernfelder | Ab Version |
|---|---|---|---|
| 1 Zutaten | `zutaten` (vorhanden) | zusätzlich Quelle `usda`, `bls` | – |
| 2 Rezepte | `rezepte` (vorhanden seit 2) | siehe Meal-Prep | – |
| 3 Tagebuch | `eintraege`, `tage` (vorhanden) | offen: Datei `data/referenzwerte.json` (keine Nutzerdaten) | – |
| 4 Wochenplan, Einkaufsliste, Meal-Prep | `plan`, `einkauf` (seit 3), Felder an `rezepte` | offen: gekochte Chargen mit Restportionen | – |
| 6 Mag-Liste | `vorlieben` (vorhanden seit 4) | – | – |
| 5 Angebote | `angebote` (vorhanden seit 7) | Format der Datei: `docs/ANGEBOTE-FORMAT.md` | – |
| 7 Health (tägliche Werte) | `messungen`, `supplements` (vorhanden seit 5) | – | – |
| 7 Laborwerte, Symptome | `labor`, `symptome` (vorhanden seit 6) | – | – |
| 8 Import | kein eigener Speicher | erzeugt `rezepte` und `zutaten` | – |
| 9 Export | kein eigener Speicher | liest alle Speicher | – |

Health-Speicher brauchen keine Sonderbehandlung im Backup: neue Speicher kommen in `STORES` und sind damit automatisch enthalten.

## Annahmen [A]

- [A] Mag-Liste als eigener Speicher statt als Feld an der Zutat, weil Basis-Zutaten nicht in der Datenbank liegen.
- [A] Haltbarkeit: Als Kochtag gilt der erste Tag, an dem ein Rezept im Plan steht. Einen eigenen Kochtag kann man noch nicht eintragen.
- [A] Eine gemeinsame Tabelle `messungen` für Gewicht, Maße, Schlaf, Wasser und Schritte reicht; Laborwerte brauchen wegen des Referenzbereichs einen eigenen Speicher.
- [A] Die Versionsnummern in der Spalte „Ab Version“ sind Planwerte und können sich verschieben.

## Quellen (mit Datum)

- Code dieses Repos, Stand 13.11.2026: `js/logik/schema.js`, `js/db.js`, `js/logik/backup.js`.

## Einstellungen ohne eigenen Speicher (seit 15.11.2026)

- `wasserMengen`: drei ganze Zahlen in ml für die Wasser-Knöpfe (Start 250, 500, 750).
- `massNamen`: Namen der eigenen Maße, z. B. `{ "mass:eigen1": "Unterbauch" }`.
- `ringe`: sichtbare Ringe auf „Heute“.
- Gerätebezogen in `localStorage`: `elan.hc.automatisch`, `elan.hc.zuletzt` (Health Connect), `elan.vibration`, `elan.thema`, `elan.darstellung`.
- `masseSichtbar`: Liste der Maß-Kacheln unter „Fortschritt“ (Start: alle).
- `erinnerungen`: `{ wasser: { an, zeiten: ['10:00', …] }, supplements: { an, zeit }, checkin: { an, zeit } }`, geprüft von `bereinigeErinnerungen` (`js/logik/erinnerungen.js`). Geplant werden die Benachrichtigungen auf dem Handy; nach dem Einspielen eines Backups erst wieder, wenn man die Seite „Erinnerungen“ ändert.
- Speicher `tage`: freiwillig `tagestypQuelle` = `eigen` (selbst gewählt, auch „wie im Plan“) oder `healthconnect` (aus einem Training). Eigene Wahl wird nie überschrieben.
- Speicher `eintraege`: freiwillig `schnell: true` (seit 15.11.2026) für „Schnell eintragen“. Solche Einträge haben keine `zutatId`; `gramm` ist 100 und `je100` enthält die Werte der Portion (`kcal`, freiwillig `protein`, `kh`, `fett`), damit alle Summen ohne Sonderfall rechnen. Keine neue Schema-Version nötig.
- `unterwegs` (Einstellung, seit 15.11.2026): Liste der Gerichte für den Unterwegs-Rechner, `[{ id, restaurant, name, kcal, protein?, kh?, fett? }]` mit Werten je Stück. `id` = Restaurant und Name in Kleinbuchstaben (`gerichtId`). Geprüft von `bereinigeGerichte` (`js/logik/unterwegs.js`). Eingetragen wird eine Bestellung als Schnell-Einträge (`schnell: true`, Restaurant als `marke`).
- `unterwegsStand` (Einstellung, seit 15.11.2026): Stand (`JJJJ-MM-TT`) der zuletzt eingemischten Ketten-Liste `data/unterwegs-ketten.json`. Ist die mitgelieferte Liste neuer, mischt Elan sie beim Öffnen von „Unterwegs“ ein (`mischeKetten`); eigene Gerichte bleiben, gleiche Ketten-Gerichte bekommen neue Werte.
- `vorlagen` (Einstellung, seit 23.11.2026): „Meine Mahlzeiten“, `[{ id, name, teile: [{ name, marke, gramm, je100, zutatId?, rezeptId?, schnell? }] }]`, höchstens 50, neueste zuerst. Teile ohne Datum, Mahlzeit und Kennung (`js/logik/vorlagen.js`).
- `unterwegsFavoriten` (Einstellung, seit 23.11.2026): Kennungen der Unterwegs-Gerichte mit Stern (`gerichtId`).
- `unterwegsAus` (Einstellung, seit 23.11.2026): Namen der ausgeblendeten Restaurants.
- `zutatFavoriten` (Einstellung, seit 23.11.2026): Kennungen der Zutaten mit Stern, neueste zuerst, höchstens 200 (`bereinigeFavoriten` in `js/logik/zutatenbank.js`).
- `portionenExtra` (Einstellung, seit 23.11.2026): selbst angelegte Portionen für mitgelieferte Zutaten, `{ zutatId: [{ name, gramm }] }`, höchstens 10 je Zutat. Eigene Zutaten speichern Portionen direkt an der Zutat. `alleZutaten` und `holeZutat` mischen sie ein (`mitExtraPortionen`).
- `planAnsicht` (`woche` oder `monat`), `einkaufMarkt` (Kennung des Markts für Preise), `prospekt` (zuletzt geladene Angebotsdatei Version 2: `quelle`, `stand`, `links`, `artikel`), alle seit 23.11.2026.
- `tagestypen` (Einstellung, seit 23.11.2026): `[{ id, name }]`, 1 bis 5, Name höchstens 16 Zeichen (`bereinigeTagestypen` in `js/logik/ziele.js`). Ohne Einstellung: Gym, Calisthenics, Rest. Kennungen bleiben beim Umbenennen; `ziele`, `woche` und `tage.tagestyp` verweisen auf sie. Ungültige Verweise fallen auf den ersten Typ zurück.
- `immerDa` (Einstellung, seit 03.12.2026): Kennungen von Zutaten, die Léon immer zu Hause hat. Sie gelten in jeder Einkaufsliste als erledigt, ohne Satz je Zeitraum (`erledigtMitImmerDa` in `js/logik/vorrat.js`). Ein Satz im Speicher `einkauf` mit `erledigt: false` öffnet eine solche Zutat nur für diesen Zeitraum wieder.
- `gaenge` (Einstellung, seit 04.12.2026): `{ <marktId> | 'standard': [Kategorie-Kennungen] }`, Reihenfolge der Gänge für die Einkaufsliste. Ohne Eintrag für den gewählten Markt gilt `standard`, ohne den die Reihenfolge aus `KATEGORIEN`. Unbekannte Kennungen fallen weg, fehlende hängen hinten an (`bereinigeGaenge` in `js/logik/gaenge.js`).
