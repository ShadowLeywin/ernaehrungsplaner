// Datenzugriff für die Ansichten. Hier steht, WAS gespeichert wird; js/db.js weiß nur, WIE.

import * as db from './db.js';
import { erstelleBackup } from './logik/backup.js';
import { bereinigeGesundheit, messungId } from './logik/gesundheit.js';
import { bereinigeGruppe, werteFuer } from './logik/referenz.js';
import { alsEintraege } from './logik/plan.js';
import { rezeptAlsZutat } from './logik/rezepte.js';
import { bereinigeWoche, bereinigeZiele, setzeTagestypen, slotsMitAnteilen } from './logik/ziele.js';
import { bereinigeFavoriten, mitExtraPortionen } from './logik/zutatenbank.js';

/* ---------- Zutaten ---------- */

let basis;

/** Mitgelieferte Zutaten (data/zutaten-basis.json). Nur lesen, einmal laden. */
let referenzwerte;

/** Referenzwerte der DGE (data/referenzwerte.json). Nur lesen, einmal laden. */
export function ladeReferenzwerte() {
  referenzwerte ??= fetch('./data/referenzwerte.json')
    .then((antwort) => {
      if (!antwort.ok) throw new Error(`Referenzwerte nicht geladen (HTTP ${antwort.status})`);
      return antwort.json();
    })
    .catch((fehler) => { referenzwerte = undefined; throw fehler; });
  return referenzwerte;
}

/** Referenzwerte für die eingestellte Gruppe; leer, solange keine Gruppe gewählt ist */
export async function ladeReferenz() {
  const [daten, roh] = await Promise.all([ladeReferenzwerte().catch(() => null), einstellung('referenzgruppe')]);
  const gruppe = bereinigeGruppe(roh, daten);
  return { daten, gruppe, werte: werteFuer(daten, gruppe) };
}

export function ladeBasis() {
  basis ??= fetch('./data/zutaten-basis.json')
    .then((antwort) => {
      if (!antwort.ok) throw new Error(`Basis-Zutaten nicht geladen (HTTP ${antwort.status})`);
      return antwort.json();
    })
    .then((datei) => datei.zutaten)
    .catch((fehler) => { basis = undefined; throw fehler; });
  return basis;
}

/** Eigene Zutaten zuerst, dann die mitgelieferten. */
export async function alleZutaten() {
  const [eigene, mitgeliefert, extra] = await Promise.all([
    db.alle('zutaten'),
    ladeBasis().catch((fehler) => { console.warn(fehler); return []; }),
    einstellung('portionenExtra', {}),
  ]);
  // Mitgelieferte Zutaten sind nur lesbar; selbst angelegte Portionen dazu liegen in einer Einstellung (P6)
  return [...eigene, ...mitgeliefert.map((z) => mitExtraPortionen(z, extra))];
}

export async function holeZutat(id) {
  if (String(id).startsWith('basis:')) {
    const [basisListe, extra] = await Promise.all([ladeBasis(), einstellung('portionenExtra', {})]);
    const zutat = basisListe.find((z) => z.id === id);
    return zutat ? mitExtraPortionen(zutat, extra) : null;
  }
  if (String(id).startsWith('rezept:')) {
    const rezept = await db.hole('rezepte', String(id).slice(7));
    return rezept ? rezeptAlsZutat(rezept) : null;
  }
  return (await db.hole('zutaten', id)) ?? null;
}

export function speichereZutat(zutat) {
  return db.speichere('zutaten', {
    ...zutat,
    id: zutat.id ?? `eigen:${crypto.randomUUID()}`,
    geaendert: new Date().toISOString(),
  });
}

export const loescheZutat = (id) => db.loesche('zutaten', id);

/* ---------- Rezepte ---------- */

export const alleRezepte = () => db.alle('rezepte');
export const holeRezept = async (id) => (await db.hole('rezepte', id)) ?? null;

export function speichereRezept(rezept) {
  const jetzt = new Date().toISOString();
  return db.speichere('rezepte', { ...rezept, id: rezept.id ?? crypto.randomUUID(), erstellt: rezept.erstellt ?? jetzt, geaendert: jetzt });
}

export const loescheRezept = (id) => db.loesche('rezepte', id);

/* ---------- Tagebuch ---------- */

export const eintraegeAm = (datum) => db.nachIndex('eintraege', 'datum', datum);
export const eintraegeZwischen = (von, bis) => db.imBereich('eintraege', 'datum', von, bis);
export const alleEintraege = () => db.alle('eintraege');
export const anzahlEintraege = () => db.anzahl('eintraege');

/** Eintrag anlegen oder ändern. Die Nährwerte werden als Kopie mitgespeichert (siehe docs/DATENMODELL.md). */
export function speichereEintrag(eintrag) {
  return db.speichere('eintraege', {
    ...eintrag,
    id: eintrag.id ?? crypto.randomUUID(),
    erstellt: eintrag.erstellt ?? new Date().toISOString(),
  });
}

export const loescheEintrag = (id) => db.loesche('eintraege', id);

/* ---------- Wochenplan und Einkaufsliste ---------- */

export const planAm = (datum) => db.nachIndex('plan', 'datum', datum);
export const planZwischen = (von, bis) => db.imBereich('plan', 'datum', von, bis);
export const speicherePlan = (posten) => db.speichere('plan', { ...posten, id: posten.id ?? crypto.randomUUID(), erstellt: posten.erstellt ?? new Date().toISOString() });
export const loeschePlan = (id) => db.loesche('plan', id);
/**
 * Geplantes als gegessen übernehmen: Einträge anlegen und Plan-Posten markieren in EINER Transaktion
 * (nie „eingetragen, aber im Plan noch offen“). Liefert die Funktion zum Rückgängigmachen.
 */
export async function uebernehmePlan(posten) {
  const jetzt = new Date().toISOString();
  const eintraege = alsEintraege(posten).map((e) => ({ ...e, id: crypto.randomUUID(), erstellt: jetzt }));
  await db.schreibe([
    ...eintraege.map((satz) => ({ store: 'eintraege', satz })),
    ...posten.map((p) => ({ store: 'plan', satz: { ...p, uebernommen: true } })),
  ]);
  return () => db.schreibe([
    ...eintraege.map((e) => ({ store: 'eintraege', loesche: e.id })),
    ...posten.map((p) => ({ store: 'plan', satz: { ...p, uebernommen: false } })),
  ]);
}

/**
 * Geänderte Plan-Posten (verschoben, getauscht) in EINER Transaktion speichern: Ein Gericht zieht ganz um oder gar nicht.
 * alt sind dieselben Posten vor der Änderung; die gelieferte Funktion stellt sie wieder her.
 */
export async function aenderePlan(neu, alt) {
  await db.schreibe(neu.map((satz) => ({ store: 'plan', satz })));
  return () => db.schreibe(alt.map((satz) => ({ store: 'plan', satz })));
}

/** Alle Posten eines Gerichts aus dem Plan nehmen; die gelieferte Funktion legt sie wieder hin. */
export async function entfernePlan(posten) {
  await db.schreibe(posten.map((p) => ({ store: 'plan', loesche: p.id })));
  return () => db.schreibe(posten.map((satz) => ({ store: 'plan', satz })));
}

/** Häkchen und eigene Posten einer Woche; woche ist das Datum des Montags. */
/** Häkchen und eigene Posten der Liste eines Zeitraums; schluessel aus zeitraumSchluessel() */
export const einkaufImZeitraum = (schluessel) => db.nachIndex('einkauf', 'zeitraum', schluessel);
export const speichereEinkauf = (satz) => db.speichere('einkauf', { ...satz, id: satz.id ?? crypto.randomUUID() });
export const loescheEinkauf = (id) => db.loesche('einkauf', id);

/* ---------- Mag-Liste ---------- */

/** Alle Vorlieben als Map nach zutatId */
export const alleVorlieben = async () => new Map((await db.alle('vorlieben')).map((v) => [v.zutatId, v]));

/** mag: J, R, K, N, S oder leer (dann wird die Angabe entfernt) */
export function setzeVorliebe(zutatId, mag, notiz = '') {
  if (!mag) return db.loesche('vorlieben', zutatId);
  return db.speichere('vorlieben', { zutatId, mag, notiz: String(notiz).trim().slice(0, 120) });
}

/* ---------- Angebote ---------- */

export const alleAngebote = () => db.alle('angebote');
export const speichereAngebot = (a) => db.speichere('angebote', { ...a, id: a.id ?? crypto.randomUUID() });
export const loescheAngebot = (id) => db.loesche('angebote', id);

/** Angebote aus einer Datei ersetzen die der vorigen Datei; von Hand eingetragene bleiben stehen. */
export async function ersetzeDateiAngebote(neue) {
  for (const alt of (await db.alle('angebote')).filter((a) => a.quelle === 'datei')) await db.loesche('angebote', alt.id);
  for (const a of neue) await speichereAngebot(a);
}

/* ---------- Tage ---------- */

export const holeTag = (datum) => db.hole('tage', datum);

/**
 * Tagestyp für einen Tag selbst festlegen; null heißt „wie im Wochenplan“.
 * Die eigene Wahl wird als 'eigen' markiert, damit ein Training aus Health Connect sie nicht überschreibt.
 */
export const setzeTagestyp = (datum, tagestyp) => aendereTag(datum, (tag) => {
  if (tagestyp) tag.tagestyp = tagestyp;
  else delete tag.tagestyp;
  tag.tagestypQuelle = 'eigen';
});

/** Tagestyp aus einem Training in Health Connect (nur wenn du nichts selbst gewählt hast, das prüft abgleich.js). */
export const setzeTagestypAusTraining = (datum, tagestyp) => aendereTag(datum, (tag) => {
  tag.tagestyp = tagestyp;
  tag.tagestypQuelle = 'healthconnect';
});

/** Abgehakte Supplements eines Tages auf genau diese Liste setzen („Alle genommen“ und Rückgängig) */
export const setzeSupplementListe = (datum, ids) => aendereTag(datum, (tag) => {
  if (ids.length) tag.supplements = [...new Set(ids)];
  else delete tag.supplements;
});

/** Ein Supplement für einen Tag abhaken oder das Häkchen entfernen */
export const setzeSupplementGenommen = (datum, id, genommen) => aendereTag(datum, (tag) => {
  const liste = new Set(tag.supplements ?? []);
  if (genommen) liste.add(id); else liste.delete(id);
  if (liste.size) tag.supplements = [...liste];
  else delete tag.supplements;
});

/** Tagessatz lesen, ändern, speichern. Steht außer dem Datum nichts mehr drin, wird er entfernt. */
function aendereTag(datum, aendere) {
  return db.aendere('tage', datum, (alt) => {
    const tag = alt ?? { datum };
    aendere(tag);
    return Object.keys(tag).length === 1 ? null : tag;
  });
}

/* ---------- Health ---------- */

export const messungenZwischen = (von, bis) => db.imBereich('messungen', 'datum', von, bis);
// quelle (optional): 'healthconnect' bei gelesenen Werten; eigene Eingaben haben keine Quelle und gehen immer vor
// erstellt: Zeitpunkt der Eingabe; „Letzten Schluck zurücknehmen“ braucht die Reihenfolge, die Kennung ist zufällig
export const speichereMessung = ({ art, datum, wert, quelle }) => db.speichere('messungen', { id: messungId(art, datum, crypto.randomUUID()), art, datum, wert, erstellt: new Date().toISOString(), ...(quelle ? { quelle } : {}) });
export const loescheMessung = (id) => db.loesche('messungen', id);
export const alleSupplements = () => db.alle('supplements');
export const speichereSupplement = (s) => db.speichere('supplements', { ...s, id: s.id ?? crypto.randomUUID() });
export const loescheSupplement = (id) => db.loesche('supplements', id);
export const ladeGesundheit = async () => bereinigeGesundheit(await einstellung('gesundheit'));

export const alleLaborwerte = () => db.alle('labor');
export const speichereLaborwert = (w) => db.speichere('labor', { ...w, id: w.id ?? crypto.randomUUID() });
export const loescheLaborwert = (id) => db.loesche('labor', id);
export const symptomeZwischen = (von, bis) => db.imBereich('symptome', 'datum', von, bis);
export const speichereSymptom = (s) => db.speichere('symptome', { ...s, id: s.id ?? crypto.randomUUID() });
export const loescheSymptom = (id) => db.loesche('symptome', id);

/* ---------- Einstellungen ---------- */

export async function einstellung(schluessel, standard = null) {
  return (await db.hole('einstellungen', schluessel))?.wert ?? standard;
}

export async function setzeEinstellung(schluessel, wert) {
  const satz = await db.speichere('einstellungen', { schluessel, wert });
  // Tagestypen gelten sofort in der ganzen App, nicht erst nach einem Neustart
  if (schluessel === 'tagestypen') setzeTagestypen(wert);
  return satz;
}

export const ladeZiele = async () => bereinigeZiele(await einstellung('ziele'));
export const ladeWoche = async () => bereinigeWoche(await einstellung('woche'));
/** Die sechs Slots mit den eingestellten Anteilen am Tagesziel */
export const ladeSlots = async () => slotsMitAnteilen(await einstellung('slotAnteile'));

/* ---------- Backup ---------- */

export const exportiere = async () => erstelleBackup(await db.allesLesen());
export async function importiere(daten) {
  await db.allesErsetzen(daten);
  setzeTagestypen((daten.einstellungen ?? []).find((e) => e.schluessel === 'tagestypen')?.wert ?? null);
}

/* ---------- Speicher des Browsers ---------- */

/** Ist der Speicher vor dem automatischen Aufräumen des Browsers geschützt? */
export async function speicherStatus() {
  if (!navigator.storage?.persisted) return { bekannt: false };
  const [dauerhaft, schaetzung] = await Promise.all([navigator.storage.persisted(), navigator.storage.estimate?.() ?? {}]);
  return { bekannt: true, dauerhaft, belegt: schaetzung.usage ?? null };
}

export const sichereSpeicher = async () => (navigator.storage?.persist ? navigator.storage.persist() : false);

/* ---------- Märkte und gemerkte Preise (ab Schema 9) ---------- */

export const alleMaerkte = () => db.alle('maerkte');
export const speichereMarkt = (markt) => db.speichere('maerkte', { ...markt, erstellt: markt.erstellt ?? new Date().toISOString() });
export const loescheMarkt = (id) => db.loesche('maerkte', id);
export const allePreise = () => db.alle('preise');
export const speicherePreis = (preis) => db.speichere('preise', preis);
export const loeschePreis = (id) => db.loesche('preise', id);

let prospektLinks;
/** Mitgelieferte Links zu den Händlern (data/prospekt-links.json). Nur lesen, einmal laden. */
export function ladeProspektLinks() {
  prospektLinks ??= fetch('./data/prospekt-links.json')
    .then((antwort) => (antwort.ok ? antwort.json() : { ketten: [] }))
    .catch(() => { prospektLinks = undefined; return { ketten: [] }; });
  return prospektLinks;
}

/* ---------- Zutaten-Favoriten (P6) ---------- */

export const ladeFavoriten = async () => bereinigeFavoriten(await einstellung('zutatFavoriten'));
export const setzeFavoriten = (liste) => setzeEinstellung('zutatFavoriten', bereinigeFavoriten(liste));
