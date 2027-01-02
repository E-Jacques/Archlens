// Prépare une version : même numéro partout, un commit et un tag. Le tag poussé déclenche la publication.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const APPS = ['apps/cli', 'apps/mobile', 'apps/vscode'];
const LEVELS = ['major', 'minor', 'patch'];
const USAGE = 'Usage : npm run release -- <major | minor | patch | X.Y.Z>';

const run = (command, ...args) => execFileSync(command, args, { cwd: root, encoding: 'utf8' }).trim();

const fail = (message) => {
  process.stderr.write(`Erreur : ${message}\n`);
  process.exit(1);
};

const parse = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);

  return match && match.slice(1).map(Number);
};

const current = parse(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version);
const wanted = process.argv[2] ?? fail(USAGE);
const level = LEVELS.indexOf(wanted);

const next =
  level < 0
    ? (parse(wanted) ?? fail(USAGE))
    : current.map((n, i) => (i < level ? n : i === level ? n + 1 : 0));

const difference = next.map((n, i) => n - current[i]).find((n) => n !== 0) ?? 0;

if (difference <= 0) fail(`la version doit dépasser ${current.join('.')}.`);
// Le versionCode d'Android réserve deux chiffres à chacun.
if (next[1] > 99 || next[2] > 99) fail('le deuxième et le troisième nombre ne dépassent pas 99.');

const version = next.join('.');
const tag = `v${version}`;

if (run('git', 'status', '--porcelain')) fail('des changements ne sont pas validés.');
if (run('git', 'branch', '--show-current') !== 'main') fail('une version se prépare depuis main.');
if (run('git', 'tag', '--list', tag)) fail(`le tag ${tag} existe déjà.`);

run(
  'npm',
  'version',
  version,
  '--no-git-tag-version',
  '--include-workspace-root',
  ...APPS.flatMap((app) => ['-w', app]),
);

run('git', 'commit', '-am', `Version ${version}`);
run('git', 'tag', '-a', tag, '-m', tag);

process.stdout.write(
  `Version ${version} prête. Pour la publier :\n\n  git push --atomic origin main ${tag}\n`,
);
