// Ein geplantes Gericht als Ganzes: Teile ansehen, auf einen anderen Tag oder in eine andere Mahlzeit schieben,
// mit einem anderen Gericht tauschen oder aus dem Plan nehmen. Alle Zutaten des Gerichts ziehen zusammen um,
// in einer Transaktion und mit „Rückgängig“ (Léons Ja vom 06.12.2026).

import { WOCHENTAGE, formatTagKurz, isoDatum, verschiebe, wochentagIndex } from '../logik/datum.js';
import { fuerMenge } from '../logik/naehrwerte.js';
import { gerichteImPlan, tauscheGerichte, tauschPartner, verschiebeGericht } from '../logik/plan.js';
import { wochenTage } from '../logik/woche.js';
import { SLOTS } from '../logik/ziele.js';
import { neuZeichnen } from '../router.js';
import * as speicher from '../speicher.js';
import { blatt, el, hinweis, zahl } from '../ui.js';
import { oeffneEintrag } from './eintrag.js';

const slotName = (id) => SLOTS.find((s) => s.id === id)?.name ?? '';
/** „Mi, 9.12.“ – kurz genug für ein Auswahlfeld bei 320 px */
const tagKurz = (datum) => `${WOCHENTAGE[wochentagIndex(datum)].slice(0, 2)}, ${formatTagKurz(datum)}`;

/**
 * gericht kommt aus gerichteImPlan. beiFertig zeichnet die Seite neu.
 * Zur Wahl stehen die Woche des Gerichts und die folgende: Was am Sonntag geplant war, soll auf Montag rutschen können.
 */
export async function oeffneGericht({ gericht, beiFertig }) {
  const heute = isoDatum();
  const tage = [...wochenTage(gericht.datum), ...wochenTage(verschiebe(gericht.datum, 7))];
  const imZeitraum = await speicher.planZwischen(tage[0], tage[13]);
  const partner = tauschPartner(gericht, gerichteImPlan(imZeitraum.sort((a, b) => a.datum.localeCompare(b.datum)
    || SLOTS.findIndex((s) => s.id === a.slot) - SLOTS.findIndex((s) => s.id === b.slot))));
  const mehrteilig = gericht.posten.length > 1;

  // Nach dem Speichern: Hinweis mit Rückgängig; beides zeichnet die Seite neu
  const fertig = (text, zurueck) => {
    hinweis(text, { aktion: 'Rückgängig', beiAktion: async () => { await zurueck(); beiFertig(); } });
    beiFertig();
  };

  const b = blatt({
    titel: gericht.titel,
    inhalt: (st) => {
      const tagWahl = el('select', { id: 'f-gericht-tag', name: 'tag' }, tage.map((d) => el('option', { value: d, selected: d === gericht.datum }, `${tagKurz(d)}${d === heute ? ' (heute)' : ''}`)));
      const slotWahl = el('select', { id: 'f-gericht-slot', name: 'slot' }, SLOTS.map((s) => el('option', { value: s.id, selected: s.id === gericht.slot }, s.name)));
      const tauschWahl = partner.length
        ? el('select', { id: 'f-gericht-tausch', name: 'tausch' }, partner.map((g, i) => el('option', { value: String(i) }, `${tagKurz(g.datum)} · ${slotName(g.slot)} · ${g.titel}`)))
        : null;

      const verschieben = async () => {
        const ziel = { datum: tagWahl.value, slot: slotWahl.value };
        st.schliessen();
        if (ziel.datum === gericht.datum && ziel.slot === gericht.slot) return;
        const zurueck = await speicher.aenderePlan(verschiebeGericht(gericht.posten, ziel), gericht.posten);
        fertig(`„${gericht.titel}“ liegt jetzt bei ${tagKurz(ziel.datum)}, ${slotName(ziel.slot)}.`, zurueck);
      };
      const tauschen = async () => {
        const anderes = partner[Number(tauschWahl.value)];
        st.schliessen();
        const zurueck = await speicher.aenderePlan(tauscheGerichte(gericht, anderes), [...gericht.posten, ...anderes.posten]);
        fertig(`„${gericht.titel}“ und „${anderes.titel}“ getauscht.`, zurueck);
      };
      const entfernen = async () => {
        st.schliessen();
        const zurueck = await speicher.entfernePlan(gericht.posten);
        fertig(`„${gericht.titel}“ aus dem Plan genommen.`, zurueck);
      };

      return el('div', { class: 'stapel gericht-blatt' },
        el('p', { class: 'klein' }, `${tagKurz(gericht.datum)} · ${slotName(gericht.slot)} · ${zahl(gericht.kcal)} kcal`),
        // Die Teile bleiben einzeln änderbar (Menge, Mahlzeit, Löschen) wie bisher
        el('ul', { class: 'eintraege', 'aria-label': mehrteilig ? 'Zutaten' : 'Posten' }, gericht.posten.map((p) => el('li', {},
          el('button', {
            type: 'button', class: 'eintrag', 'aria-label': `${p.name} ändern`,
            onclick: () => { st.schliessen(); oeffneEintrag({ eintrag: p, beiFertig, ziel: 'plan' }); },
          },
          el('span', { class: 'eintrag-name' }, p.name),
          el('span', { class: 'eintrag-menge' }, `${zahl(p.gramm, 1)} g`),
          el('span', { class: 'eintrag-kcal' }, `${zahl(fuerMenge(p.je100, p.gramm).kcal ?? 0)} kcal`))))),
        gericht.erledigt
          ? el('p', { class: 'klein' }, 'Schon im Tagebuch. Verschieben geht nur bei Geplantem.')
          : [
            el('h3', { class: 'zwischentitel' }, 'Verschieben'),
            el('div', { class: 'feld-paar' },
              el('div', { class: 'feld' }, el('label', { for: 'f-gericht-tag' }, 'Tag'), tagWahl),
              el('div', { class: 'feld' }, el('label', { for: 'f-gericht-slot' }, 'Mahlzeit'), slotWahl)),
            el('button', { type: 'button', class: 'knopf', onclick: verschieben }, 'Verschieben'),
            tauschWahl ? [
              el('h3', { class: 'zwischentitel' }, 'Tauschen'),
              el('div', { class: 'feld' }, el('label', { for: 'f-gericht-tausch' }, 'Mit'), tauschWahl),
              el('button', { type: 'button', class: 'knopf leise', onclick: tauschen }, 'Tauschen'),
            ] : null,
            el('button', { type: 'button', class: 'knopf leise warnung-text', onclick: entfernen }, mehrteilig ? 'Ganzes Gericht aus dem Plan nehmen' : 'Aus dem Plan nehmen'),
          ]);
    },
  });
  return b;
}

/** Eine Zeile je Gericht; vorne steht, was in der kleinen Zeile zusätzlich erscheinen soll (z. B. die Mahlzeit). */
export function gerichtZeile(g, vorne = []) {
  const teile = g.posten.length > 1 ? `${g.posten.length} Zutaten` : (g.posten[0].rezeptId ? 'Rezept' : null);
  const klein = [...vorne, teile, g.erledigt ? 'im Tagebuch' : null].filter(Boolean).join(', ');
  return el('li', {},
    el('button', { type: 'button', class: g.erledigt ? 'eintrag erledigt' : 'eintrag', onclick: () => oeffneGericht({ gericht: g, beiFertig: neuZeichnen }) },
      el('span', { class: 'eintrag-name' }, g.titel, klein ? el('small', {}, klein) : null),
      el('span', { class: 'eintrag-menge' }, `${zahl(g.gramm, 1)} g`),
      el('span', { class: 'eintrag-kcal' }, `${zahl(g.kcal)} kcal`)));
}
