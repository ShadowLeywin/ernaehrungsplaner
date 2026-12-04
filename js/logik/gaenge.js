// Gänge im Markt: In welcher Reihenfolge die Kategorien der Einkaufsliste stehen, so wie man durch seinen Markt
// läuft. Je Markt einstellbar (Schlüssel = Markt-Kennung, ohne Markt „standard“). Reine Funktionen.

import { KATEGORIEN } from './zutat.js';

export const STANDARD = 'standard';

/** Gespeicherte Reihenfolge prüfen: nur bekannte Kategorien, keine Doppelten, Fehlende hinten in Standardfolge */
export function bereinigeGaenge(roh) {
  const bekannt = new Set(KATEGORIEN.map((k) => k.id));
  const liste = [...new Set((Array.isArray(roh) ? roh : []).filter((id) => bekannt.has(id)))];
  return [...liste, ...KATEGORIEN.map((k) => k.id).filter((id) => !liste.includes(id))];
}

/** Reihenfolge für einen Markt aus der Einstellung „gaenge“ ({ marktId: [...] }); ohne eigene die des Standards */
export const gaengeFuer = (einstellung, marktId) => bereinigeGaenge(einstellung?.[marktId ?? STANDARD] ?? einstellung?.[STANDARD]);

/** Eine Kategorie um eine Stelle nach oben (-1) oder unten (+1) schieben; am Rand bleibt alles, wie es ist */
export function schiebe(reihenfolge, id, richtung) {
  const liste = bereinigeGaenge(reihenfolge);
  const i = liste.indexOf(id);
  const j = i + richtung;
  if (i < 0 || j < 0 || j >= liste.length) return liste;
  [liste[i], liste[j]] = [liste[j], liste[i]];
  return liste;
}

/** Einkaufsliste nach den Gängen sortieren, innerhalb eines Gangs alphabetisch (wie bisher) */
export function sortiereNachGaengen(liste, reihenfolge) {
  const rang = new Map(bereinigeGaenge(reihenfolge).map((id, i) => [id, i]));
  const sonst = rang.get('sonstiges');
  return [...liste].sort((a, b) => (rang.get(a.kategorie) ?? sonst) - (rang.get(b.kategorie) ?? sonst) || a.name.localeCompare(b.name, 'de'));
}
