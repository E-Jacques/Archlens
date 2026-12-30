// Les moteurs de dessin sont en JavaScript : on y cherche les noms qui n'existent nulle part (un import oublié, par exemple).
import { spawnSync } from 'node:child_process';

const r = spawnSync('npx', ['tsc', '-p', import.meta.dirname, '--checkJs', 'true', '--strict', 'false'], { encoding: 'utf8' });
if (r.error) throw r.error;
// Mermaid et dagre sont chargés à part, avant la page.
const bad = r.stdout.split('\n').filter((l) => /error TS(2304|2552|2305|2459|2724):/.test(l) && !/'(mermaid|dagre)'/.test(l));
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
