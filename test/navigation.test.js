import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nachRueckkehr, richtungZwischen } from '../js/logik/navigation.js';

test('Leiste: rechts = vor, links = zurück', () => {
  assert.equal(richtungZwischen('#/heute', '#/woche'), 'vor');
  assert.equal(richtungZwischen('#/mehr', '#/health'), 'zurueck');
  assert.equal(richtungZwischen('#/zutaten', '#/health'), 'vor', 'Zutaten gehören zu Rezepte');
});

test('Tage blättern: späteres Datum = vor', () => {
  assert.equal(richtungZwischen('#/heute/2026-11-13', '#/heute/2026-11-14'), 'vor');
  assert.equal(richtungZwischen('#/heute/2026-11-14', '#/heute/2026-11-13'), 'zurueck');
  assert.equal(richtungZwischen('#/heute/2026-11-13', '#/heute'), 'keine');
});

test('Unterseiten: tiefer = vor, nach oben = zurück', () => {
  assert.equal(richtungZwischen('#/mehr', '#/mehr/ziele'), 'vor');
  assert.equal(richtungZwischen('#/rezepte/abc/bearbeiten', '#/rezepte/abc'), 'zurueck');
});

test('Erster Aufruf und Unbekanntes: nur einblenden', () => {
  assert.equal(richtungZwischen('', '#/heute'), 'keine');
  assert.equal(richtungZwischen(undefined, '#/heute'), 'keine');
  assert.equal(richtungZwischen('#/willkommen', '#/heute'), 'keine');
});

test('nachRueckkehr: Heute und Fortschritt neu, Formulare anderer Seiten bleiben', () => {
  const basis = { gezeichnetAm: '2026-12-06', heute: '2026-12-06', neueWerte: true };
  assert.equal(nachRueckkehr({ ...basis, hash: '#/heute' }), 'neu');
  assert.equal(nachRueckkehr({ ...basis, hash: '' }), 'neu');
  assert.equal(nachRueckkehr({ ...basis, hash: '#/fortschritt' }), 'neu');
  assert.equal(nachRueckkehr({ ...basis, hash: '#/rezepte/neu' }), 'nichts');
  assert.equal(nachRueckkehr({ ...basis, hash: '#/zutaten/neu' }), 'nichts');
  assert.equal(nachRueckkehr({ ...basis, hash: '#/heute', blattOffen: true }), 'hinweis');
  assert.equal(nachRueckkehr({ ...basis, hash: '#/heute', tippt: true }), 'hinweis');
  assert.equal(nachRueckkehr({ ...basis, hash: '#/heute', neueWerte: false }), 'nichts');
});

test('nachRueckkehr: nach Mitternacht springt Heute auf den neuen Tag, ein anderer gewählter Tag bleibt', () => {
  const nacht = { gezeichnetAm: '2026-12-05', heute: '2026-12-06' };
  assert.equal(nachRueckkehr({ ...nacht, hash: '#/heute' }), 'neu');
  assert.equal(nachRueckkehr({ ...nacht, hash: '#/heute/2026-12-01' }), 'nichts');
  assert.equal(nachRueckkehr({ ...nacht, hash: '#/heute', blattOffen: true }), 'hinweis');
  assert.equal(nachRueckkehr({ ...nacht, hash: '#/woche' }), 'nichts');
});

test('nachRueckkehr: „Heute“ mit dem Datum von damals in der Adresse springt auch auf den neuen Tag', () => {
  const nacht = { gezeichnetAm: '2026-12-05', heute: '2026-12-06' };
  assert.equal(nachRueckkehr({ ...nacht, hash: '#/heute/2026-12-05' }), 'zuHeute');
  assert.equal(nachRueckkehr({ ...nacht, hash: '#/heute/2026-12-04' }), 'nichts');
  assert.equal(nachRueckkehr({ ...nacht, hash: '#/heute/2026-12-05', blattOffen: true }), 'hinweis');
});
