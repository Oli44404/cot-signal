import assert from 'node:assert/strict';
import { cotZeilen, ezbKurse, angepassteGrenze, seite, PAARE } from './lauf.mjs';

const kopf = '"Market","As of Date in Form YYYY-MM-DD","CFTC Contract Market Code","Noncommercial Positions-Long (All)","Noncommercial Positions-Short (All)"';
assert.deepEqual(cotZeilen(`${kopf}\n"EURO, FX",2020-01-07,099741, 5, 8\n"YEN",2020-01-07,097741,9,1\n"X",2020-01-07,111111,1,1\n`),
  [{ code: '099741', datum: '2020-01-07', netto: -3 }, { code: '097741', datum: '2020-01-07', netto: 8 }]);
assert.throws(() => cotZeilen('"A","B"\n'));

const e = { USD: 1.1, GBP: 0.88, JPY: 165, CHF: 0.99, CAD: 1.54, AUD: 1.76, NZD: 2.2 };
const csv = 'CURRENCY,TIME_PERIOD,OBS_VALUE\n' + Object.entries(e).map(([w, k]) => `${w},2026-01-02,${k}`).join('\n') + '\nUSD,2026-01-05,1.2\n';
const ezb = ezbKurse(csv);
assert.deepEqual(ezb, { datum: '2026-01-02', ...e }); // 05.01. ist unvollstaendig
assert.deepEqual(PAARE.map(p => Number(p.kurs(ezb).toFixed(4))), [1.1, 1.25, 150, 0.9, 1.4, 0.625, 0.5]);

const cot = Object.fromEntries(PAARE.map(p => [p.code, Array.from({ length: 9 }, (_, i) => ({ datum: `2026-01-0${i + 1}`, netto: -100000 - i }))]));
const html = seite(cot, { ...ezb, USD: 1.1014, JPY: 165.21 });
assert.ok(html.includes('−100.008') && html.includes('1,1000') && html.includes('14 Pips vom EZB-Kurs 1,1014') && html.includes('150,00'));
// Grenze: aktueller Report zaehlt nicht mit, zweiter Report der Woche auch nicht
const viele = Array.from({ length: 101 }, (_, i) => ({ datum: new Date(Date.UTC(2020, 0, 7 + 7 * i)).toISOString().slice(0, 10), netto: (i % 2 ? -1 : 1) * i }));
assert.equal(angepassteGrenze(viele), 75);
assert.equal(angepassteGrenze([...viele, { datum: '2026-12-14', netto: 9e9 }, { datum: '2026-12-16', netto: 5 }]), 75);
assert.equal(html.split('Zettel ±100.000: überschritten').length, 8);
for (const p of PAARE) assert.ok(html.includes('Was der Test für ' + p.paar + ' ergab'));
assert.equal(html.split('Weitere Regeln für EUR/USD').length, 2);
assert.equal(html.split('kein einziges Signal').length, 5); // GBP, CHF, AUD, NZD
assert.ok(html.includes('16 Signale, davon <strong>7 Fehlsignale') && html.includes('102.568 €') && html.includes('leer 10/2007'));
assert.equal(html.split('Hier ist es umgekehrt').length, 4);
assert.ok(html.includes('kein Handelssignal') && !/undefined|NaN/.test(html));
console.log('Alle Tests bestanden');
