import assert from 'node:assert/strict';
import { cotZeilen, nurFreitag, tage, signale, m5, Netz, backtest, seite } from './lauf.mjs';
const konto = () => ({ gewinn: 0, trades: 0, alter: 0 });
const nah = (a, b, tol) => assert.ok(Math.abs(a - b) < tol, `${a} statt ${b}`);

// COT lesen, Komma im Marktnamen
const kopf = '"Market","As of Date in Form YYYY-MM-DD","CFTC Contract Market Code","Noncommercial Positions-Long (All)","Noncommercial Positions-Short (All)"';
assert.deepEqual(cotZeilen(`${kopf}\n"EURO, FX",2020-01-07,099741, 5, 8\n"X",2020-01-07,111111,1,1\n`), [{ datum: '2020-01-07', netto: -3 }]);
assert.equal(nurFreitag({ datum: '2026-12-21' }), false);
assert.equal(nurFreitag({ datum: '2026-12-23' }), true);

// Tageskerzen: Sonntag zaehlt zum Montag, angefangener Montag faellt weg
const T = Date.UTC(2020, 0, 5) / 1000; // Sonntag
assert.deepEqual(tage([[T + 82800, 5, 9, 4, 5], [T + 86400, 5, 7, 3, 6]]).map(k => [k.t / 1000, k.h, k.l, k.c]), [[T + 86400, 9, 3, 6]]);
assert.equal(tage([[T + 82800, 5, 9, 4, 5]]).length, 0);
assert.equal(tage(Array.from({ length: 15 }, (_, i) => [T + 86400 * 7 * i + 86400, 0, i, i, i])).at(-1).rsi, 100);

// Signal nur, wenn COT, RSI und Marke am selben Tag passen; COT erst ab Sonntag bekannt
const tk = (d, h, l, rsi) => ({ t: Date.parse(d), h, l, c: l, rsi });
const w = signale([{ datum: '2020-01-07', netto: 100001 }, { datum: '2020-02-04', netto: -100001 }], [
  tk('2020-01-08', 110100, 109900, 75), // Report noch nicht erschienen
  tk('2020-01-13', 110100, 109900, 69), tk('2020-01-14', 110100, 110010, 75), // RSI bzw. Marke fehlt
  tk('2020-01-15', 110000, 109900, 75), tk('2020-01-16', 112600, 112400, 75), // Signal, dann Wiederholung
  tk('2020-02-10', 107600, 107400, 31), tk('2020-02-11', 107600, 107400, 29)]);
assert.deepEqual(w.map(x => [x.datum, x.dir, x.marke, x.ab - Date.parse(x.datum)]), [['2020-01-15', -1, 1.1, 86400000], ['2020-02-11', 1, 1.075, 86400000]]);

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
const ws = [{ datum: '1970-01-01', netto: -130000, rsi: 25, marke: 1.1, dir: 1, ab: 0 }, { datum: '1970-01-20', netto: 130000, rsi: 75, marke: 1.1, dir: -1, ab: 30 * 86400000 }];
const b = backtest(kerzen, ws);
assert.ok(b.trades > 100 && b.maxOffen > 0 && b.rueckgang >= 0 && b.tief <= b.wert);
assert.equal(backtest(kerzen, []), null);
const html = seite([{ datum: '1970-01-20', netto: 130000 }], ws, b, '', tage(kerzen).at(-1));
assert.ok(html.includes('<p class="signal">Sell</p>') && !/undefined|NaN/.test(html));
assert.ok(seite([{ datum: '2026-12-16', netto: 1 }], [], null, 'fehlt', undefined).includes('Noch offen')); // ohne Kurse
console.log('Alle Tests bestanden', b);
