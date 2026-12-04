import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_IMMER_DA, bereinigeImmerDa, erledigtMitImmerDa } from '../js/logik/vorrat.js';

test('Immer zu Hause: bereinigen', () => {
  assert.deepEqual(bereinigeImmerDa(['salz', 'salz', 3, '', null, 'oel']), ['salz', 'oel']);
  assert.deepEqual(bereinigeImmerDa('kaputt'), []);
  assert.equal(bereinigeImmerDa(Array.from({ length: 400 }, (_, i) => `z${i}`)).length, MAX_IMMER_DA);
});

test('Erledigt = abgehakt plus immer zu Hause, außer im Zeitraum wieder geöffnet', () => {
  const gespeichert = [
    { schluessel: 'reis', erledigt: true },
    { schluessel: 'salz', erledigt: false }, // Salz ist diesmal alle
    { eigen: true, name: 'Spülmittel', erledigt: true }, // eigene Posten zählen hier nicht
  ];
  assert.deepEqual([...erledigtMitImmerDa(gespeichert, ['salz', 'oel'])].sort(), ['oel', 'reis']);
  assert.deepEqual([...erledigtMitImmerDa([], new Set(['oel']))], ['oel']);
});

test('Startliste: nur ganze Namen aus der Basisliste, ohne schon Vorhandenes', async () => {
  const { startVorschlaege } = await import('../js/logik/vorrat.js');
  const zutaten = [{ id: 'a', name: 'Salz' }, { id: 'b', name: 'Salzstangen' }, { id: 'c', name: 'Olivenöl' }, { id: 'd', name: 'Apfel' }];
  assert.deepEqual(startVorschlaege(zutaten).map((z) => z.name), ['Salz', 'Olivenöl']);
  assert.deepEqual(startVorschlaege(zutaten, ['a']).map((z) => z.name), ['Olivenöl']);
});
