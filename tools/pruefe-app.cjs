// Spielt die App im Handy-Emulator durch und prüft die Abnahmekriterien: node tools/pruefe-app.cjs
// Braucht Playwright (in der Claude-Cloud-Session vorhanden). Startet selbst einen lokalen Server.
// Open Food Facts wird NICHT angefragt: die Antwort kommt aus test/daten/off-suche.json.
// Bilder landen im Ordner aus der Umgebungsvariable BILDER (ohne Angabe: keine Bilder).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const { starte } = require('./server.cjs');

const PORT = 8137;
const URL_APP = `http://127.0.0.1:${PORT}/`;
const BILDER = process.env.BILDER;
const OFF_BEISPIEL = fs.readFileSync(path.resolve(__dirname, '..', 'test', 'daten', 'off-suche.json'), 'utf8');

let SCHEMA_VERSION; // wird beim Start aus js/logik/schema.js gelesen, damit der Test nicht bei jeder Schemaänderung angepasst werden muss

const ergebnisse = [];
const pruefe = (kriterium, ok, beleg = '') => { ergebnisse.push({ kriterium, ok: Boolean(ok), beleg: String(beleg) }); };
const bild = async (seite, name, ganz = true) => { if (BILDER) await seite.screenshot({ path: path.join(BILDER, `${name}.png`), fullPage: ganz }); };

async function neueSeite(browser, { einrichtung = false, ...optionen } = {}) {
  const kontext = await browser.newContext({ ...devices['Galaxy S9+'], locale: 'de-DE', timezoneId: 'Europe/Berlin', acceptDownloads: true, ...optionen });
  // Die Ersteinrichtung hat einen eigenen Lauf; alle anderen Läufe starten wie ein eingerichtetes Gerät
  if (!einrichtung) await kontext.addInitScript(() => { try { localStorage.setItem('elan.eingerichtet', '1'); } catch { /* egal */ } });
  const seite = await kontext.newPage();
  const fehler = [];
  const fremd = new Set();
  seite.on('console', (m) => { if (m.type() === 'error') fehler.push(m.text()); });
  seite.on('pageerror', (e) => fehler.push(`Ausnahme: ${e.message}`));
  seite.on('request', (r) => { const host = new URL(r.url()).hostname; if (host !== '127.0.0.1') fremd.add(host); });
  await seite.route('https://world.openfoodfacts.org/**', (route) => route.fulfill({ contentType: 'application/json', body: OFF_BEISPIEL }));
  return { kontext, seite, fehler, fremd };
}

async function trageEin(seite, slot, begriff, gramm) {
  await seite.getByRole('button', { name: `Zu ${slot} hinzufügen` }).click();
  await seite.locator('dialog input[type=search]').fill(begriff);
  const zeile = seite.locator('dialog .zeilen .zeile').first();
  const name = (await zeile.locator('.zeile-name').innerText()).split('\n')[0];
  await zeile.click();
  await seite.locator('#f-gramm').fill(String(gramm));
  await seite.getByRole('button', { name: 'Eintragen' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  return name;
}

async function hauptlauf(browser) {
  const { kontext, seite, fehler, fremd } = await neueSeite(browser);
  const start = Date.now();
  await seite.goto(URL_APP, { waitUntil: 'networkidle' });
  await seite.locator('h1').waitFor();
  pruefe('App lädt, Startseite ist das Tagebuch', (await seite.locator('h1').innerText()) === 'Heute', `h1 „${await seite.locator('h1').innerText()}“ nach ${Date.now() - start} ms`);
  pruefe('Sechs Slots sichtbar', (await seite.locator('.slot').count()) === 6, (await seite.locator('.slot h2').allInnerTexts()).join(', '));
  pruefe('Tagesscheibe hat sechs Segmente', (await seite.locator('.scheibe .segment').count()) === 6);
  await bild(seite, '01-heute-leer');

  /* Blatt: Standard-Design, Ring-Kacheln, Plus-Knopf */
  const darstellung = await seite.evaluate(() => `${document.documentElement.dataset.thema}/${document.documentElement.dataset.modus}`);
  pruefe('Standard-Design ist Blatt, dunkel', darstellung === 'blatt/dunkel', darstellung);
  await seite.locator('.kachel.makro-wasser').click();
  await seite.locator('.kachel.makro-wasser .kachel-wert', { hasText: '250 ml' }).waitFor();
  await seite.getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('.kachel.makro-wasser .kachel-wert', { hasText: /^0 ml$/ }).waitFor();
  pruefe('Wasser-Ring zählt mit einem Tipp, Rückgängig nimmt es zurück', (await seite.locator('.kacheln .kachel').count()) === 6, `${await seite.locator('.kacheln .kachel').count()} Kacheln, Wasser wieder ${await seite.locator('.kachel.makro-wasser .kachel-wert').innerText()}`);
  await seite.getByRole('button', { name: 'Essen erfassen' }).click();
  await seite.locator('dialog .zeilen .zeile').first().click();
  const vorbelegt = await seite.locator('#f-slot').inputValue();
  const erwartet = await seite.evaluate(() => { const h = new Date().getHours(); return h < 10 ? 'fruehstueck' : h < 12 ? 'morgensnack' : h < 15 ? 'mittag' : h < 18 ? 'nachmittagssnack' : h < 21 ? 'abend' : 'abendsnack'; });
  pruefe('Plus-Knopf öffnet das Eintragen mit der Mahlzeit zur Uhrzeit', vorbelegt === erwartet, `vorbelegt ${vorbelegt}, erwartet ${erwartet}`);
  await seite.keyboard.press('Escape');
  await seite.locator('dialog').waitFor({ state: 'detached' });

  // Plus-Knopf: hängt am Bildschirm, nicht an der Seite; kleine Gegenbewegungen holen ihn nicht zurück;
  // am Seitenende ist er da und verdeckt nichts
  const fabZustand = async (y) => {
    await seite.evaluate((z) => window.scrollTo(0, z), y);
    await seite.waitForTimeout(120);
    return seite.evaluate(() => {
      const f = document.querySelector('.fab');
      return { weg: f.classList.contains('weg'), abstand: Math.round(innerHeight - f.getBoundingClientRect().bottom) };
    });
  };
  await seite.waitForTimeout(500); // Seitenübergang abwarten
  const fabOben = await fabZustand(0);
  const fabRunter = await fabZustand(500);
  const fabZittern = await fabZustand(480);
  const fabHoch = await fabZustand(400);
  const fabEnde = await fabZustand(100000);
  const ueberdeckt = await seite.evaluate(() => {
    const f = document.querySelector('.fab').getBoundingClientRect();
    return [...document.querySelectorAll('.seite > :not(.fab)')].filter((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > f.top && r.top < f.bottom && r.right > f.left && r.left < f.right; }).map((e) => e.className || e.tagName);
  });
  pruefe('Plus-Knopf: fest über der Leiste, ruhig beim Scrollen, am Ende ohne zu verdecken',
    fabOben.abstand === fabEnde.abstand && fabHoch.abstand === fabOben.abstand && !fabOben.weg && fabRunter.weg && fabZittern.weg && !fabHoch.weg && !fabEnde.weg && ueberdeckt.length === 0,
    `Abstand unten (sichtbar) ${fabOben.abstand}/${fabHoch.abstand}/${fabEnde.abstand} px; oben ${fabOben.weg ? 'weg' : 'da'}, runter ${fabRunter.weg ? 'weg' : 'da'}, 20 px zurück ${fabZittern.weg ? 'weg' : 'da'}, 100 px hoch ${fabHoch.weg ? 'weg' : 'da'}, Ende ${fabEnde.weg ? 'weg' : 'da'}; verdeckt: ${ueberdeckt.join(', ') || 'nichts'}`);
  await seite.evaluate(() => window.scrollTo(0, 0));

  /* Tagebuch */
  const name = await trageEin(seite, 'Frühstück', 'hafer', 80);
  const eintrag = seite.locator('#slot-fruehstueck .eintrag');
  pruefe('Eintrag anlegen', (await eintrag.count()) === 1, `${name}: ${(await eintrag.innerText()).replace(/\n/g, ' | ')}`);
  const kcalText = await seite.locator('.kcal-zeile').innerText();
  pruefe('Tagessumme rechnet mit', !kcalText.startsWith('0 von'), kcalText);
  await trageEin(seite, 'Mittagessen', 'reis', 200);
  await trageEin(seite, 'Mittagessen', 'hähnchen', 150);

  await seite.reload({ waitUntil: 'networkidle' });
  pruefe('Einträge überleben ein Neuladen (IndexedDB)', (await seite.locator('.eintrag').count()) === 3, `${await seite.locator('.eintrag').count()} Einträge`);

  await eintrag.click();
  await seite.locator('#f-gramm').fill('100');
  await seite.locator('dialog').getByRole('button', { name: 'Speichern', exact: true }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  pruefe('Eintrag ändern', (await eintrag.locator('.eintrag-menge').innerText()) === '100 g', await eintrag.locator('.eintrag-menge').innerText());

  await eintrag.click();
  await seite.locator('#f-gramm').fill('abc');
  await seite.locator('dialog').getByRole('button', { name: 'Speichern', exact: true }).click();
  pruefe('Ungültige Menge wird abgelehnt', (await seite.locator('#f-gramm-fehler').innerText()).length > 0, await seite.locator('#f-gramm-fehler').innerText());
  await seite.getByRole('button', { name: 'Löschen' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  const nachLoeschen = await seite.locator('.eintrag').count();
  await seite.getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('#slot-fruehstueck .eintrag').waitFor();
  pruefe('Eintrag löschen und zurückholen', nachLoeschen === 2 && (await seite.locator('.eintrag').count()) === 3, `nach Löschen ${nachLoeschen}, nach Rückgängig ${await seite.locator('.eintrag').count()}`);

  const vorher = await seite.locator('.kcal-zeile').innerText();
  const gedrueckt = await seite.locator('[aria-label=Tagestyp] .wahl-knopf[aria-pressed=true]').innerText();
  await seite.locator('[aria-label=Tagestyp] .wahl-knopf[aria-pressed=false]').last().click();
  await seite.waitForFunction((alt) => document.querySelector('.kcal-zeile')?.textContent !== alt, vorher);
  pruefe('Tagestyp wechseln ändert das Ziel', true, `${gedrueckt}: ${vorher} → ${await seite.locator('[aria-label=Tagestyp] .wahl-knopf[aria-pressed=true]').innerText()}: ${await seite.locator('.kcal-zeile').innerText()}`);
  await bild(seite, '02-heute-gefuellt');

  await seite.getByRole('link', { name: 'Einen Tag zurück' }).click();
  await seite.locator('h1', { hasText: 'Gestern' }).waitFor();
  pruefe('Blättern auf einen anderen Tag', (await seite.locator('.eintrag').count()) === 0, `${await seite.locator('h1').innerText()}, ${await seite.locator('.eintrag').count()} Einträge`);
  await seite.getByRole('link', { name: 'Zu heute' }).click();
  await seite.locator('h1', { hasText: 'Heute' }).waitFor();

  /* Zutaten */
  await seite.goto(`${URL_APP}#/zutaten`);
  await seite.locator('.zeilen .zeile').first().waitFor();
  const alle = await seite.locator('.zeilen .zeile').count();
  await seite.locator('input[type=search]').fill('kase');
  const kaese = await seite.locator('.zeilen .zeile-name').allInnerTexts();
  pruefe('Zutatensuche findet ohne Umlaut', kaese.length > 0 && kaese.length < alle && kaese.some((t) => t.includes('Käse') || t.includes('käse')), `${alle} Zutaten gesamt, „kase“ → ${kaese.length} Treffer, z. B. ${kaese[0].split('\n')[0]}`);
  await bild(seite, '03-zutaten-suche');

  await seite.locator('input[type=search]').fill('skyr');
  await seite.getByRole('button', { name: /bei Open Food Facts suchen/ }).click();
  await seite.getByRole('button', { name: 'Übernehmen' }).first().waitFor();
  const treffer = await seite.getByRole('button', { name: 'Übernehmen' }).count();
  await seite.getByRole('button', { name: 'Übernehmen' }).first().click();
  await seite.getByRole('link', { name: 'Gespeichert' }).waitFor();
  pruefe('Online-Suche (Beispieldaten) und Übernehmen', treffer === 2, `${treffer} brauchbare von 4 Produkten, 1 übernommen`);

  await seite.locator('.zeilen a.zeile').first().click();
  await seite.locator('table.naehrwerte').waitFor();
  pruefe('Detail zeigt Nährwerte je 100 g', (await seite.locator('table.naehrwerte tr').count()) >= 4, `${await seite.locator('h1').innerText()}: ${await seite.locator('table.naehrwerte tr').count()} Zeilen`);

  await seite.goto(`${URL_APP}#/zutaten/neu`);
  await seite.getByRole('button', { name: 'Zutat speichern' }).click();
  const pflicht = await seite.locator('.fehlertext').allInnerTexts();
  pruefe('Leeres Formular zeigt Pflichtfehler', pflicht.length === 2, pflicht.join(' | '));
  await seite.locator('#f-name').fill('Testriegel');
  await seite.locator('#f-kcal').fill('412');
  await seite.locator('#f-protein').fill('20,5');
  await seite.locator('#f-kh').fill('45');
  await seite.locator('#f-fett').fill('15');
  await seite.locator('#f-portionName').fill('Riegel');
  await seite.locator('#f-portionGramm').fill('35');
  await bild(seite, '04-zutat-formular');
  await seite.getByRole('button', { name: 'Zutat speichern' }).click();
  await seite.locator('h1', { hasText: 'Testriegel' }).waitFor();
  pruefe('Eigene Zutat anlegen', (await seite.locator('table.naehrwerte').innerText()).includes('20,5'), 'Testriegel mit 20,5 g Eiweiß gespeichert');
  await seite.getByRole('link', { name: 'Bearbeiten' }).click();
  await seite.locator('#f-kcal').fill('400');
  await seite.getByRole('button', { name: 'Zutat speichern' }).click();
  await seite.locator('table.naehrwerte').waitFor();
  pruefe('Eigene Zutat ändern', (await seite.locator('table.naehrwerte').innerText()).includes('400 kcal'), 'Energie 412 → 400 kcal');

  await seite.goto(`${URL_APP}#/heute`);
  await seite.getByRole('button', { name: 'Zu Abendsnack hinzufügen' }).click();
  const zuletzt = await seite.locator('dialog .zwischentitel').first().innerText();
  await seite.locator('dialog input[type=search]').fill('testriegel');
  await seite.locator('dialog .zeilen .zeile').first().click();
  await seite.getByRole('button', { name: /1 Riegel/ }).click();
  const menge = await seite.locator('#f-gramm').inputValue();
  await seite.getByRole('button', { name: 'Eintragen' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.getByRole('button', { name: 'Zu Morgensnack hinzufügen' }).click();
  const schnell = seite.locator('dialog .chip.schnell').first();
  const schnellText = await schnell.innerText();
  const vorherAnzahl = await seite.locator('#slot-morgensnack .eintrag').count();
  await schnell.click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.locator('#slot-morgensnack .eintrag').first().waitFor();
  const meldung = await seite.locator('.hinweis span').innerText();
  await seite.getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('#slot-morgensnack .eintrag').waitFor({ state: 'detached' });
  pruefe('Zuletzt Gegessenes mit einem Tipp eintragen, mit Rückgängig', vorherAnzahl === 0 && /^\+ [\d,]+ g$/.test(schnellText) && meldung.includes('eingetragen'), `„${schnellText}“ → „${meldung}“ → Rückgängig entfernt den Eintrag`);
  pruefe('Eigene Zutat mit Portion eintragen', menge === '35' && (await seite.locator('#slot-abendsnack .eintrag-kcal').innerText()) === '140 kcal', `Liste zeigt „${zuletzt}“, 1 Riegel = ${menge} g = ${await seite.locator('#slot-abendsnack .eintrag-kcal').innerText()}`);

  /* Ziele */
  await seite.getByRole('link', { name: 'Mehr', exact: true }).click();
  await seite.locator('.menuepunkt').first().waitFor();
  const menue = await seite.locator('.menuekarte-titel').allInnerTexts();
  const standZiele = await seite.locator('#menue-ziele small').innerText();
  const standDarstellung = await seite.locator('#menue-darstellung small').innerText();
  await seite.getByRole('link', { name: /Ziele je Tagestyp/ }).click();
  await seite.locator('#f-ziel-kcal').waitFor();
  pruefe('Mehr: Karten mit Überblick, jede Zeile zeigt den aktuellen Stand', menue.length === 5 && menue[0].toLowerCase().startsWith('dabei seit') && standZiele === '2.300 bis 2.700 kcal je Tag' && standDarstellung === 'Blatt · Dunkel · Vibration an' && seite.url().endsWith('#/mehr/ziele'),
    `Karten: ${menue.join(', ')}; Ziele „${standZiele}“, Darstellung „${standDarstellung}“`);
  await seite.getByRole('link', { name: 'Zurück zu Mehr' }).waitFor();
  await seite.goto(`${URL_APP}#/mehr/datenschutz`);
  await seite.locator('.datenschutz h2').first().waitFor();
  const datenschutz = await seite.locator('.datenschutz').innerText();
  pruefe('Datenschutz in der App: nennt Health Connect und dass nichts das Gerät verlässt', datenschutz.includes('Health Connect') && datenschutz.includes('Nirgendwohin'), datenschutz.slice(0, 80).replace(/\n/g, ' '));
  await seite.goto(`${URL_APP}#/mehr/ziele`);
  await seite.locator('#f-ziel-kcal').waitFor();
  await seite.locator('#f-ziel-kcal').fill('3000');
  await seite.locator('#f-ziel-kcal').blur();
  const warnung = await seite.locator('.unterseite .merkzettel').first().innerText().catch(() => '');
  await seite.getByRole('button', { name: 'Ziele speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Ziele gespeichert' }).waitFor();
  pruefe('Ziel ändern, Hinweis bei unpassenden Makros', warnung.includes('weniger'), warnung);
  await bild(seite, '05-mehr');

  /* Backup */
  await seite.goto(`${URL_APP}#/mehr/backup`);
  await seite.getByRole('button', { name: 'Backup speichern' }).waitFor();
  const [download] = await Promise.all([seite.waitForEvent('download'), seite.getByRole('button', { name: 'Backup speichern' }).click()]);
  const datei = path.join(os.tmpdir(), `elan-test-${Date.now()}.json`);
  await download.saveAs(datei);
  const backup = JSON.parse(fs.readFileSync(datei, 'utf8'));
  pruefe('Backup speichern', backup.app === 'elan' && backup.schemaVersion === SCHEMA_VERSION && Array.isArray(backup.daten.rezepte) && backup.daten.eintraege.length === 4 && backup.daten.zutaten.length === 2,
    `${download.suggestedFilename()}: ${backup.daten.eintraege.length} Einträge, ${backup.daten.zutaten.length} Zutaten, ${backup.daten.einstellungen.length} Einstellungen`);

  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('#slot-abendsnack .eintrag').click();
  await seite.getByRole('button', { name: 'Löschen' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.goto(`${URL_APP}#/mehr/backup`);
  await seite.locator('#f-backup-datei').setInputFiles(datei);
  const rueckfrage = await seite.locator('dialog p').innerText();
  // Sicherheitsnetz: vor dem Ersetzen landen die jetzigen Daten (3 Einträge) als eigene Datei
  const [sicherung] = await Promise.all([seite.waitForEvent('download'), seite.getByRole('button', { name: 'Sichern und ersetzen' }).click()]);
  const sicherungsDatei = path.join(os.tmpdir(), `elan-test-vor-${Date.now()}.json`);
  await sicherung.saveAs(sicherungsDatei);
  const sicherungInhalt = JSON.parse(fs.readFileSync(sicherungsDatei, 'utf8'));
  fs.rmSync(sicherungsDatei);
  await seite.locator('.hinweis', { hasText: 'Backup eingespielt' }).waitFor();
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.eintrag').first().waitFor();
  pruefe('Backup einspielen stellt den Stand wieder her; vorher Sicherung der jetzigen Daten; Rückfrage nennt Märkte und Preise',
    (await seite.locator('.eintrag').count()) === 4 && /vor-einspielen/.test(sicherung.suggestedFilename()) && sicherungInhalt.daten.eintraege.length === 3 && /Märkte: 0/.test(rueckfrage) && /gemerkte Preise/.test(rueckfrage),
    `Rückfrage: „${rueckfrage}“ → ${await seite.locator('.eintrag').count()} Einträge; Sicherung ${sicherung.suggestedFilename()} mit ${sicherungInhalt.daten.eintraege.length} Einträgen`);

  fs.writeFileSync(datei, '{"app":"fremd","schemaVersion":1,"daten":{}}');
  await seite.goto(`${URL_APP}#/mehr/backup`);
  await seite.locator('#f-backup-datei').setInputFiles(datei);
  const ablehnung = await seite.locator('dialog p').innerText();
  await seite.getByRole('button', { name: 'Verstanden' }).click();
  pruefe('Fremde Datei wird abgelehnt, Daten bleiben', ablehnung.includes('nicht aus dieser App'), ablehnung);
  fs.rmSync(datei);

  /* Alle Nährwerte, Wochenschnitt, Kopieren, Anteile */
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.eintrag').first().waitFor();
  await seite.locator('.alle-naehrwerte summary').click();
  const zeilenTag = await seite.locator('.alle-naehrwerte tr').count();
  const tagText = await seite.locator('.alle-naehrwerte').innerText();
  pruefe('Alle Nährwerte des Tages, Lücken sind gekennzeichnet', zeilenTag > 15 && tagText.includes('Vitamin C') && tagText.includes('mind.'), `${zeilenTag} Zeilen, z. B. ${tagText.match(/Vitamin C\s+[^\n]+/)?.[0].replace(/\s+/g, ' ')}`);
  await seite.getByRole('button', { name: 'Wochenschnitt' }).click();
  await seite.locator('.alle-naehrwerte .klein', { hasText: 'Schnitt je Tag' }).waitFor();
  const ohneGruppe = await seite.locator('.alle-naehrwerte').innerText();
  await seite.goto(`${URL_APP}#/mehr/referenz`);
  await seite.locator('#f-ref-geschlecht').selectOption('w');
  await seite.locator('#f-ref-alter').selectOption('25');
  await seite.locator('.hinweis', { hasText: 'Referenzgruppe gespeichert' }).waitFor();
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.alle-naehrwerte summary').waitFor();
  if ((await seite.locator('.alle-naehrwerte').getAttribute('open')) === null) await seite.locator('.alle-naehrwerte summary').click();
  await seite.getByRole('button', { name: 'Wochenschnitt' }).click();
  const vitC = (await seite.locator('.alle-naehrwerte tr', { hasText: 'Vitamin C' }).innerText()).replace(/\s+/g, ' ');
  const anteile = await seite.locator('.alle-naehrwerte td.anteil').count();
  pruefe('Referenzwerte: ohne Gruppe ein Hinweis, mit Gruppe Prozent je Nährstoff', ohneGruppe.includes('Referenzgruppe wählen') && /Vitamin C .* \d+ %/.test(vitC) && anteile > 20,
    `Gruppe Frau 25–50: „${vitC}“, ${anteile} Zeilen mit Anteil`);
  pruefe('Wochenschnitt über Tage mit Einträgen', (await seite.locator('.alle-naehrwerte').getAttribute('open')) !== null, (await seite.locator('.alle-naehrwerte .klein').first().innerText()));
  await bild(seite, '10-alle-naehrwerte');
  await seite.getByRole('button', { name: 'Dieser Tag' }).click();
  await seite.locator('.alle-naehrwerte summary').click();

  const heuteAnzahl = await seite.locator('.eintrag').count();
  await seite.getByRole('link', { name: 'Einen Tag weiter' }).click();
  await seite.locator('h1', { hasText: 'Morgen' }).waitFor();
  const chip = seite.locator('#slot-fruehstueck .wie-vortag');
  const chipText = await chip.innerText();
  await chip.click();
  await seite.locator('#slot-fruehstueck .eintrag').waitFor();
  pruefe('Leere Mahlzeit: „Wie am Vortag“ übernimmt die Einträge', (await seite.locator('#slot-fruehstueck .eintrag').count()) === 1, chipText);

  await seite.getByRole('link', { name: 'Zu heute' }).click();
  await seite.locator('h1', { hasText: 'Heute' }).waitFor();
  await seite.getByRole('button', { name: 'Diesen Tag kopieren' }).click();
  const zielTag = await seite.locator('#f-kopierziel').inputValue();
  await seite.getByRole('button', { name: 'Kopieren', exact: true }).click();
  const kopiert = await seite.locator('.hinweis span').innerText();
  await seite.getByRole('button', { name: 'Hingehen' }).click();
  await seite.locator('h1', { hasText: 'Morgen' }).waitFor();
  await seite.locator('.eintrag').first().waitFor();
  pruefe('Ganzen Tag kopieren', (await seite.locator('.eintrag').count()) === heuteAnzahl + 1, `Ziel ${zielTag}: „${kopiert}“ → ${await seite.locator('.eintrag').count()} Einträge (1 war schon da)`);

  await seite.goto(`${URL_APP}#/mehr/mahlzeiten`);
  await seite.locator('#f-anteil-morgensnack').fill('0');
  const zuWenig = await seite.locator('#anteile-stand').innerText();
  await seite.getByRole('button', { name: 'Anteile speichern' }).click();
  const nichtGespeichert = (await seite.locator('.hinweis', { hasText: 'Anteile gespeichert' }).count()) === 0;
  await seite.locator('#f-anteil-fruehstueck').fill('33');
  await seite.getByRole('button', { name: 'Anteile speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Anteile gespeichert' }).waitFor();
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.eintrag').first().waitFor();
  const segmenteJetzt = await seite.locator('.scheibe .segment').count();
  const snack = await seite.locator('#slot-morgensnack .slot-stand').innerText();
  pruefe('Anteile der Mahlzeiten einstellbar, Summe 100 % wird erzwungen', nichtGespeichert && zuWenig.includes('fehlen 8') && segmenteJetzt === 5 && snack === '0 kcal',
    `„${zuWenig}“ → nicht gespeichert; nach Korrektur ${segmenteJetzt} Segmente, Morgensnack zeigt „${snack}“`);

  /* Layout */
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.eintrag').first().waitFor();
  const breiten = [];
  const unsinn = [];
  for (const [route, warteAuf] of [['heute', '.eintrag'], ['zutaten', '.zeilen .zeile'], ['zutaten/neu', '#f-name'], ['zutaten/basis%3Aapfel', 'table.naehrwerte'], ['mehr', '.menuepunkt'], ['mehr/coach', '.unterseite'], ['mehr/ueber', '.funktionen'], ['mehr/neu', '.neuigkeiten']]) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator(warteAuf).first().waitFor();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    breiten.push({ route, ...b });
    const text = await seite.locator('body').innerText();
    if (/\b(null|undefined|NaN)\b/.test(text)) unsinn.push(`${route}: „${text.match(/.{0,25}\b(null|undefined|NaN)\b.{0,10}/s)[0].replace(/\n/g, ' ')}“`);
  }
  pruefe('Kein „null“, „undefined“ oder „NaN“ im sichtbaren Text', unsinn.length === 0, unsinn.join(' | ') || 'fünf Seiten abgesucht');
  pruefe('Kein seitliches Rollen auf allen Seiten', breiten.every((b) => b.inhalt <= b.fenster), breiten.map((b) => `${b.route} ${b.inhalt}/${b.fenster} px`).join(', '));
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.eintrag').first().waitFor();
  const klein = await seite.evaluate(() => [...document.querySelectorAll('button, a, select, input')]
    .filter((e) => e.offsetParent && !e.closest('svg'))
    .map((e) => ({ t: (e.getAttribute('aria-label') || e.textContent || e.name).trim().slice(0, 20), h: Math.round(e.getBoundingClientRect().height) }))
    .filter((e) => e.h < 40));
  pruefe('Tippflächen mindestens 40 px hoch', klein.length === 0, klein.length ? JSON.stringify(klein) : 'alle sichtbaren Bedienelemente auf „Heute“');

  pruefe('Keine Konsolenfehler', fehler.length === 0, fehler.length ? fehler.slice(0, 3).join(' | ') : '0 Fehler im gesamten Durchlauf');
  pruefe('Kein fremder Server außer Open Food Facts auf Knopfdruck', [...fremd].every((h) => h === 'world.openfoodfacts.org'), [...fremd].join(', ') || 'keiner');
  await kontext.close();
}

async function offlineLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}?sw=1`, { waitUntil: 'networkidle' });
  const sw = await seite.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const namen = await caches.keys();
    const eintraege = namen.length ? (await (await caches.open(namen[0])).keys()).length : 0;
    return { zustand: reg.active?.state, namen, eintraege };
  });
  const erwartet = [...fs.readFileSync(path.resolve(__dirname, '..', 'sw.js'), 'utf8').matchAll(/^\s*'(\.\/[^']*)',$/gm)].length;
  pruefe('Service Worker aktiv, Cache vollständig', sw.eintraege === erwartet && sw.namen.length === 1, `${sw.namen.join()} mit ${sw.eintraege} von ${erwartet} Dateien, Zustand ${sw.zustand}`);

  const manifest = await seite.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
  const icons = await Promise.all(manifest.icons.map(async (i) => (await kontext.request.get(new URL(i.src, URL_APP).href)).status()));
  pruefe('Manifest gültig, Icons erreichbar', manifest.display === 'standalone' && icons.every((s) => s === 200), `„${manifest.name}“, ${manifest.display}, Icons ${icons.join('/')}`);

  await seite.reload({ waitUntil: 'networkidle' }); // jetzt steuert der Service Worker die Seite
  await kontext.setOffline(true);
  await seite.reload({ waitUntil: 'load' });
  await seite.locator('h1').waitFor();
  const offlineSichtbar = await seite.locator('#offline').isVisible();
  await trageEin(seite, 'Abendessen', 'apfel', 170);
  await seite.goto(`${URL_APP}#/zutaten`);
  await seite.locator('.zeilen .zeile').first().waitFor();
  const anzahl = await seite.locator('.zeilen .zeile').count();
  pruefe('Ohne Netz: App startet aus dem Cache, Eintragen und Zutatenliste gehen', offlineSichtbar && anzahl > 150, `Hinweis „offline“ sichtbar, ${anzahl} Zutaten, 1 Eintrag angelegt`);

  await seite.locator('input[type=search]').fill('skyr');
  await seite.unroute('https://world.openfoodfacts.org/**');
  await seite.getByRole('button', { name: /bei Open Food Facts suchen/ }).click();
  await seite.locator('.online .fehlertext').waitFor();
  pruefe('Ohne Netz: Online-Suche meldet sich verständlich', true, await seite.locator('.online .fehlertext').innerText());
  // Der Browser meldet den fehlgeschlagenen Abruf selbst in der Konsole; das ist hier erwartet.
  const echte = fehler.filter((f) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(f));
  pruefe('Offline-Lauf ohne unerwartete Konsolenfehler', echte.length === 0, echte.join(' | ') || '0 unerwartete Fehler');
  await kontext.close();
}

async function dunkelLauf(browser) {
  const { kontext, seite } = await neueSeite(browser, { colorScheme: 'dark' });
  await seite.goto(URL_APP, { waitUntil: 'networkidle' });
  await trageEin(seite, 'Frühstück', 'banane', 120);
  await trageEin(seite, 'Mittagessen', 'nudeln', 250);
  const modus = await seite.evaluate(() => document.documentElement.dataset.modus);
  pruefe('Dunkle Darstellung folgt dem System', modus === 'dunkel', `data-modus="${modus}"`);
  await bild(seite, '06-heute-dunkel');
  await seite.getByRole('button', { name: 'Zu Abendessen hinzufügen' }).click();
  await seite.locator('dialog input[type=search]').fill('lachs');
  await seite.locator('dialog .zeilen .zeile').first().click();
  await seite.locator('#f-gramm').fill('150');
  await bild(seite, '07-blatt-menge', false);
  await seite.keyboard.press('Escape');
  await seite.locator('dialog').waitFor({ state: 'detached' });

  // Doppeltipp auf „Eintragen“ legt nur einen Eintrag an
  await seite.getByRole('button', { name: 'Zu Abendessen hinzufügen' }).click();
  await seite.locator('dialog input[type=search]').fill('lachs');
  await seite.locator('dialog .zeilen .zeile').first().click();
  await seite.locator('#f-gramm').fill('150');
  await seite.getByRole('button', { name: 'Eintragen', exact: true }).dblclick();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.waitForTimeout(300);
  const abend = await seite.locator('#slot-abend .eintrag').count();
  pruefe('Stabil: Doppeltipp auf „Eintragen“ legt nur einen Eintrag an', abend === 1, `${abend} Eintrag/Einträge im Abendessen`);

  // Über dem Ziel: 12 × 250 ml = 3.000 ml bei 2.500 ml Ziel, die zweite Runde zeigt 20 %
  for (let i = 0; i < 12; i++) await seite.locator('.kachel.makro-wasser').click();
  await seite.locator('.kachel.makro-wasser .kachel-wert', { hasText: '3.000 ml' }).waitFor();
  const gefeiert = await seite.locator('.kachel.makro-wasser.gefeiert').count();
  pruefe('Ziel-Feier: Wasser-Ring leuchtet auf, sobald er voll wird', gefeiert === 1, `${gefeiert} gefeierte Kachel nach 2.500 ml`);
  const runde2 = await seite.locator('.kachel.makro-wasser .ring-runde2').getAttribute('stroke-dasharray');
  pruefe('Ring über 100 %: zweite Runde zeigt den Überschuss', runde2 === '20.0 100', `Wasser 3.000 von 2.500 ml, zweite Runde „${runde2}“`);

  // Übergänge: Richtung beim Seitenwechsel, Ruhe beim Neuzeichnen, offene Blätter schließen beim Seitenwechsel
  await seite.goto(`${URL_APP}#/woche`);
  await seite.locator('.seite-woche').waitFor();
  const klasseWoche = await seite.locator('.seite').getAttribute('class');
  await seite.getByRole('button', { name: 'Für Montag einplanen' }).click();
  await seite.locator('dialog').waitFor();
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.seite-heute').waitFor();
  const offeneBlaetter = await seite.locator('dialog').count();
  const klasseHeute = await seite.locator('.seite').getAttribute('class');
  await seite.locator('.kachel.makro-wasser').click();
  await seite.getByRole('button', { name: 'Rückgängig' }).click();
  await trageEin(seite, 'Frühstück', 'banane', 100);
  await seite.waitForTimeout(200);
  const klasseNachSpeichern = await seite.locator('.seite').getAttribute('class');
  pruefe('Übergänge: Seite gleitet in Richtung der Leiste, Speichern bleibt ruhig, Blatt schließt beim Seitenwechsel',
    klasseWoche.includes('richtung-vor') && klasseHeute.includes('richtung-zurueck') && !klasseNachSpeichern.includes('einblenden') && offeneBlaetter === 0,
    `Woche: ${klasseWoche}; Heute: ${klasseHeute}; nach Speichern: ${klasseNachSpeichern}; offene Blätter nach Wechsel: ${offeneBlaetter}`);

  // Ringe abwählen: Fett und „Alle Nährwerte“ aus, Heute zeigt 4 Kacheln als 2 × 2
  await seite.goto(`${URL_APP}#/mehr/ziele`);
  await seite.locator('#ring-fett').uncheck();
  await seite.locator('#ring-alle').uncheck();
  await seite.waitForFunction(async () => ((await (await import('./js/speicher.js')).einstellung('ringe')) ?? []).length === 4);
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.kacheln').waitFor();
  const kachelStand = await seite.locator('.kacheln').evaluate((k) => `${k.children.length} Kacheln, Spalten ${k.style.getPropertyValue('--spalten')}, ${[...k.children].map((c) => c.className.match(/makro-(\w+)/)?.[1] ?? 'alle').join(',')}`);
  pruefe('Ringe abwählbar: Auswahl gilt auf „Heute“, 4 Kacheln als 2 × 2', kachelStand === '4 Kacheln, Spalten 2, protein,kh,ballaststoffe,wasser', kachelStand);

  // Das erste Design bleibt wählbar und wirkt sofort
  await seite.goto(`${URL_APP}#/mehr/darstellung`);
  // Wie ein Mensch: die Zeile antippen; der versteckte Radioknopf dahinter wird gewählt
  await seite.locator('label.auswahl', { hasText: 'Zitrus' }).click();
  await seite.locator('label.auswahl', { hasText: /^Hell/ }).click();
  await seite.getByRole('radio', { name: /^Hell/ }).waitFor({ state: 'attached' });
  const gewaehlt = await seite.evaluate(() => [...document.querySelectorAll('input[type=radio]:checked')].map((r) => r.value).join(','));
  pruefe('Darstellung: Häkchen-Liste wählt Design und Modus', gewaehlt === 'zitrus,hell', gewaehlt);
  const zitrus = await seite.evaluate(() => `${document.documentElement.dataset.thema}/${document.documentElement.dataset.modus}/${getComputedStyle(document.body).fontFamily.split(',')[0]}/${localStorage.getItem('elan.thema')}`);
  pruefe('Darstellung: Zitrus hell wählbar, mit eigener Schrift, bleibt gespeichert', zitrus.startsWith('zitrus/hell/') && zitrus.includes('Bricolage') && zitrus.endsWith('/zitrus'), zitrus);
  await kontext.close();
}

async function rezeptLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/rezepte`, { waitUntil: 'networkidle' });
  pruefe('Rezepte: leere Liste lädt zum Anlegen ein', (await seite.locator('.leer').innerText()).includes('Noch kein Rezept'), await seite.locator('.leer').innerText());

  await seite.getByRole('link', { name: 'Neues Rezept' }).click();
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  const pflicht = await seite.locator('.fehlertext').allInnerTexts();
  pruefe('Rezept: leeres Formular zeigt Pflichtfehler', pflicht.length === 2, pflicht.join(' | '));

  await seite.locator('#f-name').fill('Testchili');
  for (const [begriff, menge] of [['bohnen', '800'], ['reis', '400']]) {
    await seite.getByRole('button', { name: 'Zutat hinzufügen' }).click();
    await seite.locator('dialog input[type=search]').fill(begriff);
    await seite.locator('dialog .zeilen .zeile').first().click();
    await seite.locator('dialog').waitFor({ state: 'detached' });
    await seite.locator('.gramm-eingabe').last().fill(menge);
  }
  const summe = await seite.locator('#rezept-summe').innerText();
  await seite.locator('#f-schritt-0').fill('Alles 20 Minuten köcheln.');
  await seite.locator('#f-prinzip-0').fill('Lange Hitze macht Hülsenfrüchte weich.');
  await seite.getByRole('button', { name: 'Schritt hinzufügen' }).click();
  await seite.locator('#f-schritt-1').fill('Abschmecken.');
  await bild(seite, '08-rezept-formular');
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  await seite.locator('h1', { hasText: 'Testchili' }).waitFor();
  const held = await seite.locator('.rezept-held').evaluate((e) => ({ symbol: e.textContent, farbe: e.style.getPropertyValue('--bild-farbe'), versteckt: e.getAttribute('aria-hidden') }));
  pruefe('Rezept: Bildfläche mit Symbol und Farbton, für Screenreader ausgeblendet', held.symbol.length > 0 && held.farbe.startsWith('var(--') && held.versteckt === 'true', `${held.symbol} auf ${held.farbe}`);
  const kcalText = await seite.locator('table.naehrwerte td').first().innerText();
  const kcalPortion = Number(kcalText.replace(/[^\d]/g, ''));
  pruefe('Rezept anlegen: Zutaten, Portionen, Schritte mit Prinzip', (await seite.locator('.schritte > li').count()) === 2 && (await seite.locator('.prinzip').count()) === 1 && kcalPortion > 0,
    `Formular: „${summe}“ → Detail: ${kcalText} je Portion, 2 Schritte, 1 Prinzip`);
  await bild(seite, '09-rezept-detail');

  await seite.getByRole('button', { name: 'Portion eintragen' }).click();
  const portionGramm = await seite.locator('#f-gramm').inputValue();
  await seite.getByRole('button', { name: 'Für heute eintragen' }).click();
  await seite.getByRole('button', { name: 'Zum Tagebuch' }).click();
  await seite.locator('.eintrag').first().waitFor();
  const eintrag = (await seite.locator('.eintrag').first().innerText()).replace(/\n/g, ' | ');
  const kcalEintrag = Number((await seite.locator('.eintrag-kcal').first().innerText()).replace(/[^\d]/g, ''));
  pruefe('Eine Portion landet im Tagebuch mit den Werten des Rezepts', Math.abs(kcalEintrag - kcalPortion) <= 1 && eintrag.includes('Rezept'), `${portionGramm} g vorbelegt → ${eintrag}`);

  await seite.getByRole('button', { name: 'Zu Abendsnack hinzufügen' }).click();
  await seite.locator('dialog input[type=search]').fill('testchili');
  const marke = await seite.locator('dialog .zeilen .zeile small').first().innerText();
  await seite.locator('dialog .zeilen .zeile').first().click();
  await seite.getByRole('button', { name: /½ Portion/ }).click();
  await seite.getByRole('button', { name: 'Eintragen', exact: true }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  // Gezielt die halbe Portion: Je nach Uhrzeit landet auch die Portion von der Rezeptseite im Abendsnack
  const abendsnack = await seite.locator('#slot-abendsnack .eintrag').allInnerTexts();
  const halbeZeile = seite.locator('#slot-abendsnack .eintrag').filter({ has: seite.locator('.eintrag-menge', { hasText: /^150 g$/ }) });
  const halb = Number((await halbeZeile.locator('.eintrag-kcal').innerText()).replace(/[^\d]/g, ''));
  pruefe('Rezept ist im Tagebuch suchbar, halbe Portion möglich', marke === 'Rezept' && Math.abs(halb * 2 - kcalPortion) <= 2, `Kennzeichnung „${marke}“, ½ Portion = ${halb} kcal; Abendsnack: ${abendsnack.map((t) => t.replace(/\n/g, ' ')).join(' / ')}`);

  await seite.goto(`${URL_APP}#/rezepte`);
  await seite.locator('.zeilen a.zeile').first().click();
  await seite.getByRole('link', { name: 'Bearbeiten' }).click();
  await seite.locator('#f-portionen').fill('2');
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  await seite.locator('table.naehrwerte').waitFor();
  const doppelt = Number((await seite.locator('table.naehrwerte td').first().innerText()).replace(/[^\d]/g, ''));
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.eintrag').first().waitFor();
  const alt = Number((await seite.locator('.eintrag-kcal').first().innerText()).replace(/[^\d]/g, ''));
  pruefe('Rezept ändern: neue Werte im Rezept, alte Einträge bleiben stabil', Math.abs(doppelt - kcalPortion * 2) <= 2 && alt === kcalEintrag, `je Portion ${kcalPortion} → ${doppelt} kcal, alter Eintrag weiter ${alt} kcal`);

  await seite.goto(`${URL_APP}#/rezepte`);
  await seite.locator('.zeilen a.zeile').first().click();
  await seite.getByRole('button', { name: 'Löschen' }).click();
  await seite.locator('dialog').getByRole('button', { name: 'Löschen' }).click();
  await seite.locator('.leer').waitFor();
  await seite.getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('.zeilen a.zeile').waitFor();
  pruefe('Rezept löschen und zurückholen', (await seite.locator('.zeilen a.zeile').count()) === 1, 'nach Rückgängig wieder 1 Rezept');

  const id = (await seite.locator('.zeilen a.zeile').getAttribute('href')).split('/').pop();
  const mass = [];
  const unsinn = [];
  for (const [route, warteAuf] of [['rezepte', '.zeilen'], [`rezepte/${id}`, '.schritte'], [`rezepte/${id}/bearbeiten`, '#f-schritt-0'], ['rezepte/neu', '#f-name']]) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator(warteAuf).first().waitFor();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    mass.push(`${route.replace(id, '…')} ${b.inhalt}/${b.fenster}`);
    if (b.inhalt > b.fenster) unsinn.push(`${route} zu breit`);
    if (/\b(null|undefined|NaN)\b/.test(await seite.locator('body').innerText())) unsinn.push(`${route}: null/undefined/NaN im Text`);
  }
  pruefe('Rezeptseiten: kein seitliches Rollen, kein „null“ im Text', unsinn.length === 0, unsinn.join(' | ') || mass.join(', '));
  pruefe('Rezept-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function wochenLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser, { permissions: ['clipboard-read', 'clipboard-write'] });
  await seite.goto(`${URL_APP}#/woche`, { waitUntil: 'networkidle' });
  await seite.locator('h1', { hasText: 'Diese Woche' }).waitFor();
  pruefe('Woche: sieben Tage, leerer Plan lädt zum Planen ein', (await seite.locator('.plantag').count()) === 7 && (await seite.locator('.leer').count()) === 1, `${await seite.locator('.tagestitel p').innerText()}; ${await seite.locator('.plantag.heute h2').innerText()}`);

  // Ein Rezept direkt in die Datenbank legen (das Formular ist im Rezept-Lauf geprüft)
  await seite.evaluate(() => new Promise((ok, nein) => {
    const a = indexedDB.open('elan');
    a.onsuccess = () => {
      const t = a.result.transaction('rezepte', 'readwrite');
      t.objectStore('rezepte').put({
        id: 'test-eintopf', name: 'Testeintopf', portionen: 4, schritte: [],
        zutaten: [
          { zutatId: 'basis:kidneybohnen', name: 'Testbohnen', marke: '', gramm: 800, je100: { kcal: 100, protein: 7, kh: 12, fett: 0.5 } },
          { zutatId: 'basis:apfel', name: 'Apfel', marke: '', gramm: 400, je100: { kcal: 52, protein: 0.3, kh: 11.4, fett: 0.2 } },
        ],
      });
      t.oncomplete = () => { a.result.close(); ok(); };
      t.onerror = () => nein(t.error);
    };
  }));

  const plane = async (tagIndex, begriff, chip, gramm) => {
    await seite.locator('.plantag').nth(tagIndex).locator('.plus').click();
    await seite.locator('dialog input[type=search]').fill(begriff);
    await seite.locator('dialog .zeilen .zeile').first().click();
    if (chip) await seite.getByRole('button', { name: chip }).click();
    else await seite.locator('#f-gramm').fill(String(gramm));
    await seite.getByRole('button', { name: 'Einplanen', exact: true }).click();
    await seite.locator('dialog').waitFor({ state: 'detached' });
  };
  const heuteIndex = await seite.locator('.plantag').evaluateAll((tage) => tage.findIndex((t) => t.classList.contains('heute')));
  const andererTag = heuteIndex === 0 ? 1 : 0;
  await plane(heuteIndex, 'testeintopf', /^1 Portion/);
  await plane(heuteIndex, 'apfel', null, 340);
  await plane(andererTag, 'testeintopf', /^1 Portion/);
  await plane(andererTag, 'apfel', null, 170);
  const tagHeute = seite.locator('.plantag.heute');
  const slotsGeplant = await tagHeute.locator('.eintrag small').allInnerTexts();
  pruefe('Mahlzeiten einplanen, der nächste freie Slot wird vorgeschlagen', (await seite.locator('.plantag .eintrag').count()) === 4 && slotsGeplant.map((t) => t.split(', ')[0]).join() === 'Frühstück,Morgensnack',
    `${await tagHeute.locator('.slot-stand').innerText()}; Slots: ${slotsGeplant.join(', ')}`);
  await bild(seite, '11-woche');

  await seite.getByRole('link', { name: 'Einkaufsliste' }).click();
  await seite.locator('.haken').first().waitFor();
  const posten = await seite.locator('.haken').evaluateAll((z) => z.map((x) => x.innerText.replace(/\n+/g, ' | ')));
  const apfel = posten.find((x) => x.startsWith('Apfel')) ?? '';
  const bohnen = posten.find((x) => x.startsWith('Testbohnen')) ?? '';
  // 2 Portionen von 4 = halbes Rezept: 400 g Bohnen, 200 g Apfel; dazu 340 g + 170 g Apfel direkt = 710 g
  pruefe('Einkaufsliste: Rezepte aufgelöst, gleiche Zutaten summiert, nach Kategorie', posten.length === 2 && apfel.includes('710 g') && apfel.includes('5 Stück') && bohnen.includes('400 g'),
    `${posten.join(' ; ')} unter ${(await seite.locator('.seite h2').allInnerTexts()).join(', ')}`);

  await seite.locator('.haken input').first().check();
  await seite.locator('#f-eigener-posten').fill('Spülmittel');
  await seite.getByRole('button', { name: 'Dazu' }).click();
  await seite.locator('.haken', { hasText: 'Spülmittel' }).waitFor();
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.haken').first().waitFor();
  const stand = await seite.locator('#einkauf-stand').innerText();
  pruefe('Häkchen und eigene Posten überleben ein Neuladen', stand === '1 von 3 erledigt' && (await seite.locator('.haken.erledigt').count()) === 1, stand);
  await bild(seite, '12-einkauf');

  // Im Emulator gibt es kein "Teilen"-Menü; dort wird kopiert. Am Handy öffnet sich das Menü des Systems.
  await seite.evaluate(() => { if (navigator.share) Object.defineProperty(navigator, 'share', { value: undefined }); });
  await seite.getByRole('button', { name: 'Offene Posten teilen' }).click();
  await seite.locator('.hinweis', { hasText: 'Liste kopiert' }).waitFor();
  const kopie = await seite.evaluate(() => navigator.clipboard.readText());
  // Mit Überschrift je Gang (seit 06.12.2026): nur offene Posten, Erledigtes ohne leere Überschrift
  pruefe('Offene Posten als Text, mit Überschrift je Gang', kopie.startsWith('Einkauf ') && kopie.includes('Hülsenfrüchte:\n- Testbohnen') && kopie.includes('Eigene Posten:\n- Spülmittel') && kopie.split('\n').filter((z) => z.startsWith('- ')).length === 2, kopie.replace(/\n/g, ' / '));

  // Zeitraum wählen: Monat summiert alle geplanten Tage des Monats, frei mit zwei Tagen, zu lang wird abgelehnt
  const wochenAdresse = await seite.evaluate(() => location.hash);
  await seite.getByRole('button', { name: 'Monat', exact: true }).click();
  await seite.locator('.wahl-knopf[aria-pressed=true]', { hasText: 'Monat' }).waitFor();
  const monatAdresse = await seite.evaluate(() => location.hash);
  const monatPosten = await seite.locator('.haken').evaluateAll((z) => z.map((x) => x.innerText.replace(/\n+/g, ' | ')));
  const monatStand = await seite.locator('#einkauf-stand').innerText().catch(() => '');
  // Beide Plantage liegen in dieser Woche; liegen sie im selben Monat, zählt der Monat dieselben 710 g Apfel
  const monatApfel = monatPosten.find((x) => x.startsWith('Apfel')) ?? '';
  pruefe('Einkaufsliste für den Monat: eigener Zeitraum, eigene Häkchen', /^#\/einkauf\/\d{4}-\d\d-01\/\d{4}-\d\d-\d\d$/.test(monatAdresse) && /\d+ g/.test(monatApfel) && monatStand.startsWith('0 von'),
    `${monatAdresse}: ${monatPosten.join(' ; ')}; ${monatStand}`);
  await bild(seite, '12b-einkauf-monat');
  await seite.getByRole('button', { name: 'Frei', exact: true }).click();
  await seite.locator('#f-zeitraum-von').fill('2026-01-01');
  await seite.locator('#f-zeitraum-bis').fill('2026-03-31');
  await seite.getByRole('button', { name: 'Zeigen' }).click();
  const zuLang = await seite.locator('#f-zeitraum-fehler').innerText();
  const heuteIso = await seite.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  await seite.locator('#f-zeitraum-von').fill(heuteIso);
  await seite.locator('#f-zeitraum-bis').fill(heuteIso);
  await seite.getByRole('button', { name: 'Zeigen' }).click();
  await seite.waitForFunction((t) => location.hash === `#/einkauf/${t}/${t}`, heuteIso);
  await seite.locator('.wahl-knopf[aria-pressed=true]', { hasText: 'Frei' }).waitFor();
  const tagPosten = await seite.locator('.haken').evaluateAll((z) => z.map((x) => x.innerText.replace(/\n+/g, ' | ')));
  const tagApfel = tagPosten.find((x) => x.startsWith('Apfel')) ?? '';
  // Nur heute: 1 Portion Eintopf (ein Viertel von 400 g = 100 g Apfel) + 340 g Apfel = 440 g
  pruefe('Einkaufsliste frei gewählt: nur die Tage im Zeitraum, höchstens 62 Tage', zuLang.includes('Höchstens 62 Tage') && tagApfel.includes('440 g') && (await seite.locator('.tagestitel .ueberzeile').innerText()).includes('1 Tage') === false,
    `zu lang: „${zuLang}“; nur heute: ${tagPosten.join(' ; ')}; Kopf ${await seite.locator('.tagestitel .ueberzeile').innerText()}`);
  await bild(seite, '12c-einkauf-frei');
  await seite.goto(`${URL_APP}${wochenAdresse}`);
  await seite.locator('.haken').first().waitFor();

  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.geplant').waitFor();
  const merk = await seite.locator('.geplant p').innerText();
  await seite.locator('.geplant').getByRole('button', { name: 'Übernehmen' }).click();
  await seite.locator('.eintrag').first().waitFor();
  const imTagebuch = await seite.locator('.eintrag').count();
  await seite.goto(`${URL_APP}#/woche`);
  await seite.locator('.plantag.heute .eintrag').first().waitFor();
  const erledigt = await seite.locator('.plantag.heute .eintrag.erledigt').count();
  const andere = seite.locator('.plantag').nth(andererTag);
  await andere.getByRole('button', { name: 'Ins Tagebuch übernehmen' }).click();
  await seite.locator('.hinweis', { hasText: 'ins Tagebuch übernommen' }).waitFor();
  pruefe('Geplantes ins Tagebuch übernehmen (aus „Heute“ und aus der Woche)', imTagebuch === 2 && erledigt === 2 && (await seite.locator('.geplant').count()) === 0 && (await andere.locator('.eintrag.erledigt').count()) === 2,
    `„${merk}“ → ${imTagebuch} Einträge heute, im Plan als erledigt markiert`);

  // Seit 06.12.2026 öffnet die Zeile das Gericht-Blatt; der Teil darin führt zum Bearbeiten
  await seite.locator('.plantag.heute .eintrag').first().click();
  await seite.locator('.gericht-blatt .eintrag').first().click();
  await seite.getByRole('button', { name: 'Löschen' }).click();
  await seite.locator('.hinweis', { hasText: 'Aus dem Plan entfernt' }).waitFor();
  await seite.getByRole('link', { name: 'Eine Woche weiter' }).click();
  await seite.locator('h1', { hasText: 'Nächste Woche' }).waitFor();
  pruefe('Plan-Posten entfernen, Woche wechseln', (await seite.locator('.plantag .eintrag').count()) === 0, `${await seite.locator('h1').innerText()}: ${await seite.locator('.tagestitel p').innerText()}`);

  const unsinn = [];
  const mass = [];
  // Planzeitraum Monat: Wochen einzeln als Karten, Wahl bleibt gemerkt, Tipp öffnet Woche, Blättern
  await seite.goto(`${URL_APP}#/woche`);
  await seite.locator('.plantag').first().waitFor();
  await seite.locator('.planansicht').getByRole('button', { name: 'Monat' }).click();
  await seite.locator('.monatswoche').first().waitFor();
  const monatTitel = await seite.locator('h1').innerText();
  const wochenKarten = await seite.locator('.monatswoche').count();
  const kws = await seite.locator('.monatswoche-titel strong').allInnerTexts();
  const geplanteKacheln = await seite.locator('.monatstag.geplant').count();
  const punkte = await seite.locator('.monatstag.heute .slotpunkte i.voll').count();
  await bild(seite, '11b-monat');
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.slot').first().waitFor();
  await seite.getByRole('link', { name: 'Plan', exact: true }).click();
  await seite.locator('.monatswoche').first().waitFor();
  const gemerkt = await seite.evaluate(() => location.hash);
  pruefe('Plan als Monat: einzelne Wochen mit KW, Tage mit Punkt je Mahlzeit, Wahl bleibt gemerkt',
    /^[A-ZÄÖÜ][a-zäöü]+ \d{4}$/.test(monatTitel) && wochenKarten >= 4 && wochenKarten <= 6 && kws.every((k) => /^KW \d+$/.test(k)) && geplanteKacheln >= 1 && punkte >= 1 && gemerkt === '#/woche',
    `${monatTitel}: ${wochenKarten} Wochen (${kws.join(', ')}), ${geplanteKacheln} Tage geplant, heute ${punkte} Punkte; Leiste öffnet wieder den Monat`);
  const ersteKw = seite.locator('.monatswoche').first();
  const ersteVon = await ersteKw.locator('.monatswoche-titel').getAttribute('href');
  await ersteKw.locator('.monatswoche-titel').click();
  await seite.locator('.plantag').first().waitFor();
  const wocheOffen = await seite.evaluate(() => location.hash);
  await seite.goto(`${URL_APP}#/woche`);
  await seite.locator('.monatswoche').first().waitFor();
  await seite.getByRole('link', { name: 'Ein Monat weiter' }).click();
  await seite.waitForFunction((t) => document.querySelector('h1')?.innerText !== t, monatTitel);
  const naechster = await seite.locator('h1').innerText();
  pruefe('Monat: Tipp auf eine Woche öffnet sie, Blättern zum nächsten Monat', wocheOffen === ersteVon && naechster !== monatTitel && (await seite.locator('.leer').count()) === 1,
    `${ersteVon} → ${wocheOffen}; ${monatTitel} → ${naechster}`);
  await seite.setViewportSize({ width: 320, height: 640 });
  const monatBreit = await seite.evaluate(() => ({ breite: document.documentElement.scrollWidth, fenster: window.innerWidth, tag: Math.round(document.querySelector('.monatstag').getBoundingClientRect().width), hoehe: Math.round(document.querySelector('.monatstag').getBoundingClientRect().height) }));
  pruefe('Monat bei 320 px: kein seitliches Rollen, Tage mindestens 36 × 40 px', monatBreit.breite <= monatBreit.fenster && monatBreit.tag >= 36 && monatBreit.hoehe >= 40, `Seite ${monatBreit.breite}/${monatBreit.fenster} px, Tag ${monatBreit.tag} × ${monatBreit.hoehe} px`);
  await seite.setViewportSize(devices['Galaxy S9+'].viewport);
  await seite.locator('.planansicht').getByRole('button', { name: 'Woche' }).click();
  await seite.locator('.plantag').first().waitFor();

  // Mahlzeiten je Slot planen: Tagesplan mit sechs Mahlzeiten, Plus je Mahlzeit
  await seite.goto(`${URL_APP}#/woche`);
  await seite.locator('.plantag.heute .tag-link').click();
  await seite.locator('#tagplan-summe').waitFor();
  const tagAdresse = await seite.evaluate(() => location.hash);
  const slotsImTag = await seite.locator('.seite [id^=planslot-]').count();
  const vorher = await seite.locator('#planslot-abend .eintrag').count();
  await seite.getByRole('button', { name: 'In Abendessen einplanen' }).click();
  await seite.locator('dialog input[type=search]').fill('reis');
  await seite.locator('dialog .zeilen .zeile').first().click();
  const vorgewaehlt = await seite.locator('#f-slot').inputValue();
  await seite.locator('#f-gramm').fill('100');
  await seite.getByRole('button', { name: 'Einplanen', exact: true }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.locator('#planslot-abend .eintrag').nth(vorher).waitFor();
  const abendStand = await seite.locator('#planslot-abend .slot-stand').innerText();
  const summe = await seite.locator('#tagplan-summe').innerText();
  pruefe('Tagesplan: sechs Mahlzeiten, Plus plant genau in diese Mahlzeit, kcal je Mahlzeit gegen ihr Ziel',
    /^#\/woche\/tag\/\d{4}-\d\d-\d\d$/.test(tagAdresse) && slotsImTag === 6 && vorgewaehlt === 'abend' && (await seite.locator('#planslot-abend .eintrag').count()) === vorher + 1 && /^\d[\d.]* von \d[\d.]* kcal$/.test(abendStand) && !abendStand.startsWith('0 von'),
    `${tagAdresse}: ${slotsImTag} Mahlzeiten, Blatt vorbelegt mit ${vorgewaehlt}; Abendessen ${abendStand}; ${summe}`);
  await bild(seite, '11c-tagplan');
  await seite.getByRole('button', { name: 'Ins Tagebuch übernehmen' }).click();
  await seite.locator('.hinweis', { hasText: 'ins Tagebuch übernommen' }).waitFor();
  const imTagebuchVermerkt = await seite.locator('#planslot-abend .eintrag.erledigt').count();
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('#slot-abend').waitFor();
  pruefe('Tagesplan: Übernehmen trägt die Mahlzeit im richtigen Slot ein', imTagebuchVermerkt >= 1 && (await seite.locator('#slot-abend .eintrag').count()) >= 1, `${imTagebuchVermerkt} im Plan als übernommen, Abendessen im Tagebuch: ${(await seite.locator('#slot-abend .eintrag-name').allInnerTexts()).join(', ').replace(/\n/g, ' ')}`);
  await seite.goto(`${URL_APP}#/woche/monat`);
  await seite.locator('.monatstag.heute').click();
  await seite.locator('#tagplan-summe').waitFor();
  pruefe('Monat: Tipp auf einen Tag öffnet seinen Tagesplan', (await seite.evaluate(() => location.hash)) === tagAdresse, await seite.evaluate(() => location.hash));

  await seite.goto(`${URL_APP}#/woche/${await seite.evaluate(() => new Date().toISOString().slice(0, 10))}/einkauf`);
  await seite.locator('.zusatz').waitFor();
  const umgeleitet = await seite.evaluate(() => location.hash);
  pruefe('Alte Adresse der Wochenliste leitet auf die Liste des Zeitraums um', /^#\/einkauf\/\d{4}-\d\d-\d\d\/\d{4}-\d\d-\d\d$/.test(umgeleitet) && (await seite.locator('.wahl-knopf[aria-pressed=true]').innerText()) === 'Woche', umgeleitet);
  await seite.setViewportSize({ width: 320, height: 640 });
  await seite.getByRole('button', { name: 'Frei', exact: true }).click();
  const freiBreit = await seite.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  pruefe('Einkauf bei 320 px mit offenem Zeitraum-Formular ohne seitliches Rollen', freiBreit <= 0, `${freiBreit} px breiter als das Fenster`);
  await seite.setViewportSize(devices['Galaxy S9+'].viewport);
  for (const [route, warteAuf] of [['woche', '.plantag'], ['woche/monat', '.monatswoche'], ['woche/tag', '#tagplan-summe'], ['einkauf', '.zusatz']]) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator(warteAuf).first().waitFor();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    mass.push(`${route.replace(/\d{4}-\d\d-\d\d/, '…')} ${b.inhalt}/${b.fenster}`);
    if (b.inhalt > b.fenster) unsinn.push(`${route} zu breit`);
    if (/\b(null|undefined|NaN)\b/.test(await seite.locator('body').innerText())) unsinn.push(`${route}: null/undefined/NaN im Text`);
    const klein = await seite.evaluate(() => [...document.querySelectorAll('button, a, select, input:not([type=checkbox])')].filter((e) => e.offsetParent).map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h < 40).length);
    if (klein) unsinn.push(`${route}: ${klein} Tippflächen unter 40 px`);
  }
  pruefe('Woche und Einkauf: Breite, Text und Tippflächen', unsinn.length === 0, unsinn.join(' | ') || mass.join(', '));
  pruefe('Wochen-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function vorkochLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/rezepte`, { waitUntil: 'networkidle' });
  await seite.locator('.leer').waitFor();
  await seite.evaluate(() => new Promise((ok, nein) => {
    const a = indexedDB.open('elan');
    a.onsuccess = () => {
      const t = a.result.transaction('rezepte', 'readwrite');
      t.objectStore('rezepte').put({
        id: 'test-vorkochen', name: 'Vorkochtopf', portionen: 4, schritte: [], gewichtGekocht: 1400, haltbarTage: 2, einfrierbar: true,
        zutaten: [{ zutatId: 'basis:kidneybohnen', name: 'Testbohnen', marke: '', gramm: 1000, je100: { kcal: 100, protein: 7, kh: 12, fett: 0.5 } }],
      });
      t.oncomplete = () => { a.result.close(); ok(); };
      t.onerror = () => nein(t.error);
    };
  }));
  await seite.goto(`${URL_APP}#/rezepte/test-vorkochen`);
  await seite.locator('table.naehrwerte').waitFor();
  const kopf = (await seite.locator('.detailkopf').innerText()).replace(/\n/g, ' | ');
  const kcal = await seite.locator('table.naehrwerte td').first().innerText();
  pruefe('Meal-Prep: Gewicht nach dem Kochen ergibt das Portionsgewicht, Energie je Portion bleibt', kopf.includes('350 g gekocht') && kopf.includes('2 Tage') && kopf.includes('einfrieren') && kcal === '250 kcal', `${kopf} → ${kcal}`);

  await seite.getByRole('link', { name: 'Bearbeiten' }).click();
  await seite.locator('#f-haltbarTage').fill('2,5');
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  const tageFehler = await seite.locator('.fehlertext').first().innerText();
  await seite.locator('#f-haltbarTage').fill('2');
  await seite.locator('#f-gewichtGekocht').fill('1200');
  await bild(seite, '13-rezept-vorkochen');
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  await seite.locator('table.naehrwerte').waitFor();
  pruefe('Meal-Prep: Angaben im Formular änderbar und geprüft', (await seite.locator('.detailkopf').innerText()).includes('300 g gekocht'), `„${tageFehler}“ bei 2,5 Tagen; danach ${(await seite.locator('.detailkopf p').first().innerText())}`);

  // Nächste Woche: Montag kochen, Donnerstag wieder essen = 3 Tage alt bei 2 Tagen Haltbarkeit
  await seite.goto(`${URL_APP}#/woche`);
  await seite.getByRole('link', { name: 'Eine Woche weiter' }).click();
  await seite.locator('h1', { hasText: 'Nächste Woche' }).waitFor();
  for (const tag of [0, 2, 3]) {
    await seite.locator('.plantag').nth(tag).locator('.plus').click();
    await seite.locator('dialog input[type=search]').fill('vorkochtopf');
    await seite.locator('dialog .zeilen .zeile').first().click();
    await seite.getByRole('button', { name: 'Einplanen', exact: true }).click();
    await seite.locator('dialog').waitFor({ state: 'detached' });
  }
  const warnungen = await seite.locator('.haltbar').allInnerTexts();
  const amDonnerstag = await seite.locator('.plantag').nth(3).locator('.haltbar').count();
  pruefe('Wochenplan warnt, wenn eine vorgekochte Portion zu alt wäre', warnungen.length === 1 && amDonnerstag === 1 && warnungen[0].includes('3 Tage alt') && warnungen[0].includes('einfrieren'), warnungen.join(' | '));
  await bild(seite, '14-woche-haltbar');

  await seite.getByRole('link', { name: 'Einkaufsliste' }).click();
  await seite.locator('.haken').first().waitFor();
  const posten = (await seite.locator('.haken').first().innerText()).replace(/\n+/g, ' | ');
  // 3 Portionen zu 300 g gekocht = 900 von 1.200 g = drei Viertel des Rezepts = 750 g Rohware
  pruefe('Einkaufsliste rechnet gekochte Portionen auf Rohware zurück', posten.includes('750 g'), posten);

  /* Mag-Liste */
  await seite.goto(`${URL_APP}#/zutaten/mag`);
  await seite.locator('.magzeile').first().waitFor();
  const vorher = await seite.locator('#mag-stand').innerText();
  await seite.locator('[id="mag-basis:apfel"]').selectOption('N');
  await seite.waitForFunction((alt) => document.getElementById('mag-stand').textContent !== alt, vorher);
  const nachher = await seite.locator('#mag-stand').innerText();
  await seite.getByRole('button', { name: 'Offen' }).click();
  await seite.locator('.wahl-knopf[aria-pressed=true]', { hasText: 'Offen' }).waitFor(); // erst zählen, wenn neu gezeichnet ist
  const apfelOffen = await seite.locator('[id="mag-basis:apfel"]').count();
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.getByRole('button', { name: 'Alle' }).click();
  pruefe('Mag-Liste: Angabe je Obst und Gemüse, Filter „Offen“, übersteht Neuladen', vorher.startsWith('0 von') && nachher.startsWith('1 von') && apfelOffen === 0 && (await seite.locator('[id="mag-basis:apfel"]').inputValue()) === 'N', `${vorher} → ${nachher}`);
  await bild(seite, '15-magliste');

  await seite.goto(`${URL_APP}#/heute`);
  await seite.getByRole('button', { name: 'Zu Frühstück hinzufügen' }).click();
  await seite.locator('dialog input[type=search]').fill('apfel');
  const namen = await seite.locator('dialog .zeilen .zeile-name').evaluateAll((z) => z.map((x) => x.firstChild.textContent));
  const zusatz = await seite.locator('dialog .zeilen .zeile').last().locator('small').innerText();
  pruefe('Suchliste: Abgelehntes steht am Ende und ist gekennzeichnet', namen.length > 1 && namen.at(-1) === 'Apfel' && zusatz === 'magst du nicht', `Reihenfolge: ${namen.join(', ')}; Zusatz „${zusatz}“`);
  await seite.locator('dialog').getByRole('button', { name: 'Schließen' }).click();

  await seite.goto(`${URL_APP}#/zutaten/basis%3Aapfel`);
  await seite.locator('#f-mag').selectOption('S');
  await seite.locator('#f-mag-notiz').waitFor();
  await seite.locator('#f-mag-notiz').fill('nur geschält');
  await seite.locator('#f-mag-notiz').blur();
  // Der Hinweis „Gemerkt“ von der Auswahl steht noch da und taugt nicht als Signal: auf den gespeicherten Wert warten
  await seite.waitForFunction(async () => {
    const speicher = await import('./js/speicher.js');
    return (await speicher.alleVorlieben()).get('basis:apfel')?.notiz === 'nur geschält';
  });
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('#f-mag-notiz').waitFor();
  pruefe('Sonderfall mit Beschreibung an der Zutat', (await seite.locator('#f-mag').inputValue()) === 'S' && (await seite.locator('#f-mag-notiz').inputValue()) === 'nur geschält', `Auswahl S, Notiz „${await seite.locator('#f-mag-notiz').inputValue()}“`);

  const unsinn = [];
  const mass = [];
  for (const [route, warteAuf] of [['zutaten/mag', '.magzeile'], ['rezepte/test-vorkochen/bearbeiten', '#f-einfrierbar'], ['zutaten/basis%3Aapfel', '#f-mag']]) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator(warteAuf).first().waitFor();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    mass.push(`${route} ${b.inhalt}/${b.fenster}`);
    if (b.inhalt > b.fenster) unsinn.push(`${route} zu breit`);
    if (/\b(null|undefined|NaN)\b/.test(await seite.locator('body').innerText())) unsinn.push(`${route}: null/undefined/NaN im Text`);
    const klein = await seite.evaluate(() => [...document.querySelectorAll('button, a, select, input:not([type=checkbox])')].filter((e) => e.offsetParent).map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h < 40).length);
    if (klein) unsinn.push(`${route}: ${klein} Tippflächen unter 40 px`);
  }
  pruefe('Mag-Liste und Vorkochen: Breite, Text und Tippflächen', unsinn.length === 0, unsinn.join(' | ') || mass.join(', '));
  pruefe('Vorkoch-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function healthLauf(browser) {
  // Alle Werte in diesem Lauf sind erfunden.
  // Aufbau seit Session 14: Eintragen auf „Heute“ (Tageswerte, Wasser, Supplements), Entwicklung unter „Fortschritt“.
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/fortschritt`, { waitUntil: 'networkidle' });
  const leer = await seite.locator('#gewicht-trend').innerText();
  pruefe('Fortschritt: ohne Daten ehrliche Auskunft statt Trend', leer.includes('je 3 Werte'), leer);

  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('#f-gewicht').waitFor();
  await seite.locator('#f-gewicht').fill('500');
  await seite.getByRole('button', { name: 'Tageswerte speichern' }).click();
  const grenze = await seite.locator('.tageswerte .fehlertext').first().innerText();
  await seite.locator('#f-gewicht').fill('80,4');
  await seite.locator('#f-schlaf').fill('7,5');
  await seite.locator('#f-schritte').fill('9000');
  await seite.getByRole('button', { name: 'Tageswerte speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Tageswerte gespeichert' }).waitFor();
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('#f-gewicht').waitFor();
  pruefe('Heute: Gewicht, Schlaf und Schritte speichern, Grenzen werden geprüft', (await seite.locator('#f-gewicht').inputValue()) === '80,4' && (await seite.locator('#f-schritte').inputValue()) === '9000' && grenze.includes('20 bis 400'),
    `„${grenze}“ bei 500 kg; gespeichert: ${await seite.locator('#f-gewicht').inputValue()} kg, ${await seite.locator('#f-schlaf').inputValue()} h, ${await seite.locator('#f-schritte').inputValue()} Schritte`);

  // Zwei Wochen erfundene Gewichte direkt in die Datenbank: Vorwoche 80,0, diese Woche 80,3
  await seite.evaluate(() => new Promise((ok, nein) => {
    const zwei = (n) => String(n).padStart(2, '0');
    const tag = (zurueck) => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() - zurueck); return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`; };
    const a = indexedDB.open('elan');
    a.onsuccess = () => {
      const t = a.result.transaction('messungen', 'readwrite');
      for (let i = 0; i < 14; i += 1) t.objectStore('messungen').put({ id: `gewicht|${tag(i)}`, art: 'gewicht', datum: tag(i), wert: i < 7 ? 80.3 : 80.0 });
      t.oncomplete = () => { a.result.close(); ok(); };
      t.onerror = () => nein(t.error);
    };
  }));
  await seite.goto(`${URL_APP}#/fortschritt`);
  await seite.locator('.gewicht-karte .verlauf').waitFor();
  const halten = await seite.locator('#gewicht-trend').innerText();
  const karteVorher = await seite.locator('.gewicht-karte').evaluate((k) => `${k.querySelector('.gewicht-zahl').textContent}|${k.querySelector('.gewicht-aenderung')?.textContent}|${k.querySelector('.trend-pille')?.textContent}`);
  await seite.goto(`${URL_APP}#/mehr/koerper`);
  await seite.locator('#f-ziel-wochenzielKg').fill('0,25');
  await seite.locator('#f-wasser-menge-0').fill('330');
  await seite.getByRole('button', { name: 'Ziele speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Ziele gespeichert' }).waitFor();
  await seite.goto(`${URL_APP}#/fortschritt`);
  await seite.locator('.gewicht-karte .trend-pille').waitFor();
  const zunehmen = await seite.locator('#gewicht-trend').innerText();
  pruefe('Fortschritt: 7-Tage-Schnitt gegen das Wochenziel', halten.includes('80,3 kg') && halten.includes('+0,3 kg zur Vorwoche') && halten.includes('mehr als geplant') && zunehmen.includes('im Ziel'),
    `Ziel ±0: „${halten}“ | Ziel +0,25: „…${zunehmen.slice(-45)}“`);
  const pilleNachher = await seite.locator('.gewicht-karte .trend-pille').innerText();
  pruefe('Fortschritt: Gewichts-Karte mit großem Schnitt, Pfeil und Stand zum Ziel', karteVorher === '80,3 kg|↑ +0,3 kg|über Plan' && pilleNachher === 'im Ziel', `vorher ${karteVorher}, mit Ziel +0,25: ${pilleNachher}`);
  await bild(seite, '16-fortschritt');
  const rueckblick = (await seite.locator('.rueckblick').innerText()).replace(/\s+/g, ' ');
  pruefe('Fortschritt: Rückblick der letzten 7 Tage mit Schlaf und Schritten vom Tag', /Schlaf Ø 7,5 h/i.test(rueckblick) && /Schritte Ø 9\.000/i.test(rueckblick) && rueckblick.includes('keine Vorwoche'), rueckblick.slice(0, 160));

  // Wasser mit eigenen Knöpfen; Getipptes im Gewichtsfeld bleibt erhalten
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('#f-gewicht').fill('81');
  const knoepfe = await seite.locator('.wasser-knoepfe .chip').allInnerTexts();
  const ring = await seite.locator('.kachel.makro-wasser .kachel-plus').innerText();
  await seite.getByRole('button', { name: '+ 330 ml' }).click();
  await seite.locator('#wasser-stand', { hasText: '330 von' }).waitFor();
  await seite.getByRole('button', { name: '+ 500 ml' }).click();
  await seite.locator('#wasser-stand', { hasText: '830 von' }).waitFor();
  const getippt = await seite.locator('#f-gewicht').inputValue();
  await seite.getByRole('button', { name: 'Letzten Schluck zurücknehmen' }).click();
  await seite.locator('#wasser-stand', { hasText: '330 von' }).waitFor();
  pruefe('Heute: eigene Wasser-Knöpfe, Ring nimmt die erste Menge, Getipptes bleibt', getippt === '81' && knoepfe.join() === '+ 330 ml,+ 500 ml,+ 750 ml' && ring === '+330',
    `Knöpfe ${knoepfe.join(' / ')}, Ring ${ring}; Gewichtsfeld behält „${getippt}“; ${await seite.locator('#wasser-stand').innerText()}`);

  await seite.locator('#f-supplement-name').fill('Testpulver');
  await seite.locator('#f-supplement-dosis').fill('5 g');
  await seite.locator('.zusatz').getByRole('button', { name: 'Dazu' }).click();
  await seite.locator('.haken', { hasText: 'Testpulver' }).waitFor();
  const blieb = await seite.locator('#f-gewicht').inputValue();
  await seite.locator('.supplemente .haken input').check();
  await seite.locator('#supplement-stand', { hasText: '1 von 1' }).waitFor();
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.supplemente .haken').waitFor();
  const amTag = await seite.locator('.supplemente .haken.erledigt').count();
  await seite.getByRole('link', { name: 'Einen Tag zurück' }).click();
  await seite.locator('h1', { hasText: 'Gestern' }).waitFor();
  await seite.locator('.supplemente .haken').waitFor();
  pruefe('Heute: Supplement anlegen und je Tag abhaken', amTag === 1 && (await seite.locator('.supplemente .haken.erledigt').count()) === 0 && blieb === '81', 'heute abgehakt, gestern offen; Entwurf im Gewichtsfeld überlebt das Neuzeichnen');

  // Check-in: ein Tipp je Frage speichert sofort, ohne die Seite neu zu zeichnen; nochmal tippen nimmt zurück
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.checkin').waitFor();
  await seite.locator('#f-gewicht').fill('82');
  await seite.getByRole('button', { name: 'Energie 4 von 5' }).click();
  await seite.getByRole('button', { name: 'Stimmung 3 von 5' }).click();
  await seite.getByRole('button', { name: 'Stress 2 von 5' }).click();
  await seite.getByRole('button', { name: 'Stress 5 von 5' }).click();
  await seite.locator('.checkin [aria-pressed=true]', { hasText: '5' }).waitFor();
  const entwurfBleibt = await seite.locator('#f-gewicht').inputValue();
  await seite.locator('.checkin').scrollIntoViewIfNeeded();
  await bild(seite, '40-checkin', false);
  await seite.getByRole('button', { name: 'Stress 5 von 5' }).click();
  await seite.locator('.checkin .checkin-reihe').nth(2).locator('[aria-pressed=true]').waitFor({ state: 'detached' });
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.checkin').waitFor();
  const gewaehlt = await seite.locator('.checkin [aria-pressed=true]').evaluateAll((k) => k.map((x) => x.getAttribute('aria-label')));
  await seite.goto(`${URL_APP}#/fortschritt`);
  await seite.locator('.rueckblick').waitFor();
  const rueckblickCheckin = (await seite.locator('.rueckblick').innerText()).replace(/\s+/g, ' ');
  pruefe('Heute: Check-in mit einem Tipp, zurücknehmbar; Rückblick zeigt den Schnitt',
    gewaehlt.join() === 'Energie 4 von 5,Stimmung 3 von 5' && entwurfBleibt === '82' && /Energie Ø 4 von 5/i.test(rueckblickCheckin) && /Kalorien Ø/i.test(rueckblickCheckin) && !/Stress Ø/i.test(rueckblickCheckin),
    `gespeichert: ${gewaehlt.join(' / ')}; Gewichtsfeld behält „${entwurfBleibt}“; Rückblick: ${rueckblickCheckin.match(/Energie Ø[^↑↓→]*/i)?.[0] ?? 'kein Energie-Wert'}`);

  // Schnell eintragen: Suchbegriff wird zum Namen, kcal aus Makros, Fehler am Feld, ändern und löschen
  await seite.goto(`${URL_APP}#/heute`);
  await seite.getByRole('button', { name: 'Zu Mittagessen hinzufügen' }).click();
  await seite.locator('dialog .suchfeld').fill('Mensa Pasta');
  await seite.locator('#nur-kcal').click();
  await seite.locator('#f-schnell-kcal').waitFor();
  const vorbelegtName = await seite.locator('#f-schnell-name').inputValue();
  await seite.locator('dialog').getByRole('button', { name: 'Eintragen' }).click();
  const leerFehler = await seite.locator('#f-schnell-kcal-fehler').innerText();
  await seite.locator('#f-schnell-protein').fill('30');
  await seite.locator('#f-schnell-kh').fill('80');
  await seite.locator('#f-schnell-fett').fill('15');
  const makroHinweis = `${await seite.locator('#f-schnell-kcal').getAttribute('placeholder')}|${await seite.locator('#f-schnell-kcal-fehler').innerText()}`;
  await bild(seite, '42-schnell', false);
  await seite.locator('dialog').getByRole('button', { name: 'Eintragen' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' }).catch(async (f) => { console.log('DIAGNOSE', (await seite.locator('dialog').innerText()).replace(/\s+/g, ' ')); throw f; });
  const schnellZeile = (await seite.locator('#slot-mittag .eintrag', { hasText: 'Mensa Pasta' }).innerText()).replace(/\s+/g, ' ');
  await seite.locator('#slot-mittag .eintrag', { hasText: 'Mensa Pasta' }).click();
  await seite.locator('#f-schnell-kcal').fill('600');
  await seite.locator('dialog').getByRole('button', { name: 'Speichern' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  const geaendert = (await seite.locator('#slot-mittag .eintrag', { hasText: 'Mensa Pasta' }).innerText()).replace(/\s+/g, ' ');
  await seite.locator('#slot-mittag .eintrag', { hasText: 'Mensa Pasta' }).click();
  await seite.locator('dialog').getByRole('button', { name: 'Löschen' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  const weg = await seite.locator('#slot-mittag .eintrag', { hasText: 'Mensa Pasta' }).count();
  pruefe('Schnell eintragen: nur Kalorien oder Makros, ändern und löschen',
    vorbelegtName === 'Mensa Pasta' && /Kalorien/.test(leerFehler) && makroHinweis === '575 aus Makros|' && /Portion/.test(schnellZeile) && /575 kcal/.test(schnellZeile) && /600 kcal/.test(geaendert) && weg === 0,
    `Name „${vorbelegtName}“; leer: „${leerFehler}“; mit Makros: „${makroHinweis}“; eingetragen „${schnellZeile}“; geändert „${geaendert}“; nach Löschen ${weg}`);

  // Unterwegs-Rechner: Gerichte anlegen, Bestellung zusammentippen, eintragen, Rückgängig; Liste aus Datei laden
  await seite.getByRole('button', { name: 'Zu Abendessen hinzufügen' }).click();
  await seite.locator('#unterwegs-oeffnen').click();
  // Mitgelieferte Ketten sind ohne Datei da; Frühstück (McMuffin) wird fürs Abendessen nicht vorgeschlagen
  await seite.getByRole('button', { name: "McDonald's" }).click();
  const kettenAnfang = await seite.locator('.unterwegs-restaurants .chip').allInnerTexts();
  await seite.locator('#f-unterwegs-budget').fill('600');
  await seite.locator('.vorschlag').first().waitFor();
  await seite.waitForTimeout(400);
  const mcdVorschlaege = (await seite.locator('#vorschlaege').innerText()).replace(/\s+/g, ' ');
  const getraenkChip = await seite.locator('.vorschlag').first().locator('.chip.getraenk').first().innerText();
  await bild(seite, '45-ketten', false);
  const gerichtAnlegen = async (restaurant, name, kcal, protein) => {
    await seite.locator('#gericht-neu').click();
    await seite.locator('#f-schnell-restaurant').fill(restaurant);
    await seite.locator('#f-schnell-name').fill(name);
    await seite.locator('#f-schnell-kcal').fill(kcal);
    if (protein) await seite.locator('#f-schnell-protein').fill(protein);
    await seite.locator('dialog').getByRole('button', { name: 'Anlegen' }).click();
    await seite.locator('#gericht-neu').waitFor();
  };
  await gerichtAnlegen('Testgrill', 'Testburger', '500', '25');
  await gerichtAnlegen('Testgrill', 'Pommes M', '330', '4');
  await gerichtAnlegen('Wrapladen', 'Wrap', '450', '');
  await gerichtAnlegen('Testgrill', 'Salat', '150', '8');
  // Vorschläge: Budget 700 kcal, meiste Eiweiß zuerst; „Übernehmen“ füllt die Bestellung
  await seite.getByRole('button', { name: 'Testgrill' }).click();
  await seite.locator('#f-unterwegs-budget').fill('700');
  await seite.getByRole('button', { name: 'Viel Eiweiß' }).click();
  // Das Budget wirkt erst kurz nach dem Tippen (Verzögerung, damit das Handy nicht bei jeder Ziffer rechnet)
  await seite.locator('.vorschlag', { hasText: '650 kcal' }).first().waitFor();
  const ersterVorschlag = (await seite.locator('.vorschlag').first().innerText()).replace(/\s+/g, ' ');
  await bild(seite, '44-vorschlaege', false);
  await seite.getByRole('button', { name: 'Mager' }).click();
  await seite.locator('#f-unterwegs-budget').fill('700');
  await seite.getByRole('button', { name: 'Viel Eiweiß' }).click();
  await seite.locator('.vorschlag', { hasText: '650 kcal' }).first().waitFor();
  await seite.locator('#vorschlag-0').click();
  await seite.locator('.unterwegs-zeile').first().waitFor();
  const uebernommen = (await seite.locator('#unterwegs-summe').innerText()).replace(/\s+/g, ' ');
  await seite.getByRole('button', { name: 'Salat weniger' }).click();
  await seite.getByRole('button', { name: 'Testburger dazu' }).click();
  await seite.getByRole('button', { name: 'Pommes M dazu' }).click();
  await seite.getByRole('button', { name: 'Wrapladen' }).click();
  await seite.getByRole('button', { name: 'Wrap dazu' }).click();
  await seite.getByRole('button', { name: 'Wrap weniger' }).click();
  await seite.getByRole('button', { name: 'Testgrill' }).click();
  const korbText = (await seite.locator('#unterwegs-summe').innerText()).replace(/\s+/g, ' ');

  const nochDa = await seite.locator('.unterwegs-zeile', { hasText: 'Testburger' }).locator('.zaehler-wert').innerText();
  await bild(seite, '43-unterwegs', false);
  await seite.locator('#unterwegs-eintragen').click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  const abend = (await seite.locator('#slot-abend .eintraege').innerText()).replace(/\s+/g, ' ');
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('#slot-abend .eintraege').waitFor({ state: 'detached' });
  // Liste aus Datei: Format aus docs/UNTERWEGS-FORMAT.md
  await seite.getByRole('button', { name: 'Zu Abendessen hinzufügen' }).click();
  await seite.locator('#unterwegs-oeffnen').click();
  await seite.locator('#f-unterwegs-datei').setInputFiles({ name: 'liste.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    format: 'elan-unterwegs', version: 1, quelle: 'Testdaten', stand: '2026-11-01',
    restaurants: [{ name: 'Dateigrill', gerichte: [{ name: 'Datei-Burger', kcal: 600, protein: 30 }, { name: 'Salat', kcal: 120 }, { name: 'kaputt' }] }],
  })) });
  const geladen = await seite.locator('.hinweis', { hasText: 'geladen' }).innerText();
  const chips = await seite.locator('.unterwegs-restaurants .chip').allInnerTexts();
  await seite.keyboard.press('Escape');
  await seite.locator('dialog').waitFor({ state: 'detached' });
  pruefe('Unterwegs: Vorschläge fürs Budget übernehmen, Bestellung eintragen, Liste aus Datei laden',
    /650 kcal E 33 g/.test(ersterVorschlag) && /Testburger/.test(ersterVorschlag) && /Salat/.test(ersterVorschlag) && /^650 kcal · 2 Gerichte · E 33 g/.test(uebernommen) &&
    kettenAnfang.join() === "Burger King,Coffee Fellows,dean&david,Hans im Glück,KFC,McDonald's,Peter Pane,Subway" && /kcal/.test(mcdVorschlaege) && !/McMuffin|Pancake/.test(mcdVorschlaege) && /Zero/.test(getraenkChip) && /1\.330 kcal · 3 Gerichte · E 54 g$/.test(korbText) && nochDa === '2'
      && /2× Testburger/.test(abend) && /Testgrill/.test(abend) && /Pommes M/.test(abend) && !/Wrap/.test(abend)
      && /2 Gerichte von 1 Restaurant geladen, Stand 01\.11\.2026; 1 ohne brauchbare Werte/.test(geladen) && chips.join() === "Burger King,Coffee Fellows,Dateigrill,dean&david,Hans im Glück,KFC,McDonald's,Peter Pane,Subway,Testgrill,Wrapladen",
    `Ketten ${kettenAnfang.join(', ')}; Getränk-Tipp „${getraenkChip}“; McDonald's 600 kcal: „${mcdVorschlaege.slice(0, 90)}…“; Vorschlag „${ersterVorschlag}“, übernommen „${uebernommen}“; Korb „${korbText}“ (Burger ${nochDa}); Abendessen „${abend.slice(0, 120)}“; Datei: „${geladen}“; Restaurants ${chips.join(', ')}`);

  // Meine Mahlzeiten: Frühstück merken, an einem anderen Tag mit einem Tipp eintragen, Rückgängig, vergessen
  const schnellIns = async (slotName, name, kcal) => {
    await seite.getByRole('button', { name: `Zu ${slotName} hinzufügen` }).click();
    await seite.locator('dialog .suchfeld').fill(name);
    await seite.locator('#nur-kcal').click();
    await seite.locator('#f-schnell-kcal').fill(kcal);
    await seite.locator('dialog').getByRole('button', { name: 'Eintragen' }).click();
    await seite.locator('dialog').waitFor({ state: 'detached' });
  };
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('#slot-fruehstueck').waitFor();
  await schnellIns('Frühstück', 'Testmüsli', '400');
  await schnellIns('Frühstück', 'Testkaffee', '50');
  await seite.locator('#slot-fruehstueck .als-vorlage').click();
  const vorlageName = await seite.locator('#f-vorlage-name').inputValue();
  await seite.locator('dialog').getByRole('button', { name: 'Merken' }).click();
  await seite.locator('.hinweis', { hasText: 'gemerkt' }).waitFor();
  // aufräumen: die beiden Einträge von heute wieder löschen
  for (const name of ['Testmüsli', 'Testkaffee']) {
    await seite.locator('#slot-fruehstueck .eintrag', { hasText: name }).click();
    await seite.locator('dialog').getByRole('button', { name: 'Löschen' }).click();
    await seite.locator('dialog').waitFor({ state: 'detached' });
  }
  await seite.getByRole('link', { name: 'Einen Tag zurück' }).click();
  await seite.locator('h1', { hasText: 'Gestern' }).waitFor();
  await seite.getByRole('button', { name: 'Zu Morgensnack hinzufügen' }).click();
  const vorlageZeile = (await seite.locator('dialog .vorlagen li').first().innerText()).replace(/\s+/g, ' ');
  await bild(seite, '46-vorlagen', false);
  await seite.getByRole('button', { name: 'Mein Frühstück eintragen' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  const eingetragen = (await seite.locator('#slot-morgensnack .eintraege').innerText()).replace(/\s+/g, ' ');
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('#slot-morgensnack .eintraege').waitFor({ state: 'detached' });
  await seite.getByRole('button', { name: 'Zu Morgensnack hinzufügen' }).click();
  await seite.getByRole('button', { name: 'Mein Frühstück vergessen' }).click();
  await seite.locator('dialog .vorlagen').waitFor({ state: 'detached' });
  await seite.keyboard.press('Escape');
  await seite.locator('dialog').waitFor({ state: 'detached' });
  pruefe('Meine Mahlzeiten: merken, an anderem Tag mit einem Tipp eintragen, Rückgängig, vergessen',
    vorlageName === 'Mein Frühstück' && /2 Teile, 450 kcal/.test(vorlageZeile) && /Testmüsli/.test(eingetragen) && /Testkaffee/.test(eingetragen),
    `Name „${vorlageName}“; im Blatt „${vorlageZeile}“; eingetragen „${eingetragen}“; danach zurückgenommen und vergessen`);

  // Unterwegs: Kette unter Mehr ausblenden, Gericht als Favorit markieren, Vorschläge nur aus Favoriten
  await seite.goto(`${URL_APP}#/mehr/unterwegs`);
  await seite.locator('label', { hasText: 'KFC' }).locator('input').uncheck();
  await seite.goto(`${URL_APP}#/mehr`);
  const menueUnterwegs = (await seite.locator('#menue-unterwegs').innerText()).replace(/\s+/g, ' ');
  await seite.goto(`${URL_APP}#/heute`);
  await seite.getByRole('button', { name: 'Zu Abendessen hinzufügen' }).click();
  await seite.locator('#unterwegs-oeffnen').click();
  await seite.locator('.unterwegs-restaurants .chip').first().waitFor();
  const ohneKfc = await seite.locator('.unterwegs-restaurants .chip').allInnerTexts();
  await seite.getByRole('button', { name: 'Selbst wählen' }).click();
  await seite.getByRole('button', { name: 'Testgrill' }).click();
  await seite.getByRole('button', { name: 'Salat als Favorit' }).click();
  await seite.keyboard.press('Escape');
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.getByRole('button', { name: 'Zu Abendessen hinzufügen' }).click();
  await seite.locator('#unterwegs-oeffnen').click();
  const ersteZeile = await seite.locator('.unterwegs-zeile .unterwegs-name span').first().innerText();
  await seite.getByRole('button', { name: 'Vorschläge' }).click();
  await seite.locator('#f-unterwegs-budget').fill('200');
  await seite.locator('#f-nur-favoriten').check();
  await seite.locator('.vorschlag', { hasText: 'Salat' }).first().waitFor();
  const nurFav = (await seite.locator('#vorschlaege').innerText()).replace(/\s+/g, ' ');
  await seite.locator('#f-nur-favoriten').uncheck();
  await seite.keyboard.press('Escape');
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.goto(`${URL_APP}#/mehr/unterwegs`);
  await seite.locator('label', { hasText: 'KFC' }).locator('input').check();
  pruefe('Unterwegs: Kette ausblenden, Favorit oben, Vorschläge nur aus Favoriten',
    !ohneKfc.includes('KFC') && ohneKfc.includes("McDonald's") && /von .* Restaurants/.test(menueUnterwegs) && ersteZeile === 'Salat' && /Salat/.test(nurFav) && !/Testburger|Pommes/.test(nurFav),
    `Menü „${menueUnterwegs}“; Restaurants ohne KFC: ${ohneKfc.join(', ')}; erste Zeile „${ersteZeile}“; nur Favoriten: „${nurFav.slice(0, 80)}“`);

  // Körpermaße: Kacheln wie beim Maßband, Eintragen im Blatt, eigenes Maß mit Namen
  await seite.goto(`${URL_APP}#/fortschritt`);
  await seite.locator('.mass-kachel').first().waitFor();
  const kacheln = await seite.locator('.mass-kachel').count();
  await seite.locator('#mass-taille').click();
  await seite.locator('#f-mass-wert').fill('84,5');
  await seite.locator('dialog').getByRole('button', { name: 'Speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Taille: 84,5 cm gespeichert' }).waitFor();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.locator('#mass-eigen1').click();
  await seite.locator('#f-mass-name').fill('Unterbauch');
  await seite.locator('#f-mass-wert').fill('88');
  await seite.locator('dialog').getByRole('button', { name: 'Speichern' }).click();
  try {
    await seite.locator('.hinweis', { hasText: 'Unterbauch: 88 cm gespeichert' }).waitFor({ timeout: 5000 });
  } catch (fehlerBeimWarten) {
    const zustand = await seite.evaluate(() => ({
      dialoge: [...document.querySelectorAll('dialog')].map((d) => `${d.className}|offen=${d.open}|${d.querySelector('.blatt-titel')?.textContent}|fehler=${d.querySelector('.fehlertext')?.textContent}|name=${d.querySelector('#f-mass-name')?.value}|wert=${d.querySelector('#f-mass-wert')?.value}`),
      hinweis: document.getElementById('hinweis').textContent, adresse: location.hash,
      kachel: document.getElementById('mass-eigen1')?.textContent,
    }));
    // Unterscheidet „gespeichert, nur Hinweis verpasst“ von „Klick ging verloren, nichts gespeichert“
    zustand.gespeichert = await seite.evaluate(() => new Promise((ok) => {
      const r = indexedDB.open('elan');
      r.onsuccess = () => { const q = r.result.transaction('messungen').objectStore('messungen').getAll(); q.onsuccess = () => ok(q.result.filter((m) => m.art === 'mass:eigen1').map((m) => m.wert)); q.onerror = () => ok('Lesefehler'); };
      r.onerror = () => ok('DB nicht offen');
    }));
    console.log('DIAGNOSE', JSON.stringify(zustand));
    throw fehlerBeimWarten;
  }
  await seite.reload({ waitUntil: 'networkidle' });
  const taille = await seite.locator('#mass-taille').innerText();
  const eigen = await seite.locator('#mass-eigen1').innerText();
  await seite.getByRole('button', { name: 'Maße wählen' }).click();
  await seite.locator('#f-zeige-hals').uncheck();
  await seite.locator('dialog').getByRole('button', { name: 'Schließen' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.locator('#mass-hals').waitFor({ state: 'detached' });
  const nachAuswahl = await seite.locator('section[aria-label="Körpermaße"] .mass-kachel').count();
  // Körperwerte (Ruhepuls, Körperfett, HRV, …) wachsen mit der App: zählen statt fest annehmen
  const koerperKacheln = await seite.locator('section[aria-label="Körperwerte"] .mass-kachel').count();
  pruefe('Fortschritt: Maße wählbar, ausgeblendete Kachel verschwindet', nachAuswahl === kacheln - koerperKacheln - 1, `${kacheln} Kacheln (davon ${koerperKacheln} Körperwerte), nach „Hals aus“: ${nachAuswahl}`);
  pruefe('Fortschritt: alle Körpermaße als Kacheln, Wert und eigener Name bleiben', kacheln >= 19 && taille.includes('84,5') && eigen.startsWith('Unterbauch') && eigen.includes('88'),
    `${kacheln} Kacheln; ${taille.replace(/\n/g, ' ')}; ${eigen.replace(/\n/g, ' ')}`);
  await bild(seite, '17-koerpermasse');

  const unsinn = [];
  for (const route of ['heute', 'fortschritt', 'mehr/koerper']) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator('h1').first().waitFor();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    if (b.inhalt > b.fenster) unsinn.push(`${route} zu breit`);
    if (/\b(null|undefined|NaN)\b/.test(await seite.locator('body').innerText())) unsinn.push(`${route}: null/undefined/NaN im Text`);
    const klein = await seite.evaluate(() => [...document.querySelectorAll('button, a, select, summary, input:not([type=checkbox])')].filter((e) => e.offsetParent).map((e) => ({ t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 18), h: Math.round(e.getBoundingClientRect().height) })).filter((e) => e.h < 40));
    if (klein.length) unsinn.push(`${route}: Tippflächen unter 40 px: ${JSON.stringify(klein)}`);
  }
  const leiste = await seite.locator('.navigation a').allInnerTexts();
  pruefe('Heute, Fortschritt, Ziele: Breite, Text, Tippflächen; Leiste mit fünf Einträgen', unsinn.length === 0 && leiste.length === 5 && leiste.map((t) => t.trim()).includes('Fortschritt'), unsinn.join(' | ') || `Leiste: ${leiste.map((t) => t.trim()).join(', ')}`);
  pruefe('Health-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function befundLauf(browser) {
  // Alle Werte in diesem Lauf sind erfunden.
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/health`, { waitUntil: 'networkidle' }); // alte Adresse: muss zu Fortschritt weiterleiten
  await seite.locator('h1', { hasText: 'Fortschritt' }).waitFor();
  pruefe('Alte Adresse #/health führt zu Fortschritt', seite.url().endsWith('#/fortschritt'), seite.url().split('#')[1]);
  await seite.getByRole('link', { name: 'Laborwerte' }).click();
  await seite.locator('h1', { hasText: 'Laborwerte' }).waitFor();
  const leer = await seite.locator('.leer').innerText();

  const gestern = await seite.evaluate(() => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  await seite.getByRole('button', { name: 'Wert eintragen' }).click();
  await seite.getByRole('button', { name: 'Laborwert speichern' }).click();
  const pflicht = await seite.locator('dialog .fehlertext').allInnerTexts();
  await seite.locator('#f-labor-name').fill('Testwert A');
  await seite.locator('#f-labor-wert').fill('6,1');
  await seite.locator('#f-labor-einheit').fill('mmol/l');
  await seite.locator('#f-labor-refMin').fill('3,5');
  await seite.locator('#f-labor-refMax').fill('5');
  await seite.locator('#f-labor-datum').fill(gestern);
  await seite.getByRole('button', { name: 'Laborwert speichern' }).click();
  await seite.locator('.laborgruppe').waitFor();
  const drueber = await seite.locator('.laborgruppe .merkzettel').innerText();
  pruefe('Laborwert mit Datum und Referenzbereich; außerhalb wird markiert', leer.includes('Noch kein') && pflicht.length === 2 && drueber === 'über dem Bereich 3,5 bis 5 mmol/l', `Pflichtfehler: ${pflicht.join(' | ')}; danach „${drueber}“`);

  await seite.getByRole('button', { name: 'Wert eintragen' }).click();
  await seite.locator('#f-labor-name').fill('testwert a');
  await seite.locator('#f-labor-name').blur();
  await seite.locator('#f-labor-einheit').waitFor();
  await seite.waitForFunction(() => document.getElementById('f-labor-einheit')?.value === 'mmol/l');
  const vorschlag = `${await seite.locator('#f-labor-name').inputValue()}, ${await seite.locator('#f-labor-refMin').inputValue()} bis ${await seite.locator('#f-labor-refMax').inputValue()} ${await seite.locator('#f-labor-einheit').inputValue()}`;
  await seite.locator('#f-labor-wert').fill('4,2');
  await seite.getByRole('button', { name: 'Laborwert speichern' }).click();
  await seite.locator('.laborgruppe details').waitFor();
  const neuester = (await seite.locator('.laborwert').innerText()).replace(/\s+/g, ' ');
  const status = await seite.locator('.laborgruppe > p.klein').innerText();
  pruefe('Zweiter Wert: Einheit und Bereich werden vorgeschlagen, Verlauf je Name', vorschlag === 'Testwert A, 3,5 bis 5 mmol/l' && neuester.startsWith('4,2 mmol/l') && status.startsWith('im Bereich') && (await seite.locator('.laborgruppe').count()) === 1,
    `Vorschlag: ${vorschlag}; neuester: ${neuester}, ${status}; ${await seite.locator('.laborgruppe summary').innerText()}`);
  await bild(seite, '17-labor');

  await seite.locator('.laborgruppe > .zeilen .rund').click();
  await seite.locator('.laborgruppe .merkzettel').waitFor();
  await seite.getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('.laborgruppe details').waitFor();
  pruefe('Laborwert löschen und zurückholen', (await seite.locator('.laborwert').innerText()).startsWith('4,2'), 'nach Rückgängig wieder 2 Werte');

  /* Symptome */
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.slot').first().waitFor();
  await trageEin(seite, 'Frühstück', 'apfel', 150);
  await trageEin(seite, 'Mittagessen', 'reis', 200);
  await seite.goto(`${URL_APP}#/fortschritt/symptome`);
  await seite.locator('h1', { hasText: 'Symptome' }).waitFor();
  const trage = async (art, staerke, haken) => {
    await seite.getByRole('button', { name: 'Symptom eintragen' }).click();
    await seite.locator('#symptom-mahlzeiten .haken').first().waitFor();
    await seite.locator('#f-symptom-art').fill(art);
    await seite.locator('dialog .wahl-knopf', { hasText: String(staerke) }).click();
    for (const index of haken) await seite.locator('#symptom-mahlzeiten input').nth(index).check();
    await seite.getByRole('button', { name: 'Symptom speichern' }).click();
    await seite.locator('dialog').waitFor({ state: 'detached' });
  };
  await seite.getByRole('button', { name: 'Symptom eintragen' }).click();
  await seite.getByRole('button', { name: 'Symptom speichern' }).click();
  const artFehler = await seite.locator('dialog .fehlertext').first().innerText();
  await seite.locator('dialog').getByRole('button', { name: 'Schließen' }).click();
  await trage('Testsymptom', 4, [0, 1]);
  await trage('Testsymptom', 2, [0]);
  const zeilen = await seite.locator('.seite > .zeilen .zeile-name').allInnerTexts();
  pruefe('Symptom mit Stärke, Uhrzeit und Zuordnung zu Mahlzeiten', zeilen.length === 2 && zeilen.some((t) => t.includes('Stärke 4') && t.includes('Davor: ') && t.includes('Uhr')), `„${artFehler}“ ohne Angabe; gespeichert: ${zeilen.map((t) => t.replace(/\n/g, ' | ')).join(' ; ')}`);
  const tabelle = (await seite.locator('#vor-symptomen').innerText()).replace(/\s+/g, ' ');
  pruefe('Übersicht: was öfter vor Symptomen gegessen wurde', (await seite.locator('#vor-symptomen tr').count()) === 1 && tabelle.includes('bei 2 von 2 Symptomen'), tabelle);
  await bild(seite, '18-symptome');
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.seite > .zeilen .zeile').first().waitFor();

  const unsinn = [];
  const mass = [];
  for (const [route, warteAuf] of [['fortschritt/labor', '.laborgruppe'], ['fortschritt/symptome', '#vor-symptomen']]) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator(warteAuf).first().waitFor();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    mass.push(`${route} ${b.inhalt}/${b.fenster}`);
    if (b.inhalt > b.fenster) unsinn.push(`${route} zu breit`);
    if (/\b(null|undefined|NaN)\b/.test(await seite.locator('body').innerText())) unsinn.push(`${route}: null/undefined/NaN im Text`);
    const klein = await seite.evaluate(() => [...document.querySelectorAll('button, a, select, summary, input:not([type=checkbox])')].filter((e) => e.offsetParent).map((e) => ({ t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 18), h: Math.round(e.getBoundingClientRect().height) })).filter((e) => e.h < 40));
    if (klein.length) unsinn.push(`${route}: Tippflächen unter 40 px ${JSON.stringify(klein)}`);
  }
  pruefe('Labor und Symptome: Daten bleiben nach Neuladen; Breite, Text, Tippflächen', unsinn.length === 0, unsinn.join(' | ') || mass.join(', '));
  pruefe('Befund-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function importLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser, { permissions: ['clipboard-read', 'clipboard-write'] });
  const beispiel = (name) => fs.readFileSync(path.resolve(__dirname, '..', 'test', 'daten', name), 'utf8');
  await seite.goto(`${URL_APP}#/rezepte`, { waitUntil: 'networkidle' });
  await seite.getByRole('link', { name: 'Rezept importieren' }).click();
  await seite.locator('#f-import-text').waitFor();
  await seite.getByRole('button', { name: 'Rezept erkennen' }).click();
  const leerMeldung = await seite.locator('#import-ergebnis').innerText();
  await seite.locator('#f-import-text').fill('https://example.org/rezept/123');
  await seite.getByRole('button', { name: 'Rezept erkennen' }).click();
  const nurAdresse = await seite.locator('#import-ergebnis').innerText();
  pruefe('Import: leeres Feld und bloße Adresse werden erklärt, nichts wird abgerufen', leerMeldung.includes('Füge zuerst') && nurAdresse.includes('ruft keine fremden Seiten ab'), `„${leerMeldung}“ | „${nurAdresse.slice(0, 60)}…“`);

  await seite.locator('#f-import-text').fill(beispiel('rezept-text.txt'));
  await seite.getByRole('button', { name: 'Rezept erkennen' }).click();
  await seite.locator('#import-ergebnis h2').waitFor();
  const zeilen = await seite.locator('#import-ergebnis .zeile').evaluateAll((z) => z.map((x) => x.innerText.replace(/\n+/g, ' → ')));
  const kopfzeile = await seite.locator('#import-ergebnis .klein').first().innerText();
  pruefe('Import aus Text: Name, Portionen, Zutaten zugeordnet, Unsicheres markiert', (await seite.locator('#import-ergebnis h2').innerText()) === 'Linsen-Eintopf' && zeilen.length === 7 && kopfzeile.includes('4 Portionen') && kopfzeile.includes('3 Schritte') && zeilen.some((z) => z.includes('geschätzt')) && zeilen.some((z) => z.includes('nicht gefunden')),
    `${kopfzeile} Beispiele: ${zeilen.slice(0, 2).join(' ; ')} ; ${zeilen.find((z) => z.includes('nicht gefunden'))}`);
  await bild(seite, '19-import');

  await seite.getByRole('button', { name: 'Ins Rezeptformular übernehmen' }).click();
  await seite.locator('#f-schritt-2').waitFor();
  const uebernommen = { name: await seite.locator('#f-name').inputValue(), portionen: await seite.locator('#f-portionen').inputValue(), zutaten: await seite.locator('.rezeptzeile').count(), schritt: await seite.locator('#f-schritt-0').inputValue() };
  // Mengen, die der Import nicht kennt, trägt der Nutzer im Formular nach
  for (const feld of await seite.locator('.gramm-eingabe').all()) if (!(await feld.inputValue())) await feld.fill('50');
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  await seite.locator('.schritte').waitFor();
  pruefe('Import landet als Entwurf im Rezeptformular und lässt sich speichern', uebernommen.name === 'Linsen-Eintopf' && uebernommen.portionen === '4' && uebernommen.zutaten >= 3 && (await seite.locator('.schritte > li').count()) === 3,
    `Formular: ${uebernommen.name}, ${uebernommen.portionen} Portionen, ${uebernommen.zutaten} Zutaten, erster Schritt „${uebernommen.schritt.slice(0, 40)}…“; gespeichert mit 3 Schritten`);

  await seite.goto(`${URL_APP}#/rezepte/import`);
  await seite.locator('#f-import-text').fill(beispiel('rezept-schema.html'));
  await seite.getByRole('button', { name: 'Rezept erkennen' }).click();
  await seite.locator('#import-ergebnis h2').waitFor();
  const schema = await seite.locator('#import-ergebnis .klein').first().innerText();
  pruefe('Import aus Schema.org-Daten eines eingefügten Seitenquelltexts', (await seite.locator('#import-ergebnis h2').innerText()) === 'Haferbrei mit Apfel & Zimt' && schema.includes('Rezeptdaten der Seite') && schema.includes('2 Portionen'), schema);

  // Android "Teilen": Die App wird mit Parametern geöffnet
  const geteilt = `${URL_APP}?titel=${encodeURIComponent('Schnelles Müsli')}&text=${encodeURIComponent('80 g Haferflocken\n1 Banane\n200 ml Milch\nAlles in eine Schale geben und fünf Minuten quellen lassen.')}`;
  await seite.goto(geteilt, { waitUntil: 'networkidle' });
  await seite.locator('#import-ergebnis h2').waitFor();
  const adresse = await seite.evaluate(() => `${location.search}|${location.hash}`);
  const manifest = await seite.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
  pruefe('Share Target: geteilter Text öffnet den Import und wird sofort erkannt', adresse === '|#/rezepte/import' && (await seite.locator('#import-ergebnis h2').innerText()) === 'Schnelles Müsli' && manifest.share_target?.params?.text === 'text',
    `Adresse aufgeräumt („${adresse}“), erkannt: ${await seite.locator('#import-ergebnis h2').innerText()}, ${await seite.locator('#import-ergebnis .klein').first().innerText()}`);

  /* Coach-Export */
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.slot').first().waitFor();
  await trageEin(seite, 'Frühstück', 'haferflocken', 80);
  await trageEin(seite, 'Mittagessen', 'reis', 200);
  await seite.goto(`${URL_APP}#/mehr/coach`);
  await seite.getByRole('button', { name: 'Bericht erstellen' }).click();
  await seite.locator('#f-coach-text').waitFor();
  const bericht = await seite.locator('#f-coach-text').inputValue();
  await seite.getByRole('button', { name: 'Bericht kopieren' }).click();
  await seite.locator('.hinweis', { hasText: 'Bericht kopiert' }).waitFor();
  const kopie = await seite.evaluate(() => navigator.clipboard.readText());
  await seite.getByRole('button', { name: 'Letzte Woche' }).click();
  await seite.waitForFunction((alt) => document.getElementById('f-coach-text').value !== alt, bericht);
  const letzte = await seite.locator('#f-coach-text').inputValue();
  pruefe('Coach-Export: Wochenbericht als Text, kopierbar, Woche wählbar', bericht.startsWith('Wochenbericht ') && bericht.includes('ERNÄHRUNG') && bericht.includes('Schnitt je Tag aus 1 Tag') && kopie === bericht && letzte.includes('Keine Einträge in dieser Woche'),
    `${bericht.split('\n').length} Zeilen, z. B. „${bericht.split('\n').find((z) => z.startsWith('- Energie'))}“; letzte Woche: „Keine Einträge …“`);
  await bild(seite, '20-coach');

  const unsinn = [];
  for (const [route, warteAuf] of [['rezepte/import', '#f-import-text'], ['mehr', '.menuepunkt']]) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator(warteAuf).first().waitFor();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    if (b.inhalt > b.fenster) unsinn.push(`${route} zu breit (${b.inhalt})`);
    if (/\b(null|undefined|NaN)\b/.test(await seite.locator('body').innerText())) unsinn.push(`${route}: null/undefined/NaN im Text`);
    const klein = await seite.evaluate(() => [...document.querySelectorAll('button, a, select, summary, textarea, input:not([type=checkbox]):not([type=file])')].filter((e) => e.offsetParent).map((e) => ({ t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 18), h: Math.round(e.getBoundingClientRect().height) })).filter((e) => e.h < 40));
    if (klein.length) unsinn.push(`${route}: Tippflächen unter 40 px ${JSON.stringify(klein)}`);
  }
  pruefe('Import und Mehr: Breite, Text, Tippflächen', unsinn.length === 0, unsinn.join(' | ') || 'beide Seiten in Ordnung');
  pruefe('Import-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function angebotLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  const tag = (versatz) => seite.evaluate((v) => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() + v); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }, versatz);
  await seite.goto(`${URL_APP}#/zutaten/basis%3Aapfel`, { waitUntil: 'networkidle' });
  await seite.locator('.angebot-bereich').waitFor();
  const leer = await seite.locator('.angebot-bereich p.klein').innerText();
  await seite.getByRole('button', { name: 'Angebot eintragen' }).click();
  await seite.getByRole('button', { name: 'Angebot speichern' }).click();
  const pflicht = await seite.locator('dialog .fehlertext').allInnerTexts();
  await seite.locator('#f-angebot-markt').fill('Testmarkt');
  await seite.locator('#f-angebot-preis').fill('1,99');
  await seite.locator('#f-angebot-menge').fill('1 kg');
  await seite.locator('#f-angebot-gueltigBis').fill(await tag(3));
  await seite.getByRole('button', { name: 'Angebot speichern' }).click();
  await seite.locator('.angebot-bereich .zeile').waitFor();
  const zeile = (await seite.locator('.angebot-bereich .zeile-name').innerText()).replace(/\n/g, ' | ');
  pruefe('Angebot an einer Zutat eintragen', leer.includes('Kein aktuelles') && pflicht.length === 2 && zeile.startsWith('Testmarkt | 1,99 € für 1 kg, bis '), `Pflichtfehler: ${pflicht.join(' | ')}; gespeichert: ${zeile}`);

  // Ein günstigeres und ein abgelaufenes Angebot direkt in die Datenbank
  const gestern = await tag(-1);
  await seite.evaluate((abgelaufenBis) => new Promise((ok, nein) => {
    const a = indexedDB.open('elan');
    a.onsuccess = () => {
      const t = a.result.transaction('angebote', 'readwrite');
      t.objectStore('angebote').put({ id: 'test-guenstig', zutatId: 'basis:apfel', zutatName: 'Apfel', markt: 'Günstigmarkt', preis: 1.49, quelle: 'hand' });
      t.objectStore('angebote').put({ id: 'test-alt', zutatId: 'basis:apfel', zutatName: 'Apfel', markt: 'Altmarkt', preis: 0.5, gueltigBis: abgelaufenBis, quelle: 'hand' });
      t.oncomplete = () => { a.result.close(); ok(); };
      t.onerror = () => nein(t.error);
    };
  }), gestern);
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.angebot-bereich .zeile').first().waitFor();
  const maerkte = await seite.locator('.angebot-bereich .zeile-name').evaluateAll((z) => z.map((x) => x.firstChild.textContent));
  pruefe('Abgelaufene Angebote verschwinden, das günstigste steht oben', maerkte.join() === 'Günstigmarkt,Testmarkt', `bei der Zutat: ${maerkte.join(', ')} (Altmarkt mit 0,50 € bis gestern fehlt)`);

  await seite.goto(`${URL_APP}#/woche`);
  await seite.locator('.plantag.heute .plus').click();
  await seite.locator('dialog input[type=search]').fill('apfel');
  await seite.locator('dialog .zeilen .zeile', { hasText: /^Apfel/ }).first().click();
  await seite.locator('#f-gramm').fill('340');
  await seite.getByRole('button', { name: 'Einplanen', exact: true }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.getByRole('link', { name: 'Einkaufsliste' }).click();
  await seite.locator('.haken').first().waitFor();
  const posten = (await seite.locator('.haken').first().innerText()).replace(/\n+/g, ' | ');
  pruefe('Einkaufsliste zeigt das günstigste aktuelle Angebot', posten.includes('Angebot Günstigmarkt: 1,49 €'), posten);
  await bild(seite, '21-einkauf-angebot');

  await seite.goto(`${URL_APP}#/woche`);
  await seite.getByRole('link', { name: 'Angebote' }).click();
  await seite.locator('h1', { hasText: 'Angebote' }).waitFor();
  const gruppen = await seite.locator('.seite > h2').allInnerTexts();
  await seite.locator('#angebote-abgelaufen summary').click();
  await seite.getByRole('button', { name: 'Abgelaufene löschen' }).click();
  await seite.locator('.hinweis', { hasText: 'abgelaufene gelöscht' }).waitFor();
  await seite.locator('#angebote-abgelaufen').waitFor({ state: 'detached' });
  pruefe('Übersicht nach Markt, Abgelaufene lassen sich aufräumen', gruppen.join() === 'Günstigmarkt,Testmarkt', `Märkte: ${gruppen.join(', ')}; 1 abgelaufenes gelöscht`);

  const datei = path.resolve(__dirname, '..', 'test', 'daten', 'angebote-beispiel.json');
  await seite.locator('#f-angebote-datei').setInputFiles(datei);
  await seite.locator('.hinweis', { hasText: 'eingelesen' }).waitFor();
  const meldung = await seite.locator('.hinweis span').innerText();
  await seite.locator('.seite > h2', { hasText: 'Testmarkt Nord' }).waitFor();
  await seite.locator('#f-angebote-datei').setInputFiles(datei);
  await seite.locator('.hinweis', { hasText: 'eingelesen' }).waitFor();
  await seite.waitForTimeout(300);
  const anzahl = await seite.locator('.seite > .zeilen .zeile').count();
  pruefe('Angebotsdatei einlesen: zugeordnet, Unbekanntes genannt, erneutes Einlesen ersetzt', meldung.startsWith('2 Angebote eingelesen. Nicht zugeordnet: Einhornfilet. 2 Zeilen ungültig.') && anzahl === 4, `„${meldung}“; nach zweimaligem Einlesen ${anzahl} aktuelle Angebote (2 von Hand, 2 aus der Datei)`);
  await bild(seite, '22-angebote');

  const unsinn = [];
  for (const [route, warteAuf] of [['angebote', '#f-angebote-datei'], ['zutaten/basis%3Aapfel', '.angebot-bereich']]) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator(warteAuf).first().waitFor({ state: 'attached' });
    await seite.locator('h1').waitFor();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    if (b.inhalt > b.fenster) unsinn.push(`${route} zu breit (${b.inhalt})`);
    if (/\b(null|undefined|NaN)\b/.test(await seite.locator('body').innerText())) unsinn.push(`${route}: null/undefined/NaN im Text`);
    const klein = await seite.evaluate(() => [...document.querySelectorAll('button, a, select, summary, label.knopf, input:not([type=checkbox]):not([type=file])')].filter((e) => e.offsetParent).map((e) => ({ t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 18), h: Math.round(e.getBoundingClientRect().height) })).filter((e) => e.h < 40));
    if (klein.length) unsinn.push(`${route}: Tippflächen unter 40 px ${JSON.stringify(klein)}`);
  }
  pruefe('Angebote: Breite, Text, Tippflächen', unsinn.length === 0, unsinn.join(' | ') || 'beide Seiten in Ordnung');
  pruefe('Angebots-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function feinschliffLauf(browser) {
  // Alle Werte in diesem Lauf sind erfunden.
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(URL_APP, { waitUntil: 'networkidle' });
  await seite.locator('.slot').first().waitFor();
  const schreibe = (saetze) => seite.evaluate((liste) => new Promise((ok, nein) => {
    const zwei = (n) => String(n).padStart(2, '0');
    const tag = (zurueck) => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() - zurueck); return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`; };
    const a = indexedDB.open('elan');
    a.onsuccess = () => {
      const t = a.result.transaction([...new Set(liste.map((x) => x.store))], 'readwrite');
      for (const { store, satz, vorTagen, feld = 'datum' } of liste) t.objectStore(store).put(vorTagen === undefined ? satz : { ...satz, [feld]: tag(vorTagen) });
      t.oncomplete = () => { a.result.close(); ok(); };
      t.onerror = () => nein(t.error);
    };
  }), saetze);
  const eintrag = (n) => ({ store: 'eintraege', vorTagen: 0, satz: { id: `t${n}`, slot: 'mittag', zutatId: 'basis:apfel', name: 'Apfel', marke: '', gramm: 100, je100: { kcal: 52, protein: 0.3 }, erstellt: `2026-01-01T0${n}:00:00Z` } });
  const messung = (art, vorTagen, wert, zusatz = '') => ({ store: 'messungen', vorTagen, satz: { id: `${art}|${vorTagen}${zusatz}`, art, wert } });

  await schreibe([1, 2, 3, 4].map(eintrag));
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.eintrag').first().waitFor();
  const beiVier = await seite.locator('.backup-erinnerung').count();
  await schreibe([eintrag(5)]);
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.backup-erinnerung').waitFor();
  const ohneBackup = await seite.locator('.backup-erinnerung p').innerText();
  await schreibe([{ store: 'einstellungen', vorTagen: 20, feld: 'wert', satz: { schluessel: 'letztesBackup' } }]);
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.backup-erinnerung').waitFor();
  const altesBackup = await seite.locator('.backup-erinnerung p').innerText();
  await schreibe([{ store: 'einstellungen', vorTagen: 0, feld: 'wert', satz: { schluessel: 'letztesBackup' } }]);
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.eintrag').first().waitFor();
  pruefe('Backup-Erinnerung: erst ab fünf Einträgen, ohne Backup oder nach 14 Tagen, sonst still', beiVier === 0 && ohneBackup.includes('noch kein Backup') && altesBackup === 'Dein letztes Backup ist 20 Tage her.' && (await seite.locator('.backup-erinnerung').count()) === 0,
    `4 Einträge: nichts; 5 Einträge: „${ohneBackup}“; danach „${altesBackup}“; frisches Backup: nichts`);

  await schreibe([
    messung('schlaf', 2, 7), messung('schlaf', 1, 6.5), messung('schlaf', 0, 8),
    messung('wasser', 1, 500, 'a'), messung('wasser', 1, 750, 'b'), messung('wasser', 0, 2000),
    messung('mass:taille', 60, 86), messung('mass:taille', 0, 84.5),
    messung('schritte', 0, 9000),
  ]);
  await seite.goto(`${URL_APP}#/fortschritt`);
  await seite.locator('#verlaeufe .verlauf').first().waitFor();
  const linien = await seite.locator('#verlaeufe figcaption').allInnerTexts();
  pruefe('Verläufe für Wasser, Schlaf und Maße; ein einzelner Wert ergibt keine Linie', linien.length === 3 && linien.some((t) => t.startsWith('Wasser') && t.includes('von 1.250 bis 2.000 ml')) && linien.some((t) => t.startsWith('Taille') && t.includes('180 Tagen')) && !linien.some((t) => t.startsWith('Schritte')),
    linien.join(' | '));
  await bild(seite, '23-verlaeufe');

  await schreibe([{ store: 'rezepte', satz: { id: 'test-kopie', name: 'Testsuppe', portionen: 2, zutaten: [{ zutatId: 'basis:apfel', name: 'Apfel', marke: '', gramm: 300, je100: { kcal: 52 } }], schritte: [{ text: 'Erster Schritt.' }, { text: 'Zweiter Schritt.', prinzip: 'Erfundenes Prinzip.' }] } }]);
  await seite.goto(`${URL_APP}#/rezepte/test-kopie`);
  await seite.getByRole('button', { name: 'Kopieren' }).click();
  await seite.locator('#f-schritt-1').waitFor();
  const kopieName = await seite.locator('#f-name').inputValue();
  await seite.getByRole('button', { name: 'Schritt 2 nach oben' }).click();
  const getauscht = `${await seite.locator('#f-schritt-0').inputValue()} / ${await seite.locator('#f-prinzip-0').inputValue()} / ${await seite.locator('#f-schritt-1').inputValue()}`;
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  await seite.locator('.schritte').waitFor();
  await seite.goto(`${URL_APP}#/rezepte`);
  await seite.locator('.zeilen a.zeile').first().waitFor();
  const namen = await seite.locator('.zeilen .zeile-name').evaluateAll((z) => z.map((x) => x.firstChild.textContent));
  pruefe('Rezept kopieren und Schritte umsortieren', kopieName === 'Testsuppe (Kopie)' && getauscht === 'Zweiter Schritt. / Erfundenes Prinzip. / Erster Schritt.' && namen.join() === 'Testsuppe,Testsuppe (Kopie)',
    `Formular: ${kopieName}; nach „nach oben“: ${getauscht}; Liste: ${namen.join(', ')}`);

  const unsinn = [];
  await schreibe([{ store: 'einstellungen', vorTagen: 20, feld: 'wert', satz: { schluessel: 'letztesBackup' } }]);
  for (const [route, warteAuf, oeffne] of [['heute', '.backup-erinnerung', null], ['fortschritt', '#verlaeufe', null], ['rezepte/test-kopie/bearbeiten', '#f-schritt-1', null]]) {
    await seite.goto(`${URL_APP}#/${route}`);
    await seite.locator(warteAuf).first().waitFor();
    if (oeffne && !(await seite.locator('#verlaeufe').getAttribute('open'))) await seite.locator(oeffne).click();
    const b = await seite.evaluate(() => ({ inhalt: document.documentElement.scrollWidth, fenster: window.innerWidth }));
    if (b.inhalt > b.fenster) unsinn.push(`${route} zu breit (${b.inhalt})`);
    if (/\b(null|undefined|NaN)\b/.test(await seite.locator('body').innerText())) unsinn.push(`${route}: null/undefined/NaN im Text`);
    const klein = await seite.evaluate(() => [...document.querySelectorAll('button, a, select, summary, textarea, input:not([type=checkbox]):not([type=file])')].filter((e) => e.offsetParent && !e.closest('svg')).map((e) => ({ t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 22), h: Math.round(e.getBoundingClientRect().height) })).filter((e) => e.h < 40));
    if (klein.length) unsinn.push(`${route}: Tippflächen unter 40 px ${JSON.stringify(klein)}`);
  }
  pruefe('Feinschliff: Breite, Text, Tippflächen', unsinn.length === 0, unsinn.join(' | ') || 'drei Seiten in Ordnung');
  pruefe('Feinschliff-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function appLauf(browser) {
  // Bildet die Android-App nach: window.Capacitor mit isNativePlatform() und nativePromise(), das jeden Aufruf mitschreibt.
  const { kontext, seite, fehler, fremd } = await neueSeite(browser);
  await kontext.addInitScript((offAntwort) => {
    window.__aufrufe = [];
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      nativePromise: async (plugin, methode, optionen) => {
        window.__aufrufe.push({ plugin, methode, optionen });
        if (plugin === 'Filesystem' && methode === 'writeFile') return { uri: `file:///data/cache/${optionen.path}` };
        // Produkt per Barcode: erstes Produkt der Beispieldaten mit kcal (erfunden), sonst die Suchliste
        if (plugin === 'CapacitorHttp' && String(optionen.url).includes('/api/v2/product/')) return { status: 200, data: { product: offAntwort.products.find((p) => p.nutriments?.['energy-kcal_100g']) }, headers: {} };
        if (plugin === 'CapacitorHttp') return { status: 200, data: offAntwort, headers: {} };
        // Barcode-Scanner: liefert einen gültigen EAN-13 (Beispielnummer aus der GS1-Beschreibung)
        if (plugin === 'CapacitorBarcodeScanner') return { ScanResult: window.__scanCode ?? '4006381333931', format: 9 };
        // Health Connect mit erfundenen Werten: heute 6.543 Schritte, 79,9 kg, letzte Nacht 7,5 h Schlaf
        if (plugin === 'Health') {
          const heute = (stunde, minute = 0) => { const d = new Date(); d.setHours(stunde, minute, 0, 0); return d.toISOString(); };
          const gestern = (stunde) => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(stunde, 0, 0, 0); return d.toISOString(); };
          if (methode === 'isAvailable') return { available: true, platform: 'android' };
          if (methode === 'checkAuthorization') return { readAuthorized: window.__hcErlaubt ?? [] };
          if (methode === 'requestAuthorization') { window.__hcErlaubt = optionen.read; return { readAuthorized: optionen.read }; }
          if (methode === 'queryAggregated') return { samples: [{ startDate: heute(0), endDate: heute(23), value: 6543, unit: 'count' }] };
          if (methode === 'readSamples' && optionen.dataType === 'weight') return { samples: [{ startDate: heute(7), endDate: heute(7), value: 79.9, unit: 'kilogram' }] };
          if (methode === 'readSamples' && optionen.dataType === 'sleep') return { samples: [{ startDate: gestern(23), endDate: heute(6, 30), value: 450, unit: 'minute', sleepState: 'light' }] };
          if (methode === 'readSamples' && optionen.dataType === 'restingHeartRate') return { samples: [{ startDate: heute(6), endDate: heute(6), value: 61, unit: 'bpm' }] };
          if (methode === 'readSamples' && optionen.dataType === 'bodyFat') return { samples: [{ startDate: heute(7), endDate: heute(7), value: 17.8, unit: 'percent' }] };
          if (methode === 'readSamples' && optionen.dataType === 'heartRateVariability') return { samples: [{ startDate: heute(3), endDate: heute(3), value: 44, unit: 'millisecond' }, { startDate: heute(5), endDate: heute(5), value: 52, unit: 'millisecond' }] };
          if (methode === 'queryWorkouts') return { workouts: [{ workoutType: 'strengthTraining', duration: 3600, startDate: heute(10), endDate: heute(11) }] };
        }
        // Benachrichtigungen: Erlaubnis zuerst offen; __verweigern spielt „Nicht zulassen“ nach
        if (plugin === 'LocalNotifications') {
          if (methode === 'checkPermissions') return { display: window.__benachrichtigung ?? 'prompt' };
          if (methode === 'requestPermissions') { window.__benachrichtigung = window.__verweigern ? 'denied' : 'granted'; return { display: window.__benachrichtigung }; }
          if (methode === 'schedule') return { notifications: optionen.notifications.map((n) => ({ id: n.id })) };
        }
        return {};
      },
    };
    // Capacitor setzt diese Werte, sobald die Seite steht; vorher gibt es noch kein <html>
    document.addEventListener('readystatechange', () => {
      document.documentElement.style.setProperty('--safe-area-inset-top', '32px');
      document.documentElement.style.setProperty('--safe-area-inset-bottom', '24px');
    }, { once: true });
  }, JSON.parse(OFF_BEISPIEL));
  await seite.goto(`${URL_APP}#/mehr/backup`, { waitUntil: 'networkidle' });
  await seite.getByRole('button', { name: 'Backup speichern' }).waitFor();
  const texte = await seite.locator('.seite').innerText();
  pruefe('App: Texte passen zur App, „Speicher schützen“ entfällt', texte.includes('Deine Daten liegen nur in dieser App') && !texte.includes('Speicher schützen'), 'Backup-Text für die App, Abschnitt „Speicher“ ausgeblendet');

  const leisten = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'SystemBars').map((a) => a.optionen.style));
  pruefe('App: Symbole der Systemleisten hell auf dunklem Blatt', leisten.length > 0 && leisten.every((s) => s === 'DARK'), `SystemBars.setStyle: ${leisten.join(', ') || 'kein Aufruf'}`);
  await seite.evaluate(() => { window.__aufrufe = []; });
  await seite.getByRole('button', { name: 'Backup speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Backup erstellt' }).waitFor();
  const backupAufrufe = await seite.evaluate(() => window.__aufrufe.map((a) => `${a.plugin}.${a.methode}`));
  const datei = await seite.evaluate(() => window.__aufrufe.find((a) => a.methode === 'writeFile').optionen);
  const geteilt = await seite.evaluate(() => window.__aufrufe.find((a) => a.plugin === 'Share').optionen);
  const inhalt = JSON.parse(datei.data);
  pruefe('App: Backup wird als Datei angelegt und über das Teilen-Menü abgelegt', backupAufrufe.join() === 'Filesystem.writeFile,Share.share' && datei.directory === 'CACHE' && inhalt.app === 'elan' && geteilt.files[0] === `file:///data/cache/${datei.path}`,
    `${backupAufrufe.join(' → ')}; Datei ${datei.path}, Schema ${inhalt.schemaVersion}`);

  await seite.evaluate(() => { window.__aufrufe = []; });
  await seite.goto(`${URL_APP}#/mehr/coach`);
  await seite.getByRole('button', { name: 'Bericht erstellen' }).click();
  await seite.locator('#f-coach-text').waitFor();
  await seite.locator('#coach-ausgabe').getByRole('button', { name: 'Teilen' }).click();
  await seite.waitForFunction(() => window.__aufrufe.some((a) => a.plugin === 'Share'));
  const coach = await seite.evaluate(() => window.__aufrufe.find((a) => a.plugin === 'Share').optionen);
  pruefe('App: Coach-Bericht über das native Teilen-Menü', coach.text.startsWith('Wochenbericht ') && coach.title === 'Wochenbericht', `Share.share mit ${coach.text.split('\n').length} Zeilen Text`);

  await seite.evaluate(() => { window.__aufrufe = []; });
  await seite.goto(`${URL_APP}#/zutaten`);
  await seite.locator('input[type=search]').fill('skyr');
  await seite.getByRole('button', { name: /bei Open Food Facts suchen/ }).click();
  await seite.getByRole('button', { name: 'Übernehmen' }).first().waitFor();
  const http = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'CapacitorHttp').map((a) => a.optionen.url));
  pruefe('App: Open Food Facts über natives HTTP, nicht über fetch', http.length === 1 && http[0].startsWith('https://world.openfoodfacts.org/') && !fremd.has('world.openfoodfacts.org'),
    `1 Aufruf CapacitorHttp.request, kein fetch an fremde Server (${[...fremd].join(', ') || 'keiner'})`);

  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.slot').first().waitFor();
  const abstaende = await seite.evaluate(() => ({
    oben: parseFloat(getComputedStyle(document.querySelector('.inhalt')).paddingTop),
    // Abstand der Tippflächen zum unteren Rand: Innenabstand der Leiste plus ihr Abstand zum Rand (falls die Leiste schwebt)
    unten: (() => { const n = document.querySelector('.navigation'); return innerHeight - n.getBoundingClientRect().bottom + parseFloat(getComputedStyle(n).paddingBottom); })(),
  }));
  pruefe('App: Abstand zu Status- und Gestenleiste aus den Werten von Capacitor', abstaende.oben >= 32 && abstaende.unten >= 24, `oben ${abstaende.oben} px, unten ${abstaende.unten} px (vorgegeben 32 und 24)`);
  await bild(seite, '24-app-heute');

  // Widget: Heute schickt die Werte des Tages an das Android-Widget
  const widget = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'ElanWidget').at(-1)?.optionen);
  const heuteIso = await seite.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  pruefe('App: Widget bekommt kcal übrig und Wasser von heute', widget?.datum === heuteIso && Number.isInteger(widget?.kcalUebrig) && widget?.wasserZielMl === 2500,
    widget ? `${widget.datum}: ${widget.kcalUebrig} kcal übrig, ${widget.wasserMl} von ${widget.wasserZielMl} ml` : 'kein Aufruf');

  // Vibration: Wasser tippt leicht an; unter Darstellung abschaltbar
  await seite.evaluate(() => { window.__aufrufe = []; });
  await seite.locator('.kachel.makro-wasser').click();
  await seite.locator('.kachel.makro-wasser .kachel-wert', { hasText: '250 ml' }).waitFor();
  const tipp = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'Haptics').map((a) => `${a.methode}:${a.optionen.style ?? a.optionen.type}`));
  await trageEin(seite, 'Frühstück', 'apfel', 100);
  const erfolg = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'Haptics').map((a) => `${a.methode}:${a.optionen.style ?? a.optionen.type}`));
  await seite.goto(`${URL_APP}#/mehr/darstellung`);
  await seite.getByRole('switch', { name: /Vibration beim Tippen/ }).uncheck();
  await seite.goto(`${URL_APP}#/heute`);
  await seite.evaluate(() => { window.__aufrufe = []; });
  await seite.locator('.kachel.makro-wasser').click();
  await seite.locator('.kachel.makro-wasser .kachel-wert', { hasText: '500 ml' }).waitFor();
  const ohne = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'Haptics').length);
  // Health Connect: verbinden, abgleichen; eigene Eingaben bleiben
  await seite.goto(`${URL_APP}#/mehr/healthconnect`);
  await seite.getByRole('button', { name: 'Mit Health Connect verbinden' }).click();
  await seite.locator('.hinweis', { hasText: 'übernommen' }).waitFor();
  const hcHinweis = await seite.locator('.hinweis').innerText();
  const angefragt = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'Health' && a.methode === 'requestAuthorization').map((a) => a.optionen.read.join('+')));
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('#f-schritte').waitFor();
  const hcWerte = `${await seite.locator('#f-gewicht').inputValue()}|${await seite.locator('#f-schlaf').inputValue()}|${await seite.locator('#f-schritte').inputValue()}`;
  const markiert = await seite.locator('.tageswerte label', { hasText: 'aus Health Connect' }).count();
  await seite.locator('#f-schritte').fill('7000');
  await seite.getByRole('button', { name: 'Tageswerte speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Tageswerte gespeichert' }).waitFor();
  await seite.goto(`${URL_APP}#/mehr/healthconnect`);
  await seite.getByRole('button', { name: 'Jetzt abgleichen' }).click();
  await seite.locator('.hinweis', { hasText: /übernommen|schon da/ }).waitFor();
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('#f-schritte').waitFor();
  const eigenBleibt = await seite.locator('#f-schritte').inputValue();
  const gymGewaehlt = await seite.locator('[aria-label=Tagestyp] .wahl-knopf[aria-pressed=true]').innerText();
  const quelleHinweis = await seite.locator('.tagestyp-quelle').count();
  await seite.goto(`${URL_APP}#/fortschritt`);
  await seite.locator('#mass-ruhepuls').waitFor();
  const koerperwerte = `${await seite.locator('#mass-ruhepuls .mass-wert').innerText()}|${await seite.locator('#mass-koerperfett .mass-wert').innerText()}|${await seite.locator('#mass-hrv .mass-wert').innerText()}`;
  pruefe('App: Ruhepuls, Körperfett, HRV (Tagesschnitt) und Tagestyp aus dem Training übernommen', koerperwerte === '61 bpm|17,8 %|48 ms' && gymGewaehlt === 'Gym' && quelleHinweis === 1,
    `${koerperwerte}; Tagestyp ${gymGewaehlt} mit Hinweis auf Health Connect: ${quelleHinweis}`);
  pruefe('App: Health Connect liest nur die sieben freigegebenen Arten; eigene Eingabe geht vor',
    angefragt.join() === 'steps+weight+sleep+restingHeartRate+bodyFat+heartRateVariability+workouts' && hcWerte === '79,9|7,5|6543' && markiert === 3 && eigenBleibt === '7000',
    `angefragt ${angefragt.join()}; „${hcHinweis}“; übernommen ${hcWerte} (${markiert} markiert); nach eigener Eingabe und erneutem Abgleich: ${eigenBleibt} Schritte`);

  // Erinnerungen: Einschalten fragt nach der Erlaubnis und plant täglich, ohne exakte Wecker
  const geplant = () => seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'LocalNotifications' && a.methode === 'schedule').at(-1)?.optionen.notifications ?? []);
  await seite.goto(`${URL_APP}#/mehr/erinnerungen`);
  await seite.locator('#f-erinnerung-wasser').check();
  await seite.locator('#f-wasser-zeit-3').waitFor();
  const wasserPlan = await geplant();
  await seite.locator('#wasser-zeit-dazu').click();
  await seite.locator('#f-wasser-zeit-4').waitFor();
  await seite.getByRole('button', { name: 'Erinnerung 1 entfernen' }).click();
  await seite.locator('#f-wasser-zeit-4').waitFor({ state: 'detached' });
  await seite.locator('#f-erinnerung-supplements').check();
  await seite.locator('#f-supplements-zeit').selectOption('07:30');
  await seite.waitForFunction(() => window.__aufrufe.some((a) => a.methode === 'schedule' && a.optionen.notifications.some((n) => n.id === 1101 && n.schedule.on.hour === 7)));
  const endPlan = await geplant();
  await bild(seite, '41-erinnerungen');
  await seite.evaluate(() => { window.__verweigern = true; window.__benachrichtigung = 'prompt'; });
  await seite.locator('#f-erinnerung-checkin').check();
  await seite.locator('.hinweis', { hasText: 'Benachrichtigungen sind für Elan aus' }).waitFor();
  // Die Seite zeichnet nach dem Speichern neu; erst dann zeigt der Schalter den gespeicherten Stand
  await seite.waitForFunction(() => document.getElementById('f-erinnerung-wasser')?.checked === false, null, { timeout: 5000 }).catch(() => {});
  const nachVerweigern = await seite.locator('#f-erinnerung-wasser').isChecked();
  await seite.goto(`${URL_APP}#/mehr`);
  const menueStand = await seite.locator('#menue-erinnerungen').innerText();
  const alleTaeglich = endPlan.every((n) => n.isExactNotification === false && n.schedule.on && n.schedule.allowWhileIdle);
  pruefe('App: Erinnerungen planen täglich, ohne exakte Wecker; ohne Erlaubnis bleibt alles aus',
    wasserPlan.map((n) => `${n.schedule.on.hour}`).join() === '10,13,16,19' && endPlan.map((n) => n.id).join() === '1001,1002,1003,1004,1101' && alleTaeglich && !nachVerweigern && /Aus/.test(menueStand),
    `Wasser ${wasserPlan.map((n) => n.schedule.on.hour).join('/')} Uhr; danach ${endPlan.map((n) => `${n.id}@${n.schedule.on.hour}:${String(n.schedule.on.minute).padStart(2, '0')}`).join(', ')}; täglich und ungenau: ${alleTaeglich}; nach „Nicht zulassen“ Wasser an: ${nachVerweigern}; Menü „${menueStand.replace(/\s+/g, ' ')}“`);

  pruefe('App: Vibration beim Tippen, abschaltbar', tipp.join() === 'impact:LIGHT' && erfolg.join() === 'impact:LIGHT,notification:SUCCESS' && ohne === 0, `Wasser: ${tipp.join() || 'kein Aufruf'}; nach Eintragen: ${erfolg.join()}; aus: ${ohne} Aufrufe`);
  pruefe('App-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  // Barcode-Scanner in der App: Lebensmittel → Scannen → Produkt aus Open Food Facts gespeichert und geöffnet
  await seite.goto(`${URL_APP}#/zutaten`);
  await seite.getByRole('button', { name: 'Strichcode scannen' }).click();
  await seite.waitForFunction(() => location.hash.startsWith('#/zutaten/off'));
  await seite.locator('.stern').waitFor();
  const scanAdresse = await seite.evaluate(() => location.hash);
  const scanName = await seite.locator('h1').innerText();
  const scanAufruf = await seite.evaluate(() => window.__aufrufe.find((a) => a.plugin === 'CapacitorBarcodeScanner'));
  // Zweiter Scan desselben Codes beim Eintragen: kein Abruf mehr, direkt die Menge
  const abrufeVorher = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'CapacitorHttp').length);
  await seite.goto(`${URL_APP}#/heute`);
  await seite.getByRole('button', { name: 'Zu Frühstück hinzufügen' }).click();
  await seite.locator('dialog').getByRole('button', { name: 'Strichcode scannen' }).click();
  await seite.locator('#f-gramm').waitFor();
  const blattTitel = await seite.locator('dialog .blatt-titel').innerText();
  const abrufeNachher = await seite.evaluate(() => window.__aufrufe.filter((a) => a.plugin === 'CapacitorHttp').length);
  pruefe('App: Barcode scannen, Produkt von Open Food Facts übernehmen; beim zweiten Scan ohne Netz direkt zur Menge',
    scanAdresse.startsWith('#/zutaten/off%3A') && scanName.length > 0 && scanAufruf?.methode === 'scanBarcode' && scanAufruf.optionen.android.scanningLibrary === 'mlkit' && blattTitel === scanName && abrufeNachher === abrufeVorher,
    `${scanAdresse}: „${scanName}“; Blatt „${blattTitel}“; Abrufe ${abrufeVorher} → ${abrufeNachher}`);
  await seite.keyboard.press('Escape');

  await kontext.close();
}

async function willkommenLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser, { einrichtung: true });
  await seite.goto(URL_APP, { waitUntil: 'networkidle' });
  await seite.locator('.willkommen h1').waitFor();
  const start = `${seite.url().split('#')[1]}: ${await seite.locator('h1').innerText()}, Leiste ${await seite.locator('.navigation').isVisible() ? 'sichtbar' : 'ausgeblendet'}`;
  await bild(seite, '25-willkommen', false);
  await seite.getByRole('button', { name: 'Los geht’s' }).click();
  await seite.locator('#f-start-gym').fill('3000');
  await seite.getByRole('button', { name: 'Weiter' }).click();
  await seite.locator('#f-start-geschlecht').selectOption('m');
  await seite.locator('#f-start-alter').selectOption('25');
  await seite.getByRole('button', { name: 'Fertig' }).click();
  await seite.locator('.slot').first().waitFor();
  const ziel = seite.url().split('#')[1];
  await seite.goto(`${URL_APP}#/mehr/ziele`);
  await seite.locator('#f-ziel-kcal').waitFor();
  const ziele = `${await seite.locator('#f-ziel-kcal').inputValue()} kcal, Eiweiß ${await seite.locator('#f-ziel-protein').inputValue()} g, KH ${await seite.locator('#f-ziel-kh').inputValue()} g, Fett ${await seite.locator('#f-ziel-fett').inputValue()} g`;
  const passt = (await seite.locator('.unterseite').innerText()).includes('passt zum Energieziel');
  await seite.goto(`${URL_APP}#/mehr/referenz`);
  const gruppe = `${await seite.locator('#f-ref-geschlecht').inputValue()}/${await seite.locator('#f-ref-alter').inputValue()}`;
  await seite.goto(URL_APP, { waitUntil: 'networkidle' });
  await seite.locator('.slot').first().waitFor();
  pruefe('Ersteinrichtung: drei Schritte, Ziele umgerechnet, Gruppe gespeichert, nur einmal', start.startsWith('/willkommen') && start.includes('ausgeblendet') && ziel === '/heute' && ziele.startsWith('3000 kcal, Eiweiß 150') && passt && gruppe === 'm/25' && !seite.url().includes('willkommen'),
    `${start}; danach ${ziel}; Gym ${ziele}, Makros passen: ${passt}; Gruppe ${gruppe}; zweiter Start ohne Einrichtung`);
  await kontext.close();

  // Wer schon Einträge hat (Update von einer älteren Fassung), sieht keine Einrichtung
  const zweit = await neueSeite(browser, { einrichtung: true });
  await zweit.seite.goto(`${URL_APP}manifest.webmanifest`);
  await zweit.seite.evaluate(() => new Promise((ok) => {
    const a = indexedDB.open('elan', 1);
    a.onupgradeneeded = () => { const db = a.result; db.createObjectStore('zutaten', { keyPath: 'id' }); db.createObjectStore('eintraege', { keyPath: 'id' }).createIndex('datum', 'datum'); db.createObjectStore('tage', { keyPath: 'datum' }); db.createObjectStore('einstellungen', { keyPath: 'schluessel' }); };
    a.onsuccess = () => { const t = a.result.transaction('eintraege', 'readwrite'); t.objectStore('eintraege').put({ id: 'alt', datum: '2026-01-01', slot: 'mittag', name: 'Apfel', gramm: 100, je100: { kcal: 52 } }); t.oncomplete = () => { a.result.close(); ok(); }; };
  }));
  await zweit.seite.goto(URL_APP, { waitUntil: 'networkidle' });
  await zweit.seite.locator('.slot').first().waitFor();
  pruefe('Ersteinrichtung entfällt, wenn schon Daten da sind', zweit.seite.url().endsWith('#/heute') || !zweit.seite.url().includes('willkommen'), zweit.seite.url().split('#')[1] || '/');
  pruefe('Einrichtungs-Lauf ohne Konsolenfehler', fehler.length === 0 && zweit.fehler.length === 0, [...fehler, ...zweit.fehler].slice(0, 3).join(' | ') || '0 Fehler');
  await zweit.kontext.close();
}

async function migrationsLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  // Datenbank im Aufbau von Schema-Version 1 anlegen, bevor die App sie öffnet (Seite ohne App-Code, gleiche Herkunft)
  await seite.goto(`${URL_APP}manifest.webmanifest`);
  await seite.evaluate(() => new Promise((ok, nein) => {
    const anfrage = indexedDB.open('elan', 1);
    anfrage.onupgradeneeded = () => {
      const db = anfrage.result;
      db.createObjectStore('zutaten', { keyPath: 'id' });
      db.createObjectStore('eintraege', { keyPath: 'id' }).createIndex('datum', 'datum');
      db.createObjectStore('tage', { keyPath: 'datum' });
      db.createObjectStore('einstellungen', { keyPath: 'schluessel' });
    };
    anfrage.onsuccess = () => {
      const db = anfrage.result;
      const d = new Date();
      const heute = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const t = db.transaction('eintraege', 'readwrite');
      t.objectStore('eintraege').put({ id: 'alt-1', datum: heute, slot: 'mittag', zutatId: 'basis:apfel', name: 'Apfel', marke: '', gramm: 170, je100: { kcal: 52 }, erstellt: d.toISOString() });
      t.oncomplete = () => { db.close(); ok(); };
      t.onerror = () => nein(t.error);
    };
    anfrage.onerror = () => nein(anfrage.error);
  }));
  await seite.goto(URL_APP, { waitUntil: 'networkidle' });
  await seite.locator('.eintrag').waitFor();
  const stand = await seite.evaluate(async () => {
    const info = (await indexedDB.databases()).find((d) => d.name === 'elan');
    const speicher = await new Promise((ok) => { const a = indexedDB.open('elan'); a.onsuccess = () => { const n = [...a.result.objectStoreNames]; a.result.close(); ok(n); }; });
    return { version: info.version, speicher };
  });
  pruefe('Migration: Datenbank aus Version 1 wird angehoben, Einträge bleiben', stand.version === SCHEMA_VERSION && stand.speicher.includes('rezepte') && stand.speicher.includes('plan') && stand.speicher.includes('vorlieben') && stand.speicher.includes('messungen') && stand.speicher.includes('labor') && stand.speicher.includes('angebote') && (await seite.locator('.eintrag').count()) === 1,
    `Version ${stand.version}, Speicher ${stand.speicher.join(', ')}, alter Eintrag: ${(await seite.locator('.eintrag').innerText()).replace(/\n/g, ' | ')}`);

  await seite.goto(`${URL_APP}#/mehr/backup`);
  await seite.locator('#f-backup-datei').setInputFiles(path.resolve(__dirname, '..', 'test', 'daten', 'backup-v1.json'));
  const frage = await seite.locator('dialog p').innerText();
  await Promise.all([seite.waitForEvent('download'), seite.getByRole('button', { name: 'Sichern und ersetzen' }).click()]);
  await seite.locator('.hinweis', { hasText: 'Backup eingespielt' }).waitFor();
  await seite.goto(`${URL_APP}#/heute/2026-11-01`);
  await seite.locator('.eintrag').waitFor();
  const typ = await seite.locator('[aria-label=Tagestyp] .wahl-knopf[aria-pressed=true]').innerText();
  pruefe('Backup aus Version 1 lässt sich einspielen', (await seite.locator('.eintrag-name').innerText()).includes('Beispielmüsli') && typ === 'Rest',
    `„${frage.slice(0, 70)}…“ → Eintrag ${(await seite.locator('.eintrag-name').innerText()).split('\n')[0]}, Tagestyp ${typ}`);
  pruefe('Migrations-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

/** Schema 7 → 8: Häkchen und eigene Posten der Wochen-Einkaufsliste ziehen in den Zeitraum Montag bis Sonntag um. */
async function migration7Lauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}manifest.webmanifest`);
  // Version 7 mit den echten Migrationen der App bauen, dann Daten im alten Aufbau hineinlegen
  const montag = await seite.evaluate(async () => {
    const { MIGRATIONEN } = await import('/js/db.js');
    const d = new Date();
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const mo = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await new Promise((ok, nein) => {
      const anfrage = indexedDB.open('elan', 7);
      anfrage.onupgradeneeded = (e) => { for (let v = e.oldVersion; v < 7; v += 1) MIGRATIONEN[v](anfrage.result, anfrage.transaction); };
      anfrage.onsuccess = () => {
        const db = anfrage.result;
        const t = db.transaction(['plan', 'einkauf'], 'readwrite');
        t.objectStore('plan').put({ id: 'p-apfel', datum: mo, slot: 'mittag', zutatId: 'basis:apfel', name: 'Apfel', marke: '', gramm: 340, je100: { kcal: 52 }, erstellt: d.toISOString() });
        t.objectStore('plan').put({ id: 'p-reis', datum: mo, slot: 'mittag', zutatId: 'basis:reis', name: 'Reis', marke: '', gramm: 200, je100: { kcal: 350 }, erstellt: d.toISOString() });
        t.objectStore('einkauf').put({ id: `${mo}|basis:apfel`, woche: mo, schluessel: 'basis:apfel', erledigt: true });
        t.objectStore('einkauf').put({ id: 'eigen-1', woche: mo, eigen: true, name: 'Spülmittel', erledigt: false, erstellt: d.toISOString() });
        t.oncomplete = () => { db.close(); ok(); };
        t.onerror = () => nein(t.error);
      };
      anfrage.onerror = () => nein(anfrage.error);
    });
    return mo;
  });
  await seite.goto(`${URL_APP}#/woche/${montag}/einkauf`, { waitUntil: 'networkidle' });
  await seite.locator('.zusatz').waitFor();
  const apfelHaken = await seite.locator('.haken', { hasText: 'Apfel' }).locator('input').isChecked();
  const reisHaken = await seite.locator('.haken', { hasText: 'Reis' }).locator('input').isChecked();
  const eigene = await seite.locator('.haken', { hasText: 'Spülmittel' }).count();
  const saetze = await seite.evaluate(() => new Promise((ok) => {
    const a = indexedDB.open('elan');
    a.onsuccess = () => {
      const r = a.result.transaction('einkauf').objectStore('einkauf').getAll();
      r.onsuccess = () => { const v = a.result.version; a.result.close(); ok({ version: v, saetze: r.result.map((x) => `${x.id} [${x.zeitraum}${'woche' in x ? ', woche' : ''}]`) }); };
    };
  }));
  pruefe('Migration 7 → 8: Häkchen und eigene Posten der Woche bleiben erhalten', saetze.version === SCHEMA_VERSION && apfelHaken && !reisHaken && eigene === 1 && saetze.saetze.every((x) => !x.includes('woche') && x.includes('..')),
    `Version ${saetze.version}; Apfel ${apfelHaken ? 'abgehakt' : 'offen'}, Reis ${reisHaken ? 'abgehakt' : 'offen'}, Spülmittel ${eigene}; ${saetze.saetze.join('; ')}`);
  // Ein neues Häkchen nach der Migration landet unter dem neuen Schlüssel und übersteht ein Neuladen
  await seite.locator('.haken', { hasText: 'Reis' }).locator('input').check();
  await seite.waitForTimeout(150);
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.zusatz').waitFor();
  pruefe('Nach der Migration: neues Häkchen bleibt nach Neuladen', await seite.locator('.haken', { hasText: 'Reis' }).locator('input').isChecked());
  pruefe('Migration 7 → 8 ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

/** P3.2: Märkte in OpenStreetMap suchen (Antwort aus test/daten, kein echter Abruf), merken, von Hand anlegen */
async function marktLauf(browser) {
  const { kontext, seite, fehler, fremd } = await neueSeite(browser);
  const overpass = fs.readFileSync(path.resolve(__dirname, '..', 'test', 'daten', 'overpass-maerkte.json'), 'utf8');
  const anfragen = [];
  await seite.route('https://overpass-api.de/**', (route) => { anfragen.push(decodeURIComponent(route.request().url())); route.fulfill({ contentType: 'application/json', body: overpass }); });
  await seite.goto(`${URL_APP}#/mehr`, { waitUntil: 'networkidle' });
  await seite.getByRole('link', { name: /^Märkte/ }).click();
  await seite.locator('h1', { hasText: 'Märkte' }).waitFor();
  const ohneTipp = fremd.size;
  await seite.locator('#f-markt-ort').fill('1234');
  await seite.getByRole('button', { name: 'Suchen' }).click();
  const plzFehler = await seite.locator('#f-markt-ort-fehler').innerText();
  await seite.locator('#f-markt-ort').fill('12345');
  await seite.getByRole('button', { name: 'Suchen' }).click();
  await seite.locator('#markt-treffer li').first().waitFor();
  const treffer = await seite.locator('#markt-treffer .zeile-name').allInnerTexts();
  const hinweisOsm = await seite.locator('a', { hasText: 'OpenStreetMap-Mitwirkende' }).count();
  pruefe('Märkte suchen: erst auf Knopfdruck, eine Anfrage mit der PLZ, Treffer mit Adresse, Quelle genannt',
    ohneTipp === 0 && plzFehler.includes('fünf Ziffern') && anfragen.length === 1 && anfragen[0].includes('"postal_code"="12345"') && treffer.length === 3 && treffer.some((t) => t.includes('Teststraße 1, 12345 Musterstadt')) && hinweisOsm === 1,
    `vor dem Tipp ${ohneTipp} fremde Hosts; „${plzFehler}“; ${anfragen.length} Anfrage; ${treffer.map((t) => t.replace(/\n/g, ' – ')).join(' | ')}`);
  await bild(seite, '50-maerkte-suche');
  const lidl = seite.locator('#markt-treffer li', { hasText: 'Teststraße' });
  await lidl.getByRole('button', { name: 'Merken' }).click();
  await lidl.getByRole('button', { name: 'Gemerkt' }).waitFor();
  const trefferNachMerken = await seite.locator('#markt-treffer li').count();
  await seite.locator('#f-markt-name').fill('Hofladen Test');
  await seite.locator('#f-markt-eigen-ort').fill('Musterstadt');
  await seite.getByRole('button', { name: 'Anlegen' }).click();
  await seite.locator('#meine-maerkte li', { hasText: 'Hofladen Test' }).waitFor();
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('#meine-maerkte li').first().waitFor();
  const meine = await seite.locator('#meine-maerkte .zeile-name').allInnerTexts();
  pruefe('Märkte merken und von Hand anlegen, beide bleiben nach Neuladen', trefferNachMerken === 3 && meine.length === 2 && meine.some((m) => m.startsWith('Lidl')) && meine.some((m) => m.startsWith('Hofladen Test')),
    meine.map((m) => m.replace(/\n/g, ' – ')).join(' | '));
  await seite.getByRole('button', { name: 'Hofladen Test entfernen' }).click();
  await seite.locator('.hinweis', { hasText: 'entfernt' }).getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('#meine-maerkte li', { hasText: 'Hofladen Test' }).waitFor();
  pruefe('Markt entfernen mit Rückgängig', (await seite.locator('#meine-maerkte li').count()) === 2);
  // P3.4: Preise je Markt in der Einkaufsliste. Plan und ein Angebot direkt in die Datenbank (erfundene Werte)
  await seite.evaluate(() => new Promise((ok) => {
    const d = new Date();
    const heute = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const a = indexedDB.open('elan');
    a.onsuccess = () => {
      const t = a.result.transaction(['plan', 'angebote'], 'readwrite');
      t.objectStore('plan').put({ id: 'pp-reis', datum: heute, slot: 'mittag', zutatId: 'basis:reis', name: 'Reis', marke: '', gramm: 200, je100: { kcal: 350 } });
      t.objectStore('plan').put({ id: 'pp-apfel', datum: heute, slot: 'abend', zutatId: 'basis:apfel', name: 'Apfel', marke: '', gramm: 340, je100: { kcal: 52 } });
      t.objectStore('angebote').put({ id: 'ang-apfel', zutatId: 'basis:apfel', zutatName: 'Apfel', markt: 'Lidl', preis: 1.99, menge: '1 kg', quelle: 'hand' });
      t.oncomplete = () => { a.result.close(); ok(); };
    };
  }));
  await seite.goto(`${URL_APP}#/einkauf`);
  await seite.locator('#f-einkauf-markt').waitFor();
  await seite.locator('#f-einkauf-markt').selectOption({ label: 'Lidl' });
  await seite.locator('#f-einkauf-markt option:checked', { hasText: 'Lidl' }).waitFor({ state: 'attached' });
  await seite.waitForFunction(() => document.querySelector('#einkauf-preis')?.innerText.includes('1 von 2'));
  const vorher = await seite.locator('#einkauf-preis').innerText();
  const apfelZeile = (await seite.locator('.haken', { hasText: 'Apfel' }).innerText()).replace(/\u00a0/g, ' ');
  await seite.getByRole('button', { name: 'Preis für Reis bei Lidl eintragen' }).click();
  await seite.locator('#f-preis-euro').fill('0,99');
  await seite.locator('#f-preis-packung').fill('500');
  await seite.locator('dialog').getByRole('button', { name: 'Merken' }).click();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.waitForFunction(() => document.querySelector('#einkauf-preis')?.innerText.includes('2 von 2'));
  const nachher = await seite.locator('#einkauf-preis').innerText();
  pruefe('Einkaufsliste: Preis je Markt, Angebot vor gemerktem Preis, fehlender Preis mit zwei Tipps gemerkt',
    vorher.includes('Grob 1,99 €') && apfelZeile.includes('1 × 1 kg à 1,99 €, Angebot') && apfelZeile.includes('340 g') && nachher.includes('Grob 2,98 €'),
    `${vorher.replace(/\n/g, ' · ')} → ${nachher.replace(/\n/g, ' · ')}; Apfel: ${apfelZeile.replace(/\n/g, ' | ')}`);
  await bild(seite, '51-einkauf-preise');
  await seite.getByRole('button', { name: 'Märkte vergleichen' }).click();
  await seite.locator('#markt-vergleich li').first().waitFor();
  const vergleich = await seite.locator('#markt-vergleich li').allInnerTexts();
  pruefe('Märkte vergleichen: zuerst, wo die meisten Preise bekannt sind; ohne Preis „unbekannt“',
    vergleich.length === 2 && vergleich[0].startsWith('Lidl') && vergleich[0].includes('2,98 €') && vergleich[1].includes('0 von 2') && vergleich[1].includes('unbekannt'),
    vergleich.map((v) => v.replace(/\n/g, ' – ')).join(' | '));
  await seite.waitForTimeout(400); // Blatt fertig hereingleiten lassen
  await bild(seite, '52-vergleich', false);
  await seite.keyboard.press('Escape');
  await seite.locator('dialog').waitFor({ state: 'detached' });

  // Gemessen wird die Einkaufsliste mit Preisen (die Märkte-Seite hat dieselben Bausteine)
  await seite.setViewportSize({ width: 320, height: 640 });
  const breite = await seite.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const klein = await seite.evaluate(() => [...document.querySelectorAll('.seite button, .seite a, .seite input:not([type=checkbox])')].filter((e) => e.offsetParent && !e.closest('p') && e.getBoundingClientRect().height < 40).map((e) => e.textContent || e.id));
  // Der Name darf nicht zusammengequetscht werden (Fehler im ersten Entwurf: „Apfel“ stand Buchstabe für Buchstabe untereinander)
  const schmalsterName = await seite.evaluate(() => Math.min(...[...document.querySelectorAll('.haken .zeile-name')].map((e) => e.getBoundingClientRect().width)));
  pruefe('Einkauf mit Preisen bei 320 px: kein seitliches Rollen, Tippflächen ab 40 px (Links im Fließtext ausgenommen), Name mindestens 120 px breit', breite <= 0 && klein.length === 0 && schmalsterName >= 120,
    `${breite} px zu breit; zu klein: ${klein.join(', ') || 'nichts'}; schmalster Name ${Math.round(schmalsterName)} px`);
  pruefe('Markt-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

/** P2.2: Plan aus einer Chat-Antwort importieren (Beispieldatei aus test/daten, erfunden) */
async function planImportLauf(browser) {
  const { kontext, seite, fehler, fremd } = await neueSeite(browser, { permissions: ['clipboard-read', 'clipboard-write'] });
  const datei = fs.readFileSync(path.resolve(__dirname, '..', 'test', 'daten', 'import-plan.json'), 'utf8');
  await seite.goto(`${URL_APP}#/woche`, { waitUntil: 'networkidle' });
  await seite.getByRole('link', { name: 'Plan importieren' }).click();
  await seite.locator('h1', { hasText: 'Plan importieren' }).waitFor();
  await seite.evaluate(() => { if (navigator.share) Object.defineProperty(navigator, 'share', { value: undefined }); });
  await seite.locator('#f-import-von').fill('2026-12-01');
  await seite.locator('#f-import-bis').fill('2026-12-31');
  await seite.getByRole('button', { name: 'Vorlage kopieren' }).click();
  await seite.locator('.hinweis', { hasText: 'Vorlage kopiert' }).waitFor();
  const vorlage = await seite.evaluate(() => navigator.clipboard.readText());
  // Ernährungsberater-Prompt: Ziele, Wochenplan und Wünsche aus Elan eingesetzt
  await seite.locator('#f-berater-wunsch').fill('wenig kochen unter der Woche');
  await seite.getByRole('button', { name: 'Ernährungsberater-Prompt kopieren' }).click();
  await seite.locator('.hinweis', { hasText: 'Prompt kopiert' }).waitFor();
  const berater = await seite.evaluate(() => navigator.clipboard.readText());
  pruefe('Ernährungsberater-Prompt: Zeitraum, Ziele je Tagestyp, Wochenplan, Wünsche, Importformat', berater.includes('Ernährungsberater') && berater.includes('Zeitraum: 2026-12-01 bis 2026-12-31') && /- Gym: Energie \d+ kcal/.test(berater) && berater.includes('Montag Gym') && berater.includes('wenig kochen unter der Woche') && berater.includes('"format":"elan-import"'),
    `${berater.length} Zeichen; ${berater.split('\n').slice(4, 7).join(' | ')}`);
  await seite.getByRole('button', { name: 'Prüfen' }).click();
  const leerFehler = await seite.locator('#f-planimport-fehler').innerText();
  // So wie ein Chat antwortet: mit Text und Codeblock drumherum
  await seite.locator('#f-planimport-text').fill(`Hier ist dein Plan:\n\`\`\`json\n${datei}\n\`\`\``);
  await seite.getByRole('button', { name: 'Prüfen' }).click();
  await seite.locator('#planimport-vorschau').waitFor();
  const stand = await seite.locator('#planimport-stand').innerText();
  const abgelehnt = await seite.locator('#planimport-abgelehnt li').allInnerTexts();
  const offen = await seite.locator('#planimport-offen .zeile-name').allInnerTexts();
  pruefe('Plan importieren: Vorlage mit Zeitraum, Chat-Antwort mit Codeblock gelesen, abgelehnte Zeilen und unbekannte Zutaten genannt',
    vorlage.includes('Zeitraum: 2026-12-01 bis 2026-12-31') && leerFehler.includes('Füge zuerst') && stand.startsWith('2 Plan-Einträge an 2 Tagen, 1 neues Rezept') && abgelehnt.length === 2 && abgelehnt[0].includes('brunch') && offen.length === 2,
    `„${stand}“; abgelehnt: ${abgelehnt.join(' | ')}; offen: ${offen.map((o) => o.split('\n')[0]).join(', ')}`);
  await bild(seite, '53-planimport');
  // Eine unbekannte Zutat von Hand zuordnen: danach 3 Einträge
  const feld = seite.locator('#planimport-offen li', { hasText: 'Drachenfrucht-Chips' }).locator('input');
  await feld.fill('Apfel');
  await feld.dispatchEvent('change');
  await seite.waitForFunction(() => document.querySelector('#planimport-stand')?.innerText.startsWith('3 Plan-Einträge'));
  // Einkaufsliste schon in der Vorschau, mit Mengen; Reis „hab ich schon“
  const vorschauListe = (await seite.locator('#planimport-einkauf').innerText()).replace(/\s+/g, ' ');
  await seite.getByRole('checkbox', { name: /^Reis.*hab ich schon/ }).check();
  const vorratStand = await seite.locator('#planimport-vorrat-stand').innerText();
  const rezeptHaken = await seite.locator('#f-rezept-speichern-0').isChecked();
  await bild(seite, '53b-planimport-einkauf');
  const ohneNetz = fremd.size;
  await seite.getByRole('button', { name: 'Übernehmen und zur Einkaufsliste' }).click();
  await seite.waitForFunction(() => location.hash.startsWith('#/einkauf/'));
  await seite.locator('.haken', { hasText: 'Reis' }).waitFor();
  const adresse = await seite.evaluate(() => location.hash);
  const reisErledigt = await seite.locator('.haken', { hasText: 'Reis' }).first().getAttribute('class');
  const einkaufSeite = (await seite.locator('main, #app, body').first().innerText()).replace(/\s+/g, ' ');
  const geplant = await seite.evaluate(() => new Promise((ok) => { const a = indexedDB.open('elan'); a.onsuccess = () => { const t = a.result.transaction(['plan', 'rezepte']); const p = t.objectStore('plan').getAll(); const r = t.objectStore('rezepte').getAll(); t.oncomplete = () => { a.result.close(); ok({ plan: p.result.map((x) => `${x.datum} ${x.slot} ${x.name} ${x.gramm} g`), rezepte: r.result.map((x) => `${x.name}: ${x.zutaten.length} Zutaten`) }); }; }; }));
  pruefe('Import: Einkaufsliste mit Mengen in der Vorschau, „Hab ich schon“ wird in der Einkaufsliste abgehakt',
    /Haferflocken 60 g/.test(vorschauListe) && /Reis[^0-9]*80 g/.test(vorschauListe) && /hab ich schon|kaufen/.test(vorratStand) && /1 hast du schon/.test(vorratStand) && rezeptHaken
      && adresse === '#/einkauf/2026-12-01/2026-12-02' && /erledigt/.test(reisErledigt) && /Haferflocken/.test(einkaufSeite),
    `Vorschau „${vorschauListe.slice(0, 90)}“; ${vorratStand}; Rezept-Haken ${rezeptHaken}; danach ${adresse}, Reis „${reisErledigt}“`);
  pruefe('Übernehmen legt Plan-Posten und Rezept an; kein Netz',
    geplant.plan.length === 3 && geplant.rezepte.join() === 'Testbrei: 2 Zutaten' && geplant.plan.some((p) => p.includes('Testbrei 145 g')) && ohneNetz === 0,
    `${adresse}; ${geplant.plan.join(' | ')}; ${geplant.rezepte.join(', ')}; fremde Hosts ${ohneNetz}`);
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('.hinweis', { hasText: 'zurückgenommen' }).waitFor();
  const zaehle = () => seite.evaluate(() => new Promise((ok) => { const a = indexedDB.open('elan'); a.onsuccess = () => { const t = a.result.transaction(['plan', 'rezepte', 'einkauf']); const p = t.objectStore('plan').count(); const r = t.objectStore('rezepte').count(); const e = t.objectStore('einkauf').count(); t.oncomplete = () => { a.result.close(); ok(`${p.result}/${r.result}/${e.result}`); }; }; }));
  const danach = await zaehle();
  pruefe('Rückgängig nimmt den ganzen Import zurück, auch die Häkchen', danach === '0/0/0', `Plan/Rezepte/Häkchen danach: ${danach}`);
  // Rezept nicht speichern: seine Zutaten stehen trotzdem im Plan, mit „aus Testbrei“
  await seite.goto(`${URL_APP}#/woche/import`);
  await seite.locator('#f-planimport-text').fill(datei);
  await seite.getByRole('button', { name: 'Prüfen' }).click();
  await seite.locator('#f-rezept-speichern-0').uncheck();
  await seite.waitForFunction(() => document.querySelector('#planimport-stand')?.innerText.includes('0 neue Rezepte'));
  await seite.getByRole('button', { name: /^Übernehmen/ }).click();
  await seite.waitForFunction(() => location.hash.startsWith('#/einkauf/'));
  const ohneRezept = await seite.evaluate(() => new Promise((ok) => { const a = indexedDB.open('elan'); a.onsuccess = () => { const t = a.result.transaction(['plan', 'rezepte']); const p = t.objectStore('plan').getAll(); const r = t.objectStore('rezepte').count(); t.oncomplete = () => { a.result.close(); ok({ plan: p.result.filter((x) => x.gericht).map((x) => `${x.name} (${x.gericht})`), rezepte: r.result }); }; }; }));
  pruefe('Rezept abgewählt: nicht unter Rezepte, seine Zutaten trotzdem im Plan', ohneRezept.rezepte === 0 && [...ohneRezept.plan].sort().join() === 'Apfel (Testbrei),Haferflocken (Testbrei)',
    `Rezepte ${ohneRezept.rezepte}; Plan: ${ohneRezept.plan.join(', ')}`);
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('.hinweis', { hasText: 'zurückgenommen' }).waitFor();
  // Immer zu Hause: unter Mehr anlegen, im Import vorbelegt, „Immer“ merkt eine weitere; teilen ohne Vorhandenes;
  // in der Einkaufsliste gilt es als erledigt und lässt sich für diesen Zeitraum wieder öffnen
  await seite.goto(`${URL_APP}#/woche`);
  // Seite zeichnet nach dem Laden der Daten: erst auf den Knopf warten, dann zählen
  await seite.getByRole('link', { name: 'Importieren', exact: true }).waitFor({ timeout: 5000 }).catch(() => {});
  const obenImport = await seite.getByRole('link', { name: 'Importieren', exact: true }).count();
  await seite.goto(`${URL_APP}#/mehr/immerda`);
  await seite.locator('#f-immerda').fill('Reis, weiß (roh)');
  await seite.getByRole('button', { name: 'Dazu' }).click();
  await seite.getByRole('button', { name: /Reis.*entfernen/ }).waitFor();
  await seite.goto(`${URL_APP}#/woche/import`);
  await seite.locator('#f-planimport-text').fill(datei);
  await seite.getByRole('button', { name: 'Prüfen' }).click();
  await seite.locator('#planimport-einkauf').waitFor();
  const reisZeile = (await seite.locator('#planimport-einkauf li', { hasText: 'Reis' }).innerText()).replace(/\s+/g, ' ');
  const reisHaken = await seite.getByRole('checkbox', { name: /^Reis.*hab ich schon/ }).isChecked();
  await seite.getByRole('checkbox', { name: 'Haferflocken: hab ich schon' }).check();
  await seite.getByRole('button', { name: 'Haferflocken immer zu Hause' }).click();
  await seite.locator('.hinweis', { hasText: 'gilt jetzt in jeder Einkaufsliste' }).waitFor();
  await seite.locator('#planimport-teilen').click();
  await seite.locator('.hinweis', { hasText: 'Liste kopiert' }).waitFor();
  const geteilt = await seite.evaluate(() => navigator.clipboard.readText());
  await seite.getByRole('button', { name: /^Übernehmen/ }).click();
  await seite.waitForFunction(() => location.hash.startsWith('#/einkauf/'));
  await seite.locator('.haken', { hasText: 'Haferflocken' }).waitFor();
  const haferKlasse = await seite.locator('.haken', { hasText: 'Haferflocken' }).first().getAttribute('class');
  const haferText = (await seite.locator('.haken', { hasText: 'Haferflocken' }).first().innerText()).replace(/\s+/g, ' ');
  await seite.locator('.haken', { hasText: 'Reis' }).first().locator('input').uncheck();
  await seite.waitForTimeout(300);
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('.haken', { hasText: 'Reis' }).first().waitFor();
  const reisNachNeuladen = await seite.locator('.haken', { hasText: 'Reis' }).first().getAttribute('class');
  // In der normalen Einkaufsliste: abhaken, „Immer“; Gänge sortieren (Getreide vor Obst)
  await seite.locator('.haken', { hasText: 'Apfel' }).first().locator('input').check();
  await seite.getByRole('button', { name: 'Apfel immer zu Hause' }).click();
  await seite.locator('.hinweis', { hasText: 'gilt jetzt in jeder Einkaufsliste' }).waitFor();
  await seite.locator('.haken', { hasText: 'Apfel' }).first().waitFor();
  await seite.waitForTimeout(300);
  const apfelText = (await seite.locator('.haken', { hasText: 'Apfel' }).first().innerText()).replace(/\s+/g, ' ');
  // Bei 320 px: abgehakter Name mit „Immer“ bleibt lesbar (kein Buchstabenturm), kein seitliches Rollen
  const offenId = await seite.locator('.haken:not(.erledigt) input').first().getAttribute('id');
  if (offenId) await seite.locator(`[id="${offenId}"]`).check();
  await seite.setViewportSize({ width: 320, height: 640 });
  await seite.waitForTimeout(200);
  const schmal = await seite.evaluate(() => ({
    rollen: document.documentElement.scrollWidth > 320,
    name: Math.min(...[...document.querySelectorAll('.haken .zeile-name')].map((n) => n.getBoundingClientRect().width)),
  }));
  await bild(seite, '54-einkauf-immer-320');
  await seite.setViewportSize(devices['Galaxy S9+'].viewport);
  if (offenId) await seite.locator(`[id="${offenId}"]`).uncheck();
  const vorher = await seite.locator('h2').allInnerTexts();
  await seite.locator('#gaenge-oeffnen').click();
  // Standard: Obst, Gemüse, Getreide …: zweimal nach oben, dann steht Getreide vorn
  await seite.getByRole('button', { name: 'Getreide und Brot nach oben' }).click();
  await seite.getByRole('button', { name: 'Getreide und Brot nach oben' }).click();
  await seite.locator('#gaenge-liste li').first().filter({ hasText: 'Getreide' }).waitFor({ timeout: 5000 });
  await bild(seite, '54b-gaenge', false);
  await seite.keyboard.press('Escape');
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.waitForFunction(() => [...document.querySelectorAll('h2')].map((h) => h.textContent).join('|').indexOf('Getreide') < [...document.querySelectorAll('h2')].map((h) => h.textContent).join('|').indexOf('Obst'));
  const nachher = await seite.locator('h2').allInnerTexts();
  // Startliste unter Mehr
  await seite.goto(`${URL_APP}#/mehr/immerda`);
  await seite.locator('#immerda-vorschlaege').waitFor();
  const vorschlaege = await seite.locator('#immerda-vorschlaege .chip').allInnerTexts();
  await bild(seite, '54c-immerda-start');
  await seite.locator('#immerda-alle').click();
  await seite.locator('#immerda-vorschlaege').waitFor({ state: 'detached' });
  const gemerkt = await seite.getByRole('button', { name: / entfernen$/ }).count();
  pruefe('Einkaufsliste: „Immer“ direkt in der Liste, Gänge je Markt sortierbar; Startliste „Immer zu Hause“',
    /immer zu Hause/.test(apfelText) && vorher.indexOf('Obst') < vorher.indexOf('Getreide und Brot') && nachher.indexOf('Getreide und Brot') < nachher.indexOf('Obst')
      && vorschlaege.includes('+ Salz') && vorschlaege.includes('+ Olivenöl') && gemerkt >= vorschlaege.length + 3
      && !schmal.rollen && schmal.name >= 40,
    `Apfel „${apfelText}“; 320 px: rollt ${schmal.rollen}, schmalster Name ${Math.round(schmal.name)} px; Gänge vorher ${vorher.join(', ')} → nachher ${nachher.join(', ')}; Vorschläge ${vorschlaege.join(' ')}; danach ${gemerkt} gemerkt`);

  pruefe('Immer zu Hause: vorbelegt, „Immer“ merkt, Teilen ohne Vorhandenes, in jeder Liste erledigt, je Zeitraum wieder zu öffnen; Import-Knopf oben auf Plan',
    obenImport === 1 && reisHaken && /immer zu Hause/.test(reisZeile) && !/Reis|Haferflocken/.test(geteilt) && /Apfel/.test(geteilt)
      && /erledigt/.test(haferKlasse) && /immer zu Hause/.test(haferText) && !/erledigt/.test(reisNachNeuladen),
    `oben ${obenImport}; Reis „${reisZeile}“ (Haken ${reisHaken}); geteilt „${geteilt.replace(/\n/g, ' | ')}“; Haferflocken „${haferKlasse}“ / „${haferText}“; Reis nach Öffnen und Neuladen „${reisNachNeuladen}“`);

  await seite.goto(`${URL_APP}#/woche/import`);
  await seite.locator('#f-planimport-text').waitFor();
  await seite.setViewportSize({ width: 320, height: 640 });
  const breite = await seite.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  pruefe('Plan importieren bei 320 px ohne seitliches Rollen', breite <= 0, `${breite} px`);
  pruefe('Plan-Import-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

/** P4: Prospekte aus einer Angebotsdatei (Version 2, erfunden) und Links zu den Händlern, nur auf Tipp */
async function prospektLauf(browser) {
  const { kontext, seite, fehler, fremd } = await neueSeite(browser, { permissions: ['clipboard-read', 'clipboard-write'] });
  await seite.goto(`${URL_APP}#/angebote`, { waitUntil: 'networkidle' });
  // Ein gemerkter Lidl-Markt und ein Apfel im Plan dieser Woche (Testwerte)
  await seite.evaluate(() => new Promise((ok) => {
    const d = new Date();
    const heute = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const a = indexedDB.open('elan');
    a.onsuccess = () => {
      const t = a.result.transaction(['maerkte', 'plan'], 'readwrite');
      t.objectStore('maerkte').put({ id: 'osm:node/7', name: 'Lidl', marke: 'Lidl', quelle: 'osm' });
      t.objectStore('plan').put({ id: 'pa', datum: heute, slot: 'abend', zutatId: 'basis:apfel', name: 'Apfel', gramm: 340, je100: { kcal: 52 } });
      t.oncomplete = () => { a.result.close(); ok(); };
    };
  }));
  await seite.getByRole('link', { name: 'Prospekte' }).click();
  await seite.locator('h1', { hasText: 'Prospekte' }).waitFor();
  const leer = await seite.locator('.leer').innerText();
  const linkText = await seite.locator('#prospekt-links button').allInnerTexts();
  await seite.locator('#f-prospekt-datei').setInputFiles(path.resolve(__dirname, '..', 'test', 'daten', 'angebote-v2.json'));
  await seite.locator('#prospekt-seite').waitFor();
  const meldung = await seite.locator('.hinweis').innerText();
  // Die Beispieldatei gilt vom 23. bis 28.11.2026; an anderen Tagen ist sie abgelaufen
  const chips = await seite.locator('.prospekt-maerkte .chip').allInnerTexts();
  await seite.locator('.prospekt-maerkte .chip', { hasText: 'Testmarkt' }).click().catch(() => {});
  await seite.locator('#prospekt-seite h3', { hasText: 'Testmarkt' }).waitFor().catch(() => {});
  const kacheln = await seite.locator('#prospekt-seite .prospekt-kachel').allInnerTexts();
  const markiert = await seite.locator('#prospekt-seite .prospekt-kachel.auf-liste').allInnerTexts();
  const heute = await seite.evaluate(() => new Date().toISOString().slice(0, 10));
  const imZeitraum = heute >= '2026-11-23' && heute <= '2026-11-28';
  pruefe('Prospekte: Datei laden, je Markt als Kacheln, Treffer zur Einkaufsliste markiert',
    leer.includes('Noch keine Angebotsdatei') && meldung.includes('5 Artikel geladen') && meldung.includes('2 davon bei deinen Zutaten') && (!imZeitraum || (chips.length === 2 && kacheln.length === 3 && markiert.length === 1 && markiert[0].includes('Äpfel Elstar') && markiert[0].includes('1,99'))),
    `„${meldung}“; Märkte ${chips.join(', ')}; ${kacheln.length} Kacheln; markiert: ${markiert.map((m) => m.replace(/\n/g, ' ')).join(' | ')}${imZeitraum ? '' : ' (außerhalb der Gültigkeit der Beispieldatei: nur Laden geprüft)'}`);
  await bild(seite, '54-prospekte');
  // Link zum Original-Prospekt: erst auf Tipp, nur https, ohne dass Elan selbst etwas lädt
  await seite.evaluate(() => { window.__geoeffnet = []; window.open = (url) => { window.__geoeffnet.push(url); return null; }; });
  const vorTipp = fremd.size;
  await seite.getByRole('button', { name: 'Prospekt von Lidl öffnen' }).click();
  const geoeffnet = await seite.evaluate(() => window.__geoeffnet);
  pruefe('Original-Prospekt: Link der Kette eines gemerkten Markts, geöffnet erst auf Tipp, kein Abruf durch Elan',
    linkText.includes('Prospekt von Lidl öffnen') && geoeffnet.length === 1 && geoeffnet[0].startsWith('https://www.lidl.de/') && vorTipp === 0 && fremd.size === 0,
    `Knöpfe: ${linkText.join(', ')}; geöffnet: ${geoeffnet.join(', ')}; fremde Hosts ${fremd.size}`);
  // Angebote aus Screenshots: Prompt mit eigenen Märkten und Einkaufsliste, Antwort einfügen, je Markt gemischt
  await seite.getByRole('button', { name: 'Angebots-Prompt kopieren' }).click();
  await seite.locator('.hinweis', { hasText: 'Prompt kopiert' }).waitFor();
  const angebotsPrompt = await seite.evaluate(() => navigator.clipboard.readText());
  pruefe('Angebots-Prompt: eigene Märkte, Einkaufsliste der Woche, Format elan-angebote, keine erfundenen Preise',
    angebotsPrompt.includes('Meine Märkte: Lidl.') && angebotsPrompt.includes('brauche ich gerade: Apfel') && angebotsPrompt.includes('"format": "elan-angebote"') && angebotsPrompt.includes('Erfinde nichts') && fremd.size === 0,
    `${angebotsPrompt.length} Zeichen; ${angebotsPrompt.split('\n').slice(4, 7).join(' | ')}`);
  await seite.getByRole('button', { name: 'Antwort laden' }).click();
  const leerAntwort = await seite.locator('#f-angebote-fehler').innerText();
  const bis = await seite.evaluate(() => { const d = new Date(Date.now() + 3 * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  const antwort = { format: 'elan-angebote', version: 2, quelle: 'Screenshots (erfunden)', angebote: [
    { markt: 'Lidl', artikel: 'Äpfel Braeburn', zutat: 'Apfel', preis: 1.79, menge: '1 kg', kategorie: 'obst', gueltigBis: bis },
    { markt: 'Lidl', artikel: 'Ohne Preis' },
  ] };
  await seite.locator('#f-angebote-antwort').fill(`Ein Preis war unscharf.\n\`\`\`json\n${JSON.stringify(antwort)}\n\`\`\``);
  await seite.getByRole('button', { name: 'Antwort laden' }).click();
  await seite.locator('#prospekt-seite h3', { hasText: 'Lidl' }).waitFor();
  const meldungAntwort = await seite.locator('.hinweis').last().innerText();
  const chipsDanach = await seite.locator('.prospekt-maerkte .chip').allInnerTexts();
  const lidlKacheln = await seite.locator('#prospekt-seite .prospekt-kachel').allInnerTexts();
  const feldLeer = await seite.locator('#f-angebote-antwort').inputValue();
  pruefe('Antwort des Chats: leeres Feld gemeldet, Lidl dazu, Testmarkt bleibt, Apfel auf der Liste markiert, Feld geleert',
    leerAntwort.includes('Füge zuerst') && meldungAntwort.includes('1 Artikel geladen') && meldungAntwort.includes('1 Zeile ungültig') && lidlKacheln.length === 1 && lidlKacheln[0].includes('auf deiner Liste') && lidlKacheln[0].includes('1,79') && feldLeer === '' && (!imZeitraum || chipsDanach.some((c) => c.startsWith('Testmarkt'))),
    `„${leerAntwort}“; „${meldungAntwort}“; Märkte ${chipsDanach.join(', ')}; Lidl: ${lidlKacheln.map((k) => k.replace(/\n/g, ' ')).join(' | ')}`);
  await seite.locator('#angebote-schritte').scrollIntoViewIfNeeded();
  await bild(seite, '54b-angebote-screenshots');
  await seite.setViewportSize({ width: 320, height: 640 });
  const breite = await seite.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  pruefe('Prospekte bei 320 px ohne seitliches Rollen', breite <= 0, `${breite} px`);
  pruefe('Prospekt-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

/** P5: Rezept aus TikTok und Co. über „Teilen an Elan“ (Texte erfunden) und die Prompt-Brücke für reine Videos */
async function teilenLauf(browser) {
  const { kontext, seite, fehler, fremd } = await neueSeite(browser, { permissions: ['clipboard-read', 'clipboard-write'] });
  const unterschrift = ['Proteinreiche Overnight Oats 🥣🔥', 'Zutaten 👇', '🥣 80 g Haferflocken', '🥛 200 g Skyr', 'Zubereitung:', '✅ Alles in ein Glas schichten', '✅ Über Nacht kalt stellen', '#mealprep #protein'].join('\n');
  // So öffnet Android die App beim Teilen (siehe share_target im Manifest und MainActivity)
  await seite.goto(`${URL_APP}?titel=${encodeURIComponent('Overnight Oats')}&text=${encodeURIComponent(unterschrift)}&url=${encodeURIComponent('https://vm.tiktok.com/ZMtest123/')}`, { waitUntil: 'networkidle' });
  await seite.locator('#import-ergebnis h2').waitFor();
  const kopf = await seite.locator('#import-ergebnis .klein').first().innerText();
  const zeilen = await seite.locator('#import-ergebnis .zeile').allInnerTexts();
  await seite.getByRole('button', { name: 'Ins Rezeptformular übernehmen' }).click();
  await seite.locator('#f-name').waitFor();
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  await seite.locator('.rezept-quelle').waitFor();
  const quelle = await seite.locator('.rezept-quelle').innerText();
  pruefe('Teilen aus TikTok: Bildunterschrift ohne Emojis und Hashtags gelesen, Link als Quelle am Rezept, nichts abgerufen',
    kopf.includes('Bildunterschrift') && zeilen.length === 2 && zeilen.some((z) => z.includes('Haferflocken')) && quelle.includes('Aus TikTok') && fremd.size === 0,
    `${kopf.slice(0, 80)}; ${zeilen.map((z) => z.replace(/\n/g, ' → ')).join(' | ')}; Detail: „${quelle}“; fremde Hosts ${fremd.size}`);
  await bild(seite, '55-rezept-quelle');

  // Nur ein Video-Link: Prompt-Brücke, Antwort eines Chats (elan-import) einfügen
  await seite.goto(`${URL_APP}?url=${encodeURIComponent('https://www.youtube.com/shorts/test456')}`, { waitUntil: 'networkidle' });
  await seite.locator('#import-bruecke').waitFor();
  await seite.evaluate(() => { if (navigator.share) Object.defineProperty(navigator, 'share', { value: undefined }); });
  await seite.getByRole('button', { name: 'Prompt kopieren' }).click();
  await seite.locator('.hinweis', { hasText: 'Prompt kopiert' }).waitFor();
  const prompt = await seite.evaluate(() => navigator.clipboard.readText());
  await bild(seite, '56-prompt-bruecke');
  const antwort = JSON.stringify({ format: 'elan-import', version: 1, rezepte: [{ name: 'Testbowl aus dem Video', portionen: 1, zutaten: [{ name: 'Reis', gramm: 80 }, { name: 'Apfel', menge: '1 Stück' }], schritte: ['Kochen.'] }] });
  await seite.locator('#f-import-text').fill(`Hier das Rezept:\n\`\`\`json\n${antwort}\n\`\`\``);
  await seite.getByRole('button', { name: 'Rezept erkennen' }).click();
  await seite.locator('#import-ergebnis h2', { hasText: 'Testbowl' }).waitFor();
  const chatKopf = await seite.locator('#import-ergebnis .klein').first().innerText();
  await seite.getByRole('button', { name: 'Ins Rezeptformular übernehmen' }).click();
  await seite.locator('#f-name').waitFor();
  await seite.getByRole('button', { name: 'Rezept speichern' }).click();
  await seite.locator('.rezept-quelle').waitFor();
  const chatQuelle = await seite.locator('.rezept-quelle').innerText();
  pruefe('Reines Video: Prompt-Brücke mit Link, Antwort des Chats wird zum Rezept mit Quelle YouTube',
    prompt.includes('https://www.youtube.com/shorts/test456') && prompt.includes('(YouTube)') && prompt.includes('elan-import') && chatKopf.includes('Antwort des Chats') && chatKopf.includes('2 von 2 Zutaten') && chatQuelle.includes('Aus YouTube') && fremd.size === 0,
    `Prompt ${prompt.length} Zeichen; „${chatKopf.slice(0, 90)}“; „${chatQuelle}“`);
  await seite.evaluate(() => { window.__geoeffnet = []; window.open = (url) => { window.__geoeffnet.push(url); return null; }; });
  await seite.getByRole('button', { name: 'Beitrag öffnen' }).click();
  pruefe('Beitrag öffnen: Link erst auf Tipp, nichts vorher geladen', (await seite.evaluate(() => window.__geoeffnet)).join() === 'https://www.youtube.com/shorts/test456' && fremd.size === 0);
  pruefe('Teilen-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

/** P6: Zutaten wie in großen Ernährungs-Apps: Stern, Filter, Kategorien, je Portion, eigene Portion */
async function zutatenLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/heute`, { waitUntil: 'networkidle' });
  await trageEin(seite, 'Frühstück', 'haferflocken', 80);
  await seite.goto(`${URL_APP}#/zutaten`);
  await seite.locator('#zutaten-zuletzt').waitFor();
  const zuletzt = await seite.locator('#zutaten-zuletzt .zeile-name').allInnerTexts();
  // Apfel öffnen, Stern setzen, Portion umschalten, eigene Portion anlegen
  await seite.locator('.suchfeld').fill('apfel');
  await seite.locator('#zutaten-liste a', { hasText: /^Apfel/ }).first().click();
  await seite.locator('.stern').waitFor();
  await seite.locator('.stern').click();
  await seite.locator('.stern[aria-pressed=true]').waitFor();
  const je100 = await seite.locator('#naehrwerte-makro tr').first().innerText();
  const portionChip = seite.locator('.kategorie-chips .chip', { hasText: 'Stück' });
  const hatStueck = await portionChip.count();
  if (hatStueck) await portionChip.click();
  const jePortion = await seite.locator('#naehrwerte-makro tr').first().innerText();
  const unbekannt = await seite.locator('#naehrwerte-makro tr.unbekannt, #naehrwerte-mikro tr.unbekannt').count();
  await seite.locator('#portion-anlegen summary').click();
  await seite.locator('#f-portion-name').fill('Testschale');
  await seite.locator('#f-portion-gramm').fill('250');
  await seite.getByRole('button', { name: 'Portion speichern' }).click();
  await seite.locator('.kategorie-chips .chip', { hasText: 'Testschale' }).waitFor();
  await bild(seite, '57-zutat-detail');
  pruefe('Zutat: Stern, Werte je 100 g und je Portion, fehlende als unbekannt, eigene Portion an mitgelieferter Zutat',
    hatStueck === 1 && je100.replace(/\s+/g, ' ') !== jePortion.replace(/\s+/g, ' ') && unbekannt > 0 && (await seite.locator('.stern').innerText()) === '★',
    `je 100 g „${je100.replace(/\s+/g, ' ')}“, je Stück „${jePortion.replace(/\s+/g, ' ')}“; ${unbekannt} Werte unbekannt`);
  // Liste: Favoriten-Filter, Kategorie, Zuletzt
  await seite.goto(`${URL_APP}#/zutaten`);
  await seite.locator('.suchfeld').fill('');
  await seite.locator('.suchfeld').dispatchEvent('input');
  await seite.getByRole('button', { name: 'Favoriten', exact: true }).click();
  await seite.locator('.wahl-knopf[aria-pressed=true]', { hasText: 'Favoriten' }).waitFor();
  const nurFav = await seite.locator('#zutaten-liste .zeile-name').allInnerTexts();
  await seite.getByRole('button', { name: 'Alle', exact: true }).click();
  await seite.locator('#f-zutat-kategorie').selectOption({ label: 'Hülsenfrüchte' });
  await seite.waitForFunction(() => document.querySelector('#zutaten-zuletzt') === null);
  const kategorieListe = await seite.locator('#zutaten-liste .zeile-name small').allInnerTexts();
  await bild(seite, '58-zutaten-liste');
  pruefe('Zutaten-Liste: zuletzt verwendet oben, Favoriten-Filter, Kategorie-Chips',
    zuletzt.some((z) => z.startsWith('Haferflocken')) && nurFav.length === 1 && nurFav[0].includes('Apfel') && kategorieListe.length > 0 && kategorieListe.every((k) => k === 'Hülsenfrüchte' || k.length > 0) && (await seite.locator('#zutaten-zuletzt').count()) === 0,
    `zuletzt: ${zuletzt.map((z) => z.split('\n')[0]).join(', ')}; Favoriten: ${nurFav.map((z) => z.split('\n')[0]).join(', ')}; Hülsenfrüchte: ${kategorieListe.length} Treffer`);
  await seite.locator('#f-zutat-kategorie').selectOption({ value: '' });
  // Im Browser ohne Barcode-Erkennung: Hinweis statt Fehler; Reiter Rezepte | Lebensmittel
  await seite.getByRole('button', { name: 'Strichcode scannen' }).click();
  const scanHinweis = await seite.locator('.hinweis').innerText();
  await seite.locator('.essen-wahl').getByRole('link', { name: 'Rezepte' }).click();
  await seite.locator('.essen-wahl a[aria-current=page]', { hasText: 'Rezepte' }).waitFor();
  await seite.locator('.essen-wahl').getByRole('link', { name: 'Lebensmittel' }).click();
  await seite.locator('h1', { hasText: 'Lebensmittel' }).waitFor();
  pruefe('Lebensmittel: Reiter Rezepte | Lebensmittel, Scan-Knopf neben der Suche, im Browser ohne Erkennung ein Hinweis',
    scanHinweis.includes('Android-App') && (await seite.locator('.suchzeile .scan-knopf').count()) === 1 && (await seite.locator('#f-zutat-kategorie').count()) === 1, `„${scanHinweis}“`);
  // Beim Eintragen: Favoriten oben, eigene Portion als Knopf
  await seite.goto(`${URL_APP}#/heute`);
  await seite.getByRole('button', { name: 'Zu Mittagessen hinzufügen' }).click();
  await seite.locator('#wahl-favoriten').waitFor();
  const favImBlatt = await seite.locator('#wahl-favoriten .zeile-name').allInnerTexts();
  await seite.locator('#wahl-favoriten .zeile').first().click();
  const portionKnopf = await seite.locator('dialog button', { hasText: 'Testschale' }).count();
  pruefe('Eintragen: Favoriten oben, selbst angelegte Portion steht zur Wahl', favImBlatt.length === 1 && favImBlatt[0].startsWith('Apfel') && portionKnopf === 1,
    `Favoriten im Blatt: ${favImBlatt.map((z) => z.split('\n')[0]).join(', ')}; Portion „Testschale“: ${portionKnopf}`);
  await seite.keyboard.press('Escape');
  await seite.goto(`${URL_APP}#/zutaten/basis%3Aapfel`);
  await seite.locator('.stern').waitFor();
  await seite.setViewportSize({ width: 320, height: 640 });
  const breite = await seite.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  pruefe('Zutat bei 320 px ohne seitliches Rollen', breite <= 0, `${breite} px`);
  pruefe('Zutaten-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

/** Märkte-Suche bei Störungen: Hauptserver überlastet → Ersatzserver; beide weg → Meldung mit technischem Grund */
async function marktStoerungLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  const overpass = fs.readFileSync(path.resolve(__dirname, '..', 'test', 'daten', 'overpass-maerkte.json'), 'utf8');
  let ersatz = true;
  await seite.route('https://overpass-api.de/**', (route) => route.fulfill({ status: 504, contentType: 'text/html', body: '<html><body>Gateway Timeout</body></html>' }));
  await seite.route('https://overpass.private.coffee/**', (route) => (ersatz
    ? route.fulfill({ contentType: 'application/json', body: overpass })
    : route.fulfill({ status: 200, contentType: 'text/html', body: '<html>Wartung</html>' })));
  await seite.goto(`${URL_APP}#/maerkte`, { waitUntil: 'networkidle' });
  await seite.locator('#f-markt-ort').fill('12345');
  await seite.getByRole('button', { name: 'Suchen' }).click();
  await seite.locator('#markt-treffer li').first().waitFor();
  const treffer = await seite.locator('#markt-treffer li').count();
  ersatz = false;
  await seite.getByRole('button', { name: 'Suchen' }).click();
  await seite.locator('.merkzettel', { hasText: 'Technik:' }).waitFor();
  const meldung = await seite.locator('.merkzettel', { hasText: 'Technik:' }).innerText();
  pruefe('Märkte-Suche: Ersatzserver springt ein; ohne beide eine Meldung mit Grund statt „Bist du online?“',
    treffer === 3 && meldung.includes('overpass-api.de: Server überlastet (504)') && meldung.includes('overpass.private.coffee: keine gültige Antwort') && !meldung.includes('Bist du online'),
    `${treffer} Treffer über den Ersatzserver; „${meldung.slice(0, 160)}…“`);
  // Der Browser meldet die absichtlich simulierte 504-Antwort selbst; das ist kein Fehler der App
  const echteFehler = fehler.filter((f) => !f.includes('Failed to load resource'));
  pruefe('Störungs-Lauf ohne Konsolenfehler der App', echteFehler.length === 0, echteFehler.slice(0, 3).join(' | ') || `0 Fehler (${fehler.length} Netzmeldungen des Browsers zum simulierten 504)`);
  await kontext.close();
}

/** Eigene Tagestypen: bei der Ersteinrichtung benennen, Anzahl ändern; später unter Mehr → Wochenplan */
async function tagestypLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser, { einrichtung: true });
  await seite.goto(URL_APP, { waitUntil: 'networkidle' });
  await seite.getByRole('button', { name: 'Los geht’s' }).click();
  await seite.locator('#f-typname-gym').fill('Training');
  await seite.getByRole('button', { name: 'Calisthenics entfernen' }).click();
  await seite.locator('#f-typname-calisthenics').waitFor({ state: 'detached' });
  const nameNachEntfernen = await seite.locator('#f-typname-gym').inputValue();
  await seite.getByRole('button', { name: 'Tagestyp', exact: true }).click();
  const neuesFeld = seite.locator('#start-typen .typ-zeile').last().locator('input').first();
  await neuesFeld.fill('Lauf');
  await seite.locator('#start-typen .typ-zeile').last().locator('input').nth(1).fill('2800');
  await bild(seite, '59-start-tagestypen', false);
  await seite.getByRole('button', { name: 'Weiter' }).click();
  await seite.getByRole('button', { name: 'Fertig' }).click();
  await seite.locator('.slot').first().waitFor();
  const wahlHeute = await seite.locator('[aria-label=Tagestyp] .wahl-knopf').allInnerTexts();
  await seite.goto(`${URL_APP}#/woche`);
  await seite.locator('.plantag').first().waitFor();
  const wocheText = await seite.locator('.wochenliste').innerText();
  pruefe('Ersteinrichtung: Tagestypen frei benennen, entfernen, hinzufügen; überall sichtbar',
    // Ein neuer Typ kommt ans Ende; die Tage des entfernten Typs gehen an den ersten
    nameNachEntfernen === 'Training' && wahlHeute.join() === 'Training,Rest,Lauf' && wocheText.includes('Training') && wocheText.includes('Rest') && !/Gym|Calisthenics/.test(wocheText),
    `Heute: ${wahlHeute.join(', ')}; Woche: ${[...new Set(wocheText.match(/Training|Rest|Lauf|Gym|Calisthenics/g))].join(', ')}`);
  // Später umbenennen unter Mehr → Wochenplan
  await seite.goto(`${URL_APP}#/mehr/wochenplan`);
  await seite.locator('#tagestypen').waitFor();
  await seite.locator('#f-typname-rest').fill('Ruhetag');
  await seite.getByRole('button', { name: 'Tagestypen speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Tagestypen gespeichert' }).waitFor();
  const wochenWahl = await seite.locator('#f-woche-6 option').allInnerTexts();
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.goto(`${URL_APP}#/mehr/ziele`);
  await seite.locator('.wahl-knopf').first().waitFor();
  const zieleTypen = await seite.locator('[aria-label=Tagestyp] .wahl-knopf').allInnerTexts();
  pruefe('Mehr → Wochenplan: Tagestyp umbenennen, gilt sofort und nach Neustart (Wochenplan, Ziele)',
    wochenWahl.join() === 'Training,Ruhetag,Lauf' && zieleTypen.join() === 'Training,Ruhetag,Lauf', `Wochenplan: ${wochenWahl.join(', ')}; Ziele: ${zieleTypen.join(', ')}`);
  await seite.setViewportSize({ width: 320, height: 640 });
  await seite.goto(`${URL_APP}#/heute`);
  await seite.locator('.slot').first().waitFor();
  const breite = await seite.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  pruefe('Eigene Tagestypen bei 320 px ohne seitliches Rollen', breite <= 0, `${breite} px`);
  pruefe('Tagestyp-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

// Runde „Nichts geht verloren“: Rückkehr in die App, Tagwechsel, zwei Änderungen gleichzeitig
async function rueckkehrLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  const zurueck = () => seite.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await seite.goto(`${URL_APP}#/heute`, { waitUntil: 'networkidle' });
  await seite.locator('.slot').first().waitFor();
  const heute = await seite.evaluate(() => document.documentElement.dataset.heuteAm);
  // App über Nacht offen: „Heute“ war gestern gezeichnet → springt beim Zurückkehren auf den neuen Tag
  await seite.evaluate(() => { document.documentElement.dataset.heuteAm = '2000-01-01'; });
  await zurueck();
  await seite.waitForFunction((h) => document.documentElement.dataset.heuteAm === h, heute, { timeout: 5000 });
  // Gleiches mit offenem Blatt: nichts zerstören, nur ein Hinweis
  await seite.getByRole('button', { name: 'Essen erfassen' }).click();
  await seite.locator('dialog[open]').waitFor();
  await seite.evaluate(() => { document.documentElement.dataset.heuteAm = '2000-01-01'; });
  await zurueck();
  await seite.locator('.hinweis', { hasText: 'Aktualisieren' }).waitFor({ timeout: 5000 });
  const blattNochOffen = await seite.locator('dialog[open]').count();
  await seite.keyboard.press('Escape');
  // Halbes Rezept, kurz in eine andere App und zurück: Getipptes bleibt
  await seite.goto(`${URL_APP}#/rezepte/neu`);
  await seite.locator('#f-name').fill('Halbes Rezept');
  await seite.evaluate(() => { document.documentElement.dataset.heuteAm = '2000-01-01'; });
  await zurueck();
  await seite.waitForTimeout(500);
  const rezeptName = await seite.locator('#f-name').inputValue();
  // Zwei Häkchen gleichzeitig am selben Tag: beide bleiben (vorher überschrieb das zweite das erste)
  const genommen = await seite.evaluate(async () => {
    const s = await import('./js/speicher.js');
    const tag = '2030-01-01';
    await Promise.all(['a', 'b', 'c'].map((id) => s.setzeSupplementGenommen(tag, id, true)));
    const ergebnis = ((await s.holeTag(tag))?.supplements ?? []).sort().join(',');
    await Promise.all(['a', 'b', 'c'].map((id) => s.setzeSupplementGenommen(tag, id, false)));
    return { ergebnis, danach: (await s.holeTag(tag)) ?? null };
  });
  pruefe('Nichts geht verloren: Heute springt nach Mitternacht, offenes Blatt bleibt (Hinweis), Rezept-Entwurf bleibt, gleichzeitige Häkchen',
    blattNochOffen === 1 && rezeptName === 'Halbes Rezept' && genommen.ergebnis === 'a,b,c' && genommen.danach === null,
    `Tag ${heute}; Blatt offen ${blattNochOffen}; Rezeptname „${rezeptName}“; Häkchen ${genommen.ergebnis}, danach ${JSON.stringify(genommen.danach)}`);
  pruefe('Rückkehr-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

// Runde „Wasser und Werte“: Wasser an Ort und Stelle, Rückgängig nach anderem Tipp, Maße korrigieren und löschen
async function werteLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/heute`, { waitUntil: 'networkidle' });
  await seite.locator('#wasser-stand').waitFor();
  await seite.locator('#f-supplement-name').fill('Halb getippt');
  await seite.getByRole('button', { name: '+ 500 ml' }).click();
  await seite.locator('#wasser-stand', { hasText: '500 von' }).waitFor();
  const supplementName = await seite.locator('#f-supplement-name').inputValue();
  const kachelNachKnopf = await seite.locator('.kachel.makro-wasser .kachel-wert').innerText();
  // Ring (+ erste Menge), dann ein Wasser-Knopf, dann „Rückgängig“ des Rings: es fehlt genau der Ring-Schluck
  const ringMenge = Number((await seite.locator('.kachel.makro-wasser .kachel-plus').innerText()).replace(/\D/g, ''));
  await seite.locator('.kachel.makro-wasser').click();
  await seite.locator('.hinweis', { hasText: 'ml Wasser' }).waitFor();
  await seite.getByRole('button', { name: '+ 500 ml' }).click();
  await seite.locator('#wasser-stand', { hasText: `${(1000 + ringMenge).toLocaleString('de-DE')} von` }).waitFor();
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('#wasser-stand', { hasText: '1.000 von' }).waitFor({ timeout: 5000 });
  const kachelNachRueck = await seite.locator('.kachel.makro-wasser .kachel-wert').innerText();
  // Eingabefehler in den Tageswerten zeichnet die Karte neu: die Wasser-Zeile behält ihren Stand,
  // und „Letzten Schluck zurücknehmen“ trifft den richtigen
  await seite.locator('#f-schlaf').fill('25');
  await seite.getByRole('button', { name: 'Tageswerte speichern' }).click();
  await seite.locator('.tageswerte [aria-invalid="true"]').waitFor();
  const nachFehler = await seite.locator('#wasser-stand').innerText();
  await seite.getByRole('button', { name: 'Letzten Schluck zurücknehmen' }).click();
  await seite.locator('#wasser-stand', { hasText: '500 von' }).waitFor({ timeout: 5000 });
  const ringNachZurueck = await seite.locator('.kachel.makro-wasser .kachel-wert').innerText();
  pruefe('Wasser ändert sich an Ort und Stelle (Getipptes bleibt), Rückgängig rechnet mit der aktuellen Liste',
    supplementName === 'Halb getippt' && kachelNachKnopf === '500 ml' && kachelNachRueck === '1.000 ml' && /^1\.000 von/.test(nachFehler) && ringNachZurueck === '500 ml',
    `Supplement-Feld „${supplementName}“; Ring nach Knopf ${kachelNachKnopf}; nach Ring, Knopf, Rückgängig: Ring ${kachelNachRueck}; nach Eingabefehler Zeile „${nachFehler}“, nach Zurücknehmen Ring ${ringNachZurueck}`);

  // Körpermaß: früheren Wert korrigieren, heutigen löschen
  const vorZehn = await seite.evaluate(async () => {
    const d = new Date(); d.setDate(d.getDate() - 10);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const s = await import('./js/speicher.js');
    await s.speichereMessung({ art: 'mass:taille', datum: iso, wert: 90 });
    return iso;
  });
  await seite.goto(`${URL_APP}#/fortschritt`);
  await seite.locator('#mass-taille').click();
  await seite.locator('#f-mass-wert').fill('84,5');
  await seite.locator('dialog').getByRole('button', { name: 'Speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Taille: 84,5 cm gespeichert' }).waitFor();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.locator('#mass-taille').click();
  await seite.locator('dialog').getByRole('button', { name: /90 cm ändern$/ }).click();
  // Das alte Blatt gleitet noch hinaus: warten, bis nur das neue übrig ist
  await seite.waitForFunction(() => document.querySelectorAll('dialog').length === 1 && document.querySelector('dialog #f-mass-wert'));
  const feldAlt = await seite.locator('#f-mass-wert').inputValue();
  const fokus = await seite.evaluate(() => document.activeElement?.id);
  await seite.waitForTimeout(400); // Einblenden abwarten, sonst wirkt das Blatt im Bild durchsichtig
  await bild(seite, '60-mass-korrigieren', false);
  await seite.locator('#f-mass-wert').fill('91');
  await seite.locator('dialog').getByRole('button', { name: 'Speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'Taille: 91 cm gespeichert' }).waitFor();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  await seite.locator('#mass-taille').click();
  await seite.locator('#f-mass-wert').fill('');
  await seite.locator('dialog').getByRole('button', { name: 'Speichern' }).click();
  await seite.locator('.hinweis', { hasText: 'gelöscht' }).waitFor();
  await seite.locator('dialog').waitFor({ state: 'detached' });
  const taille = await seite.evaluate(async () => {
    const s = await import('./js/speicher.js');
    return (await s.messungenZwischen('2000-01-01', '2100-01-01')).filter((m) => m.art === 'mass:taille').map((m) => `${m.datum}=${m.wert}`).sort();
  });
  pruefe('Körpermaß: früheren Wert antippen und korrigieren, leeres Feld löscht; Fokus sofort im Wertfeld',
    feldAlt === '90' && fokus === 'f-mass-wert' && taille.length === 1 && taille[0] === `${vorZehn}=91`,
    `Feld beim alten Tag „${feldAlt}“, Fokus ${fokus}; gespeichert ${taille.join(', ')}`);
  pruefe('Werte-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

// Runde „Abhaken“: Supplements alle auf einmal, geplantes Gericht in der Mahlzeit als gegessen
async function abhakenLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/heute`, { waitUntil: 'networkidle' });
  await seite.evaluate(async () => {
    const s = await import('./js/speicher.js');
    const d = new Date();
    const heute = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    for (const name of ['Testvitamin', 'Testmagnesium', 'Testzink']) await s.speichereSupplement({ name, dosis: '' });
    const je100 = { kcal: 100, protein: 5, kh: 10, fett: 2 };
    await s.speicherePlan({ datum: heute, slot: 'mittag', zutatId: 'basis:reis', name: 'Reis', gramm: 100, je100, gericht: 'Testchili', erstellt: '2026-01-01T00:00:01Z' });
    await s.speicherePlan({ datum: heute, slot: 'mittag', zutatId: 'basis:kidneybohnen', name: 'Bohnen', gramm: 200, je100, gericht: 'Testchili', erstellt: '2026-01-01T00:00:02Z' });
    await s.speicherePlan({ datum: heute, slot: 'mittag', zutatId: 'basis:apfel', name: 'Apfel', gramm: 150, je100, erstellt: '2026-01-01T00:00:03Z' });
  });
  await seite.reload({ waitUntil: 'networkidle' });
  await seite.locator('#slot-mittag .geplant-zeile').first().waitFor();
  // Supplements
  await seite.locator('#f-supplement-name').fill('Noch nicht fertig');
  await seite.getByRole('button', { name: 'Alle genommen' }).click();
  await seite.locator('#supplement-stand', { hasText: '3 von 3' }).waitFor();
  const knopfWeg = await seite.getByRole('button', { name: 'Alle genommen' }).isHidden();
  const getippt = await seite.locator('#f-supplement-name').inputValue();
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('#supplement-stand', { hasText: '0 von 3' }).waitFor();
  pruefe('Supplements: „Alle genommen“ hakt alles ab, an Ort und Stelle, mit Rückgängig',
    knopfWeg && getippt === 'Noch nicht fertig', `Knopf danach versteckt ${knopfWeg}; Feld „${getippt}“; nach Rückgängig ${await seite.locator('#supplement-stand').innerText()}`);
  // Geplantes Gericht
  const zeilenVorher = await seite.locator('#slot-mittag .geplant-zeile').allInnerTexts();
  await seite.setViewportSize({ width: 320, height: 640 });
  await seite.locator('#slot-mittag').scrollIntoViewIfNeeded();
  await bild(seite, '61-geplant-in-mahlzeit', false);
  const rollt = await seite.evaluate(() => document.documentElement.scrollWidth > 320);
  await seite.setViewportSize(devices['Galaxy S9+'].viewport);
  await seite.getByRole('button', { name: 'Testchili gegessen' }).click();
  await seite.locator('.hinweis', { hasText: 'Testchili eingetragen' }).waitFor();
  await seite.locator('#slot-mittag .eintrag').nth(1).waitFor();
  const nachher = { eintraege: await seite.locator('#slot-mittag .eintrag').count(), geplant: await seite.locator('#slot-mittag .geplant-zeile').count() };
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await seite.locator('#slot-mittag .eintrag').first().waitFor({ state: 'detached' });
  const zurueck = { eintraege: await seite.locator('#slot-mittag .eintrag').count(), geplant: await seite.locator('#slot-mittag .geplant-zeile').count() };
  pruefe('Geplantes Gericht in der Mahlzeit: eine Zeile je Gericht, „Gegessen“ trägt alle Zutaten ein, Rückgängig stellt den Plan wieder her; 320 px',
    zeilenVorher.length === 2 && /Testchili/.test(zeilenVorher[0]) && /300 kcal, 2 Zutaten/.test(zeilenVorher[0])
      && nachher.eintraege === 2 && nachher.geplant === 1 && zurueck.eintraege === 0 && zurueck.geplant === 2 && !rollt,
    `vorher ${zeilenVorher.map((z) => z.replace(/\s+/g, ' ')).join(' | ')}; nach „Gegessen“ ${JSON.stringify(nachher)}; nach Rückgängig ${JSON.stringify(zurueck)}; rollt ${rollt}`);
  pruefe('Abhaken-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

// „Wofür?“ in der Einkaufsliste und Portionen umrechnen im Rezept
async function wofuerLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/heute`, { waitUntil: 'networkidle' });
  const rezeptId = await seite.evaluate(async () => {
    const s = await import('./js/speicher.js');
    const d = new Date();
    const iso = (t) => { const x = new Date(d); x.setDate(x.getDate() + t); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
    const je100 = { kcal: 250, protein: 15, kh: 2, fett: 20 };
    await s.speicherePlan({ datum: iso(0), slot: 'mittag', zutatId: 'basis:feta', name: 'Testfeta', gramm: 50, je100, gericht: 'Bauernsalat' });
    const r = await s.speichereRezept({ name: 'Testcurry', portionen: 4, zutaten: [
      { zutatId: 'basis:reis', name: 'Testreis', marke: '', gramm: 300, je100: { kcal: 350, protein: 7, kh: 78, fett: 1 } },
      { zutatId: 'basis:salz', name: 'Testsalz', marke: '', gramm: 5, je100: { kcal: 0 } },
    ], schritte: [] });
    return r.id;
  });
  await seite.goto(`${URL_APP}#/einkauf`);
  const feta = seite.locator('.haken', { hasText: 'Testfeta' });
  await feta.waitFor();
  const fetaText = (await feta.innerText()).replace(/\s+/g, ' ');
  await seite.goto(`${URL_APP}#/rezepte/${rezeptId}`);
  await seite.locator('#portionen-stand').waitFor();
  const vorher = await seite.locator('#rezept-zutaten').innerText();
  await seite.getByRole('button', { name: 'Eine Portion weniger' }).click();
  await seite.getByRole('button', { name: 'Eine Portion weniger' }).click();
  await seite.locator('#portionen-stand', { hasText: '2 Portionen' }).waitFor();
  const halb = (await seite.locator('#rezept-zutaten').innerText()).replace(/\s+/g, ' ');
  await seite.setViewportSize({ width: 320, height: 640 });
  await seite.locator('#portionen-stand').scrollIntoViewIfNeeded();
  await bild(seite, '62-portionen', false);
  const rollt = await seite.evaluate(() => document.documentElement.scrollWidth > 320);
  await seite.setViewportSize(devices['Galaxy S9+'].viewport);
  await seite.getByRole('button', { name: 'Wie im Rezept' }).click();
  await seite.locator('#portionen-stand', { hasText: '4 Portionen' }).waitFor();
  const gespeichert = await seite.evaluate(async (id) => (await (await import('./js/speicher.js')).alleRezepte()).find((r) => r.id === id).zutaten.map((z) => z.gramm).join(','), rezeptId);
  pruefe('Einkaufsliste „Wofür?“; Rezept: Portionen umrechnen, Rezept bleibt gespeichert wie es war; 320 px',
    /für Bauernsalat \((Mo|Di|Mi|Do|Fr|Sa|So)\)/.test(fetaText) && /300 g/.test(vorher) && /Testreis 150 g/.test(halb) && /Testsalz 2,5 g/.test(halb) && gespeichert === '300,5' && !rollt,
    `Feta „${fetaText}“; 2 Portionen: ${halb}; gespeichert ${gespeichert}; rollt ${rollt}`);
  pruefe('Wofür-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

async function gerichtLauf(browser) {
  const { kontext, seite, fehler } = await neueSeite(browser);
  await seite.goto(`${URL_APP}#/heute`, { waitUntil: 'networkidle' });
  // Montag und Dienstag der laufenden Woche: so liegt alles sicher in der angezeigten Woche
  const tage = await seite.evaluate(async () => {
    const s = await import('./js/speicher.js');
    const { wochenTage } = await import('./js/logik/woche.js');
    const t = wochenTage((await import('./js/logik/datum.js')).isoDatum());
    const je100 = { kcal: 100, protein: 5, kh: 10, fett: 3 };
    await s.speicherePlan({ datum: t[0], slot: 'abend', zutatId: 'basis:reis', name: 'Testreis', gramm: 150, je100, gericht: 'Testchili', erstellt: '2026-01-01T00:00:01Z' });
    await s.speicherePlan({ datum: t[0], slot: 'abend', zutatId: 'basis:bohnen', name: 'Testbohnen', gramm: 200, je100, gericht: 'Testchili', erstellt: '2026-01-01T00:00:02Z' });
    await s.speicherePlan({ datum: t[1], slot: 'mittag', zutatId: 'basis:curry', name: 'Testcurry', gramm: 300, je100 });
    return t;
  });
  const plaetze = () => seite.evaluate(async (von) => {
    const s = await import('./js/speicher.js');
    const alle = await s.planZwischen(von, '9999-12-31');
    return alle.sort((a, b) => a.name.localeCompare(b.name)).map((p) => `${p.name}@${p.datum}/${p.slot}`).join(' ');
  }, tage[0]);
  await seite.goto(`${URL_APP}#/woche`);
  const montag = seite.locator(`#tag-${tage[0]}`);
  await montag.locator('.eintrag').first().waitFor();
  const zeilen = await montag.locator('.eintrag').count();
  const zeilenText = (await montag.locator('.eintrag').first().innerText()).replace(/\s+/g, ' ');

  // Verschieben auf Mittwoch, Mittagessen
  await montag.locator('.eintrag', { hasText: 'Testchili' }).click();
  await seite.locator('#f-gericht-tag').selectOption(tage[2]);
  await seite.locator('#f-gericht-slot').selectOption('mittag');
  await seite.setViewportSize({ width: 320, height: 640 });
  await seite.waitForTimeout(400);
  await bild(seite, '63-gericht-verschieben', false);
  const rollt = await seite.evaluate(() => document.documentElement.scrollWidth > 320 || [...document.querySelectorAll('dialog.blatt')].some((d) => d.scrollWidth > d.clientWidth + 1));
  await seite.setViewportSize(devices['Galaxy S9+'].viewport);
  await seite.getByRole('button', { name: 'Verschieben', exact: true }).click();
  await seite.locator('.hinweis', { hasText: 'liegt jetzt bei' }).waitFor();
  await seite.locator(`#tag-${tage[2]} .eintrag`, { hasText: 'Testchili' }).waitFor();
  const nachVerschieben = await plaetze();
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await montag.locator('.eintrag', { hasText: 'Testchili' }).waitFor();
  const nachRueckgaengig = await plaetze();
  pruefe('Gericht als eine Zeile; Verschieben bewegt alle Zutaten, Rückgängig stellt sie zurück; Blatt bei 320 px ohne seitliches Rollen',
    zeilen === 1 && /Testchili/.test(zeilenText) && /2 Zutaten/.test(zeilenText) && /350 g/.test(zeilenText)
      && nachVerschieben === `Testbohnen@${tage[2]}/mittag Testcurry@${tage[1]}/mittag Testreis@${tage[2]}/mittag`
      && nachRueckgaengig === `Testbohnen@${tage[0]}/abend Testcurry@${tage[1]}/mittag Testreis@${tage[0]}/abend` && !rollt,
    `Zeile „${zeilenText}“; verschoben: ${nachVerschieben}; zurück: ${nachRueckgaengig}; rollt ${rollt}`);

  // Tauschen mit dem Curry vom Dienstag
  await montag.locator('.eintrag', { hasText: 'Testchili' }).click();
  await seite.locator('#f-gericht-tausch').waitFor(); // das Blatt lädt die Woche erst nach dem Tipp
  const partner = await seite.locator('#f-gericht-tausch option').allInnerTexts();
  await seite.getByRole('button', { name: 'Tauschen', exact: true }).click();
  await seite.locator('.hinweis', { hasText: 'getauscht' }).waitFor();
  await montag.locator('.eintrag', { hasText: 'Testcurry' }).waitFor();
  const nachTausch = await plaetze();

  // Im Tagesplan dieselbe Zeile; ganzes Gericht aus dem Plan nehmen und zurückholen
  await seite.goto(`${URL_APP}#/woche/tag/${tage[1]}`);
  const mittag = seite.locator('#planslot-mittag');
  await mittag.locator('.eintrag', { hasText: 'Testchili' }).waitFor();
  const imTagplan = await mittag.locator('.eintrag').count();
  await mittag.locator('.eintrag', { hasText: 'Testchili' }).click();
  await seite.getByRole('button', { name: 'Ganzes Gericht aus dem Plan nehmen' }).click();
  await seite.locator('.hinweis', { hasText: 'aus dem Plan genommen' }).waitFor();
  await mittag.locator('.eintrag').first().waitFor({ state: 'detached' });
  const nachEntfernen = await plaetze();
  await seite.locator('.hinweis').getByRole('button', { name: 'Rückgängig' }).click();
  await mittag.locator('.eintrag', { hasText: 'Testchili' }).waitFor();
  const wieder = await plaetze();
  pruefe('Gericht tauschen; im Tagesplan als eine Zeile; ganzes Gericht entfernen mit Rückgängig',
    partner.length === 1 && /Testcurry/.test(partner[0])
      && nachTausch === `Testbohnen@${tage[1]}/mittag Testcurry@${tage[0]}/abend Testreis@${tage[1]}/mittag`
      && imTagplan === 1 && nachEntfernen === `Testcurry@${tage[0]}/abend` && wieder === nachTausch,
    `Partner ${partner.join(' | ')}; getauscht: ${nachTausch}; Tagesplan ${imTagplan} Zeile; entfernt: ${nachEntfernen}; zurück: ${wieder}`);
  pruefe('Gericht-Lauf ohne Konsolenfehler', fehler.length === 0, fehler.slice(0, 3).join(' | ') || '0 Fehler');
  await kontext.close();
}

(async () => {
  if (BILDER) fs.mkdirSync(BILDER, { recursive: true });
  ({ SCHEMA_VERSION } = await import('../js/logik/schema.js'));
  const server = await starte(PORT);
  const browser = await chromium.launch();
  let abbruch = null;
  try {
    await hauptlauf(browser);
    await rezeptLauf(browser);
    await wochenLauf(browser);
    await vorkochLauf(browser);
    await healthLauf(browser);
    await befundLauf(browser);
    await importLauf(browser);
    await angebotLauf(browser);
    await feinschliffLauf(browser);
    await appLauf(browser);
    await willkommenLauf(browser);
    await tagestypLauf(browser);
    await migrationsLauf(browser);
    await migration7Lauf(browser);
    await marktLauf(browser);
    await marktStoerungLauf(browser);
    await planImportLauf(browser);
    await prospektLauf(browser);
    await teilenLauf(browser);
    await zutatenLauf(browser);
    await rueckkehrLauf(browser);
    await werteLauf(browser);
    await abhakenLauf(browser);
    await wofuerLauf(browser);
    await gerichtLauf(browser);
    await offlineLauf(browser);
    await dunkelLauf(browser);
  } catch (fehler) {
    abbruch = fehler;
  }
  await browser.close();
  server.close();

  for (const e of ergebnisse) console.log(`${e.ok ? 'OK    ' : 'FEHLER'} | ${e.kriterium} | ${e.beleg}`);
  const fehlgeschlagen = ergebnisse.filter((e) => !e.ok).length;
  console.log(`\n${ergebnisse.length - fehlgeschlagen} von ${ergebnisse.length} Kriterien erfüllt.`);
  if (abbruch) console.log(`ABBRUCH nach Kriterium ${ergebnisse.length}: ${abbruch.message.split('\n').slice(0, 4).join(' / ')}`);
  process.exit(fehlgeschlagen || abbruch ? 1 : 0);
})();
