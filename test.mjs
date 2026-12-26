import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cotZeilen, ezbKurse, schnitt, zinsZeilen, nachgetragen, tageskurse, fortschreiben, lage, seite, PAARE } from './lauf.mjs';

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
assert.equal(html.split('<strong>erreicht</strong> (Long-Grid)').length, 1 + 4 * 2 + 1); // EUR/USD zusaetzlich ±60.000
assert.equal(html.split('<strong>erreicht</strong> (Short-Grid)').length, 1 + 3 * 2);
assert.equal(html.split('±120.000: nicht erreicht').length, 8);
// Signale: im Wechsel, Tief/Hoch passen, laufende Phase wird nachgetragen, abgeschlossene nicht
const anfang = JSON.parse(fs.readFileSync('wechsel.json')), { signale } = anfang;
for (const l of Object.values(signale)) l.forEach((x, i) => {
  assert.ok(!i || x.dir === -l[i - 1].dir && x.datum === l[i - 1].bis);
  assert.ok(x.tief[1] <= x.kurs && x.kurs <= x.hoch[1] && x.tief[0] >= x.datum && x.hoch[0] >= x.datum);
});
assert.deepEqual(signale['EUR/USD'].map(x => [x.datum, x.dir]), [['2008-02-27', -1], ['2010-05-06', 1], ['2011-04-27', -1], ['2011-10-03', 1], ['2013-10-22', -1], ['2015-01-14', 1], ['2017-07-20', -1], ['2025-01-02', 1], ['2025-06-27', -1], ['2026-10-05', 1]]);
const nach = nachgetragen(anfang, PAARE[0], [{ datum: '2026-12-01', USD: 0.5 }, { datum: '2027-01-04', USD: 1.05 }, { datum: '2027-01-05', USD: 1.06 }]);
assert.deepEqual(nach.at(-1).tief, ['2027-01-04', 1.05, true]); assert.equal(nach[6].tief[1], 0.95357); assert.equal(nach.at(-1).hoch[1], signale['EUR/USD'].at(-1).hoch[1]);
assert.equal(html.split('bisher kein Signal:').length, 3); // CHF, NZD
assert.ok(html.includes('Long vom 14.01.2015 lief der Kurs bis zu 1.443 Pips'));
assert.ok(!/Angepasst|Verlustgrenze|80\.000 € Start/.test(html));
assert.equal(html.split('Hier ist es umgekehrt').length, 4);
assert.ok(html.includes('kein Handelssignal') && !/undefined|NaN/.test(html));
// Zinsen: Feiertage (".") und Tage mit nur einem Wert fallen weg
const z = zinsZeilen('\uFEFFA;TIME_PERIOD;OBS_VALUE\nx;2026-12-23;2.90\nx;2026-12-24;3.00\nx;2026-12-25;.\nx;2026-12-28;3.1\n', 'Date,"1 Yr","2 Yr"\n12/25/2026,1,4\n12/24/2026,1,4.85\n12/23/2026,1,4.86\n');
assert.deepEqual(z.map(x => [x.datum, x.diff.toFixed(2)]), [['2026-12-23', '-1.96'], ['2026-12-24', '-1.85']]);
assert.ok(seite(cot, [ezb], z).includes('steigt (+0,11)') && html.includes('gerade nicht abrufbar'));
// Neue Signale: 60 Tage steigend -> Sell; gleiche Richtung, heutiger Tag, fehlende Marke und zu alter COT-Report zaehlen nicht
const tagX = i => new Date(Date.UTC(2027, 0, 4) + (Math.floor(i / 5) * 7 + i % 5) * 864e5).toISOString().slice(0, 10);
const kurve = Array.from({ length: 70 }, (_, i) => { const c = 1.11 + i * 0.0005; return { datum: tagX(i), h: c + 0.0001, l: c - 0.0001, c }; }); // Marke 1,1250 erst an Tag 30, 1,1500 nie
kurve[60].h = 1.1501; kurve[62].h = 1.1501;
const lauf = (netto, bis = tagX(55), heute = tagX(69), datum = tagX(47), p = PAARE[0], vorher = { dir: 1, tief: ['2026-12-16', 1.06], hoch: ['2026-11-19', 1.101], bis: null }) => {
  const s = { geprueftBis: { [p.paar]: bis }, signale: { [p.paar]: vorher ? [structuredClone(vorher)] : [] } }; fortschreiben(p, s, [{ datum, netto }], kurve, heute); return { l: s.signale[p.paar], bis: s.geprueftBis[p.paar] };
};
const neu = lauf(110000);
assert.deepEqual(neu.l.map(x => [x.datum, x.dir, x.bis]), [[undefined, 1, tagX(60)], [tagX(60), -1, null]]);
assert.equal(neu.bis, tagX(68)); assert.deepEqual(neu.l[0].hoch, [tagX(60), 1.1501]); assert.equal(neu.l[1].marke, 1.15); assert.ok(neu.l[1].rsi > 70 && neu.l[1].hoch[1] === 1.1501);
// EUR/USD: ab 60.000 nur im oberen Fuenftel und am 12-Monats-Hoch, ab 100.000 immer. Auch nach COT-Rueckgang unter ein Drittel am 12-Monats-Hoch. Long nur im unteren Fuenftel.
const drehe = kurve.map(k => ({ ...k, h: 2.3 - k.l, l: 2.3 - k.h, c: 2.3 - k.c })); // gespiegelt: fallend, RSI unter 30
const eur = (netto, tief, hoch, ezbHoch, k = kurve) => { // 3 Jahre COT zwischen tief und hoch
  const berichte = Array.from({ length: 160 }, (_, i) => ({ datum: new Date(Date.parse(tagX(47)) - (159 - i) * 7 * 864e5).toISOString().slice(0, 10), netto: i === 159 ? netto : i % 2 ? tief : hoch }));
  const kurse = Array.from({ length: 420 }, (_, i) => ({ datum: new Date(Date.parse(tagX(60)) - (420 - i) * 864e5).toISOString().slice(0, 10), USD: ezbHoch }));
  const s = { geprueftBis: { 'EUR/USD': tagX(55) }, signale: { 'EUR/USD': [] } }; fortschreiben(PAARE[0], s, berichte, k, tagX(61), kurse); return s.signale['EUR/USD'].map(x => x.dir).join();
};
assert.equal(eur(60001, -50000, 70000, 1.14), '-1'); assert.equal(eur(60000, -50000, 70000, 1.14), '');
assert.equal(eur(60001, -50000, 100000, 1.14), ''); assert.equal(eur(60001, -50000, 70000, 1.16), ''); assert.equal(eur(100001, -50000, 400000, 1.16), '-1'); assert.equal(eur(100000, -50000, 200000, 1.16), '');
assert.equal(eur(29999, -50000, 90000, 1.14), '-1'); assert.equal(eur(30000, -50000, 90000, 1.14), ''); assert.equal(eur(29999, -50000, 90000, 1.16), ''); assert.equal(eur(20000, -50000, 80000, 1.14), '');
assert.equal(eur(-60001, -70000, 50000, 1.14, drehe), '1'); assert.equal(eur(-150000, -250000, 50000, 1.14, drehe), ''); assert.equal(eur(-60000, -70000, 50000, 1.14, drehe), '');
assert.equal(lage(Array.from({ length: 200 }, (_, i) => ({ netto: i < 44 ? 1e6 : i === 199 ? 25 : i % 2 ? 0 : 100 }))), 25); assert.throws(() => lage([{ netto: 1 }]));
assert.equal(lauf(80000, tagX(55), tagX(69), tagX(47), PAARE[1]).l.length, 1); assert.equal(lauf(80001, tagX(55), tagX(69), tagX(47), PAARE[1]).l.length, 2);
assert.equal(html.split('Update vom 26.12.2026').length, 2);
assert.equal(html.split('im unteren Fünftel der letzten 3 Jahre').length, 2); assert.equal(html.split('COT über +80.000').length, 5);
assert.equal(lauf(-90000).l.length, 1); // COT passt nicht zum RSI
assert.equal(lauf(110000, tagX(55), tagX(60)).l.length, 1); // Tag noch nicht fertig
assert.equal(lauf(110000, tagX(55), tagX(69), tagX(35)).l.length, 1); // Report zu alt
assert.equal(lauf(-90000, tagX(55), tagX(69), tagX(47), { ...PAARE[3], umgekehrt: true }).l.at(-1).dir, -1); // USD vorn: Vorzeichen gedreht
assert.equal(lauf(90000, tagX(55), tagX(69), tagX(47), PAARE[6], null).l.length, 1); // erstes Signal ohne Vorgaenger
assert.throws(() => lauf(110000, tagX(20)), /zu wenige/);
assert.deepEqual(tageskurse({ 'Time Series FX (Daily)': { '2026-12-27': { '2. high': '2', '3. low': '1', '4. close': '1' }, '2026-12-25': { '2. high': '1.2', '3. low': '1.0', '4. close': '1.1' }, '2026-12-24': { '2. high': '1.2', '3. low': '1.0', '4. close': '1.0' } } }).map(k => [k.datum, k.c]), [['2026-12-24', 1], ['2026-12-25', 1.1]]);
assert.throws(() => tageskurse({ Information: 'limit' })); assert.throws(() => tageskurse({ 'Time Series FX (Daily)': { '2026-12-24': { '2. high': '1', '3. low': '1.1', '4. close': '1' } } }));
const jung = Object.fromEntries(PAARE.map(p => [p.paar, new Date().toISOString().slice(0, 10)])), alt = Object.fromEntries(PAARE.map(p => [p.paar, '2026-01-02']));
assert.ok(html.includes('Neue kommen nicht automatisch dazu') && seite(cot, [ezb], [], { ...anfang, geprueftBis: jung, auto: true }).includes('kommen automatisch dazu') && seite(cot, [ezb], [], { ...anfang, geprueftBis: alt, auto: true }).includes('ist gerade ausgefallen'));
console.log('Alle Tests bestanden');
