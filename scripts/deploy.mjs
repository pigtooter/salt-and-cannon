// Build and push to itch.io from your own machine: npm run deploy
// Needs butler on your PATH (install via the itch app or https://itchio.itch.io/butler)
// and a one-time `butler login`. Set ITCH_TARGET (e.g. yourname/salt-and-cannon)
// in your environment or in a .env.local file next to package.json.
import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';

if (existsSync('.env.local')) {
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const target = process.env.ITCH_TARGET;
if (!target) { console.error('Set ITCH_TARGET, e.g. ITCH_TARGET=yourname/salt-and-cannon'); process.exit(1); }

const run = cmd => execSync(cmd, { stdio: 'inherit' });
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
let sha = '';
try { sha = '+' + execSync('git rev-parse --short HEAD').toString().trim(); } catch {}

run('npm test');
run('npm run build');
run(`butler push dist ${target}:html --userversion "${pkg.version}${sha}"`);
console.log(`\nPushed ${pkg.version}${sha} to https://${target.split('/')[0]}.itch.io/${target.split('/')[1]}`);
