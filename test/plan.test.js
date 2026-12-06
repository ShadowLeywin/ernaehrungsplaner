import assert from 'node:assert/strict';
import test from 'node:test';
import { alsEintraege, einkaufsliste, fuerText, geplanteGerichte, gerichteImPlan, listeAlsText, mengeText, naechsterFreierSlot, tauscheGerichte, tauschPartner, verschiebeGericht } from '../js/logik/plan.js';

const REZEPT = {
  id: 'r1', name: 'Testeintopf', portionen: 4,
  zutaten: [
    { zutatId: 'basis:bohnen', name: 'Bohnen', gramm: 800, je100: { kcal: 100 } },
    { zutatId: 'basis:reis', name: 'Reis', gramm: 400, je100: { kcal: 350 } },
  ],
};
const rezepte = new Map([['r1', REZEPT]]);
const zutaten = new Map([
  ['basis:bohnen', { id: 'basis:bohnen', kategorie: 'huelsenfruechte' }],
  ['basis:reis', { id: 'basis:reis', kategorie: 'getreide' }],
  ['basis:apfel', { id: 'basis:apfel', kategorie: 'obst', portionen: [{ name: 'Stück', gramm: 170 }] }],
]);
const posten = (zutatId, name, gramm, extra = {}) => ({ id: `p-${name}-${gramm}`, datum: '2026-11-09', slot: 'mittag', zutatId, name, gramm, je100: {}, ...extra });

test('naechsterFreierSlot: erster unbelegter Slot, sonst Mittagessen', () => {
  assert.equal(naechsterFreierSlot([]), 'fruehstueck');
  assert.equal(naechsterFreierSlot([{ slot: 'fruehstueck' }, { slot: 'morgensnack' }]), 'mittag');
  const voll = ['fruehstueck', 'morgensnack', 'mittag', 'nachmittagssnack', 'abend', 'abendsnack'].map((slot) => ({ slot }));
  assert.equal(naechsterFreierSlot(voll), 'mittag');
});

test('alsEintraege entfernt id und Plan-Merkmale', () => {
  const [e] = alsEintraege([{ id: 'p1', erstellt: 'x', uebernommen: false, datum: '2026-11-09', slot: 'abend', zutatId: 'a', name: 'A', gramm: 50, je100: { kcal: 1 }, rezeptId: 'r1' }]);
  assert.deepEqual(e, { datum: '2026-11-09', slot: 'abend', zutatId: 'a', name: 'A', gramm: 50, je100: { kcal: 1 }, rezeptId: 'r1' });
});

test('Einkaufsliste zählt gleiche Zutaten über Tage zusammen', () => {
  const liste = einkaufsliste([posten('basis:reis', 'Reis', 300), posten('basis:reis', 'Reis', 200), posten('basis:apfel', 'Apfel', 340)], rezepte, zutaten);
  assert.deepEqual(liste.map((p) => [p.name, p.gramm]), [['Apfel', 340], ['Reis', 500]]);
});

test('Einkaufsliste löst Rezepte in Zutaten auf und rechnet auf die geplante Menge um', () => {
  // Rezept wiegt roh 1.200 g; geplant sind 2 x 300 g = die Hälfte
  const p = [posten('rezept:r1', 'Testeintopf', 300, { rezeptId: 'r1' }), posten('rezept:r1', 'Testeintopf', 300, { rezeptId: 'r1' }), posten('basis:reis', 'Reis', 100)];
  const liste = einkaufsliste(p, rezepte, zutaten);
  assert.deepEqual(liste.map((x) => [x.name, x.gramm, x.kategorie]), [['Reis', 300, 'getreide'], ['Bohnen', 400, 'huelsenfruechte']]);
});

test('Einkaufsliste: gelöschtes Rezept bleibt als ein Posten, unbekannte Zutat landet unter Sonstiges', () => {
  const liste = einkaufsliste([posten('rezept:weg', 'Altes Rezept', 250, { rezeptId: 'weg' })], rezepte, zutaten);
  assert.deepEqual(liste.map((x) => [x.name, x.gramm, x.kategorie]), [['Altes Rezept', 250, 'sonstiges']]);
});

test('Einkaufsliste: Stückzahl wird aufgerundet, Reihenfolge folgt den Kategorien', () => {
  const liste = einkaufsliste([posten('basis:apfel', 'Apfel', 400), posten('basis:bohnen', 'Bohnen', 100)], rezepte, zutaten);
  assert.equal(liste[0].name, 'Apfel');
  assert.equal(liste[0].stueck, 3); // 400 g / 170 g = 2,35
  assert.equal(liste[1].stueck, null);
  assert.equal(einkaufsliste([posten('basis:apfel', 'Apfel', 340)], rezepte, zutaten)[0].stueck, 2);
  assert.deepEqual(einkaufsliste([], rezepte, zutaten), []);
});

test('mengeText rundet einkaufsgerecht', () => {
  assert.equal(mengeText(1250), '1,25 kg');
  assert.equal(mengeText(1000), '1 kg');
  assert.equal(mengeText(333), '335 g');
  assert.equal(mengeText(12.2), '13 g');
});

test('listeAlsText enthält nur Offenes, auch eigene Posten', () => {
  const liste = einkaufsliste([posten('basis:apfel', 'Apfel', 340), posten('basis:reis', 'Reis', 500)], rezepte, zutaten);
  const text = listeAlsText(liste, [{ name: 'Spülmittel', erledigt: false }, { name: 'Salz', erledigt: true }], new Set(['basis:reis']), 'Einkauf');
  assert.equal(text, 'Einkauf\n- Apfel: 340 g, etwa 2 Stück\n- Spülmittel');
});

test('planJeSlot: Posten je Mahlzeit, kcal und Ziel aus dem Anteil, leere Mahlzeiten bleiben', async () => {
  const { planJeSlot } = await import('../js/logik/plan.js');
  const { slotsMitAnteilen } = await import('../js/logik/ziele.js');
  const slots = slotsMitAnteilen(null);
  const je = planJeSlot([
    { id: 'b', slot: 'abend', gramm: 200, je100: { kcal: 100 }, erstellt: '2026-11-23T10:00:00Z' },
    { id: 'a', slot: 'abend', gramm: 100, je100: { kcal: 50 }, erstellt: '2026-11-23T09:00:00Z' },
    { id: 'c', slot: 'fruehstueck', gramm: 80, je100: { kcal: 370 } },
    { id: 'x', slot: 'gibtsnicht', gramm: 100, je100: { kcal: 999 } },
  ], slots, 2000);
  assert.equal(je.length, 6);
  assert.deepEqual(je.map((s) => s.slot.id), slots.map((s) => s.id));
  const abend = je.find((s) => s.slot.id === 'abend');
  assert.deepEqual(abend.posten.map((p) => p.id), ['a', 'b']);
  assert.equal(abend.kcal, 250);
  assert.equal(abend.ziel, Math.round(2000 * slots.find((s) => s.id === 'abend').anteil));
  assert.equal(je.find((s) => s.slot.id === 'fruehstueck').kcal, 296);
  assert.equal(je.find((s) => s.slot.id === 'mittag').posten.length, 0);
});

test('listeAlsText mit Gängen: Überschrift je Bereich, Erledigtes ohne leere Überschrift', () => {
  const liste = [
    { schluessel: 'a', name: 'Brot', gramm: 500, kategorie: 'getreide' },
    { schluessel: 'b', name: 'Apfel', gramm: 300, kategorie: 'obst' },
    { schluessel: 'c', name: 'Birne', gramm: 200, kategorie: 'obst' },
    { schluessel: 'd', name: 'Milch', gramm: 1000, kategorie: 'milch' },
  ];
  const text = listeAlsText(liste, [{ name: 'Spülmittel', erledigt: false }], new Set(['d']), 'Einkauf', (k) => k.toUpperCase());
  assert.equal(text, 'Einkauf\n\nGETREIDE:\n- Brot: 500 g\n\nOBST:\n- Apfel: 300 g\n- Birne: 200 g\n\nEigene Posten:\n- Spülmittel');
});

test('geplanteGerichte: Zutaten eines Gerichts als eine Zeile, Übernommenes und andere Mahlzeiten fehlen', () => {
  const je100 = { kcal: 100 };
  const posten = [
    { id: '1', slot: 'mittag', name: 'Reis', gramm: 100, je100, gericht: 'Chili', erstellt: '1' },
    { id: '2', slot: 'mittag', name: 'Bohnen', gramm: 200, je100, gericht: 'Chili', erstellt: '2' },
    { id: '3', slot: 'mittag', name: 'Apfel', gramm: 150, je100, erstellt: '3' },
    { id: '4', slot: 'mittag', name: 'Joghurt', gramm: 100, je100, erstellt: '4', uebernommen: true },
    { id: '5', slot: 'abend', name: 'Brot', gramm: 100, je100, erstellt: '5' },
  ];
  const g = geplanteGerichte(posten, 'mittag');
  assert.deepEqual(g.map((x) => [x.titel, x.posten.length, x.kcal]), [['Chili', 2, 300], ['Apfel', 1, 150]]);
  assert.deepEqual(geplanteGerichte(posten, 'frueh'), []);
});

test('einkaufsliste merkt, wofür eine Zutat gebraucht wird (Gericht und Tag)', () => {
  const je100 = { kcal: 100 };
  const posten = [
    { datum: '2026-12-08', zutatId: 'feta', name: 'Feta', gramm: 50, je100, gericht: 'Salat' }, // Dienstag
    { datum: '2026-12-10', zutatId: 'feta', name: 'Feta', gramm: 50, je100, gericht: 'Salat' }, // Donnerstag
    { datum: '2026-12-09', zutatId: 'feta', name: 'Feta', gramm: 30, je100, gericht: 'Ofengemüse' }, // Mittwoch
    { datum: '2026-12-09', zutatId: 'apfel', name: 'Apfel', gramm: 150, je100 },
  ];
  const liste = einkaufsliste(posten, new Map(), new Map());
  const feta = liste.find((p) => p.schluessel === 'feta');
  assert.equal(feta.gramm, 130);
  assert.equal(fuerText(feta.fuer), 'für Salat (Di, Do), Ofengemüse (Mi)');
  assert.equal(fuerText(liste.find((p) => p.schluessel === 'apfel').fuer), '');
});

test('fuerText bleibt kurz: höchstens zwei Gerichte und drei Tage', () => {
  const fuer = [
    { titel: 'A', tage: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'] },
    { titel: 'B', tage: ['2026-12-11'] },
    { titel: 'C', tage: [] },
    { titel: 'D', tage: [] },
  ];
  assert.equal(fuerText(fuer), 'für A (Mo, Di, Mi …), B (Fr), + 2 weitere');
});

test('gerichteImPlan: je Tag und Mahlzeit ein Gericht, Übernommenes getrennt, Rezept einzeln', () => {
  const je100 = { kcal: 100 };
  const posten = [
    { id: '1', datum: '2026-12-08', slot: 'abend', name: 'Reis', gramm: 100, je100, gericht: 'Chili' },
    { id: '2', datum: '2026-12-08', slot: 'abend', name: 'Bohnen', gramm: 200, je100, gericht: 'Chili' },
    { id: '3', datum: '2026-12-09', slot: 'abend', name: 'Reis', gramm: 100, je100, gericht: 'Chili' }, // anderer Tag
    { id: '4', datum: '2026-12-08', slot: 'abend', name: 'Mais', gramm: 50, je100, gericht: 'Chili', uebernommen: true },
    { id: '5', datum: '2026-12-08', slot: 'abend', name: 'Curry', gramm: 300, je100, rezeptId: 'r1' },
  ];
  const g = gerichteImPlan(posten);
  assert.deepEqual(g.map((x) => [x.titel, x.datum, x.posten.map((p) => p.id).join(), x.gramm, x.kcal, x.erledigt]), [
    ['Chili', '2026-12-08', '1,2', 300, 300, false],
    ['Chili', '2026-12-09', '3', 100, 100, false],
    ['Chili', '2026-12-08', '4', 50, 50, true],
    ['Curry', '2026-12-08', '5', 300, 300, false],
  ]);
});

test('verschiebeGericht und tauscheGerichte bewegen alle Posten eines Gerichts, sonst bleibt alles gleich', () => {
  const je100 = { kcal: 100 };
  const [chili, curry] = gerichteImPlan([
    { id: '1', datum: '2026-12-08', slot: 'abend', name: 'Reis', gramm: 100, je100, gericht: 'Chili' },
    { id: '2', datum: '2026-12-08', slot: 'abend', name: 'Bohnen', gramm: 200, je100, gericht: 'Chili' },
    { id: '3', datum: '2026-12-10', slot: 'mittag', name: 'Curry', gramm: 300, je100, rezeptId: 'r1' },
  ]);
  const weg = verschiebeGericht(chili.posten, { datum: '2026-12-11', slot: 'mittag' });
  assert.deepEqual(weg.map((p) => [p.id, p.datum, p.slot, p.gramm, p.gericht]), [['1', '2026-12-11', 'mittag', 100, 'Chili'], ['2', '2026-12-11', 'mittag', 200, 'Chili']]);
  assert.equal(chili.posten[0].datum, '2026-12-08', 'Original bleibt unverändert');
  const tausch = tauscheGerichte(chili, curry);
  assert.deepEqual(tausch.map((p) => [p.id, p.datum, p.slot]), [['1', '2026-12-10', 'mittag'], ['2', '2026-12-10', 'mittag'], ['3', '2026-12-08', 'abend']]);
});

test('tauschPartner: nur offene Gerichte an einem anderen Platz', () => {
  const g = (schluessel, datum, slot, erledigt = false) => ({ schluessel, datum, slot, erledigt });
  const a = g('a', '2026-12-08', 'abend');
  const alle = [a, g('b', '2026-12-08', 'abend'), g('c', '2026-12-08', 'mittag'), g('d', '2026-12-09', 'abend', true), g('e', '2026-12-09', 'abend')];
  assert.deepEqual(tauschPartner(a, alle).map((x) => x.schluessel), ['c', 'e']);
});
