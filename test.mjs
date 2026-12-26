import assert from 'node:assert/strict';
import { cotZeilen, nurFreitag, signale, m5, Netz, backtest, seite } from './lauf.mjs';
const konto = () => ({ gewinn: 0, trades: 0, alter: 0 });
const nah = (a, b, tol) => assert.ok(Math.abs(a - b) < tol, `${a} statt ${b}`);

// COT lesen, Komma im Marktnamen
const kopf = '"Market","As of Date in Form YYYY-MM-DD","CFTC Contract Market Code","Noncommercial Positions-Long (All)","Noncommercial Positions-Short (All)"';
assert.deepEqual(cotZeilen(`${kopf}\n"EURO, FX",2020-01-07,099741, 5, 8\n"X",2020-01-07,111111,1,1\n`), [{ datum: '2020-01-07', netto: -3 }]);
assert.equal(nurFreitag({ datum: '2026-12-21' }), false);
assert.equal(nurFreitag({ datum: '2026-12-23' }), true);

// Extremregel: altes Signal bleibt, gilt ab Sonntag
const w = signale([['2020-01-07', 130000], ['2020-01-14', 0], ['2020-01-21', 125000], ['2020-01-28', -120001]].map(([datum, netto]) => ({ datum, netto })));
assert.deepEqual(w.map(x => [x.dir, new Date(x.ab).toISOString().slice(0, 10)]), [[-1, '2020-01-12'], [1, '2020-02-02']]);

// Minutenkerzen zu M5
const roh = Buffer.alloc(72);
[[0, 100, 102, 99, 105, 1], [60, 102, 101, 90, 103, 1], [300, 101, 101, 101, 101, 0]].forEach((z, i) => { z.slice(0, 5).forEach((v, j) => roh.writeUInt32BE(v, i * 24 + j * 4)); roh.writeFloatBE(z[5], i * 24 + 20); });
assert.deepEqual(m5(0, roh), [[0, 100, 105, 90, 101]]);

for (const dir of [1, -1]) {
  // ein TP: 8,40 USD nach Kosten, danach laeuft die naechste Order
  let k = konto(), g = new Netz(dir, 110000, 0, k);
  g.laufe(110000 + dir * 94, 1);
  assert.equal(k.trades, 1); nah(k.gewinn, 8.4 / 1.1, 0.02); assert.deepEqual([...g.offen.keys()], [1]);
  // zurueck und wieder hoch: Stufe 0 wird neu gesetzt
  g.laufe(110000, 2); assert.equal(g.offen.size, 2);
  g.laufe(110000 + dir * 94, 3); assert.equal(k.trades, 2);
  // 500 Pips dagegen: 14 Trades, rund 6.145 USD plus 14 USD Kosten
  k = konto(); g = new Netz(dir, 110000, 0, k); g.laufe(110000 - dir * 5000, 1);
  assert.equal(g.offen.size, 14); nah(g.buchwert() * g.kurs(g.x), -6158.6, 0.1);
  // inaktiv: keine neuen Orders, TP geht noch
  k = konto(); g = new Netz(dir, 110000, 0, k); g.aktiv = false;
  g.laufe(109000, 1); g.laufe(111000, 2); if (dir > 0) assert.deepEqual([k.trades, g.offen.size], [1, 0]);
}
// Kurssprung: Fuellung zum neuen Kurs
const kl = konto(), gl = new Netz(1, 110000, 0, kl); gl.laufe(110200, 1, true);
nah(kl.gewinn, 19 / 1.102, 0.01); assert.ok([...gl.offen.values()].every(o => o.preis === 200));

// Gesamtlauf mit Signalwechsel, danach Seite
const kerzen = []; let p = 110000, z = 7;
for (let i = 0; i < 20000; i++) { const o = p; z = (z * 48271) % 2147483647; p += z % 61 - 30; kerzen.push([i * 300, o, Math.max(o, p) + 5, Math.min(o, p) - 5, p]); }
const ws = [{ datum: '1970-01-01', netto: -130000, dir: 1, ab: 0 }, { datum: '1970-01-20', netto: 130000, dir: -1, ab: 30 * 86400000 }];
const b = backtest(kerzen, ws);
assert.ok(b.trades > 100 && b.maxOffen > 0 && b.rueckgang >= 0 && b.tief <= b.wert);
assert.equal(backtest(kerzen, []), null);
const html = seite([{ datum: '1970-01-20', netto: 130000 }], ws, b, '');
assert.ok(html.includes('<p class="signal">Sell</p>') && !/undefined|NaN/.test(html));
console.log('Alle Tests bestanden', b);
