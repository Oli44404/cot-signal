// COT-Signal + Grid-Backtest fuer EUR/USD. Schreibt seite/index.html.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SCHWELLE = 100000, MARKE = 2500 /* 250 Pips */, D = 94 /* 9,4 Pips in 0,00001 */, GEGEN = 13, MAX = 40;
const KAPITAL = 80000, EUR_JE_PUNKT = 0.1 /* USD bei 0,1 Lot */, KOSTEN = 10 /* 1 Pip */;
const TAG = 86400000, START = Date.UTC(2003, 4, 5);
const iso = t => new Date(t).toISOString().slice(0, 10);

// ---------- COT ----------
export function cotZeilen(csv) {
  const zeilen = csv.split(/\r?\n/);
  const feld = z => z.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.replace(/"/g, '').trim());
  const kopf = feld(zeilen[0]);
  const spalte = n => { const i = kopf.indexOf(n); if (i < 0) throw Error('COT-Spalte fehlt: ' + n); return i; };
  const code = spalte('CFTC Contract Market Code'), datum = spalte('As of Date in Form YYYY-MM-DD');
  const lang = spalte('Noncommercial Positions-Long (All)'), kurz = spalte('Noncommercial Positions-Short (All)');
  return zeilen.filter(z => z.includes('099741')).map(feld).filter(f => f[code] === '099741').map(f => {
    const r = { datum: f[datum], netto: Number(f[lang]) - Number(f[kurz]) };
    if (!/^\d{4}-\d\d-\d\d$/.test(r.datum) || !Number.isFinite(r.netto)) throw Error('COT-Zeile unlesbar: ' + f.slice(0, 4));
    return r;
  });
}

// Seit Mitte Dezember 2026 erscheint der Report zweimal je Woche; nur der Freitagsbericht (Stand Mittwoch) zaehlt.
export const nurFreitag = r => r.datum < '2026-12-14' || new Date(r.datum).getUTCDay() === 3;

// Tageskerzen in UTC, Sonntagabend zaehlt zum Montag
export function tage(kerzen) {
  const alle = [];
  let letzte = 0;
  for (const [t, , h, l, c] of kerzen) {
    let d = t * 1000 - t * 1000 % TAG;
    letzte = d;
    if (new Date(d).getUTCDay() === 0) d += TAG;
    const k = alle.at(-1);
    if (k?.t === d) { k.h = Math.max(k.h, h); k.l = Math.min(k.l, l); k.c = c; }
    else alle.push({ t: d, h, l, c });
  }
  if (alle.at(-1)?.t > letzte) alle.pop(); // Montag, von dem erst der Sonntagabend da ist
  let auf = 0, ab = 0;
  alle.forEach((k, i) => { // RSI(14) nach Wilder
    if (!i) return;
    const x = k.c - alle[i - 1].c, n = Math.min(i, 14);
    auf += (Math.max(x, 0) - auf) / n; ab += (Math.max(-x, 0) - ab) / n;
    if (i >= 14) k.rsi = auf + ab ? 100 * auf / (auf + ab) : 50;
  });
  return alle;
}

// Alle Bedingungen am selben Tag. Ohne neues Signal bleibt das alte gueltig.
export function signale(reports, tageskerzen) {
  const wechsel = [];
  let n = -1;
  for (const k of tageskerzen) {
    // shortcut: Report gilt ab dem Sonntag nach dem Stichtag, spaeter erschienene (US-Shutdown) gelten im Test zu frueh; echte Termine einbauen, falls ein Signal hineinfaellt
    while (n + 1 < reports.length && sonntagNach(reports[n + 1].datum) <= k.t) n++;
    const marke = Math.floor(k.h / MARKE) * MARKE;
    if (n < 0 || k.rsi === undefined || marke < k.l) continue;
    const { netto } = reports[n], dir = netto > SCHWELLE && k.rsi > 70 ? -1 : netto < -SCHWELLE && k.rsi < 30 ? 1 : 0;
    if (!dir || dir === wechsel.at(-1)?.dir) continue;
    wechsel.push({ datum: iso(k.t), netto, rsi: k.rsi, marke: marke / 1e5, dir, ab: k.t + TAG });
  }
  return wechsel;
}
const sonntagNach = d => { const t = Date.parse(d); return t + (7 - new Date(t).getUTCDay()) * TAG; };

async function hole(url) {
  for (let v = 1; ; v++) {
    try {
      const a = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(60000) });
      if (a.status === 404) return null;
      if (!a.ok) throw Error('HTTP ' + a.status);
      return Buffer.from(await a.arrayBuffer());
    } catch (e) {
      if (v === 6) throw Error(`${url}: ${e.message} ${e.cause?.code ?? ''}`);
      await new Promise(r => setTimeout(r, 2000 * 2 ** v));
    }
  }
}

async function ladeCot() {
  const jahr = new Date().getUTCFullYear(), alle = new Map();
  const namen = ['deacot1986_2016.zip'];
  for (let j = 2017; j <= jahr; j++) namen.push(`deacot${j}.zip`);
  for (const n of namen) {
    const zip = await hole('https://www.cftc.gov/files/dea/history/' + n);
    if (!zip) {
      if (n.includes(jahr) && new Date().getUTCMonth() === 0) continue; // Jahresdatei erscheint erst im Januar
      throw Error('COT-Datei fehlt: ' + n);
    }
    fs.writeFileSync('cot.zip', zip);
    const csv = execFileSync('unzip', ['-p', 'cot.zip'], { maxBuffer: 1e9 }).toString('latin1');
    for (const r of cotZeilen(csv)) alle.set(r.datum, r);
  }
  return [...alle.values()].filter(nurFreitag).sort((a, b) => a.datum < b.datum ? -1 : 1);
}

// ---------- Kurse ----------
// Dukascopy-Minutenkerze: Sekunde, Open, Close, Low, High (uint32, big endian), Volumen (float)
export function m5(tag, roh) {
  const kerzen = [];
  for (let i = 0; i + 24 <= roh.length; i += 24) {
    if (roh.readFloatBE(i + 20) === 0) continue; // Fuellkerze ohne Handel
    const s = roh.readUInt32BE(i), [o, c, l, h] = [4, 8, 12, 16].map(x => roh.readUInt32BE(i + x));
    const t = tag / 1000 + s - s % 300, k = kerzen.at(-1);
    if (k?.[0] === t) { k[2] = Math.max(k[2], h); k[3] = Math.min(k[3], l); k[4] = c; }
    else kerzen.push([t, o, h, l, c]);
  }
  return kerzen;
}

async function ladeKurse(ende) {
  fs.mkdirSync('kurse', { recursive: true });
  const stand = 'kurse/bis.txt';
  let t = fs.existsSync(stand) ? Date.parse(fs.readFileSync(stand, 'utf8')) + TAG : START, leer = 0;
  const heute = Date.parse(iso(Date.now()));
  while (t < heute) {
    if (Date.now() > ende) throw Error('Zeitlimit, Rest folgt beim naechsten Lauf');
    const tage = [];
    for (; t < heute && tage.length < 10; t += TAG) if (new Date(t).getUTCDay() !== 6) tage.push(t);
    const rohe = await Promise.all(tage.map(d => {
      const x = new Date(d), z = n => String(n).padStart(2, '0'); // Monat ist dort 0-basiert
      return hole(`https://datafeed.dukascopy.com/datafeed/EURUSD/${x.getUTCFullYear()}/${z(x.getUTCMonth())}/${z(x.getUTCDate())}/BID_candles_min_1.bi5`);
    }));
    const fertig = tage.map((d, i) => { // erst alles lesen, dann schreiben: ein Abbruch erzeugt keine doppelten Tage
      leer = rohe[i]?.length ? 0 : leer + 1;
      if (leer > 10) throw Error('Kursquelle liefert keine Daten um ' + iso(d));
      if (!rohe[i]?.length) return [];
      return m5(d, execFileSync('xz', ['--format=lzma', '-dc'], { input: rohe[i], maxBuffer: 1e8 }));
    });
    tage.forEach((d, i) => { if (fertig[i].length) fs.appendFileSync(`kurse/${new Date(d).getUTCFullYear()}.csv`, fertig[i].join('\n') + '\n'); });
    fs.writeFileSync(stand, iso(t - TAG));
    if (tage.length) console.log('Kurse bis', iso(tage.at(-1)));
  }
}

function* leseKurse() {
  for (const f of fs.readdirSync('kurse').filter(f => f.endsWith('.csv')).sort())
    for (const z of fs.readFileSync('kurse/' + f, 'utf8').split('\n')) if (z) yield z.split(',').map(Number);
}

// ---------- Backtest ----------
export class Netz { // rechnet immer wie Long; Sell = Kurs mal -1
  constructor(dir, kurs, t, konto) {
    Object.assign(this, { dir, konto, anker: dir * kurs, x: 0, mitte: 0, aktiv: true, offen: new Map(), minTp: Infinity });
    this.oeffne(0, 0, t);
  }
  oeffne(k, preis, t) {
    if (!this.aktiv || this.offen.has(k) || k < this.mitte - GEGEN || this.offen.size >= MAX) return;
    this.offen.set(k, { preis, tp: preis + D, t });
    this.minTp = Math.min(this.minTp, preis + D);
  }
  schliesse(bis, t, luecke) {
    if (bis < this.minTp) return;
    this.minTp = Infinity;
    for (const [k, o] of this.offen) {
      if (o.tp > bis) { this.minTp = Math.min(this.minTp, o.tp); continue; }
      this.offen.delete(k);
      this.konto.gewinn += ((luecke ? bis : o.tp) - o.preis - KOSTEN) * EUR_JE_PUNKT / this.kurs(bis);
      this.konto.trades++;
      this.konto.alter = Math.max(this.konto.alter, t - o.t);
    }
  }
  kurs(x) { return Math.abs(x + this.anker) / 1e5; }
  laufe(kurs, t, luecke = false) {
    const zu = this.dir * kurs - this.anker;
    if (zu > this.x) {
      for (let k = Math.floor(this.x / D) + 1; k * D <= zu; k++) {
        const p = luecke ? zu : k * D;
        this.schliesse(p, t, luecke);
        this.mitte = Math.max(this.mitte, k); // Netz wandert nur in Handelsrichtung
        this.oeffne(k, p, t);
      }
      this.schliesse(zu, t, luecke);
    } else for (let k = Math.ceil(this.x / D) - 1; k * D >= zu; k--) this.oeffne(k, luecke ? zu : k * D, t);
    this.x = zu;
  }
  buchwert() {
    let s = 0;
    for (const o of this.offen.values()) s += this.x - o.preis - KOSTEN;
    return s * EUR_JE_PUNKT / this.kurs(this.x);
  }
}

export function backtest(kerzen, wechsel) {
  const konto = { gewinn: 0, trades: 0, alter: 0 }, jahre = {};
  let netze = [], n = 0, letzte = 0, wert = KAPITAL, hoch = KAPITAL, rueckgang = 0, tief = KAPITAL, maxOffen = 0, von, pleite;
  for (const [t, o, h, l, c] of kerzen) {
    let neu;
    while (n < wechsel.length && wechsel[n].ab <= t * 1000) neu = wechsel[n++].dir;
    const punkte = c >= o ? [o, l, h, c] : [o, h, l, c];
    for (let i = 0; i < 4; i++) {
      for (const g of netze) g.laufe(punkte[i], t, i === 0 && t - letzte > 300);
      if (i === 0 && neu && neu !== netze.find(g => g.aktiv)?.dir) {
        for (const g of netze) g.aktiv = false; // Pending Orders weg, offene Trades laufen bis TP
        netze.push(new Netz(neu, o, t, konto));
        von ??= t;
      }
      wert = KAPITAL + konto.gewinn; let offen = 0;
      for (const g of netze) { wert += g.buchwert(); offen += g.offen.size; }
      hoch = Math.max(hoch, wert); tief = Math.min(tief, wert);
      rueckgang = Math.max(rueckgang, hoch - wert); maxOffen = Math.max(maxOffen, offen);
    }
    letzte = t;
    netze = netze.filter(g => g.aktiv || g.offen.size);
    if (von !== undefined) jahre[new Date(t * 1000).getUTCFullYear()] = wert;
    if (wert <= 0) { pleite = t; break; }
  }
  if (von === undefined) return null;
  const offene = netze.flatMap(g => [...g.offen.values()]);
  return { von: iso(von * 1000), bis: iso(letzte * 1000), trades: konto.trades, gewinn: konto.gewinn, wert, tief, rueckgang, maxOffen,
    offen: offene.length, alter: Math.round(Math.max(konto.alter, ...offene.map(o => letzte - o.t)) / 86400), jahre, pleite: pleite && iso(pleite * 1000) };
}

// ---------- Seite ----------
const de = d => d.split('-').reverse().join('.'), zahl = x => Math.round(x).toLocaleString('de-DE'), euro = x => zahl(x) + ' €';
const wort = d => d > 0 ? 'Long' : 'Sell';
const tabelle = (kopf, zeilen) => `<table><thead><tr>${kopf.map(k => `<th scope="col">${k}</th>`).join('')}</tr></thead><tbody>${zeilen.map(z => `<tr>${z.map(f => `<td>${f}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

export function seite(reports, wechsel, b, hinweis, k) {
  const r = reports.at(-1), w = wechsel.at(-1), komma = (x, n) => x.toFixed(n).replace('.', ',');
  const ja = x => x ? 'erfüllt' : 'nicht erfüllt', nah = k && Math.round(k.c / MARKE) * MARKE;
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>COT-Signal EUR/USD</title><style>
:root{color-scheme:light dark}body{font:18px/1.5 system-ui,sans-serif;max-width:44rem;margin:0 auto;padding:1.25rem}
.signal{font-size:4rem;font-weight:700;line-height:1.1;margin:.5rem 0}h2{margin-top:2.5rem}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.5rem .25rem;border-bottom:1px solid #8886}
.warn{border:2px solid #c60;border-radius:.5rem;padding:.75rem}</style></head><body>
<h1>COT-Signal EUR/USD</h1>
<p id="alt" class="warn" hidden>Achtung: Diese Daten sind älter als 12 Tage. Der Report hat sich verschoben oder die Aktualisierung ist ausgefallen.</p>
<p class="signal">${hinweis ? 'Noch offen' : w ? wort(w.dir) : 'Kein Signal'}</p>
<p>${w && !hinweis ? `Gilt seit dem Signal vom ${de(w.datum)}.<br>` : ''}${k ? `Kurse bis ${de(iso(k.t))}, ` : ''}COT-Report Stand ${de(r.datum)}.<br>Seite aktualisiert: ${de(iso(Date.now()))}</p>
<h2>Bedingungen heute</h2>
${tabelle(['Bedingung', 'Wert', 'für Long', 'für Sell'], [
    ['COT netto unter −100.000 / über +100.000', zahl(r.netto), ja(r.netto < -SCHWELLE), ja(r.netto > SCHWELLE)],
    ...(k?.rsi === undefined ? [] : [
    ['Tages-RSI(14) unter 30 / über 70', komma(k.rsi, 1), ja(k.rsi < 30), ja(k.rsi > 70)],
    ['Runde Marke berührt (alle 250 Pips)', komma(nah / 1e5, 4) + ' am nächsten', ...Array(2).fill(ja(Math.floor(k.h / MARKE) * MARKE >= k.l))]])])}
<p>Ein neues Signal entsteht, wenn alle drei am selben Tag erfüllt sind. Bis dahin bleibt das alte gültig.</p>
<h2>Backtest</h2>
${hinweis ? `<p class="warn">${hinweis}</p>` : ''}
${b ? `${b.pleite ? `<p class="warn">Das Konto war am ${de(b.pleite)} aufgebraucht. Der Test endet dort.</p>` : ''}
${tabelle(['Wert', 'Ergebnis'], [['Zeitraum', `${de(b.von)} bis ${de(b.bis)}`], ['Startkapital', euro(KAPITAL)], ['Kontostand am Ende mit offenen Trades', euro(b.wert)],
    ['Realisierter Gewinn', euro(b.gewinn)], ['Größter Zwischenverlust', euro(b.rueckgang)], ['Tiefster Kontostand', euro(b.tief)], ['Geschlossene Trades', zahl(b.trades)],
    ['Meiste Trades gleichzeitig', b.maxOffen], ['Offene Trades am Ende', b.offen], ['Ältester Trade', zahl(b.alter) + ' Tage']])}
<h3>Kontostand am Jahresende</h3>${tabelle(['Jahr', 'Kontostand'], Object.entries(b.jahre).map(([j, x]) => [j, euro(x)]))}` : '<p>Noch kein Ergebnis.</p>'}
<p>Grid: 9,4 Pips Abstand und Take Profit, 0,1 Lot, höchstens 40 Trades je Netz, kein Stop Loss, 1 Pip Kosten je Trade.</p>
<p>Nicht enthalten: Swap und Margin sowie die Bedingung Open Interest (keine freie Datenquelle). Swap kann das Ergebnis deutlich verschlechtern. Verspätete Reports, etwa bei einem US-Shutdown, gelten im Test zu früh. Ein gutes Ergebnis in der Vergangenheit ist keine Garantie.</p>
<h2>Signalwechsel</h2>
${tabelle(['Datum', 'Signal', 'Marke', 'RSI', 'COT netto'], [...wechsel].reverse().map(x => [de(x.datum), wort(x.dir), komma(x.marke, 4), komma(x.rsi, 1), zahl(x.netto)]))}
<script>if(Date.now()-Date.parse("${r.datum}")>12*864e5)document.getElementById("alt").hidden=false</script>
</body></html>`;
}

async function main() {
  const ende = Date.now() + 5 * 3600000, reports = await ladeCot();
  console.log('Neuester Report', reports.at(-1));
  let hinweis = '';
  try { await ladeKurse(ende); }
  catch (e) { console.error(e); hinweis = 'Die Kursdaten sind noch nicht vollständig geladen. Das aktuelle Signal steht deshalb noch nicht fest, und der Backtest reicht nur bis zum angegebenen Datum.'; }
  const t = tage(leseKurse()), wechsel = signale(reports, t), b = backtest(leseKurse(), wechsel);
  for (const w of wechsel) console.log('Signalwechsel', JSON.stringify(w));
  console.log(t.at(-1), b);
  fs.mkdirSync('seite', { recursive: true });
  fs.writeFileSync('seite/index.html', seite(reports, wechsel, b, hinweis, t.at(-1)));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
