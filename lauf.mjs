// Infoseite EUR/USD: COT-Report (CFTC) + Tageskurs (EZB) -> seite/index.html. Bewusst ohne Long/Sell-Signal.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const MARKE = 0.025; // 250 Pips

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

export function ezbZeilen(csv) {
  const [kopf, ...zeilen] = csv.trim().split(/\r?\n/).map(z => z.split(','));
  const d = kopf.indexOf('TIME_PERIOD'), v = kopf.indexOf('OBS_VALUE');
  if (d < 0 || v < 0) throw Error('EZB-Spalte fehlt');
  return zeilen.map(z => ({ datum: z[d], kurs: Number(z[v]) })).filter(k => k.kurs > 0).sort((a, b) => a.datum < b.datum ? -1 : 1);
}

export function rsi(kurse) { // RSI(14) nach Wilder
  if (kurse.length < 15) throw Error('Zu wenige Kurse fuer den RSI');
  let auf = 0, ab = 0;
  for (let i = 1; i < kurse.length; i++) {
    const x = kurse[i] - kurse[i - 1], n = Math.min(i, 14);
    auf += (Math.max(x, 0) - auf) / n; ab += (Math.max(-x, 0) - ab) / n;
  }
  return auf + ab ? 100 * auf / (auf + ab) : 50;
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
  for (const j of [jahr - 1, jahr]) {
    const zip = await hole(`https://www.cftc.gov/files/dea/history/deacot${j}.zip`);
    if (!zip) continue; // Anfang Januar gibt es die neue Jahresdatei noch nicht
    fs.writeFileSync('cot.zip', zip);
    const [prog, arg] = process.platform === 'win32' ? ['C:/Windows/System32/tar.exe', '-xOf'] : ['unzip', '-p'];
    alle.push(...cotZeilen(execFileSync(prog, [arg, 'cot.zip'], { maxBuffer: 1e9 }).toString('latin1')));
  }
  if (alle.length < 9) throw Error('Zu wenige COT-Reports');
  return alle.sort((a, b) => a.datum < b.datum ? -1 : 1);
}

async function ladeKurse() {
  const csv = await hole(`https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?startPeriod=${new Date().getUTCFullYear() - 2}-01-01&format=csvdata`);
  if (!csv) throw Error('EZB liefert keine Kurse');
  return ezbZeilen(csv.toString());
}

// ---------- Seite ----------
const de = d => d.split('-').reverse().join('.'), zahl = x => (x < 0 ? '−' : '') + Math.abs(Math.round(x)).toLocaleString('de-DE');
const komma = (x, n) => x.toFixed(n).replace('.', ',');
const tabelle = (kopf, zeilen) => `<div class="breit"><table><thead><tr>${kopf.map(k => `<th scope="col">${k}</th>`).join('')}</tr></thead><tbody>${zeilen.map(z => `<tr>${z.map(f => `<td>${f}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

// Einmalig gerechnet am 26.12.2026 mit Minutenkursen von HistData.com, 01/2003 bis 13.11.2026
const FRUEHER = [['27.01.2026', 'Sell', 3], ['27.06.2025', 'Sell', 114], ['28.11.2023', 'Sell', 136], ['18.07.2023', 'Sell', 8], ['01.02.2023', 'Sell', 14], ['01.12.2020', 'Sell', 279],
  ['21.07.2020', 'Sell', 817], ['15.01.2018', 'Sell', 288], ['14.11.2016', 'Long', 405], ['06.11.2015', 'Long', 214], ['05.03.2015', 'Long', 569], ['14.01.2015', 'Long', 1444],
  ['22.08.2014', 'Long', 3706], ['15.05.2012', 'Long', 691], ['06.01.2012', 'Long', 94], ['11.05.2010', 'Long', 754]];
const REGELN = [['Zettel: COT ±100.000, RSI 70/30, Marke', '63.876 €', '79.699 €'], ['Nur COT ±120.000', '64.613 €', '72.268 €'], ['Nur COT ±80.000', 'leer 12/2016', '66.060 €'],
  ['8-Wochen-Durchschnitt', 'leer 11/2007', '134.530 €'], ['3-Wochen-Durchschnitt', 'leer 10/2007', 'leer 09/2022'], ['Änderung zur Vorwoche', 'leer 10/2007', 'leer 09/2022']];
const GRENZEN = [['keine', '63.876 €', '61.250 €', '–'], ['2.500 €', '56.120 €', '33.307 €', '29-mal'], ['5.000 €', '56.269 €', '37.919 €', '20-mal'], ['10.000 €', '102.568 €', '37.645 €', '10-mal'],
  ['12.000 €', '72.909 €', '49.243 €', '9-mal'], ['20.000 €', '86.422 €', '46.578 €', '4-mal'], ['30.000 €', '65.782 €', '68.932 €', '2-mal']];

export function seite(cot, kurse) {
  const r = cot.at(-1), k = kurse.at(-1), wert = rsi(kurse.map(x => x.kurs)), marke = Math.round(k.kurs / MARKE) * MARKE;
  const lage = r.netto > 100000 ? 'über +100.000' : r.netto < -100000 ? 'unter −100.000' : 'zwischen −100.000 und +100.000';
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="apple-mobile-web-app-title" content="EUR/USD Info"><title>EUR/USD Info</title><style>
:root{color-scheme:light dark}body{font:18px/1.5 system-ui,sans-serif;max-width:48rem;margin:0 auto;padding:1.25rem}
h2{margin-top:2.5rem}.werte{display:grid;grid-template-columns:repeat(auto-fit,minmax(13rem,1fr));gap:1.5rem;margin:1.5rem 0}
.werte h2{margin:0;font-size:1rem}.gross{font-size:2.4rem;font-weight:700;line-height:1.2;margin:0;font-variant-numeric:tabular-nums}.werte p{margin:0}
.breit{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.5rem .75rem .5rem 0;border-bottom:1px solid #8886}
.warn{border:2px solid #c60;border-radius:.5rem;padding:.75rem}</style></head><body>
<h1>EUR/USD Info</h1>
<p>Diese Seite zeigt Daten, <strong>kein Handelssignal</strong>. Sie aktualisiert sich von selbst.</p>
<p id="alt" class="warn" hidden>Achtung: Die Daten sind veraltet. Ein Report hat sich verschoben oder die Aktualisierung ist ausgefallen.</p>
<div class="werte">
<section><h2>COT netto</h2><p class="gross">${zahl(r.netto)}</p><p>${lage}<br>Stand ${de(r.datum)}</p></section>
<section><h2>Tages-RSI (14), ungefähr</h2><p class="gross">${komma(wert, 0)}</p><p>Grenzen: 30 und 70<br>Stand ${de(k.datum)}</p></section>
<section><h2>Nächste runde Marke</h2><p class="gross">${komma(marke, 4)}</p><p>${Math.round(Math.abs(k.kurs - marke) * 1e4)} Pips vom EZB-Kurs ${komma(k.kurs, 4)}<br>Stand ${de(k.datum)}</p></section>
</div>
<p>Der RSI beruht auf einem EZB-Kurs pro Tag. Er weicht vom Chart meist um 2 bis 3 Punkte ab, manchmal um 8 oder mehr. Vor einer Entscheidung also im Chart nachsehen.</p>
<h2>Letzte COT-Reports</h2>
<p>Großspekulanten (Non-Commercials) im Euro-Future</p>
${tabelle(['Stand', 'Netto', 'Änderung'], cot.slice(-8).reverse().map((x, i) => { const v = cot.at(-2 - i); return [de(x.datum), zahl(x.netto), (x.netto > v.netto ? '+' : '') + zahl(x.netto - v.netto)]; }))}
<h2>Was der Test der Regeln ergab</h2>
<p>Geprüft wurde mit Minutenkursen von 2003 bis zum 13.11.2026. Regel vom Zettel: COT über ±100.000, RSI über 70 oder unter 30 und eine runde Marke, alles am selben Tag.</p>
<p class="warn"><strong>Ab 2022 gab es 5 Signale und kein Fehlsignal. Davor waren 7 von 11 Signalen Fehlsignale</strong>, der Kurs lief also mehr als 400 Pips dagegen.</p>
${tabelle(['Datum', 'Richtung', 'Gegenlauf', ''], FRUEHER.map(([d, s, p]) => [d, s, zahl(p) + ' Pips', p > 400 ? 'Fehlsignal' : '']))}
<h2>Das Grid mit 80.000 € Start</h2>
<p>Kontostand am Ende, je nach Regel und Startjahr:</p>
${tabelle(['Regel', 'ab 2003', 'nur ab 2022'], REGELN)}
<p>Mit der Regel vom Zettel lag der größte Zwischenverlust bei <strong>61.250 €</strong> (ab 2003) und 21.065 € (ab 2022).</p>
<h2>Das Grid mit Verlustgrenze</h2>
<p>Regel vom Zettel ab 2003. Sind alle offenen Trades zusammen so weit im Minus, wird alles geschlossen und auf das nächste Signal gewartet.</p>
${tabelle(['Grenze', 'Kontostand am Ende', 'Größter Zwischenverlust', 'Ausgelöst'], GRENZEN)}
<p class="warn"><strong>Auch die beste Grenze macht das Grid nicht sicher.</strong> Bei 10.000 € fehlten zwischendurch fast 38.000 €. Schon bei 12.000 € statt 10.000 € wird das Ergebnis viel schlechter, das spricht für Glück. Der Gewinn entspricht etwa 1,5 % pro Jahr, und der Swap geht davon noch ab.</p>
<p>Vor echtem Geld länger im Demokonto testen, mit den Swap-Kosten des eigenen Brokers.</p>
<h2>Annahmen im Test</h2>
<p>Grid: 9,4 Pips Abstand und Take Profit, 0,1 Lot, höchstens 40 Trades je Netz, kein Stop Loss (außer in der Tabelle mit Verlustgrenze), 1 Pip Kosten je Trade. Swap und Margin fehlen, Swap kann das Ergebnis deutlich verschlechtern. Das tägliche Open Interest wurde nicht geprüft. Frühere Ergebnisse sagen nichts Sicheres über die Zukunft.</p>
<p><small>Quellen: COT-Report der CFTC. Euro-Referenzkurs der Europäischen Zentralbank (EZB), RSI und Abstand selbst berechnet. Test: Kurse von HistData.com. Seite aktualisiert: ${de(new Date().toISOString().slice(0, 10))}</small></p>
<script>if(Date.now()-Date.parse("${r.datum}")>14*864e5||Date.now()-Date.parse("${k.datum}")>6*864e5)document.getElementById("alt").hidden=false</script>
</body></html>`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cot, kurse] = await Promise.all([ladeCot(), ladeKurse()]);
  console.log(cot.at(-1), kurse.at(-1));
  fs.mkdirSync('seite', { recursive: true });
  fs.writeFileSync('seite/index.html', seite(cot, kurse));
}
