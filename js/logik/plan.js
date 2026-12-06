// Wochenplan und Einkaufsliste. Reine Funktionen.
// Ein Plan-Posten sieht aus wie ein Tagebuch-Eintrag (datum, slot, zutatId, name, gramm, je100), ist aber nur vorgemerkt.

import { WOCHENTAGE, wochentagIndex } from './datum.js';
import { summeEintraege } from './naehrwerte.js';
import { rezeptWerte } from './rezepte.js';
import { SLOTS } from './ziele.js';
import { KATEGORIEN } from './zutat.js';

/** Erster Slot des Tages, für den noch nichts geplant ist; sonst das Mittagessen. */
export function naechsterFreierSlot(posten) {
  const belegt = new Set(posten.map((p) => p.slot));
  return SLOTS.find((s) => !belegt.has(s.id))?.id ?? 'mittag';
}

/** Plan-Posten in Tagebuch-Einträge verwandeln (ohne id, damit neue entstehen). */
export function alsEintraege(posten) {
  return posten.map(({ id, erstellt, uebernommen, ...rest }) => rest);
}

/**
 * Plan-Posten als Gerichte: Zutaten aus demselben Gericht (Plan-Import, Feld gericht) am selben Tag und in derselben
 * Mahlzeit bilden eine Zeile, alles andere (auch ein Rezept) steht einzeln. Schon Übernommenes bildet eigene Zeilen,
 * damit „im Tagebuch“ und „noch offen“ nie in einer Zeile gemischt sind. Reihenfolge wie übergeben.
 * Liefert [{ schluessel, titel, datum, slot, posten, kcal, gramm, erledigt }].
 */
export function gerichteImPlan(posten) {
  const gruppen = new Map();
  for (const p of posten) {
    const schluessel = [p.datum, p.slot, p.uebernommen ? 'x' : 'o', p.gericht ? `g:${p.gericht}` : `p:${p.id}`].join('|');
    if (!gruppen.has(schluessel)) {
      gruppen.set(schluessel, { schluessel, titel: p.gericht ?? p.name, datum: p.datum, slot: p.slot, erledigt: Boolean(p.uebernommen), posten: [] });
    }
    gruppen.get(schluessel).posten.push(p);
  }
  return [...gruppen.values()].map((g) => ({
    ...g,
    kcal: Math.round(summeEintraege(g.posten).kcal ?? 0),
    gramm: g.posten.reduce((s, p) => s + (Number(p.gramm) || 0), 0),
  }));
}

/**
 * Offene Plan-Posten einer Mahlzeit als Gerichte (für „Heute“). Reihenfolge wie geplant.
 * Liefert [{ titel, posten, kcal, … }] wie gerichteImPlan.
 */
export function geplanteGerichte(posten, slotId) {
  const offen = posten.filter((p) => !p.uebernommen && p.slot === slotId)
    .sort((a, b) => String(a.erstellt ?? '').localeCompare(String(b.erstellt ?? '')));
  return gerichteImPlan(offen);
}

/** Alle Posten eines Gerichts an einen anderen Tag und/oder in eine andere Mahlzeit; liefert die geänderten Posten. */
export function verschiebeGericht(posten, { datum, slot }) {
  return posten.map((p) => ({ ...p, datum, slot }));
}

/** Zwei Gerichte tauschen ihre Plätze (Tag und Mahlzeit); liefert alle geänderten Posten. */
export function tauscheGerichte(a, b) {
  return [
    ...verschiebeGericht(a.posten, { datum: b.datum, slot: b.slot }),
    ...verschiebeGericht(b.posten, { datum: a.datum, slot: a.slot }),
  ];
}

/**
 * Gerichte, mit denen ein Gericht tauschen kann: noch offen, nicht es selbst und nicht schon am selben Platz
 * (ein Tausch dort änderte nichts).
 */
export function tauschPartner(gericht, alle) {
  return alle.filter((g) => !g.erledigt && g.schluessel !== gericht.schluessel && !(g.datum === gericht.datum && g.slot === gericht.slot));
}

/**
 * Einkaufsliste aus den Plan-Posten einer Woche.
 * Rezepte werden in ihre Zutaten aufgelöst und auf die geplante Menge umgerechnet,
 * gleiche Zutaten zusammengezählt. rezepte und zutaten sind Maps nach id.
 * Liefert [{ schluessel, name, marke, kategorie, gramm, stueck }] sortiert nach Kategorie und Name.
 */
export function einkaufsliste(posten, rezepte, zutaten) {
  const summe = new Map();
  // herkunft: Gericht (Rezept oder importiertes Gericht) und Tag, für „Wofür?“ in der Liste
  const herkunft = new Map();
  const merke = (zutatId, name, marke, gramm, gericht, datum) => {
    if (!(gramm > 0)) return;
    const alt = summe.get(zutatId);
    if (alt) alt.gramm += gramm;
    else summe.set(zutatId, { schluessel: zutatId, name, marke: marke ?? '', gramm });
    if (!gericht) return;
    if (!herkunft.has(zutatId)) herkunft.set(zutatId, new Map());
    const tage = herkunft.get(zutatId);
    if (!tage.has(gericht)) tage.set(gericht, new Set());
    if (datum) tage.get(gericht).add(datum);
  };

  for (const p of posten) {
    const rezept = p.rezeptId ? rezepte.get(p.rezeptId) : null;
    // Geplant wird in Gramm auf dem Teller; bei vorgekochten Rezepten ist das das Gewicht nach dem Kochen
    const gesamt = rezept ? rezeptWerte(rezept).fertigGramm : 0;
    if (rezept && gesamt > 0) {
      const faktor = p.gramm / gesamt;
      for (const z of rezept.zutaten) merke(z.zutatId, z.name, z.marke, z.gramm * faktor, rezept.name, p.datum);
    } else {
      // Zutat direkt geplant, oder das Rezept gibt es nicht mehr: dann steht der Posten als Ganzes auf der Liste
      merke(p.zutatId, p.name, p.marke, p.gramm, p.gericht, p.datum);
    }
  }
  const fuerVon = (zutatId) => [...(herkunft.get(zutatId) ?? new Map())]
    .map(([titel, tage]) => ({ titel, tage: [...tage].sort() }))
    .sort((a, b) => String(a.tage[0] ?? '').localeCompare(String(b.tage[0] ?? '')) || a.titel.localeCompare(b.titel, 'de'));

  const rang = new Map(KATEGORIEN.map((k, i) => [k.id, i]));
  return [...summe.values()]
    .map((posten_) => {
      const zutat = zutaten.get(posten_.schluessel);
      const stueck = zutat?.portionen?.find((x) => x.name === 'Stück');
      return {
        ...posten_,
        fuer: fuerVon(posten_.schluessel),
        kategorie: rang.has(zutat?.kategorie) ? zutat.kategorie : 'sonstiges',
        // Äpfel kauft man in Stück, nicht in Gramm: aufgerundet als Orientierung
        stueck: stueck ? Math.ceil(posten_.gramm / stueck.gramm - 0.05) : null,
      };
    })
    .sort((a, b) => rang.get(a.kategorie) - rang.get(b.kategorie) || a.name.localeCompare(b.name, 'de'));
}

/**
 * „für Chili (Di, Do), Salat (Mi)“: wofür eine Zutat gebraucht wird. Kurz gehalten, auch bei einem Monat:
 * höchstens zwei Gerichte mit je drei Tagen, der Rest als „+ n weitere“. Leer, wenn nichts bekannt ist.
 */
export function fuerText(fuer = []) {
  if (!fuer.length) return '';
  const kurz = (iso) => WOCHENTAGE[wochentagIndex(iso)].slice(0, 2);
  const teile = fuer.slice(0, 2).map((f) => (f.tage.length
    ? `${f.titel} (${f.tage.slice(0, 3).map(kurz).join(', ')}${f.tage.length > 3 ? ' …' : ''})`
    : f.titel));
  const rest = fuer.length - 2;
  return `für ${teile.join(', ')}${rest > 0 ? `, + ${rest} weitere` : ''}`;
}

/** Mengenangabe für die Liste: ab 1 kg in Kilogramm, darunter gerundet auf 5 g */
export function mengeText(gramm) {
  if (gramm >= 1000) return `${(Math.round(gramm / 10) / 100).toLocaleString('de-DE')} kg`;
  const rund = gramm < 20 ? Math.ceil(gramm) : Math.ceil(gramm / 5) * 5;
  return `${rund} g`;
}

/** Die offene Liste als Text zum Teilen oder Kopieren */
// gang: optional (kategorie) => Überschrift; dann steht vor jedem Bereich eine Zeile, damit man im Laden überfliegt
export function listeAlsText(liste, eigene, erledigt, titel, gang = null) {
  const zeilen = [titel];
  let letzte = null;
  for (const p of liste) {
    if (erledigt.has(p.schluessel)) continue;
    if (gang && p.kategorie !== letzte) { zeilen.push('', `${gang(p.kategorie)}:`); letzte = p.kategorie; }
    zeilen.push(`- ${p.name}${p.marke ? ` (${p.marke})` : ''}: ${mengeText(p.gramm)}${p.stueck ? `, etwa ${p.stueck} Stück` : ''}`);
  }
  const offeneEigene = eigene.filter((e) => !e.erledigt);
  if (gang && offeneEigene.length) zeilen.push('', 'Eigene Posten:');
  for (const e of offeneEigene) zeilen.push(`- ${e.name}`);
  return zeilen.join('\n');
}

/**
 * Plan eines Tages nach Mahlzeiten: je Slot die Posten (in der Reihenfolge des Anlegens), die kcal
 * und das Ziel der Mahlzeit (Anteil am Tagesziel). slots aus slotsMitAnteilen, zielKcal ist das Tagesziel.
 * Liefert [{ slot, posten, kcal, ziel }] in der Reihenfolge des Tages, auch für leere Mahlzeiten.
 */
export function planJeSlot(posten, slots, zielKcal) {
  return slots.map((slot) => {
    const eigene = posten.filter((p) => p.slot === slot.id).sort((a, b) => String(a.erstellt ?? '').localeCompare(String(b.erstellt ?? '')));
    return { slot, posten: eigene, kcal: summeEintraege(eigene).kcal ?? 0, ziel: Math.round(zielKcal * slot.anteil) };
  });
}
