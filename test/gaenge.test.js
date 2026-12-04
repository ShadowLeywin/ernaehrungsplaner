import assert from 'node:assert/strict';
import test from 'node:test';
import { bereinigeGaenge, gaengeFuer, schiebe, sortiereNachGaengen } from '../js/logik/gaenge.js';
import { KATEGORIEN } from '../js/logik/zutat.js';

const alle = KATEGORIEN.map((k) => k.id);

test('Gänge bereinigen: Unbekanntes weg, Fehlendes hinten in Standardfolge', () => {
  assert.deepEqual(bereinigeGaenge(null), alle);
  const r = bereinigeGaenge(['milch_ei', 'gibts-nicht', 'obst', 'milch_ei']);
  assert.deepEqual(r.slice(0, 2), ['milch_ei', 'obst']);
  assert.equal(r.length, alle.length);
  assert.deepEqual([...r].sort(), [...alle].sort());
});

test('Je Markt eigene Reihenfolge, sonst Standard', () => {
  const einstellung = { standard: ['getraenke'], m1: ['milch_ei'] };
  assert.equal(gaengeFuer(einstellung, 'm1')[0], 'milch_ei');
  assert.equal(gaengeFuer(einstellung, 'm2')[0], 'getraenke');
  assert.equal(gaengeFuer(undefined, null)[0], alle[0]);
});

test('Schieben und sortieren', () => {
  const r = schiebe(null, 'gemuese', -1);
  assert.deepEqual(r.slice(0, 2), ['gemuese', 'obst']);
  assert.deepEqual(schiebe(null, alle[0], -1), alle, 'am Rand bleibt alles');
  const liste = [{ name: 'Milch', kategorie: 'milch_ei' }, { name: 'Banane', kategorie: 'obst' }, { name: 'Apfel', kategorie: 'obst' }, { name: 'X', kategorie: undefined }];
  assert.deepEqual(sortiereNachGaengen(liste, ['milch_ei']).map((p) => p.name), ['Milch', 'Apfel', 'Banane', 'X']);
});
