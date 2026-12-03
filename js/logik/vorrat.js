// „Immer zu Hause“: Zutaten, die man praktisch immer da hat (Salz, Öl, Gewürze). Sie gelten in jeder Einkaufsliste
// als erledigt, ohne dass je Zeitraum etwas gespeichert wird. Reine Funktionen; gespeichert als Einstellung „immerDa“.

export const MAX_IMMER_DA = 300;

/** Gespeicherte Liste prüfen: nur Text, ohne Doppelte, höchstens MAX_IMMER_DA */
export const bereinigeImmerDa = (roh) => [...new Set((Array.isArray(roh) ? roh : []).filter((x) => typeof x === 'string' && x))].slice(0, MAX_IMMER_DA);

/**
 * Was in einer Einkaufsliste als erledigt gilt: von Hand abgehakt, dazu „immer zu Hause“, außer es wurde in
 * genau diesem Zeitraum ausdrücklich wieder geöffnet (gespeichert mit erledigt: false, z. B. „Salz ist alle“).
 * gespeichert: Sätze der Liste ({ schluessel, erledigt }), immerDa: Liste oder Set von Zutat-Kennungen.
 */
export function erledigtMitImmerDa(gespeichert, immerDa) {
  const an = new Set(gespeichert.filter((s) => s.schluessel && s.erledigt === true).map((s) => s.schluessel));
  const aus = new Set(gespeichert.filter((s) => s.schluessel && s.erledigt === false).map((s) => s.schluessel));
  for (const s of immerDa) if (!aus.has(s)) an.add(s);
  return an;
}
