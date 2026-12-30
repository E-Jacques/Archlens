#!/usr/bin/env node
import type { Diagram } from '@archlens/core/mermaid/diagram.ts';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { adr, evaluate, fromFinding, parseDecision, toYaml } from '@archlens/core/decide.ts';
import type { Inspection } from '@archlens/core/inspect.ts';
import { conform, type Conformity } from '@archlens/core/mermaid/conform.ts';
import {
  classDiagram,
  interfacesSequence,
  modulesMap,
  packagesMap,
  patternDiagram,
  renderDiagram,
} from '@archlens/core/mermaid/export.ts';
import { parseMermaid } from '@archlens/core/mermaid/parse.ts';
import {
  SEVERITIES,
  type Finding,
  type Severity,
  type Snapshot,
  type Project,
  type TypeDecl,
} from '@archlens/core/model.ts';
import { analyzeMd, explainMd, reviewMd } from '@archlens/core/report/markdown.ts';
import { UserError } from '@archlens/core/source/tree.ts';
import { compareLocal, inspectLocal, situation } from '@archlens/node/repo.ts';
import { html } from '@archlens/ui/html.ts';
import { serve } from './server.ts';
import { interactive, openInBrowser, terminal } from './start.ts';

/** Longueur du nom d'un dossier fait à partir d'une adresse. */
const MAX_FOLDER_NAME = 60;
const MAX_SUGGESTIONS = 8;
/** `AAAA-MM-JJ`, au début d'une date ISO. */
const ISO_DAY_LENGTH = 10;
const MAX_PORT = 65535;

const DIACRITICS = /[\u0300-\u036f]/g;
const NON_ALPHANUMERIC = /[^a-z0-9]+/g;
const OUTER_DASHES = /^-|-$/g;

const HELP = `archlens : comprendre et relire l'architecture d'un dépôt (TypeScript, Rust, Java)

Pour commencer
  archlens [dossier]       Ouvre l'application dans le navigateur : ce dossier, ses branches,
                           et les pull requests GitHub. Ctrl C pour l'arrêter.

Commandes
  analyze [dossier] [--ref <ref>]      Modules, interfaces, patterns, constats
  review  [dossier] [--base <ref>] [--head <ref>]
                                       Effet structurel d'une branche. Par défaut :
                                       copie de travail comparée à la branche principale
  explain <Type> [dossier]             Fiche d'un type : rôle, usage, dépendants
  export  <vue> [dossier]              Diagramme Mermaid. Vues : modules, interfaces,
                                       sequence, packages, classes, patterns
  import  <fichier.mmd|.md> [dossier]  Compare un diagramme Mermaid au code
          [--print json|mermaid]       … ou affiche le diagramme lu, normalisé
  decide  <decision.yaml>              Classe les options et rédige l'ADR

Options
      --port <n>           Port de l'application (défaut : un port libre)
  -o, --output <fichier>   Sortie ; le format suit l'extension (.md .html .json .mmd)
  -f, --format <format>    md | html | json | mermaid
      --ref <ref>          Analyse une branche, un tag ou un commit sans l'extraire
      --direct             Compare les deux refs telles quelles (défaut : depuis l'ancêtre commun)
      --decisions <dir>    review : écrit une fiche de décision YAML par point à trancher
      --fail-on <niveau>   Code de sortie 1 dès ce niveau : ${SEVERITIES.join(', ')}
      --module <nom>       export : limite packages, classes et patterns à un module
      --focus <Type>       export classes : ce type et ses voisins
      --reference <mmd>    Diagramme cible (sinon « reference » de archlens.json)
      --exclude <glob>     Fichiers à ignorer (répétable)
      --include-tests      Analyse aussi le code de test
      --no-open            N'ouvre pas le navigateur
      --quiet              Pas de progression sur stderr
`;

/** Dossier temporaire propre à l'utilisateur, pour les pages ouvertes à la volée. */
const HOME = path.join(tmpdir(), `archlens-${userInfo().username}`);
const COMMANDS = ['analyze', 'review', 'explain', 'export', 'import', 'decide'];

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(DIACRITICS, '')
    .toLowerCase()
    .replace(NON_ALPHANUMERIC, '-')
    .replace(OUTER_DASHES, '')
    .slice(0, MAX_FOLDER_NAME) || 'depot';

type Format = 'md' | 'html' | 'json' | 'mermaid';

/** Options et arguments de la ligne de commande. */
function parseCommandLine(argv: string[]) {
  const str = { type: 'string' } as const;
  const bool = { type: 'boolean' } as const;

  try {
    return parseArgs({
      argumentList: argv,
      allowPositionals: true,
      options: {
        output: { ...str, short: 'o' },
        format: { ...str, short: 'f' },
        ref: str,
        base: str,
        head: str,
        direct: bool,
        decisions: str,
        'fail-on': str,
        module: str,
        focus: str,
        reference: str,
        exclude: { ...str, multiple: true },
        'include-tests': bool,
        quiet: bool,
        'no-open': bool,
        print: str,
        port: str,
        help: { ...bool, short: 'h' },
      },
    });
  } catch (e) {
    throw new UserError(`${(e as Error).message}\nVoir « archlens --help ».`);
  }
}

type Options = ReturnType<typeof parseCommandLine>['values'];

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseCommandLine(argv);

  if (!values.help) return runCommand(values, positionals);
  process.stdout.write(HELP);

  return 0;
}

/** Compte rendu d'un diagramme comparé au code. `rank` le numérote quand il y en a plusieurs. */
function conformityMd(c: Conformity, rank: string): string {
  const g = (k: string, t: string) => {
    const x = c.deviations.filter((d) => d.kind === k);

    return x.length
      ? [
          `## ${t} (${x.length})`,
          '',
          ...x.map(
            (d) =>
              `- **${d.title}** — ${d.detail}${d.locs.length ? ` ${d.locs.map((l) => `\`${l.file}:${l.line}\``).join(', ')}` : ''}`,
          ),
          '',
        ]
      : [];
  };

  return [
    `# Diagramme ${rank}comparé au code`,
    '',
    `${c.matched.length} élément(s) reconnu(s), ${c.respected} lien(s) respecté(s), ${c.deviations.length} écart(s).`,
    '',
    ...g('imprévu', 'Dans le code, pas dans le diagramme'),
    ...g('manquant', 'Dans le diagramme, pas dans le code'),
    ...g('inconnu', 'Éléments non reconnus'),
  ].join('\n');
}

function runCommand(o: Options, positionals: string[]): Promise<number> {
  return new Cli(o).run(positionals);
}

class Cli {
  private readonly flags: Options;
  private argumentList!: string[];
  private readonly failOn: Severity | undefined;

  constructor(o: Options) {
    this.flags = o;
    this.failOn = this.flags['fail-on'] as Severity | undefined;
  }

  async run(positionals: string[]): Promise<number> {
    let cmd: string | undefined = positionals[0];

    this.argumentList = positionals.slice(1);

    if (this.failOn && !SEVERITIES.includes(this.failOn))
      throw new UserError(`--fail-on attend : ${SEVERITIES.join(', ')}.`);

    // « archlens » seul, ou suivi d'un dossier.
    if (!cmd || (!COMMANDS.includes(cmd) && existsSync(cmd) && statSync(cmd).isDirectory())) {
      if (this.flags.ref) [cmd, this.argumentList] = ['analyze', cmd ? [cmd] : []];
      else if (this.flags.base || this.flags.head) [cmd, this.argumentList] = ['review', cmd ? [cmd] : []];
      else {
        this.arity(0);

        return this.start(cmd ?? '.');
      }
    }

    switch (cmd) {
      case 'analyze': {
        this.arity(1);

        return this.emit(
          await inspectLocal(this.argumentList[0] ?? '.', { ...this.options(), ref: this.flags.ref }),
          'md',
        );
      }
      case 'review':
        return this.review();
      case 'explain':
        return this.explain();
      case 'export':
        return this.exportView();
      case 'import':
        return this.importDiagram();
      case 'decide':
        return this.decide();
    }

    throw new UserError(
      `« ${cmd} » n’est ni une commande ni un dossier. Commandes : ${COMMANDS.join(', ')}.`,
    );
  }

  private async exportView(): Promise<number> {
    this.arity(2);
    const view = this.argumentList[0];

    if (!['modules', 'interfaces', 'sequence', 'packages', 'classes', 'patterns'].includes(view))
      throw new UserError(
        `Vue inconnue : ${view ?? '(aucune)'}. Attendu : modules, interfaces, sequence, packages, classes, patterns.`,
      );
    const s = await this.snapshot(this.argumentList[1]);

    const p =
      this.flags.module &&
      s.projects.find(
        (x) =>
          x.name === this.flags.module ||
          x.id === this.flags.module ||
          x.aliases.includes(this.flags.module!),
      );

    if (this.flags.module && !p)
      throw new UserError(
        `Module introuvable : ${this.flags.module}. Disponibles : ${s.projects.map((x) => x.name).join(', ')}.`,
      );
    const types = this.selectTypes(s, p);

    const named: [string, string][] = namedDiagrams(view, s, p, types);

    if (!named.length) throw new UserError('Rien à exporter pour cette vue.');
    if (this.formatOf('mermaid') === 'mermaid' && named.length === 1) this.write(named[0][1]);
    // Un fichier .mmd ne contient qu'un diagramme : au-delà, on produit un Markdown.
    else if (path.extname(this.flags.output ?? '') === '.mmd')
      throw new UserError(
        `Cette vue produit ${named.length} diagrammes : utilisez une sortie .md, ou --module.`,
      );
    else this.write(named.map(([t, d]) => `## ${t}\n\n\`\`\`mermaid\n${d}\n\`\`\`\n`).join('\n'));

    return 0;
  }

  private async importDiagram(): Promise<number> {
    this.arity(2);
    if (!this.argumentList[0]) throw new UserError('import attend un fichier Mermaid (.mmd ou .md).');
    const ds = parseMermaid(this.read(this.argumentList[0]));

    if (this.flags.print) {
      this.printDiagrams(ds, this.flags.print);

      return 0;
    }

    const s = await this.snapshot(this.argumentList[1]);
    const res = ds.map((d) => conform(s, d));

    if (this.formatOf('md') === 'json') this.write(JSON.stringify(res, null, 2));
    else this.write(res.map((c, i) => conformityMd(c, ds.length > 1 ? `${i + 1} ` : '')).join('\n'));

    return this.failOn && res.some((c) => c.deviations.length) ? 1 : 0;
  }

  private async explain(): Promise<number> {
    this.arity(2);
    if (!this.argumentList[0]) throw new UserError('explain attend un nom de type.');
    const s = await this.snapshot(this.argumentList[1]);
    const hits = s.types.filter((t) => t.id === this.argumentList[0] || t.name === this.argumentList[0]);

    if (!hits.length) {
      const near = s.types
        .filter((t) => t.name.toLowerCase().includes(this.argumentList[0].toLowerCase()))
        .slice(0, MAX_SUGGESTIONS)
        .map((t) => t.name);

      throw new UserError(
        `Type introuvable : ${this.argumentList[0]}.${near.length ? ` Proches : ${near.join(', ')}.` : ''}`,
      );
    }

    this.write(hits.map((t) => explainMd(s, t.id)).join('\n---\n\n'));

    return 0;
  }

  private selectTypes(s: Snapshot, p: '' | Project | undefined): TypeDecl[] {
    let types = s.types.filter((t) => !p || t.project === p.id);

    if (this.flags.focus) {
      const t = types.find((x) => x.name === this.flags.focus);

      if (!t) throw new UserError(`Type introuvable : ${this.flags.focus}.`);

      const near = new Set([
        t.id,
        ...s.typeEdges.filter((e) => e.from === t.id || e.to === t.id).flatMap((e) => [e.from, e.to]),
      ]);

      types = s.types.filter((x) => near.has(x.id));
    }

    return types;
  }

  private decide(): number {
    this.arity(1);
    if (!this.argumentList[0])
      throw new UserError('decide attend une fiche YAML (créée par « review --decisions <dir> »).');
    const d = parseDecision(this.read(this.argumentList[0]), this.argumentList[0]);
    const e = evaluate(d);

    this.write(
      this.formatOf('md') === 'json'
        ? JSON.stringify({ ...d, evaluation: e }, null, 2)
        : adr(d, e, new Date().toISOString().slice(0, ISO_DAY_LENGTH)),
    );

    return 0;
  }

  private async review(): Promise<number> {
    this.arity(1);
    const at = situation(this.argumentList[0] ?? '.');
    const base = this.flags.base ?? at.base;

    if (!base)
      throw new UserError(
        'Rien à comparer : aucune différence avec la branche principale. Précisez --base <ref>, ou lancez « archlens analyze ».',
      );

    return this.emit(await this.runReview(at.root, base, at.branch), 'md');
  }

  private printDiagrams(ds: Diagram[], format: string): void {
    if (!['json', 'mermaid'].includes(format)) throw new UserError('--print attend json ou mermaid.');
    if (format === 'mermaid' && ds.length > 1)
      this.write(ds.map((d) => `\`\`\`mermaid\n${renderDiagram(d)}\n\`\`\`\n`).join('\n'));
    else this.write(format === 'json' ? JSON.stringify(ds, null, 2) : renderDiagram(ds[0]));
  }

  private readonly log = (m: string): void => {
    if (!this.flags.quiet) process.stderr.write(m + '\n');
  };

  private formatOf(dflt: Format): Format {
    const f =
      this.flags.format ??
      (
        { '.html': 'html', '.json': 'json', '.mmd': 'mermaid', '.mermaid': 'mermaid', '.md': 'md' } as Record<
          string,
          Format
        >
      )[path.extname(this.flags.output ?? '')] ??
      dflt;

    if (!['md', 'html', 'json', 'mermaid'].includes(f))
      throw new UserError(`Format inconnu : ${f}. Attendu : md, html, json, mermaid.`);

    return f as Format;
  }

  private write(s: string): void {
    if (!this.flags.output) {
      process.stdout.write(s.endsWith('\n') ? s : s + '\n');

      return;
    }

    mkdirSync(path.dirname(path.resolve(this.flags.output)), { recursive: true });
    writeFileSync(this.flags.output, s);
    this.log(`Écrit : ${this.flags.output}`);
  }

  private read(f: string): string {
    try {
      return readFileSync(f, 'utf8');
    } catch {
      throw new UserError(`Fichier illisible : ${f}`);
    }
  }

  private options() {
    return {
      includeTests: this.flags['include-tests'],
      exclude: this.flags.exclude,
      onProgress: this.log,
      reference: this.flags.reference ? parseMermaid(this.read(this.flags.reference))[0] : undefined,
    };
  }

  private async snapshot(dir = '.'): Promise<Snapshot> {
    return (await inspectLocal(dir, { ...this.options(), lenient: true, ref: this.flags.ref })).snapshot;
  }

  private exit(fs: Finding[]): 0 | 1 {
    const { failOn } = this;

    return failOn && fs.some((f) => SEVERITIES.indexOf(f.severity) <= SEVERITIES.indexOf(failOn)) ? 1 : 0;
  }

  private arity(n: number): void {
    if (this.argumentList.length > n)
      throw new UserError(`Argument en trop : « ${this.argumentList[n]} ». Voir « archlens --help ».`);
  }

  private async runReview(root: string, base: string, label?: string): Promise<Inspection> {
    const x = await compareLocal(root, {
      ...this.options(),
      base,
      head: this.flags.head,
      label,
      direct: this.flags.direct,
    });

    if (this.flags.decisions) this.writeDecisions(x.findings, this.flags.decisions);

    return x;
  }

  private writeDecisions(findings: Finding[], dir: string): void {
    mkdirSync(dir, { recursive: true });
    const ds = findings.filter((x) => x.decision);

    ds.forEach((x, i) => {
      // Ne jamais écraser une fiche déjà notée.
      try {
        writeFileSync(
          path.join(dir, `${String(i + 1).padStart(2, '0')}-${slug(x.decision!.question)}.yaml`),
          toYaml(fromFinding(x)),
          { flag: 'wx' },
        );
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    });

    this.log(`${ds.length} fiche(s) de décision dans ${dir}`);
  }

  private emit({ snapshot: s, findings, review: r, view }: Inspection, dflt: Format): 0 | 1 {
    const f = this.formatOf(dflt);

    this.write(
      f === 'md'
        ? r
          ? reviewMd(r)
          : analyzeMd(s, findings)
        : f === 'mermaid'
          ? modulesMap(s, r ? { review: r } : { external: true })
          : f === 'json'
            ? JSON.stringify(view, null, 2)
            : html(view),
    );

    return this.exit(findings);
  }

  /** Parcours sans option : l'application s'il y a quelqu'un, sinon un résumé et une page HTML. */
  private async start(dir: string): Promise<number> {
    const at = situation(dir);

    if (!this.flags.output && !this.flags.format && !this.failOn && (interactive() || this.flags.port)) {
      const port = Number(this.flags.port ?? 0);

      if (!Number.isInteger(port) || port < 0 || port > MAX_PORT)
        throw new UserError('--port attend un nombre entre 0 et 65535.');

      const app = await serve(at.root, {
        port,
        exclude: this.flags.exclude,
        includeTests: this.flags['include-tests'],
      });

      const opened = !this.flags['no-open'] && openInBrowser(app.url);

      process.stdout.write(
        `\n  archlens ${opened ? 'est ouvert dans le navigateur' : 'est prêt'} : ${app.url}\n  Dossier : ${at.root}\n  Ctrl C pour arrêter.\n\n`,
      );

      await app.closed;

      return 0;
    }

    this.log(`archlens : ${at.why}.`);

    const x =
      at.mode === 'review'
        ? await this.runReview(at.root, at.base!, at.branch)
        : await inspectLocal(at.root, this.options());

    if (this.flags.output || this.flags.format) return this.emit(x, 'md');

    const file = path.join(
      HOME,
      `${slug(path.basename(at.root))}${at.branch ? `-${slug(at.branch)}` : ''}.html`,
    );

    mkdirSync(HOME, { recursive: true, mode: 0o700 });
    writeFileSync(file, html(x.view));

    process.stdout.write(
      `${terminal(x.view, !!process.stdout.isTTY && !process.env.NO_COLOR)}\n  Page à ouvrir : ${file}\n  Pour la garder ou la partager : archlens -o revue.html\n\n`,
    );

    return this.exit(x.findings);
  }
}

function namedDiagrams(
  view: string,
  s: Snapshot,
  p: '' | Project | undefined,
  types: TypeDecl[],
): [string, string][] {
  return view === 'modules'
    ? [['Modules', modulesMap(s, { external: true })]]
    : view === 'interfaces'
      ? [['Interfaces', modulesMap(s, { kinds: ['http', 'grpc', 'message'], external: true })]]
      : view === 'sequence'
        ? [['Séquence', interfacesSequence(s)]]
        : view === 'packages'
          ? s.projects.filter((x) => x.files && (!p || x === p)).map((x) => [x.name, packagesMap(s, x.id)])
          : view === 'classes'
            ? [['Classes', classDiagram(s, types)]]
            : s.patterns
                .filter((x) => !p || x.project === p.id)
                .map((x) => [`${x.pattern} : ${x.subject}`, patternDiagram(s, x)]);
}

process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(0);
  throw e;
});

main(process.argv.slice(2)).then(
  (c) => {
    process.exitCode = c;
  },
  (e) => {
    process.stderr.write(e instanceof UserError ? `Erreur : ${e.message}\n` : `${(e as Error).stack}\n`);
    process.exitCode = 2;
  },
);
