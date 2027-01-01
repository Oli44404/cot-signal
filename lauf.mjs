// Infoseite Waehrungspaare: COT-Report (CFTC) + Tageskurs (EZB) + TradingView-Chart -> seite/index.html. Bewusst ohne Long/Sell-Signal.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// grenze: COT-Grundgrenze der Signalregel (siehe fortschreiben). 60.000 bei EUR/USD, sonst im Verhaeltnis der ueblichen COT-Groesse (90-%-Wert von |COT| 2003 bis 2026), auf 1.000 gerundet. kurs: aus den EZB-Kursen (Waehrung je Euro). umgekehrt: COT zaehlt die Waehrung, das Paar beginnt aber mit USD.
export const PAARE = [
  { paar: 'EUR/USD', code: '099741', name: 'Euro', kurs: e => e.USD, grenze: 60000 },
  { paar: 'GBP/USD', code: '096742', name: 'Britisches Pfund', kurs: e => e.USD / e.GBP, grenze: 28000 },
  { paar: 'USD/JPY', code: '097741', name: 'Japanischer Yen', kurs: e => e.JPY / e.USD, umgekehrt: true, pip: 0.01, grenze: 46000 },
  { paar: 'USD/CHF', code: '092741', name: 'Schweizer Franken', kurs: e => e.CHF / e.USD, umgekehrt: true, grenze: 15000 },
  { paar: 'USD/CAD', code: '090741', name: 'Kanadischer Dollar', kurs: e => e.CAD / e.USD, umgekehrt: true, grenze: 31000 },
  { paar: 'AUD/USD', code: '232741', name: 'Australischer Dollar', kurs: e => e.USD / e.AUD, grenze: 31000 },
  { paar: 'NZD/USD', code: '112741', name: 'Neuseeland-Dollar', kurs: e => e.USD / e.NZD, grenze: 11000 },
];
const WAEHRUNGEN = ['USD', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD'];

export function cotZeilen(csv) {
  const zeilen = csv.split(/\r?\n/);
  const feld = z => z.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.replace(/"/g, '').trim());
  const kopf = feld(zeilen[0]);
  const spalte = n => { const i = kopf.indexOf(n); if (i < 0) throw Error('COT-Spalte fehlt: ' + n); return i; };
  const code = spalte('CFTC Contract Market Code'), datum = spalte('As of Date in Form YYYY-MM-DD');
  const lang = spalte('Noncommercial Positions-Long (All)'), kurz = spalte('Noncommercial Positions-Short (All)');
  const codes = PAARE.map(p => p.code);
  return zeilen.filter(z => codes.some(c => z.includes(c))).map(feld).filter(f => codes.includes(f[code])).map(f => {
    const r = { code: f[code], datum: f[datum], long: Number(f[lang]), sell: Number(f[kurz]), netto: Number(f[lang]) - Number(f[kurz]) };
    if (!/^\d{4}-\d\d-\d\d$/.test(r.datum) || !Number.isFinite(r.netto)) throw Error('COT-Zeile unlesbar: ' + f.slice(0, 4));
    return r;
  });
}

export function ezbKurse(csv) { // Tage, an denen alle Waehrungen da sind
  const [kopf, ...zeilen] = csv.trim().split(/\r?\n/).map(z => z.split(','));
  const [w, d, v] = ['CURRENCY', 'TIME_PERIOD', 'OBS_VALUE'].map(n => { const i = kopf.indexOf(n); if (i < 0) throw Error('EZB-Spalte fehlt: ' + n); return i; });
  const tage = {};
  for (const z of zeilen) if (Number(z[v]) > 0) (tage[z[d]] ??= { datum: z[d] })[z[w]] = Number(z[v]);
  const alle = Object.values(tage).filter(t => WAEHRUNGEN.every(x => t[x])).sort((a, b) => a.datum < b.datum ? -1 : 1);
  if (!alle.length) throw Error('EZB-Kurse unvollstaendig');
  return alle;
}

// Seit Mitte Dezember 2026 gibt es zwei Reports je Woche, fuer die Signale zaehlt nur der mit Stand Mittwoch.
const wochenbericht = r => r.datum < '2026-12-14' || new Date(r.datum).getUTCDay() === 3;

// COT-Lage: wo der letzte Report zwischen Tief (0) und Hoch (100) der letzten 3 Jahre liegt
export function lage(berichte) {
  const f = berichte.slice(-156).map(r => r.netto), min = Math.min(...f), max = Math.max(...f);
  if (f.length < 150) throw Error('zu wenige COT-Reports fuer 3 Jahre');
  return max > min ? 100 * (f.at(-1) - min) / (max - min) : 50;
}

async function hole(url) {
  for (let v = 1; ; v++) {
    try {
      const a = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (a.status === 404) return null;
      if (!a.ok) throw Error('HTTP ' + a.status);
      return Buffer.from(await a.arrayBuffer());
    } catch (e) {
      if (v === 5) throw Error(`${url}: ${e.message} ${e.cause?.code ?? ''}`);
      await new Promise(r => setTimeout(r, 2000 * 2 ** v));
    }
  }
}

async function ladeCot() {
  const jahr = new Date().getUTCFullYear(), alle = [];
  let kopf;
  const zips = await Promise.all([3, 2, 1, 0].map(v => hole(`https://www.cftc.gov/files/dea/history/deacot${jahr - v}.zip`)));
  for (const zip of zips) {
    if (!zip) continue; // Anfang Januar gibt es die neue Jahresdatei noch nicht
    fs.writeFileSync('cot.zip', zip);
    const [prog, arg] = process.platform === 'win32' ? ['C:/Windows/System32/tar.exe', '-xOf'] : ['unzip', '-p'];
    const csv = execFileSync(prog, [arg, 'cot.zip'], { maxBuffer: 1e9 }).toString('latin1');
    kopf = csv.split(/\r?\n/, 1)[0];
    alle.push(...cotZeilen(csv));
  }
  try { // der neueste Report einzeln, falls die Jahresdatei hinterherhinkt: gleiche Spalten, aber ohne Kopfzeile
    const neu = cotZeilen(kopf + '\n' + (await hole('https://www.cftc.gov/dea/newcot/deafut.txt?t=' + Date.now())).toString('latin1'));
    alle.push(...neu.filter(r => !alle.some(a => a.code === r.code && a.datum === r.datum)));
  } catch (e) { console.log('::warning::Neuester COT-Report nicht einzeln lesbar: ' + e.message); }
  alle.sort((a, b) => a.datum < b.datum ? -1 : 1);
  const cot = Object.fromEntries(PAARE.map(p => [p.code, alle.filter(r => r.code === p.code)]));
  for (const p of PAARE) if (cot[p.code].length < 12) throw Error('Zu wenige COT-Reports fuer ' + p.paar);
  return cot;
}

async function ladeKurse() {
  const csv = await hole(`https://data-api.ecb.europa.eu/service/data/EXR/D.${WAEHRUNGEN.join('+')}.EUR.SP00.A?startPeriod=2003-01-01&detail=dataonly&format=csvdata`);
  if (!csv) throw Error('EZB liefert keine Kurse');
  return ezbKurse(csv.toString());
}

// 2-jaehrige Renditen: Bundesbank (Semikolon-CSV) und US-Finanzministerium, nur Tage mit beiden Werten
export function zinsZeilen(bund, usa) {
  const lies = (csv, trenner) => { const [k, ...z] = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(x => x.split(trenner).map(f => f.replace(/"/g, ''))); return [k, z]; };
  const spalte = (k, n) => { const i = k.indexOf(n); if (i < 0) throw Error('Zins-Spalte fehlt: ' + n); return i; };
  const [bk, bz] = lies(bund, ';'), [uk, uz] = lies(usa, ','), t = spalte(bk, 'TIME_PERIOD'), v = spalte(bk, 'OBS_VALUE'), d = spalte(uk, 'Date'), j = spalte(uk, '2 Yr');
  const us = new Map(uz.map(z => [z[d].replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2'), Number(z[j])]));
  return bz.map(z => ({ datum: z[t], de: Number(z[v]), us: us.get(z[t]) })).filter(z => z.de && z.us).map(z => ({ ...z, diff: z.de - z.us })).sort((a, b) => a.datum < b.datum ? -1 : 1);
}

async function ladeZinsen() { // nur ein Fruehzeichen: faellt die Quelle aus, erscheint der Rest der Seite trotzdem
  try {
    const jahr = new Date().getUTCFullYear(), usa = j => hole(`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${j}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${j}&page&_format=csv`);
    const bund = await hole('https://api.statistiken.bundesbank.de/rest/data/BBSIS/D.I.ZST.ZI.EUR.S1311.B.A604.R02XX.R.A.A._Z._Z.A?lastNObservations=40&format=sdmx_csv');
    const teile = await Promise.all([jahr - 1, jahr].map(usa));
    return teile.flatMap(u => u?.length ? zinsZeilen(bund.toString(), u.toString()) : []).slice(-11);
  } catch (e) { console.log('::warning::Zinsdifferenz fehlt: ' + e.message); return []; }
}

// Tageskurse mit Hoch und Tief fuer neue Signale. Ohne Schluessel oder bei Ausfall bleibt der alte Stand, der naechste Lauf holt alles nach.
export function tageskurse(json) {
  const reihe = json['Time Series FX (Daily)'];
  if (!reihe) throw Error('keine Kurse: ' + JSON.stringify(json).slice(0, 200));
  return Object.entries(reihe).map(([datum, x]) => {
    const k = { datum, h: Number(x['2. high']), l: Number(x['3. low']), c: Number(x['4. close']) };
    if (!/^\d{4}-\d\d-\d\d$/.test(datum) || !(k.l > 0 && k.l <= k.c && k.c <= k.h)) throw Error('Kurs unlesbar: ' + datum);
    return k;
  }).filter(k => new Date(k.datum).getUTCDay() % 6).sort((a, b) => a.datum < b.datum ? -1 : 1);
}

// Prueft jeden fertigen Tag seit der letzten Pruefung. Regel: COT, RSI 70/30, Marke alle 250 Pips, Sell und Long im Wechsel.
// COT am Beispiel EUR/USD: Long unter -60.000 im unteren Fuenftel der 3-Jahres-Lage. Sell ueber +100.000 oder am 12-Monats-Hoch der EZB-Kurse,
// wenn COT ab +60.000 im oberen Fuenftel liegt oder von ueber +80.000 (letzte 26 Reports) auf unter ein Drittel gefallen ist. Andere Paare: grenzen(p).
const grenzen = p => ({ g: p.grenze, sofort: Math.round(p.grenze / 600) * 1000, hoch: Math.round(p.grenze / 750) * 1000 });
export function fortschreiben(p, stand, reports, kurse, heute, verlauf) {
  const jahreshoch = d => {
    const von = new Date(Date.parse(d) - 365 * 864e5).toISOString().slice(0, 10), f = verlauf.filter(e => e.datum >= von && e.datum < d).map(p.kurs);
    if (f.length < 200) throw Error('zu wenige EZB-Kurse vor ' + d);
    return Math.max(...f);
  };
  const l = stand.signale[p.paar], { g, sofort, hoch } = grenzen(p), schritt = 250 * (p.pip ?? 0.0001), stellen = p.pip ? 3 : 5, tag = d => Date.parse(d) / 864e5;
  const berichte = reports.filter(wochenbericht).map(r => ({ datum: r.datum, netto: p.umgekehrt ? -r.netto : r.netto, ab: tag(r.datum) + 7 - new Date(r.datum).getUTCDay() })); // gilt ab dem Sonntag nach dem Stichtag
  let auf = 0, ab = 0;
  kurse.forEach((k, i) => { // RSI(14) nach Wilder
    if (i) { const x = k.c - kurse[i - 1].c, n = Math.min(i, 14); auf += (Math.max(x, 0) - auf) / n; ab += (Math.max(-x, 0) - ab) / n; }
    if (k.datum <= stand.geprueftBis[p.paar] || k.datum >= heute) return; // der heutige Tag ist noch nicht fertig
    if (i < 50) throw Error('zu wenige Kurse vor ' + k.datum);
    const offen = l.at(-1), rsi = 100 * auf / (auf + ab), n = berichte.findLastIndex(r => r.ab <= tag(k.datum)), r = berichte[n], marke = Math.floor(k.h / schritt + 1e-9) * schritt;
    if (offen && k.l < offen.tief[1]) offen.tief = [k.datum, k.l];
    if (offen && k.h > offen.hoch[1]) offen.hoch = [k.datum, k.h];
    stand.geprueftBis[p.paar] = k.datum;
    if (!r || tag(k.datum) - tag(r.datum) > 28 || marke < k.l - 1e-9) return;
    const netto = r.netto, fuenftel = () => lage(berichte.slice(0, n + 1));
    const gefallen = () => { const max = Math.max(...berichte.slice(Math.max(0, n - 25), n + 1).map(r => r.netto)); return max > hoch && netto < max / 3; };
    const sell = () => netto > sofort || (netto > g && fuenftel() >= 80 || gefallen()) && k.h >= jahreshoch(k.datum), long = () => netto < -g && fuenftel() <= 20;
    const dir = rsi > 70 && sell() ? -1 : rsi < 30 && long() ? 1 : 0;
    if (!dir || dir === offen?.dir) return;
    if (offen) offen.bis = k.datum;
    l.push({ datum: k.datum, dir, kurs: k.c, rsi: +rsi.toFixed(1), netto: p.umgekehrt ? -netto : netto, marke: +marke.toFixed(stellen), tief: [k.datum, k.l], hoch: [k.datum, k.h], bis: null });
    console.log('Neues Signal', p.paar, l.at(-1));
  });
}

// Regel von CotGrid (MetaTrader 5, nur EUR/USD) nachgerechnet, damit die Seite dieselbe Richtung zeigt. Fuer Wochen-RSI und Jahresvergleich reichen die geladenen Tage nicht: der RSI wird in stand.woche fortgefuehrt, fuers Vorjahr zaehlt der EZB-Kurs.
const BEDINGUNGEN = [ // Richtung, Regel, Wert zum Anzeigen, erfuellt?
  [-1, 'RSI(7) am Tag ab 80', w => komma(w.r7, 1), w => w.r7 >= 80],
  [-1, 'RSI(14) in der Woche ab 65', w => komma(w.rw, 1), w => w.rw >= 65],
  [-1, 'Stochastik (14, 3) ab 90', w => komma(w.stoch, 1), w => w.stoch >= 90],
  [-1, 'COT nicht niedriger als vor 13 Wochen', w => plus(w.cot), w => w.cot >= 0],
  [1, 'RSI(14) am Tag bis 40', w => komma(w.r14, 1), w => w.r14 <= 40],
  [1, 'Kurs mindestens 12 % tiefer als vor einem Jahr', w => prozent(100 * (w.jahr - 1)), w => w.jahr <= 0.88],
  [1, 'MACD-Histogramm über 0', w => komma(w.macd * 1e4, 1).replace('-', '−') + ' Pips', w => w.macd > 0],
  [1, 'COT in 13 Wochen um mindestens 30.000 gefallen', w => plus(w.cot), w => w.cot <= -30000],
];
const erfuellt = (w, dir) => BEDINGUNGEN.filter(b => b[0] === dir && b[3](w)).length;
function rsiReihe(c, n) {
  let auf = 0, ab = 0;
  return c.map((k, i) => { if (i) { const x = k - c[i - 1], m = Math.min(i, n); auf += (Math.max(x, 0) - auf) / m; ab += (Math.max(-x, 0) - ab) / m; } return 100 * auf / (auf + ab); });
}
export function cotgrid(stand, reports, kurse, heute, verlauf) {
  const paar = 'EUR/USD', l = stand.signale[paar], c = kurse.map(k => k.c), r7 = rsiReihe(c, 7), r14 = rsiReihe(c, 14), tag = d => Date.parse(d) / 864e5;
  const berichte = reports.filter(wochenbericht).map(r => ({ ...r, ab: tag(r.datum) + 7 - new Date(r.datum).getUTCDay() }));
  const wochenschluss = (c, nr) => { const x = c - stand.woche.c; stand.woche = { nr, c, auf: stand.woche.auf + (Math.max(x, 0) - stand.woche.auf) / 14, ab: stand.woche.ab + (Math.max(-x, 0) - stand.woche.ab) / 14 }; };
  let e12 = c[0], e26 = c[0], sg = 0;
  kurse.forEach((k, i) => {
    e12 += (k.c - e12) * 2 / 13; e26 += (k.c - e26) * 2 / 27; sg += (e12 - e26 - sg) * 2 / 10;
    if (k.datum < stand.geprueftBis[paar] || k.datum >= heute) return;
    if (i < 50) throw Error('zu wenige Kurse vor ' + k.datum);
    const offen = l.at(-1), schon = k.datum === stand.geprueftBis[paar]; // schon geprueft: nur die Werte fuer die Anzeige
    if (k.l < offen.tief[1]) offen.tief = [k.datum, k.l];
    if (k.h > offen.hoch[1]) offen.hoch = [k.datum, k.h];
    stand.geprueftBis[paar] = k.datum;
    const w = woche(k.datum), davor = woche(kurse[i - 1].datum), danach = kurse[i + 1] ? woche(kurse[i + 1].datum) : w + (new Date(k.datum).getUTCDay() === 5);
    if (davor < w && davor > stand.woche.nr) wochenschluss(c[i - 1], davor); // Freitag fehlte
    if (danach > w && w > stand.woche.nr) wochenschluss(k.c, w);
    const n = berichte.findLastIndex(r => r.ab <= tag(k.datum));
    if (n < 13 || tag(k.datum) - tag(berichte[n].datum) > 28) return;
    const stoch = [0, 1, 2].reduce((a, v) => { const f = kurse.slice(i - v - 13, i - v + 1), hh = Math.max(...f.map(x => x.h)), ll = Math.min(...f.map(x => x.l)); return a + 100 * (c[i - v] - ll) / (hh - ll) / 3; }, 0);
    const vorjahr = verlauf.findLast(e => tag(e.datum) <= tag(k.datum) - 353)?.USD; // 252 Handelstage
    if (!vorjahr) throw Error('zu wenige EZB-Kurse vor ' + k.datum);
    const w14 = stand.woche, werte = { datum: k.datum, r7: r7[i], r14: r14[i], rw: 100 * w14.auf / (w14.auf + w14.ab), stoch, cot: berichte[n].netto - berichte[n - 13].netto, jahr: k.c / vorjahr, macd: e12 - e26 - sg };
    stand.werte = werte;
    const dir = erfuellt(werte, -1) === 4 ? -1 : erfuellt(werte, 1) === 4 ? 1 : 0;
    if (schon || !dir || dir === offen.dir) return;
    offen.bis = k.datum;
    l.push({ datum: k.datum, dir, kurs: k.c, tief: [k.datum, k.l], hoch: [k.datum, k.h], bis: null });
    console.log('CotGrid: neues Signal', l.at(-1));
  });
}

async function neueSignale(stand, cot, verlauf, schluessel) {
  const heute = new Date().toISOString().slice(0, 10), gestern = new Date(Date.now() - 864e5);
  while (gestern.getUTCDay() % 6 === 0) gestern.setUTCDate(gestern.getUTCDate() - 1); // letzter fertiger Werktag
  for (const p of PAARE) if (stand.geprueftBis[p.paar] < gestern.toISOString().slice(0, 10) || p.paar === 'EUR/USD' && (stand.cotgrid.geprueftBis[p.paar] < gestern.toISOString().slice(0, 10) || !stand.cotgrid.werte) || !stand.rsi?.[p.paar]) {
    try {
      const [von, nach] = p.paar.split('/'), a = await fetch(`https://www.alphavantage.co/query?function=FX_DAILY&from_symbol=${von}&to_symbol=${nach}&apikey=${schluessel}`, { signal: AbortSignal.timeout(60000) });
      const kurse = tageskurse(await a.json()), fertig = kurse.filter(k => k.datum < heute);
      (stand.rsi ??= {})[p.paar] = { datum: fertig.at(-1).datum, wert: rsiReihe(fertig.map(k => k.c), 14).at(-1) };
      if (p.paar === 'EUR/USD') try { cotgrid(stand.cotgrid, cot[p.code], kurse, heute, verlauf); } catch (e) { console.log('::warning::CotGrid nicht geprueft: ' + e.message); }
      fortschreiben(p, stand, cot[p.code], kurse, heute, verlauf);
    } catch (e) { console.log(`::warning::${p.paar} nicht geprueft: ${e.message.replaceAll(schluessel, '***')}`); }
    await new Promise(r => setTimeout(r, 13000)); // kostenlos sind nur wenige Abrufe je Minute erlaubt
  }
}

// ---------- Seite ----------
const de = d => d.split('-').reverse().join('.'), zahl = x => (x < 0 ? '−' : '') + Math.abs(Math.round(x)).toLocaleString('de-DE');
const komma = (x, n) => x.toFixed(n).replace('.', ',');
const plus = x => (x > 0 ? '+' : '') + zahl(x), prozent = x => (x > 0 ? '+' : '') + komma(x, 1).replace('-', '−') + ' %';
const tabelle = (kopf, zeilen) => `<div class="breit"><table><thead><tr>${kopf.map(k => `<th scope="col">${k}</th>`).join('')}</tr></thead><tbody>${zeilen.map(z => `<tr>${z.map(f => `<td>${f}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

// Ausgangsstand 2003 bis 24.12.2026 (wechsel.mjs). Der laufende Stand liegt in seite/signale.json.
const ANFANG = JSON.parse(fs.readFileSync(new URL('wechsel.json', import.meta.url)));

// Laufende Phase: neues Tief oder Hoch seit der letzten Pruefung aus den EZB-Tageskursen nachtragen
export function nachgetragen(stand, p, verlauf) {
  return stand.signale[p.paar].map(x => {
    if (x.bis) return x;
    const neu = { ...x };
    for (const e of verlauf) if (e.datum > stand.geprueftBis[p.paar]) { const k = p.kurs(e); if (k < neu.tief[1]) neu.tief = [e.datum, k, true]; if (k > neu.hoch[1]) neu.hoch = [e.datum, k, true]; }
    return neu;
  });
}

// Auf Wunsch nicht gezeigt: das erste Signal (Sell vom 17.12.2003). Im Stand bleibt es, die Regel rechnet unveraendert.
const WEG = '2003-12-17', gezeigt = (stand, verlauf) => nachgetragen(stand.cotgrid, PAARE[0], verlauf).filter(x => x.datum !== WEG);

const pruefhinweis = (stand, bis) => `Signale geprüft bis ${de(bis)}. ${!stand.auto ? 'Neue kommen nicht automatisch dazu.' : Date.now() - Date.parse(bis) > 6 * 864e5 ? '<strong>Achtung: Die automatische Prüfung ist gerade ausgefallen.</strong>' : 'Neue Signale kommen automatisch dazu, meist am nächsten Morgen.'}`;
const gegen = (x, p) => Math.round((x.dir > 0 ? x.kurs - x.tief[1] : x.hoch[1] - x.kurs) / (p.pip ?? 0.0001)), schlimmstes = (l, p) => l.reduce((a, b) => gegen(b, p) > gegen(a, p) ? b : a);
const richtung = x => x.dir > 0 ? '<span class="long">▲</span> Long' : '<span class="sell">▼</span> Sell';
const warnung = (l, p) => { const x = schlimmstes(l, p); return `<p class="warn"><strong>Kein genauer Wendepunkt:</strong> Nach dem ${x.dir > 0 ? 'Long' : 'Sell'} vom ${de(x.datum)} lief der Kurs bis zu ${zahl(gegen(x, p))} Pips in die falsche Richtung.</p>`; };
function signalbild(l, p) { // Chart und Tabelle, gleich in beiden Ansichten
  const n = p.pip ? 2 : 4, punkt = ([d, k, ezb]) => `${de(d)}<br>${komma(k, n)}${ezb ? '*' : ''}`;
  return `<p class="legende"><span class="long">▲</span> Long &nbsp; <span class="sell">▼</span> Sell &nbsp; ○ Tief oder Hoch bis zum nächsten Signal</p>
<div class="verlauf"></div>
${tabelle(['Datum', 'Signal', 'Kurs', 'Tiefpunkt danach', 'Hochpunkt danach'], [...l].reverse().map(x => [de(x.datum), richtung(x), komma(x.kurs, n), punkt(x.tief), punkt(x.hoch)]))}`;
}

// Ansicht "Analyse nach HRS": Einstellungen wie in CotGrid.mq5, Variante 1
function cotgridteil(verlauf, stand) {
  const p = PAARE[0], l = gezeigt(stand, verlauf), weg = stand.cotgrid.signale[p.paar].find(s => s.datum === WEG), x = l.at(-1), w = stand.cotgrid.werte, name = d => d > 0 ? 'Long' : 'Sell';
  return `<section data-paar="${p.paar}">
<h2>Analyse nach HRS: ${p.paar}</h2>
<p>Nach diesen Regeln handelt das Programm CotGrid in MetaTrader 5 von selbst, auf einem <strong>Demokonto</strong>.</p>
<p>Richtung jetzt: <span class="gross">${richtung(x)}</span><br>Signal vom ${de(x.datum)} bei ${komma(x.kurs, 4)}. EZB-Kurs vom ${de(verlauf.at(-1).datum)}: ${komma(p.kurs(verlauf.at(-1)), 4)}, das sind ${zahl(Math.abs(p.kurs(verlauf.at(-1)) - x.kurs) * 1e4)} Pips in die ${(p.kurs(verlauf.at(-1)) - x.kurs) * x.dir >= 0 ? 'richtige' : 'falsche'} Richtung.</p>
<h3>Die Parameter nach HRS heute</h3>
${w ? `<p>Für einen Wechsel auf ${name(-x.dir)} sind <strong>${erfuellt(w, -x.dir)} von 4</strong> Bedingungen erfüllt. ${erfuellt(w, -x.dir) === 4 ? 'Damit dreht die Richtung.' : `Es müssen alle vier am selben Tag sein. Das Programm handelt also weiter <strong>${name(x.dir)}</strong>.`}</p>
${tabelle(['Für', 'Bedingung', 'Jetzt', 'Erfüllt'], [-x.dir, x.dir].flatMap(d => BEDINGUNGEN.filter(b => b[0] === d).map(b => [richtung({ dir: d }), b[1], b[2](w), b[3](w) ? '<strong>Ja</strong>' : 'Nein'])))}
<p><small>Stand: Tagesschluss vom ${de(w.datum)}. Der Wochen-RSI zählt nur fertige Wochen, der COT nur Reports mit Stand Mittwoch. Die Bedingungen für ${name(x.dir)} mussten nur am Tag des Signals erfüllt sein, nicht jeden Tag.</small></p>` : '<p>Die Werte kommen mit der nächsten Prüfung.</p>'}
<h3>So handelt das Programm</h3>
${tabelle(['Einstellung', 'So macht es das Programm'], [
    ['Trades', x.dir > 0 ? 'Nur Long, bis ein Sell-Signal kommt' : 'Nur Sell, bis ein Long-Signal kommt'],
    ['Größe', '0,1 Lot je Trade'],
    ['Abstand', 'Alle 9,4 Pips ein Trade'],
    ['Take Profit', '9,4 Pips bei jedem Trade'],
    ['Stop Loss', 'Keiner. Bei einem langen Lauf in die falsche Richtung wächst das Minus.'],
    ['Grenze', 'Höchstens 15 Stufen gegen die Richtung'],
    ['Neues Signal', 'Neue Trades in die neue Richtung. Alte Trades bleiben bis zu ihrem Take Profit offen.']])}
<h3>Signale nach HRS seit 2010</h3>
${signalbild(l, p)}
<p>Regel: Alle Bedingungen einer Seite müssen am selben Tag erfüllt sein. Danach zählt erst wieder die andere Richtung.${l.some(s => s.tief[2] || s.hoch[2]) ? ' * EZB-Tageskurs.' : ''}</p>
${warnung(l, p)}
${weg ? `<p>Nicht gezeigt: das erste Signal der Regel, ein Sell vom ${de(weg.datum)}. Danach lief der Kurs bis zu ${zahl(gegen(weg, p))} Pips in die falsche Richtung.</p>` : ''}
<p>Diese Regel wurde nachträglich an den alten Kursen ausgesucht. Ob sie in Zukunft passt, ist offen.</p>
<p>Die Seite rechnet die Regel selbst nach und ist nicht mit dem Demokonto verbunden. Offene Trades und Gewinn stehen in der MetaTrader-App. ${pruefhinweis({ auto: stand.auto }, stand.cotgrid.geprueftBis[p.paar])}</p>
</section>
${PAARE.slice(1).map(q => `<section data-paar="${q.paar}" hidden><h2>Analyse nach HRS: ${q.paar}</h2><p>Die Analyse nach HRS gibt es nur für EUR/USD. Für ${q.paar} gibt es nur die neutrale Analyse.</p></section>`).join('\n')}`;
}

const EUR_TEIL = zinsen => `<h3>Zinsdifferenz (DE02Y − US02Y)</h3>
<p>Der Zinsunterschied zwischen 2-jährigen deutschen und US-Staatsanleihen läuft dem EUR/USD oft einige Handelstage voraus. Dreht die Linie, kann das ein Frühzeichen sein.</p>
${zinsen.length > 1 ? tabelle(['Tag', 'Deutschland', 'USA', 'Differenz', 'zum Vortag'], zinsen.slice(1).map((z, i) => { const v = Math.round((z.diff - zinsen[i].diff) * 100) / 100; return [de(z.datum), komma(z.de, 2) + ' %', komma(z.us, 2) + ' %', '<strong>' + komma(z.diff, 2).replace('-', '−') + '</strong>', v > 0 ? 'steigt (+' + komma(v, 2) + ')' : v < 0 ? 'fällt (−' + komma(-v, 2) + ')' : 'gleich']; }).reverse()) : '<p>Die Zinsdaten sind gerade nicht abrufbar.</p>'}
`;

// COT-Report ueber den Ansichten: Long, Sell und Netto der grossen Spekulanten ("Non-Commercial" im CFTC-Report)
function cotteil(p, reports) {
  const r = reports.at(-1), l = reports.slice(-7);
  return `<section data-paar="${p.paar}"${p.paar === 'EUR/USD' ? '' : ' hidden'}>
<h2>COT-Report: ${p.name}</h2>
<p>Große Spekulanten, Stand ${de(r.datum)}:<br><span class="gross">${r.netto < 0 ? '<span class="sell">▼</span> Netto Sell' : '<span class="long">▲</span> Netto Long'}: ${zahl(Math.abs(r.netto))}</span> Kontrakte</p>
${tabelle(['Stand', 'Long', 'Sell', 'Netto', 'Änderung'], l.slice(1).map((x, i) => [de(x.datum), zahl(x.long), zahl(x.sell), `<strong>${plus(x.netto)}</strong>`, plus(x.netto - l[i].netto)]).reverse())}
<p><small>Netto = Long minus Sell. Minus heißt: Die großen Spekulanten halten mehr Sell als Long. Änderung: Netto gegenüber dem Report davor.${p.umgekehrt ? ` Die Zahlen gelten für die Währung ${p.name}, nicht für den US-Dollar.` : ''} Im <a href="https://www.cftc.gov/dea/futures/deacmesf.htm" rel="noopener" target="_blank">Original-Report der CFTC</a> heißen sie „Non-Commercial“.</small></p>
</section>`;
}
// Ansicht "Neutrale Analyse": nur uebliche Masse (Trend, COT, RSI, fruehere Hochs und Tiefs), keine eigenen Grenzen. Alles in Richtung des Paars, bei USD vorn also gedreht.
export function marken(p, verlauf) { // je drei Marken ueber und unter dem Kurs, hoechste zuerst
  const pip = p.pip ?? 0.0001, k = verlauf.map(p.kurs), jetzt = k.at(-1), rund = 500 * pip, u = Math.ceil(jetzt / rund - 1e-9) - 1, o = Math.floor(jetzt / rund + 1e-9) + 1;
  const alle = [[u * rund, 'runde Marke'], [(u - 1) * rund, 'runde Marke'], [o * rund, 'runde Marke'], ...[20, 50, 200].map(t => [k.slice(-t).reduce((a, b) => a + b) / t, `Durchschnitt der letzten ${t} Tage`])];
  for (let i = Math.max(20, k.length - 1040); i < k.length - 20; i++) { // Wendepunkte der letzten 4 Jahre: tiefster oder hoechster Kurs in 20 Tagen davor und danach
    const f = k.slice(i - 20, i + 21);
    if (k[i] < jetzt && k[i] === Math.min(...f)) alle.push([k[i], 'Tief vom ' + de(verlauf[i].datum)]);
    if (k[i] > jetzt && k[i] === Math.max(...f)) alle.push([k[i], 'Hoch vom ' + de(verlauf[i].datum)]);
  }
  const nahe = seite => alle.filter(m => (m[0] - jetzt) * seite > pip).sort((a, b) => (a[0] - b[0]) * seite).reduce((l, m) => { // liegen zwei fast gleich, zaehlt die naehere, eine runde Marke geht vor
    const i = l.findIndex(x => Math.abs(x[0] - m[0]) < 40 * pip);
    if (i < 0) return l.length < 3 ? [...l, m] : l;
    return m[1] === 'runde Marke' ? l.with(i, [m[0], 'runde Marke, dicht daneben: ' + l[i][1]]) : l;
  }, []);
  return [...nahe(1).reverse(), [jetzt, null], ...nahe(-1)];
}
export function neutral(p, reports, verlauf, zinsen, rsi) {
  const anfang = `<section data-paar="${p.paar}"${p.paar === 'EUR/USD' ? '' : ' hidden'}>\n<h2>Neutrale Analyse: ${p.paar}</h2>\n`;
  if (verlauf.length < 250 || reports.length < 150) return anfang + '<p>Dafür sind gerade zu wenige Daten da.</p></section>';
  const n = p.pip ? 2 : 4, pip = p.pip ?? 0.0001, v = p.umgekehrt ? -1 : 1, k = verlauf.map(p.kurs), jetzt = k.at(-1), tag = verlauf.at(-1).datum, r = reports.at(-1), davor = reports.at(-2);
  const mittel = t => k.slice(-t).reduce((a, b) => a + b) / t, trend = jetzt < mittel(50) && jetzt < mittel(200) ? -1 : jetzt > mittel(50) && jetzt > mittel(200) ? 1 : 0;
  const spek = Math.sign(r.netto) * v, wohin = d => d > 0 ? 'steigenden' : 'fallenden', l = lage(reports), index = v > 0 ? l : 100 - l, schub = (r.netto - davor.netto) * v;
  const seit = d => { const i = k.slice(0, -1).findLastIndex(x => (x - jetzt) * d >= 0), wort = d < 0 ? 'tief' : 'hoch'; return i < 0 ? ` So ${wort} war der Kurs seit 2003 noch nie.` : Date.parse(tag) - Date.parse(verlauf[i].datum) > 90 * 864e5 ? ` So ${wort} war er zuletzt am ${de(verlauf[i].datum)}.` : ''; };
  const zeit = t => prozent(100 * (jetzt / k.at(-1 - t) - 1)), ja = x => x ? '<strong>Ja</strong>' : 'Noch nicht', f = k.slice(-60), extrem = trend < 0 ? Math.min(...f) : Math.max(...f);
  return `${anfang}<p>Diese Analyse benutzt <strong>keine Parameter von uns</strong>, nur Kurs, COT-Report und übliche Maße.</p>
<p><span class="gross">${trend < 0 ? 'Abwärtstrend' : trend > 0 ? 'Aufwärtstrend' : 'Kein klarer Trend'}</span><br>${!spek ? 'Bei den großen Spekulanten sind Long und Sell gleich stark.' : `Die großen Spekulanten setzen mehrheitlich auf einen ${wohin(spek)} Kurs${!trend ? '' : spek === trend ? ', also in dieselbe Richtung wie der Trend' : ', also gegen den Trend'}.`}</p>
<ul><li><strong>Kurs:</strong> ${komma(jetzt, n)} (EZB, ${de(tag)}). In 20 Handelstagen ${zeit(20)}, in 60 Handelstagen ${zeit(60)}.${seit(-1)}${seit(1)}</li>
<li><strong>Trend:</strong> Der Kurs liegt ${jetzt < mittel(50) ? 'unter' : 'über'} dem Durchschnitt der letzten 50 Tage (${komma(mittel(50), n)}) und ${jetzt < mittel(200) ? 'unter' : 'über'} dem der letzten 200 Tage (${komma(mittel(200), n)}).</li>
<li><strong>Große Spekulanten:</strong> Netto ${zahl(Math.abs(r.netto))} Kontrakte ${r.netto < 0 ? 'Sell' : 'Long'}${p.umgekehrt ? ` (Währung: ${p.name})` : ''}, Stand ${de(r.datum)}. Seit dem Report davor: Long ${plus(r.long - davor.long)}, Sell ${plus(r.sell - davor.sell)}.</li>
<li><strong>Gegenrisiko:</strong> Der COT-Index steht bei ${Math.round(index)}. 0 heißt: in 3 Jahren nie stärker auf fallend gesetzt, 100: nie stärker auf steigend. ${index <= 20 ? 'Das ist fast am unteren Ende. Wenn viele gleichzeitig aussteigen, kann der Kurs schnell steigen.' : index >= 80 ? 'Das ist fast am oberen Ende. Wenn viele gleichzeitig aussteigen, kann der Kurs schnell fallen.' : index <= 30 || index >= 70 ? 'Das ist noch kein Extrem, aber nicht mehr weit davon weg.' : 'Das ist kein Extrem.'}</li>${!rsi ? '' : `
<li><strong>RSI (14 Tage):</strong> ${komma(rsi.wert, 0)} am ${de(rsi.datum)}, ${rsi.wert < 30 ? 'also überverkauft. Eine Erholung ist möglich, der Trend kann aber trotzdem weiterlaufen' : rsi.wert > 70 ? 'also überkauft. Ein Rücksetzer ist möglich, der Trend kann aber trotzdem weiterlaufen' : 'also weder überkauft noch überverkauft'}. Der aktuelle Wert steht oben im Live-Chart.</li>`}</ul>
<h3>Wo könnte der Kurs drehen?</h3>
${tabelle(['Marke', 'Bedeutung', 'Abstand'], marken(p, verlauf).map(([m, text]) => text ? [komma(m, n), text, zahl(Math.abs(m - jetzt) / pip) + ' Pips ' + (m > jetzt ? 'höher' : 'tiefer')] : [`<strong>${komma(m, n)}</strong>`, '<strong>Kurs jetzt</strong>', '']))}
<p><small>Runde Marken sowie frühere Hochs und Tiefs der letzten 4 Jahre (EZB-Tageskurse). Dort kann der Kurs drehen, er muss es aber nicht.</small></p>
${trend ? `<h3>Gibt es schon Zeichen für ${trend < 0 ? 'einen Boden' : 'ein Hoch'}?</h3>
${tabelle(['Zeichen', 'Schon da?'], [
    [`Seit 20 Handelstagen kein neues ${trend < 0 ? 'Tief' : 'Hoch'}`, ja(!k.slice(-20).includes(extrem))],
    [`Kurs ${trend < 0 ? 'über' : 'unter'} dem Durchschnitt der letzten 20 Tage (${komma(mittel(20), n)})`, ja((jetzt - mittel(20)) * trend < 0)],
    [`Große Spekulanten setzen weniger auf einen ${wohin(trend)} Kurs als im Report davor`, ja(schub * trend < 0)]])}` : ''}
${p.paar === 'EUR/USD' ? EUR_TEIL(zinsen) : ''}<p><small>Der Text entsteht bei jeder Aktualisierung automatisch aus den Zahlen. Nachrichten und Meinungen von Analysten sind nicht dabei. Der COT-Report ist immer einige Tage alt. Keine Anlageberatung.</small></p>
</section>`;
}

const UPDATE = `<details><summary><strong>Update vom 01.01.2027:</strong> Neuer Name, ein Signal weniger</summary><ul>
<li>„Analyse mit CotGrid“ heißt jetzt „Analyse nach HRS“. Regeln und Werte sind gleich geblieben.</li>
<li>Das erste Signal, der falsche Sell vom 17.12.2003, wird in Chart und Tabelle nicht mehr gezeigt.</li></ul></details>
<details><summary><strong>Update vom 31.12.2026:</strong> Zwei Analysen</summary><ul>
<li>„Analyse mit CotGrid“ zeigt jetzt jeden Parameter mit dem Wert von heute. So sieht man, wie weit ein Wechsel der Richtung noch weg ist.</li>
<li>„Neutrale Analyse“ ist neu und benutzt keine Parameter von uns: Trend, große Spekulanten, wichtige Marken und Zeichen für einen Boden.</li>
<li>Die frühere Ansicht „Unsere Berechnung“ mit den eigenen Long- und Sell-Signalen wird nicht mehr gezeigt.</li></ul></details>
<details><summary><strong>Update vom 30.12.2026:</strong> COT-Report sichtbar und schneller</summary><ul>
<li>Neu unter dem Live-Chart: der COT-Report mit Long, Sell und Netto der großen Spekulanten, dazu die letzten sechs Reports. Das gibt es für alle sieben Paare.</li>
<li>Neue COT-Daten stehen jetzt meist wenige Minuten nach der Veröffentlichung auf der Seite, also gegen 21:30 bis 22:00 Uhr. Vorher war es oft erst nach Mitternacht.</li></ul></details>
<details><summary><strong>Update vom 28.12.2026:</strong> Zwei Ansichten zum Wischen</summary><ul>
<li>Unter dem Live-Chart gibt es jetzt zwei Ansichten: „So handelt CotGrid“ und „Unsere Berechnung“. Zum Wechseln zur Seite wischen oder oben auf den Namen tippen.</li>
<li>Beide haben verschiedene Regeln. Deshalb kann die eine Sell zeigen und die andere Long.</li></ul></details>
<details><summary><strong>Update vom 26.12.2026:</strong> Was ist neu?</summary><ul>
<li>Neu ist die Tabelle mit allen Signalen seit 2003: Datum, Kurs, Tiefpunkt und Hochpunkt danach.</li>
<li>Die Signale sind in einem eigenen Chart unter dem Live-Chart eingezeichnet.</li>
<li>Sell und Long wechseln sich immer ab. 300 Pips Gewinn sind keine Bedingung mehr.</li>
<li>EUR/USD hat eine neue COT-Regel: Signale sind schon ab ±60.000 möglich, aber nur, wenn der COT auch im Vergleich zu den letzten 3 Jahren sehr hoch oder sehr niedrig ist. Die genaue Regel steht unter der Tabelle.</li>
<li>Neu bei EUR/USD sind zum Beispiel das Sell vom 27.04.2011 und das Long vom 14.01.2015. Das letzte Long ist vom 05.10.2026.</li>
<li>Das Sell vom 28.09.2007 kommt bei EUR/USD jetzt später: am 27.02.2008 bei 1,5118 statt 1,4270.</li>
<li>Diese Regel gilt jetzt für alle sieben Paare. Die Grenzen sind an die Größe des jeweiligen Marktes angepasst, zum Beispiel ±28.000 bei GBP/USD und ±15.000 bei USD/CHF.</li>
<li>Dadurch haben sich bei allen Paaren außer EUR/USD die Signale geändert. USD/CHF und NZD/USD haben zum ersten Mal welche.</li></ul></details>`;

const woche = d => Math.floor((Date.parse(d) / 864e5 + 3) / 7);
export function seite(cot, verlauf, zinsen = [], stand = ANFANG) {
  const ezb = verlauf.at(-1), wochen = verlauf.filter((e, i) => i === verlauf.length - 1 || woche(e.datum) !== woche(verlauf[i + 1].datum)); // letzter Kurs je Woche
  const daten = { tage: wochen.map(e => Date.parse(e.datum) / 864e5), paare: Object.fromEntries(PAARE.map(p => [p.paar, { n: p.pip ? 2 : 4, kurse: wochen.map(e => +p.kurs(e).toFixed(p.pip ? 2 : 4)) }])), cotgrid: gezeigt(stand, verlauf) };
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="apple-mobile-web-app-title" content="Forex Info"><title>Forex Info</title><style>
:root{color-scheme:light dark}body{font:18px/1.5 system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:1.25rem}
h2{margin-top:2.5rem}.gross{font-size:1.6rem;font-weight:700;font-variant-numeric:tabular-nums}.breit{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.5rem .75rem .5rem 0;border-bottom:1px solid #8886}
select{font:inherit;font-weight:700;padding:.5rem .75rem;min-height:2.75rem}details{margin-bottom:1rem}summary{cursor:pointer;padding:.5rem 0}#chart{height:36rem;margin-top:1rem}#chart>*{height:100%}
:root{--long:#257de0;--sell:#f47230;--linie:#666;--gitter:#e7e7e7}@media(prefers-color-scheme:dark){:root{--long:#338ced;--sell:#e76624;--linie:#9c9c9c;--gitter:#303030}}
.long{color:var(--long)}.sell{color:var(--sell)}.legende{margin-bottom:.25rem}.verlauf{height:26rem;margin-bottom:1rem}.verlauf svg{display:block;touch-action:pan-y}.verlauf text{font-size:14px;fill:CanvasText}
.tabs{display:flex;gap:.5rem;margin-top:2rem}.tabs button{flex:1;font:inherit;font-weight:700;min-height:2.75rem;padding:.5rem;border:2px solid #8886;border-radius:.5rem;background:none;color:inherit;cursor:pointer}.tabs [aria-pressed=true]{border-color:var(--long);background:color-mix(in srgb,var(--long) 18%,transparent)}
#ansichten{display:flex;align-items:flex-start;gap:1.25rem;overflow:auto hidden;scroll-snap-type:x mandatory;scrollbar-width:none}#ansichten::-webkit-scrollbar{display:none}#ansichten>*{flex:0 0 100%;min-width:0;scroll-snap-align:start;scroll-snap-stop:always;display:flow-root}#ansichten .breit{overscroll-behavior-x:contain}
.warn{border:2px solid #c60;border-radius:.5rem;padding:.75rem}</style></head><body>
<h1>Forex Info</h1>
<p>Diese Seite zeigt Daten, <strong>kein Handelssignal</strong>. Sie aktualisiert sich von selbst.</p>
${UPDATE}
<p id="alt" class="warn" hidden>Achtung: Die COT-Daten oder EZB-Kurse sind veraltet. Ein Report hat sich verschoben oder die Aktualisierung ist ausgefallen.</p>
<p><label for="paar">Währungspaar: </label><select id="paar" autocomplete="off">${PAARE.map(p => `<option>${p.paar}</option>`).join('')}</select></p>
<div id="chart"></div>
<p><small>Live-Chart: <a href="https://de.tradingview.com/" rel="noopener" target="_blank">TradingView</a>. Unter dem Kurs steht der Tages-RSI (14): violett ist der RSI, gelb nur sein Durchschnitt. Der Kurs beim eigenen Broker kann leicht abweichen.</small></p>
${PAARE.map(p => cotteil(p, cot[p.code])).join('\n')}
<div class="tabs"><button type="button" aria-pressed="true">Analyse nach HRS</button><button type="button" aria-pressed="false">Neutrale Analyse</button></div>
<p><small>Zum Wechseln tippen oder zur Seite wischen. Links mit den Parametern nach HRS, rechts ganz ohne eigene Parameter.</small></p>
<div id="ansichten"><div>
${cotgridteil(verlauf, stand)}
</div><div>
${PAARE.map(p => neutral(p, cot[p.code], verlauf, zinsen, stand.rsi?.[p.paar])).join('\n')}
</div></div>
<p><small>Quellen: COT-Report der CFTC. Euro-Referenzkurse der Europäischen Zentralbank (EZB), andere Paare und Abstände daraus selbst berechnet. Zinsen: Deutsche Bundesbank (Zinsstrukturkurve, 2 Jahre) und US-Finanzministerium, Differenz selbst berechnet. Signale: Kurse von HistData.com, ab 14.11.2026 Tageschart von TradingView (FXCM), ab 25.12.2026 Alpha Vantage. Chart mit Signalen: EZB-Kurse, einer je Woche. Seite aktualisiert: ${de(new Date().toISOString().slice(0, 10))}</small></p>
<script>
const wahl = document.getElementById('paar'), DATEN = ${JSON.stringify(daten)};
const datum = t => new Date(t * 864e5).toISOString().slice(0, 10).split('-').reverse().join('.');
const band = document.getElementById('ansichten'), knoepfe = [...document.querySelectorAll('.tabs button')];
let ansicht = 0, ruhe;
const hoehe = () => { band.style.height = band.children[ansicht].offsetHeight + 'px'; }; // sonst bleibt unter der kuerzeren Ansicht eine Luecke
band.addEventListener('scroll', () => { // Hoehe erst nach dem Wischen aendern, sonst springt der Browser zur alten Ansicht zurueck
  clearTimeout(ruhe); ruhe = setTimeout(hoehe, 150);
  ansicht = Math.round(band.scrollLeft / band.clientWidth); knoepfe.forEach((k, i) => k.setAttribute('aria-pressed', i === ansicht));
});
knoepfe.forEach((k, i) => k.addEventListener('click', () => band.scrollTo({ left: band.children[i].offsetLeft - band.children[0].offsetLeft, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })));
const waechter = new ResizeObserver(hoehe); for (const a of band.children) waechter.observe(a);
function zeichne() { // eigener Chart: in den TradingView-Chart lassen sich hier keine Markierungen setzen
  for (const box of document.querySelectorAll('section:not([hidden]) .verlauf')) male(box, DATEN.cotgrid);
}
function male(box, signale) {
  const { n, kurse } = DATEN.paare[wahl.value], T = DATEN.tage;
  const B = box.clientWidth, H = box.clientHeight, L = 58, R = B - 14, O = 30, U = H - 28, tag = d => Date.parse(d) / 864e5, zahl = k => k.toFixed(n).replace('.', ',');
  const alle = kurse.concat(signale.flatMap(s => [s.tief[1], s.hoch[1]])), min = Math.min(...alle), max = Math.max(...alle);
  const x = t => L + (t - T[0]) / (T.at(-1) - T[0]) * (R - L), y = k => O + 22 + (max - k) / (max - min) * (U - O - 44);
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  const neu = (art, eig, text) => { const e = document.createElementNS(NS, art); for (const k in eig) e.setAttribute(k, eig[k]); if (text) e.textContent = text; svg.append(e); return e; };
  svg.setAttribute('width', B); svg.setAttribute('height', H); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', wahl.value + ' seit 2003 mit Signalen: ' + (signale.map(s => (s.dir > 0 ? 'Long ' : 'Sell ') + datum(tag(s.datum))).join(', ') || 'keine'));
  const schritt = [0.02, 0.05, 0.1, 0.2, 0.5, 5, 10, 20, 50].find(q => (max - min) / q <= 6);
  for (let k = Math.ceil(min / schritt) * schritt; k <= max; k += schritt) { neu('line', { x1: L, x2: R, y1: y(k), y2: y(k), stroke: 'var(--gitter)' }); neu('text', { x: L - 8, y: y(k) + 5, 'text-anchor': 'end' }, k.toFixed(schritt < 1 ? 2 : 0).replace('.', ',')); }
  for (let j = 2005; j <= new Date().getFullYear(); j += 5) { const t = tag(j + '-01-01'); neu('line', { x1: x(t), x2: x(t), y1: U, y2: U + 5, stroke: 'var(--linie)' }); neu('text', { x: x(t), y: H - 6, 'text-anchor': 'middle' }, j); }
  neu('path', { d: 'M' + kurse.map((k, i) => x(T[i]).toFixed(1) + ' ' + y(k).toFixed(1)).join('L'), fill: 'none', stroke: 'var(--linie)', 'stroke-width': 1.5, 'stroke-linejoin': 'round' });
  const belegt = [];
  const schrift = (px, py, text, fett) => { // weglassen statt ueberlappen, die Tabelle nennt alle Werte
    const b = text.length * 7.6, reihe = [0, -b / 2, b / 2, -b / 2 - 16, b / 2 + 16], platz = (fett ? [[0, reihe], [-20, reihe.slice(3)] /* neben dem Pfeil */, [18, reihe]] : [[0, reihe]]).flatMap(([h, vs]) => vs.map(v => { const l = Math.min(Math.max(px + v - b / 2, L), R - b), u = py + h * Math.sign(py - y(kurse.at(-1))); return [l, u - 13, l + b, u + 4]; }));
    const k = platz.find(k => !belegt.some(q => k[0] < q[2] && k[2] > q[0] && k[1] < q[3] && k[3] > q[1])) ?? (fett ? platz[0] : null);
    if (!k) return;
    const l = k[0]; py = k[3] - 4; belegt.push(k); neu('text', { x: l, y: py, stroke: 'Canvas', 'stroke-width': 4, 'paint-order': 'stroke', ...(fett && { 'font-weight': 700 }) }, text);
  };
  const orte = signale.map(s => { const px = x(tag(s.datum)), py = y(s.kurs) + (s.dir > 0 ? 14 : -14); belegt.push([px - 10, py - 10, px + 10, py + 10]); return [s, px, py]; });
  for (const s of signale) for (const [d, k] of [s.tief, s.hoch]) belegt.push([x(tag(d)) - 6, y(k) - 6, x(tag(d)) + 6, y(k) + 6]);
  for (const [s, px, py] of orte) schrift(px, py + (s.dir > 0 ? 26 : -16), (s.dir > 0 ? 'Long ' : 'Sell ') + datum(tag(s.datum)), true);
  for (const s of signale) for (const [name, [d, k], v] of [['Tief', s.tief, 20], ['Hoch', s.hoch, -10]]) {
    neu('circle', { cx: x(tag(d)), cy: y(k), r: 4.5, fill: 'Canvas', stroke: 'CanvasText', 'stroke-width': 2 }); if (signale.length < 6) schrift(x(tag(d)), y(k) + v, name + ' ' + d.slice(5, 7) + '/' + d.slice(0, 4));
  }
  for (const [s, px, py] of orte) neu('path', { d: s.dir > 0 ? \`M\${px} \${py - 9}l9 16h-18z\` : \`M\${px} \${py + 9}l9 -16h-18z\`, fill: s.dir > 0 ? 'var(--long)' : 'var(--sell)', stroke: 'Canvas', 'stroke-width': 2, 'paint-order': 'stroke' });
  const strich = neu('line', { y1: O, y2: U, stroke: 'var(--linie)', visibility: 'hidden' }), wert = neu('text', { x: L, y: 16, 'font-weight': 700 }, 'Chart antippen: Kurs an diesem Tag');
  svg.onpointermove = svg.onpointerdown = e => {
    const t = T[0] + (e.clientX - svg.getBoundingClientRect().left - L) / (R - L) * (T.at(-1) - T[0]); let i = T.findIndex(q => q >= t); if (i < 0) i = T.length - 1; if (i && t - T[i - 1] < T[i] - t) i--;
    strich.setAttribute('x1', x(T[i])); strich.setAttribute('x2', x(T[i])); strich.setAttribute('visibility', 'visible'); wert.textContent = zahl(kurse[i]) + ' am ' + datum(T[i]);
  };
  box.replaceChildren(svg);
}
let breite = innerWidth; addEventListener('resize', () => { if (innerWidth !== breite) { breite = innerWidth; zeichne(); } });
function zeige() {
  for (const a of document.querySelectorAll('[data-paar]')) a.hidden = a.dataset.paar !== wahl.value;
  zeichne();
  const k = document.createElement('div'), w = document.createElement('div'), s = document.createElement('script');
  k.className = 'tradingview-widget-container'; w.className = 'tradingview-widget-container__widget'; w.style.height = '100%';
  s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js'; s.async = true;
  s.text = JSON.stringify({ symbol: 'FX:' + wahl.value.replace('/', ''), interval: 'D', locale: 'de_DE', timezone: 'Europe/Berlin', theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', studies: ['STD;RSI'], autosize: true, allow_symbol_change: false });
  k.append(w, s); document.getElementById('chart').replaceChildren(k);
}
wahl.addEventListener('change', zeige); zeige();
if (Date.now() - Date.parse("${cot['099741'].at(-1).datum}") > 14 * 864e5 || Date.now() - Date.parse("${ezb.datum}") > 6 * 864e5) document.getElementById('alt').hidden = false;
</script>
</body></html>`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cot, kurse, zinsen] = await Promise.all([ladeCot(), ladeKurse(), ladeZinsen()]);
  for (const p of PAARE) console.log(p.paar, p.kurs(kurse.at(-1)).toFixed(4), cot[p.code].at(-1), cot[p.code].length);
  // Die Signale nach der eigenen COT-Regel laufen in signale.json weiter mit, werden aber seit dem 31.12.2026 nicht mehr gezeigt.
  const ablage = 'seite/signale.json', stand = fs.existsSync(ablage) ? JSON.parse(fs.readFileSync(ablage)) : ANFANG, schluessel = process.env.AV_KEY?.trim();
  stand.cotgrid ??= ANFANG.cotgrid; // signale.json von vor dem 28.12.2026 kennt CotGrid noch nicht
  if (schluessel) await neueSignale(stand, cot, kurse, schluessel); else console.log('::warning::AV_KEY fehlt, neue Signale werden nicht geprueft');
  fs.mkdirSync('seite', { recursive: true });
  fs.writeFileSync(ablage, JSON.stringify(stand, null, 1));
  fs.writeFileSync('seite/index.html', seite(cot, kurse, zinsen, { ...stand, auto: !!schluessel }));
  console.log('Zinsen', zinsen.at(-1));
}
