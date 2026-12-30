// Wartet auf den neuen COT-Report (CFTC, 15:30 Uhr New York). GitHub startet Zeitplaene oft ueber eine Stunde zu spaet, deshalb beginnt der Lauf frueh und wartet hier.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const MIN = 60e3;
export function pause(jetzt) { // Millisekunden bis 15:25 Uhr New York, damit stimmt auch die Sommerzeit. Nie laenger als 5 Stunden.
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }).format(jetzt).split(':').map(Number);
  const rest = (15 * 60 + 25 - h * 60 - m) * MIN;
  return rest > 0 && rest <= 300 * MIN ? rest : 0;
}
export const stichtag = txt => txt.match(/,(\d{4}-\d\d-\d\d),099741,/)?.[1];
export const aufSeite = html => html.match(/Date\.parse\("(\d{4}-\d\d-\d\d)"\) > 14 /)?.[1];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const alt = aufSeite(fs.readFileSync('seite/index.html', 'utf8')), schlaf = ms => new Promise(r => setTimeout(r, ms));
  if (!alt) throw Error('COT-Datum auf der Seite nicht gefunden');
  const p = pause(new Date());
  console.log(`Auf der Seite: Report vom ${alt}. Warte ${Math.round(p / MIN)} Minuten.`);
  await schlaf(p);
  for (const ende = Date.now() + 50 * MIN; ;) {
    let neu;
    try { const a = await fetch('https://www.cftc.gov/dea/newcot/deafut.txt?t=' + Date.now(), { signal: AbortSignal.timeout(20000) }); if (a.ok) neu = stichtag(await a.text()); } catch (e) { console.log(e.message); }
    if (neu > alt) { console.log('Neuer Report vom ' + neu); break; }
    if (Date.now() > ende) { console.log('Kein neuer Report. Der spaete Lauf schaut noch einmal nach.'); break; }
    await schlaf(30000);
  }
}
