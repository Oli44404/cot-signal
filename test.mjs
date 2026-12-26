import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cotZeilen, ezbKurse, schnitt, zinsZeilen, nachgetragen, seite, PAARE } from './lauf.mjs';

const kopf = '"Market","As of Date in Form YYYY-MM-DD","CFTC Contract Market Code","Noncommercial Positions-Long (All)","Noncommercial Positions-Short (All)"';
assert.deepEqual(cotZeilen(`${kopf}\n"EURO, FX",2020-01-07,099741, 5, 8\n"YEN",2020-01-07,097741,9,1\n"X",2020-01-07,111111,1,1\n`),
  [{ code: '099741', datum: '2020-01-07', netto: -3 }, { code: '097741', datum: '2020-01-07', netto: 8 }]);
assert.throws(() => cotZeilen('"A","B"\n'));

const e = { USD: 1.1, GBP: 0.88, JPY: 165, CHF: 0.99, CAD: 1.54, AUD: 1.76, NZD: 2.2 };
const csv = 'CURRENCY,TIME_PERIOD,OBS_VALUE\n' + Object.entries(e).map(([w, k]) => `${w},2026-01-02,${k}`).join('\n') + '\nUSD,2026-01-05,1.2\n';
const [ezb, ...rest] = ezbKurse(csv);
assert.equal(rest.length, 0);
assert.deepEqual(ezb, { datum: '2026-01-02', ...e }); // 05.01. ist unvollstaendig
assert.deepEqual(PAARE.map(p => Number(p.kurs(ezb).toFixed(4))), [1.1, 1.25, 150, 0.9, 1.4, 0.625, 0.5]);

const cot = Object.fromEntries(PAARE.map(p => [p.code, Array.from({ length: 9 }, (_, i) => ({ datum: `2026-01-0${i + 1}`, netto: -100000 - i }))]));
const html = seite(cot, [{ ...ezb, USD: 1.1014, JPY: 165.21 }]);
assert.ok(html.includes('−100.008') && html.includes('1,1000') && html.includes('14 Pips vom EZB-Kurs 1,1014') && html.includes('150,00'));
// Durchschnitt: zweiter Report der Woche zaehlt nicht mit
const w = [[1, '2026-12-08'], [2, '2026-12-14'], [6, '2026-12-16'], [99, '2026-12-21']].map(([netto, datum]) => ({ datum, netto }));
assert.equal(schnitt(w, 2), 3.5); assert.equal(schnitt(w, 1, 1), 1);
// Minus: Long-Grid, bei USD vorn vertauscht; ±80.000 und ±100.000 erreicht, ±120.000 nicht
assert.equal(html.split('<strong>erreicht</strong> (Long-Grid)').length, 1 + 4 * 2);
assert.equal(html.split('<strong>erreicht</strong> (Short-Grid)').length, 1 + 3 * 2);
assert.equal(html.split('±120.000: nicht erreicht').length, 8);
// Signale: im Wechsel, Tief/Hoch passen, laufende Phase wird nachgetragen, abgeschlossene nicht
const { signale } = JSON.parse(fs.readFileSync('wechsel.json'));
for (const l of Object.values(signale)) l.forEach((x, i) => {
  assert.ok(!i || x.dir === -l[i - 1].dir && x.datum === l[i - 1].bis);
  assert.ok(x.tief[1] <= x.kurs && x.kurs <= x.hoch[1] && x.tief[0] >= x.datum && x.hoch[0] >= x.datum);
});
assert.deepEqual(signale['EUR/USD'].map(x => [x.datum, x.dir]), [['2007-09-28', -1], ['2010-05-06', 1], ['2017-07-20', -1], ['2026-11-19', 1]]);
const nach = nachgetragen(signale['EUR/USD'], PAARE[0], [{ datum: '2026-12-01', USD: 0.5 }, { datum: '2027-01-04', USD: 1.05 }, { datum: '2027-01-05', USD: 1.06 }]);
assert.deepEqual(nach.at(-1).tief, ['2027-01-04', 1.05, true]); assert.equal(nach[2].tief[1], 0.95357); assert.equal(nach.at(-1).hoch[1], 1.10101);
assert.equal(html.split('kein Signal:').length, 3); // CHF, NZD
assert.ok(html.includes('Long vom 06.05.2010 lief der Kurs bis zu 2.285 Pips'));
assert.ok(!/Angepasst|Verlustgrenze|80\.000 € Start/.test(html));
assert.equal(html.split('Hier ist es umgekehrt').length, 4);
assert.ok(html.includes('kein Handelssignal') && !/undefined|NaN/.test(html));
// Zinsen: Feiertage (".") und Tage mit nur einem Wert fallen weg
const z = zinsZeilen('\uFEFFA;TIME_PERIOD;OBS_VALUE\nx;2026-12-23;2.90\nx;2026-12-24;3.00\nx;2026-12-25;.\nx;2026-12-28;3.1\n', 'Date,"1 Yr","2 Yr"\n12/25/2026,1,4\n12/24/2026,1,4.85\n12/23/2026,1,4.86\n');
assert.deepEqual(z.map(x => [x.datum, x.diff.toFixed(2)]), [['2026-12-23', '-1.96'], ['2026-12-24', '-1.85']]);
assert.ok(seite(cot, [ezb], z).includes('steigt (+0,11)') && html.includes('gerade nicht abrufbar'));
console.log('Alle Tests bestanden');
