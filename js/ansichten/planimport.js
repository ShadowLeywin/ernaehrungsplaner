// Plan importieren (P2): Vorlage für einen Chat kopieren, Antwort einfügen, prüfen, ansehen, übernehmen.
// Elan schickt nichts an einen Chat und ruft nichts ab: Léon kopiert selbst hin und zurück.
// Gespeichert wird erst bei „Übernehmen“; „Rückgängig“ löscht genau, was dabei angelegt wurde.

import { formatLang, isoDatum } from '../logik/datum.js';
import { summeEintraege } from '../logik/naehrwerte.js';
import { MAX_TAGE, baueUebernahme, einkaufVorschau, importZeitraum, lesePlanImport, offeneZutaten, promptVorlage, vorratSaetze } from '../logik/planimport.js';
import { mengeText } from '../logik/plan.js';
import { APP_NAME } from '../logik/schema.js';
import { normalisiere } from '../logik/suche.js';
import { monatUm, monatVon, verschiebeMonat, zeitraumSchluessel } from '../logik/zeitraum.js';
import { formatTag, formatZeitraum } from '../logik/datum.js';
import { SLOTS, TAGESTYPEN } from '../logik/ziele.js';
import { beraterPrompt } from '../logik/berater.js';
import { teileText } from '../plattform.js';
import { gehe, neuZeichnen } from '../router.js';
import * as speicher from '../speicher.js';
import { el, haenge, hinweis, icon, zahl } from '../ui.js';

// Getipptes und die Vorschau überleben ein Neuzeichnen
// speichern: Namen der neuen Rezepte, die unter „Rezepte“ landen (null = noch nicht gewählt, also alle);
// vorrat: Zutaten, die Léon schon hat (werden in der Einkaufsliste als erledigt abgehakt)
const entwurf = { text: '', von: null, bis: null, ergebnis: null, wahl: new Map(), wunsch: '', speichern: null, vorrat: new Set() };
const slotName = (id) => SLOTS.find((s) => s.id === id)?.name ?? id;

export async function zeigePlanImport(wurzel) {
  const heute = isoDatum();
  // Vorschlag: der nächste Monat, so wie ein Monatsplan meist gemacht wird
  const naechster = monatUm(`${verschiebeMonat(monatVon(heute), 1)}-01`);
  entwurf.von ??= naechster.von;
  entwurf.bis ??= naechster.bis;
  const [zutaten, rezepte] = await Promise.all([speicher.alleZutaten(), speicher.alleRezepte()]);
  document.title = `Plan importieren – ${APP_NAME}`;

  const von = el('input', { type: 'date', id: 'f-import-von', value: entwurf.von, onchange: (e) => { entwurf.von = e.target.value; } });
  const bis = el('input', { type: 'date', id: 'f-import-bis', value: entwurf.bis, onchange: (e) => { entwurf.bis = e.target.value; } });
  const kopiere = async () => {
    try {
      if ((await teileText(promptVorlage({ von: entwurf.von, bis: entwurf.bis }), 'Vorlage für den Plan-Import')) === 'kopiert') hinweis('Vorlage kopiert. Füge sie im Chat ein, dazu deinen Plan.');
    } catch {
      hinweis('Kopieren hat nicht geklappt.');
    }
  };
  // Ernährungsberater: Der Chat erstellt den Plan selbst, aus Elans Zielen, Wochenplan, Mahlzeiten und Vorlieben
  const wunschFeld = el('textarea', {
    id: 'f-berater-wunsch', rows: 3, 'aria-label': 'Deine Wünsche an den Plan',
    placeholder: 'Wünsche, z. B. „unter der Woche wenig kochen, viel Hähnchen, kein Fisch“',
    oninput: (e) => { entwurf.wunsch = e.target.value; },
  }, entwurf.wunsch);
  const kopiereBerater = async () => {
    const [ziele, woche, slots, vorliebenMap] = await Promise.all([speicher.ladeZiele(), speicher.ladeWoche(), speicher.ladeSlots(), speicher.alleVorlieben()]);
    const nachId = new Map(zutaten.map((z) => [z.id, z.name]));
    const vorlieben = [...vorliebenMap.values()].filter((v) => nachId.has(v.zutatId)).map((v) => ({ name: nachId.get(v.zutatId), mag: v.mag }));
    const text = beraterPrompt({ von: entwurf.von, bis: entwurf.bis, typen: TAGESTYPEN, ziele, woche, slots, vorlieben, rezepte: rezepte.map((r) => r.name), wunsch: entwurf.wunsch });
    try {
      if ((await teileText(text, 'Ernährungsberater')) === 'kopiert') hinweis('Prompt kopiert. In einem neuen Claude-Chat einfügen und abschicken.');
    } catch {
      hinweis('Kopieren hat nicht geklappt.');
    }
  };

  const feld = el('textarea', {
    id: 'f-planimport-text', rows: 8, 'aria-label': 'Antwort des Chats',
    placeholder: 'Antwort des Chats hier einfügen ({"format": "elan-import", …})',
    oninput: (e) => { entwurf.text = e.target.value; },
  }, entwurf.text);
  const fehlerText = el('p', { class: 'fehlertext', role: 'alert', id: 'f-planimport-fehler' });
  const pruefe = () => {
    if (!entwurf.text.trim()) { fehlerText.textContent = 'Füge zuerst die Antwort des Chats ein.'; feld.focus(); return; }
    const ergebnis = lesePlanImport(entwurf.text, { zutaten, rezepte });
    if (!ergebnis.ok) { entwurf.ergebnis = null; fehlerText.textContent = ergebnis.fehler.join(' '); return; }
    entwurf.ergebnis = ergebnis;
    entwurf.wahl = new Map();
    entwurf.speichern = null;
    entwurf.vorrat = new Set();
    neuZeichnen();
  };

  haenge(wurzel,
    el('a', { class: 'zurueck', href: '#/woche' }, icon('zurueck', 18), 'Plan'),
    el('header', { class: 'detailkopf' },
      el('h1', {}, 'Plan importieren'),
      el('p', {}, 'Deinen Ernährungsplan aus einem Chat übernehmen. Nährwerte rechnet Elan selbst, aus seinen Zutaten.')),

    el('h2', {}, '1. Prompt für den Chat'),
    el('div', { class: 'zeitraum-frei' },
      el('div', { class: 'feld' }, el('label', { for: 'f-import-von' }, 'Von'), von),
      el('div', { class: 'feld' }, el('label', { for: 'f-import-bis' }, 'Bis'), bis)),
    el('p', { class: 'klein' }, `Höchstens ${MAX_TAGE} Tage auf einmal.`),
    el('h3', {}, 'Plan erstellen lassen'),
    el('p', { class: 'klein' }, 'Der Chat wird zum Ernährungsberater: Elan setzt deine Tagestypen mit Zielen, den Wochenplan, die Mahlzeiten, die Mag-Liste und deine Rezepte ein. Keine Messwerte wie Gewicht oder Labor.'),
    wunschFeld,
    el('button', { type: 'button', class: 'knopf', onclick: kopiereBerater }, 'Ernährungsberater-Prompt kopieren'),
    el('h3', {}, 'Oder: Plan, den du schon hast'),
    el('button', { type: 'button', class: 'knopf leise', onclick: kopiere }, 'Vorlage kopieren'),

    el('h2', {}, '2. Antwort einfügen'),
    feld,
    fehlerText,
    el('button', { type: 'button', class: 'knopf', onclick: pruefe }, 'Prüfen'),

    entwurf.ergebnis ? vorschau(entwurf.ergebnis, { zutaten, rezepte }) : null);
}

function vorschau(ergebnis, { zutaten, rezepte }) {
  const offen = offeneZutaten(ergebnis);
  const nachName = new Map(zutaten.map((z) => [normalisiere(z.name), z]));
  const tage = [...new Set(ergebnis.plan.map((p) => p.datum))];
  // Neue Rezepte (nicht schon in Elan): anfangs alle zum Speichern gewählt
  const neueRezepte = ergebnis.rezepte.filter((r) => !r.vorhanden);
  entwurf.speichern ??= new Set(neueRezepte.map((r) => normalisiere(r.name)));
  // Vorschau mit eindeutigen Kennungen: dieselbe Rechnung wie beim Übernehmen, damit gezeigt wird, was gespeichert würde
  let vorschauNr = 0;
  const probe = baueUebernahme(ergebnis, { wahl: entwurf.wahl, vorhandene: rezepte, speichern: entwurf.speichern, neueId: () => `vorschau-${++vorschauNr}` });
  const zeitraum = importZeitraum(probe.plan);
  const einkauf = einkaufVorschau(probe, { vorhandene: rezepte, zutaten });
  const vorratStand = el('span', { class: 'klein', id: 'planimport-vorrat-stand' });
  const zeigeVorrat = () => {
    const hab = einkauf.filter((p) => entwurf.vorrat.has(p.schluessel)).length;
    vorratStand.textContent = `${einkauf.length - hab} kaufen${hab ? `, ${hab} hast du schon` : ''}`;
  };
  zeigeVorrat();

  const wahlFeld = (name) => {
    const id = `f-wahl-${normalisiere(name).replace(/ /g, '-')}`;
    const gewaehlt = entwurf.wahl.get(normalisiere(name));
    return el('li', { class: 'zeile wahl-zeile' },
      el('label', { for: id, class: 'zeile-name' }, name, el('small', {}, gewaehlt ? `wird zu ${gewaehlt.name}` : 'unbekannt: Zutat wählen oder auslassen')),
      el('input', {
        id, list: 'planimport-zutaten', autocomplete: 'off', placeholder: 'Zutat', value: gewaehlt?.name ?? '',
        onchange: (e) => {
          const z = nachName.get(normalisiere(e.target.value));
          if (z) entwurf.wahl.set(normalisiere(name), z); else entwurf.wahl.delete(normalisiere(name));
          neuZeichnen();
        },
      }));
  };

  const uebernimm = async () => {
    const u = baueUebernahme(ergebnis, { wahl: entwurf.wahl, vorhandene: rezepte, speichern: entwurf.speichern, neueId: () => crypto.randomUUID() });
    for (const r of u.rezepte) await speicher.speichereRezept(r);
    for (const p of u.plan) await speicher.speicherePlan(p);
    // „Hab ich schon“ als Häkchen in der Einkaufsliste genau dieses Zeitraums
    const z = importZeitraum(u.plan);
    const vorrat = z ? vorratSaetze(zeitraumSchluessel(z), entwurf.vorrat) : [];
    for (const v of vorrat) await speicher.speichereEinkauf(v);
    entwurf.text = '';
    entwurf.ergebnis = null;
    hinweis(`${u.plan.length} Plan-Einträge${u.rezepte.length ? ` und ${u.rezepte.length} ${u.rezepte.length === 1 ? 'Rezept' : 'Rezepte'}` : ''} übernommen. Hier ist deine Einkaufsliste.`, {
      aktion: 'Rückgängig',
      beiAktion: async () => {
        for (const p of u.plan) await speicher.loeschePlan(p.id);
        for (const r of u.rezepte) await speicher.loescheRezept(r.id);
        for (const v of vorrat) await speicher.loescheEinkauf(v.id);
        hinweis('Import zurückgenommen.');
        neuZeichnen();
      },
    });
    // Direkt zur Einkaufsliste des importierten Zeitraums: dort steht alles mit Gramm, Vorhandenes abgehakt
    gehe(z ? `/einkauf/${z.von}/${z.bis}` : '/woche');
  };

  return el('section', { class: 'stapel', id: 'planimport-vorschau', 'aria-label': 'Vorschau' },
    el('h2', {}, '3. Prüfen und übernehmen'),
    el('p', { id: 'planimport-stand' }, `${probe.plan.length} Plan-Einträge an ${tage.length} ${tage.length === 1 ? 'Tag' : 'Tagen'}, ${probe.rezepte.length} ${probe.rezepte.length === 1 ? 'neues Rezept' : 'neue Rezepte'}${ergebnis.rezepte.some((r) => r.vorhanden) ? `, ${ergebnis.rezepte.filter((r) => r.vorhanden).length} schon in Elan` : ''}.`),
    ergebnis.abgelehnt.length ? el('div', { class: 'merkzettel', id: 'planimport-abgelehnt' },
      el('strong', {}, `${ergebnis.abgelehnt.length} ${ergebnis.abgelehnt.length === 1 ? 'Zeile' : 'Zeilen'} nicht übernommen:`),
      el('ul', {}, ergebnis.abgelehnt.map((a) => el('li', {}, `${a.wo}: ${a.grund}`)))) : null,
    offen.length ? [
      el('h3', {}, 'Unbekannte Zutaten'),
      el('datalist', { id: 'planimport-zutaten' }, zutaten.map((z) => el('option', { value: z.name }))),
      el('ul', { class: 'zeilen', id: 'planimport-offen' }, offen.map(wahlFeld)),
    ] : null,
    probe.ausgelassen.length ? el('p', { class: 'klein' }, `Ausgelassen: ${probe.ausgelassen.join('; ')}.`) : null,
    neueRezepte.length ? [
      el('h3', {}, 'In deine Rezepte übernehmen?'),
      el('p', { class: 'klein' }, 'Mit Haken landet das Rezept unter „Rezepte“. Ohne Haken stehen seine Zutaten trotzdem im Plan und auf der Einkaufsliste.'),
      el('ul', { class: 'zeilen', id: 'planimport-rezepte' }, neueRezepte.map((r, i) => el('li', { class: 'haken' },
        el('label', {},
          el('input', {
            type: 'checkbox', id: `f-rezept-speichern-${i}`, checked: entwurf.speichern.has(normalisiere(r.name)) ? true : null,
            onchange: (e) => { if (e.target.checked) entwurf.speichern.add(normalisiere(r.name)); else entwurf.speichern.delete(normalisiere(r.name)); neuZeichnen(); },
          }),
          el('span', { class: 'zeile-name' }, r.name, el('small', {}, `${r.zutaten.length} Zutaten, ${r.portionen} ${r.portionen === 1 ? 'Portion' : 'Portionen'}${r.schritte.length ? `, ${r.schritte.length} ${r.schritte.length === 1 ? 'Schritt' : 'Schritte'}` : ''}`)))))),
    ] : null,
    einkauf.length ? [
      el('div', { class: 'wasser-kopf' }, el('h3', {}, 'Einkaufsliste'), vorratStand),
      el('p', { class: 'klein' }, `${zeitraum ? `${zeitraum.von === zeitraum.bis ? formatTag(zeitraum.von) : formatZeitraum(zeitraum.von, zeitraum.bis)}. ` : ''}Alles aus dem Plan, mit Mengen. Hake ab, was du schon zu Hause hast.`),
      el('ul', { class: 'zeilen', id: 'planimport-einkauf' }, einkauf.map((p, i) => el('li', { class: entwurf.vorrat.has(p.schluessel) ? 'haken erledigt' : 'haken' },
        el('label', {},
          el('input', {
            type: 'checkbox', id: `f-vorrat-${i}`, 'aria-label': `${p.name}: hab ich schon`, checked: entwurf.vorrat.has(p.schluessel) ? true : null,
            // An Ort und Stelle: kein Neuzeichnen, damit die Liste beim Abhaken nicht springt
            onchange: (e) => { if (e.target.checked) entwurf.vorrat.add(p.schluessel); else entwurf.vorrat.delete(p.schluessel); e.target.closest('.haken').classList.toggle('erledigt', e.target.checked); zeigeVorrat(); },
          }),
          el('span', { class: 'zeile-name' }, p.name, el('small', {}, entwurf.vorrat.has(p.schluessel) ? 'hab ich schon' : (p.stueck ? `etwa ${p.stueck} Stück` : ''))),
          el('span', { class: 'zeile-wert' }, mengeText(p.gramm)))))),
    ] : null,
    el('h3', {}, 'Tage'),
    el('ul', { class: 'zeilen', id: 'planimport-tage' }, tage.map((datum) => {
      const posten = probe.plan.filter((p) => p.datum === datum);
      return el('li', { class: 'zeile' },
        el('span', { class: 'zeile-name' }, formatLang(datum),
          el('small', {}, posten.length ? [...new Set(posten.map((p) => `${slotName(p.slot)}: ${p.gericht ?? p.name}`))].join(' · ') : 'nichts zuordenbar')),
        el('span', { class: 'zeile-wert' }, `${zahl(summeEintraege(posten).kcal ?? 0)} kcal`));
    })),
    el('div', { class: 'knopfreihe' },
      el('button', { type: 'button', class: 'knopf leise', onclick: () => { entwurf.ergebnis = null; neuZeichnen(); } }, 'Verwerfen'),
      el('button', { type: 'button', class: 'knopf', disabled: probe.plan.length || probe.rezepte.length ? null : true, onclick: uebernimm }, einkauf.length ? 'Übernehmen und zur Einkaufsliste' : 'Übernehmen')));
}
