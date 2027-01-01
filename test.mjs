import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cotZeilen, ezbKurse, zinsZeilen, nachgetragen, tageskurse, fortschreiben, lage, seite, cotgrid, marken, neutral, PAARE } from './lauf.mjs';
import { pause, stichtag, aufSeite } from './warte.mjs';

const kopf = '"Market","As of Date in Form YYYY-MM-DD","CFTC Contract Market Code","Noncommercial Positions-Long (All)","Noncommercial Positions-Short (All)"';
assert.deepEqual(cotZeilen(`${kopf}\n"EURO, FX",2020-01-07,099741, 5, 8\n"YEN",2020-01-07,097741,9,1\n"X",2020-01-07,111111,1,1\n`),
  [{ code: '099741', datum: '2020-01-07', long: 5, sell: 8, netto: -3 }, { code: '097741', datum: '2020-01-07', long: 9, sell: 1, netto: 8 }]);
assert.throws(() => cotZeilen('"A","B"\n'));

const e = { USD: 1.1, GBP: 0.88, JPY: 165, CHF: 0.99, CAD: 1.54, AUD: 1.76, NZD: 2.2 };
const csv = 'CURRENCY,TIME_PERIOD,OBS_VALUE\n' + Object.entries(e).map(([w, k]) => `${w},2026-01-02,${k}`).join('\n') + '\nUSD,2026-01-05,1.2\n';
const [ezb, ...rest] = ezbKurse(csv);
assert.equal(rest.length, 0);
assert.deepEqual(ezb, { datum: '2026-01-02', ...e }); // 05.01. ist unvollstaendig
assert.deepEqual(PAARE.map(p => Number(p.kurs(ezb).toFixed(4))), [1.1, 1.25, 150, 0.9, 1.4, 0.625, 0.5]);

const cot = Object.fromEntries(PAARE.map(p => [p.code, Array.from({ length: 9 }, (_, i) => ({ datum: `2026-01-0${i + 1}`, long: 50000, sell: 150000 + i, netto: -100000 - i }))]));
const html = seite(cot, [{ ...ezb, USD: 1.1014, JPY: 165.21 }]);
// COT-Report: neuester zuerst, sechs Zeilen je Paar, Aenderung zum Report davor
assert.equal(html.split('Netto Sell: 100.008</span> Kontrakte').length, 8); assert.equal(html.split('<td>50.000</td><td>150.00').length, 1 + 7 * 6);
assert.ok(html.includes('<td>09.01.2026</td><td>50.000</td><td>150.008</td><td><strong>−100.008</strong></td><td>−1</td>'));
// Signale: im Wechsel, Tief/Hoch passen, laufende Phase wird nachgetragen, abgeschlossene nicht
const anfang = JSON.parse(fs.readFileSync('wechsel.json')), { signale } = anfang;
for (const l of Object.values(signale)) l.forEach((x, i) => {
  assert.ok(!i || x.dir === -l[i - 1].dir && x.datum === l[i - 1].bis);
  assert.ok(x.tief[1] <= x.kurs && x.kurs <= x.hoch[1] && x.tief[0] >= x.datum && x.hoch[0] >= x.datum);
});
assert.deepEqual(signale['EUR/USD'].map(x => [x.datum, x.dir]), [['2008-02-27', -1], ['2010-05-06', 1], ['2011-04-27', -1], ['2011-10-03', 1], ['2013-10-22', -1], ['2015-01-14', 1], ['2017-07-20', -1], ['2025-01-02', 1], ['2025-06-27', -1], ['2026-10-05', 1]]);
const nach = nachgetragen(anfang, PAARE[0], [{ datum: '2026-12-01', USD: 0.5 }, { datum: '2027-01-04', USD: 1.05 }, { datum: '2027-01-05', USD: 1.06 }]);
assert.deepEqual(nach.at(-1).tief, ['2027-01-04', 1.05, true]); assert.equal(nach[6].tief[1], 0.95357); assert.equal(nach.at(-1).hoch[1], signale['EUR/USD'].at(-1).hoch[1]);
assert.ok(!/Angepasst|Verlustgrenze|80\.000 € Start/.test(html));
assert.ok(html.includes('kein Handelssignal') && !/undefined|NaN/.test(html));
// Zinsen: Feiertage (".") und Tage mit nur einem Wert fallen weg
const z = zinsZeilen('\uFEFFA;TIME_PERIOD;OBS_VALUE\nx;2026-12-23;2.90\nx;2026-12-24;3.00\nx;2026-12-25;.\nx;2026-12-28;3.1\n', 'Date,"1 Yr","2 Yr"\n12/25/2026,1,4\n12/24/2026,1,4.85\n12/23/2026,1,4.86\n');
assert.deepEqual(z.map(x => [x.datum, x.diff.toFixed(2)]), [['2026-12-23', '-1.96'], ['2026-12-24', '-1.85']]);
// Neutrale Analyse: 600 Tage gleichmaessig fallend oder steigend, Spekulanten netto Sell
const reihe = (steigung, extra = () => 0) => Array.from({ length: 600 }, (_, i) => ({ datum: new Date(Date.UTC(2025, 0, 1) + i * 864e5).toISOString().slice(0, 10), USD: 1.2 + steigung * i + extra(i), JPY: 150 }));
const spek = (letzte, davor) => Array.from({ length: 160 }, (_, i) => { const netto = i === 159 ? letzte : i === 158 ? davor : i % 2 ? -100000 : 100000; return { datum: '2026-08-20', long: 200000, sell: 200000 - netto, netto }; });
const runter = neutral(PAARE[0], spek(-90000, -95000), reihe(-0.0002), z, { datum: '2026-08-21', wert: 29.3 }), rauf = neutral(PAARE[0], spek(-90000, -85000), reihe(0.0002), [], { datum: '2026-08-21', wert: 71 });
assert.ok(runter.includes('>Abwärtstrend<') && runter.includes('auf einen fallenden Kurs, also in dieselbe Richtung') && runter.includes('COT-Index steht bei 5.') && runter.includes('kann der Kurs schnell steigen') && runter.includes('</strong> 29 am 21.08.2026, also überverkauft') && runter.includes('noch nie') && runter.includes('steigt (+0,11)'));
assert.ok(runter.includes('Sell −5.000.') && runter.includes('als im Report davor</td><td><strong>Ja</strong>') && runter.split('<td>Noch nicht</td>').length === 3);
assert.ok(rauf.includes('>Aufwärtstrend<') && rauf.includes('also gegen den Trend') && rauf.includes('also überkauft') && rauf.includes('Zeichen für ein Hoch') && rauf.includes('gerade nicht abrufbar') && rauf.includes('als im Report davor</td><td>Noch nicht</td>') === false);
const yen = neutral(PAARE[2], spek(-90000, -95000), reihe(-0.0002), []); // USD vorn: Yen netto Sell heisst steigender USD/JPY
assert.ok(yen.includes('auf einen steigenden Kurs') && yen.includes('COT-Index steht bei 95.') && yen.includes('(Währung: Japanischer Yen)') && !yen.includes('Zinsdifferenz') && !yen.includes('RSI')); // ohne RSI faellt nur die Zeile weg
assert.ok(neutral(PAARE[0], spek(0, 0), reihe(0, i => i % 2 ? 0.001 : -0.001), []).includes('gleich stark'));
const m = marken(PAARE[0], reihe(0, i => i === 300 ? -0.03 : i === 390 ? 0.06 : i === 350 ? -0.0088 : 0.01)); // Tief 1,17, Hoch 1,26, Kurs 1,21
assert.deepEqual(m.map(([k, x]) => [k.toFixed(4), x]), [['1.2600', 'Hoch vom 26.01.2026'], ['1.2500', 'runde Marke'], ['1.2100', null], ['1.2000', 'runde Marke'], ['1.1912', 'Tief vom 17.12.2025'], ['1.1700', 'Tief vom 28.10.2025']]);
assert.deepEqual(marken(PAARE[0], reihe(0, i => i === 350 ? 0.0013 : 0.01)).slice(-2).map(x => x[1]), ['runde Marke, dicht daneben: Tief vom 17.12.2025', 'runde Marke']);
assert.ok(marken(PAARE[0], reihe(0)).every(([k, x]) => x === null || Math.abs(k - 1.2) > 0.004)); // Kurs genau auf der runden Marke
for (const h of [runter, rauf, yen]) assert.ok(!/undefined|NaN|Infinity/.test(h));
assert.equal(html.split('zu wenige Daten').length, 8);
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
const eur = (netto, tief, hoch, ezbHoch, k = kurve, p = PAARE[0]) => { // 3 Jahre COT zwischen tief und hoch
  const berichte = Array.from({ length: 160 }, (_, i) => ({ datum: new Date(Date.parse(tagX(47)) - (159 - i) * 7 * 864e5).toISOString().slice(0, 10), netto: i === 159 ? netto : i % 2 ? tief : hoch }));
  const kurse = Array.from({ length: 420 }, (_, i) => ({ datum: new Date(Date.parse(tagX(60)) - (420 - i) * 864e5).toISOString().slice(0, 10), ...(p.umgekehrt ? { USD: 1, CHF: ezbHoch } : { USD: ezbHoch, GBP: 1 }) }));
  const s = { geprueftBis: { [p.paar]: tagX(55) }, signale: { [p.paar]: [] } }; fortschreiben(p, s, berichte, k, tagX(61), kurse); return s.signale[p.paar].map(x => x.dir).join();
};
assert.equal(eur(60001, -50000, 70000, 1.14), '-1'); assert.equal(eur(60000, -50000, 70000, 1.14), '');
assert.equal(eur(60001, -50000, 100000, 1.14), ''); assert.equal(eur(60001, -50000, 70000, 1.16), ''); assert.equal(eur(100001, -50000, 400000, 1.16), '-1'); assert.equal(eur(100000, -50000, 200000, 1.16), '');
assert.equal(eur(29999, -50000, 90000, 1.14), '-1'); assert.equal(eur(30000, -50000, 90000, 1.14), ''); assert.equal(eur(29999, -50000, 90000, 1.16), ''); assert.equal(eur(20000, -50000, 80000, 1.14), '');
assert.equal(eur(-60001, -70000, 50000, 1.14, drehe), '1'); assert.equal(eur(-150000, -250000, 50000, 1.14, drehe), ''); assert.equal(eur(-60000, -70000, 50000, 1.14, drehe), '');
assert.equal(lage(Array.from({ length: 200 }, (_, i) => ({ netto: i < 44 ? 1e6 : i === 199 ? 25 : i % 2 ? 0 : 100 }))), 25); assert.throws(() => lage([{ netto: 1 }]));
// andere Paare: dieselbe Regel mit umgerechneten Grenzen (GBP 28.000/47.000/37.000, CHF 15.000/25.000/20.000), USD vorn: COT und Lage gespiegelt
const gbp = (...a) => eur(...a, PAARE[1]), chf = (...a) => eur(...a, PAARE[3]);
assert.equal(gbp(28001, -20000, 30000, 1.14, kurve), '-1'); assert.equal(gbp(28000, -20000, 30000, 1.14, kurve), ''); assert.equal(gbp(47001, -20000, 400000, 1.16, kurve), '-1'); assert.equal(gbp(47000, -20000, 400000, 1.16, kurve), '');
assert.equal(gbp(100, -20000, 37001, 1.14, kurve), '-1'); assert.equal(gbp(100, -20000, 37000, 1.14, kurve), ''); assert.equal(gbp(-28001, -30000, 20000, 1.14, drehe), '1'); assert.equal(gbp(-28000, -30000, 20000, 1.14, drehe), '');
assert.equal(chf(-15001, -16000, 10000, 1.14, kurve), '-1'); assert.equal(chf(-15000, -16000, 10000, 1.14, kurve), ''); assert.equal(chf(-15001, -40000, 10000, 1.14, kurve), ''); assert.equal(chf(-100, -20001, 10000, 1.14, kurve), '-1');
assert.equal(chf(15001, -10000, 16000, 1.14, drehe), '1'); assert.equal(chf(15001, -10000, 90000, 1.14, drehe), ''); assert.equal(chf(15000, -10000, 16000, 1.14, drehe), '');
assert.equal(html.split('Update vom 26.12.2026').length, 2);
assert.equal(lauf(-90000).l.length, 1); // COT passt nicht zum RSI
assert.equal(lauf(110000, tagX(55), tagX(60)).l.length, 1); // Tag noch nicht fertig
assert.equal(lauf(110000, tagX(55), tagX(69), tagX(35)).l.length, 1); // Report zu alt
assert.equal(lauf(-90000, tagX(55), tagX(69), tagX(47), { ...PAARE[3], umgekehrt: true }).l.at(-1).dir, -1); // USD vorn: Vorzeichen gedreht
assert.equal(lauf(90000, tagX(55), tagX(69), tagX(47), PAARE[6], null).l.length, 1); // erstes Signal ohne Vorgaenger
assert.throws(() => lauf(110000, tagX(20)), /zu wenige/);
assert.deepEqual(tageskurse({ 'Time Series FX (Daily)': { '2026-12-27': { '2. high': '2', '3. low': '1', '4. close': '1' }, '2026-12-25': { '2. high': '1.2', '3. low': '1.0', '4. close': '1.1' }, '2026-12-24': { '2. high': '1.2', '3. low': '1.0', '4. close': '1.0' } } }).map(k => [k.datum, k.c]), [['2026-12-24', 1], ['2026-12-25', 1.1]]);
assert.throws(() => tageskurse({ Information: 'limit' })); assert.throws(() => tageskurse({ 'Time Series FX (Daily)': { '2026-12-24': { '2. high': '1', '3. low': '1.1', '4. close': '1' } } }));
const jung = Object.fromEntries(PAARE.map(p => [p.paar, new Date().toISOString().slice(0, 10)])), alt = Object.fromEntries(PAARE.map(p => [p.paar, '2026-01-02']));
assert.ok(html.includes('Neue kommen nicht automatisch dazu') && seite(cot, [ezb], [], { ...anfang, cotgrid: { ...anfang.cotgrid, geprueftBis: jung }, auto: true }).includes('kommen automatisch dazu') && seite(cot, [ezb], [], { ...anfang, cotgrid: { ...anfang.cotgrid, geprueftBis: alt }, auto: true }).includes('ist gerade ausgefallen'));
// CotGrid: eigene Ansicht, eigene Signale, nur EUR/USD
assert.deepEqual(anfang.cotgrid.signale['EUR/USD'].map(x => x.datum + x.dir).join(' '), '2003-12-17-1 2010-05-281 2011-04-08-1 2012-06-081 2013-02-01-1 2015-04-091 2018-01-16-1 2022-05-101 2025-06-27-1');
assert.equal(html.split('Die Analyse nach HRS gibt es nur für EUR/USD.').length, 7); assert.ok(html.includes('Signal vom 27.06.2025 bei') && html.includes('>Analyse nach HRS</button>') && html.includes('>Neutrale Analyse</button>') && !html.includes('Unsere Berechnung</button>') && html.includes('nächsten Prüfung'));
assert.ok(!html.includes('<td>17.12.2003') && !html.includes('"2003-12-17"') && html.includes('<td>28.05.2010') && html.includes('ein Sell vom 17.12.2003. Danach lief der Kurs bis zu 3.638 Pips')); // erstes Signal nur noch als Hinweis
const mitWerten = (r14, cot2) => seite(cot, [ezb], [], { ...anfang, cotgrid: { ...anfang.cotgrid, werte: { datum: '2026-12-30', r7: 20, r14, rw: 30, stoch: 10, cot: cot2, jahr: 0.9, macd: 0.0001 } } });
assert.ok(mitWerten(29.3, -5000).includes('<strong>2 von 4</strong>') && mitWerten(29.3, -5000).includes('handelt also weiter <strong>Sell</strong>') && mitWerten(41, -5000).includes('<strong>1 von 4</strong>') && mitWerten(29.3, -5000).includes('<td>−10,0 %</td><td>Nein</td>') && mitWerten(29.3, -5000).includes('<td>1,0 Pips</td><td><strong>Ja</strong></td>'));
const cg = (steigung, cotNeu, dir) => { // 400 Tage gleichmaessig, COT aendert sich in 13 Wochen um cotNeu
  const start = steigung > 0 ? 1 : 1.5, d = i => new Date(Date.parse(tagX(69)) - (400 - i) * 864e5).toISOString().slice(0, 10), v = Array.from({ length: 400 }, (_, i) => ({ datum: d(i), USD: start + steigung * i }));
  const k = v.filter(e => new Date(e.datum).getUTCDay() % 6).slice(-85).map(({ datum, USD: c }, i) => ({ datum, h: c + 0.0001, l: c - 0.0001, c: steigung < 0 && i > 80 ? c + 0.0005 * (i - 80) : c }));
  for (const x of k) { x.h = Math.max(x.h, x.c); }
  const r = Array.from({ length: 30 }, (_, i) => ({ datum: new Date(Date.parse(tagX(62)) - (29 - i) * 7 * 864e5).toISOString().slice(0, 10), netto: cotNeu / 13 * i }));
  const s = { geprueftBis: { 'EUR/USD': k.at(-3).datum }, woche: { nr: 0, c: k[0].c, auf: steigung > 0 ? 1 : 0, ab: steigung > 0 ? 0 : 1 }, signale: { 'EUR/USD': [{ datum: '2025-01-01', dir, kurs: 1, tief: ['2025-01-01', 0.1], hoch: ['2025-01-01', 9], bis: null }] } };
  cotgrid(s, r, k, '2099-01-01', v); const einmal = JSON.stringify(s); assert.equal(s.werte.datum, k.at(-1).datum);
  delete s.werte; cotgrid(s, r, k, '2099-01-01', v); assert.equal(JSON.stringify(s), einmal); // zweiter Lauf am selben Tag: Werte wieder da, sonst nichts veraendert
  return s.signale['EUR/USD'].slice(1).map(x => x.dir).join();
};
assert.equal(cg(0.0005, 13, 1), '-1'); assert.equal(cg(0.0005, -13, 1), ''); assert.equal(cg(0.0005, 13, -1), '');
assert.equal(cg(-0.0006, -30001, -1), '1'); assert.equal(cg(-0.0006, -29000, -1), ''); assert.equal(cg(-0.0003, -30001, -1), '');
// Warten auf den COT-Report: Winter- und Sommerzeit, danach und nachts nicht warten
assert.equal(pause(new Date('2026-12-30T17:47:00Z')), 158 * 60e3); assert.equal(pause(new Date('2027-07-07T17:47:00Z')), 98 * 60e3);
assert.equal(pause(new Date('2026-12-30T20:40:00Z')), 0); assert.equal(pause(new Date('2026-12-31T06:00:00Z')), 0);
assert.equal(stichtag('"EURO FX",261221,2026-12-21,099741,CME'), '2026-12-21'); assert.equal(aufSeite(html), '2026-01-09');
console.log('Alle Tests bestanden');
