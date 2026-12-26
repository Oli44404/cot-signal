import assert from 'node:assert/strict';
import { cotZeilen, ezbZeilen, rsi, seite } from './lauf.mjs';

const kopf = '"Market","As of Date in Form YYYY-MM-DD","CFTC Contract Market Code","Noncommercial Positions-Long (All)","Noncommercial Positions-Short (All)"';
assert.deepEqual(cotZeilen(`${kopf}\n"EURO, FX",2020-01-07,099741, 5, 8\n"X",2020-01-07,111111,1,1\n`), [{ datum: '2020-01-07', netto: -3 }]);
assert.throws(() => cotZeilen('"A","B"\n'));
assert.deepEqual(ezbZeilen('KEY,TIME_PERIOD,OBS_VALUE\nx,2026-01-02,1.1\nx,2026-01-01,1.2\nx,2026-01-03,\n'), [{ datum: '2026-01-01', kurs: 1.2 }, { datum: '2026-01-02', kurs: 1.1 }]);

const reihe = Array.from({ length: 15 }, (_, i) => i);
assert.equal(rsi(reihe), 100);
assert.equal(rsi([...reihe].reverse()), 0);
assert.ok(Math.abs(rsi([...reihe, 13]) - 100 * 13 / 14) < 1e-9);

const cot = Array.from({ length: 9 }, (_, i) => ({ datum: `2026-01-0${i + 1}`, netto: -100000 - i }));
const html = seite(cot, reihe.map(i => ({ datum: '2026-02-01', kurs: 1.1 + i / 1e4 })));
assert.ok(html.includes('−100.008') && html.includes('unter −100.000') && html.includes('1,1000') && html.includes('14 Pips vom'));
assert.ok(html.includes('kein Handelssignal') && !/undefined|NaN/.test(html));
console.log('Alle Tests bestanden');
