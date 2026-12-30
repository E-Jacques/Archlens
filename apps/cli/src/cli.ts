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
  type TypeDeclaration,
} from '@archlens/core/model.ts';
import { analyzeMarkdown, explainMarkdown, reviewMarkdown } from '@archlens/core/report/markdown.ts';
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

const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(DIACRITICS, '')
    .toLowerCase()
    .replace(NON_ALPHANUMERIC, '-')
    .replace(OUTER_DASHES, '')
    .slice(0, MAX_FOLDER_NAME) || 'depot';

type Format = 'md' | 'html' | 'json' | 'mermaid';

/** Options et arguments de la ligne de commande. */
function parseCommandLine(commandLine: string[]) {
  const string = { type: 'string' } as const;
  const booleanFlag = { type: 'boolean' } as const;

  try {
    return parseArgs({
      argumentList: commandLine,
      allowPositionals: true,
      options: {
        output: { ...string, short: 'o' },
        format: { ...string, short: 'f' },
        ref: string,
        base: string,
        head: string,
        direct: booleanFlag,
        decisions: string,
        'fail-on': string,
        module: string,
        focus: string,
        reference: string,
        exclude: { ...string, multiple: true },
        'include-tests': booleanFlag,
        quiet: booleanFlag,
        'no-open': booleanFlag,
        print: string,
        port: string,
        help: { ...booleanFlag, short: 'h' },
      },
    });
  } catch (error) {
    throw new UserError(`${(error as Error).message}\nVoir « archlens --help ».`);
  }
}

type Options = ReturnType<typeof parseCommandLine>['values'];

async function main(commandLine: string[]): Promise<number> {
  const { values, positionals } = parseCommandLine(commandLine);

  if (!values.help) return runCommand(values, positionals);
  process.stdout.write(HELP);

  return 0;
}

/** Compte rendu d'un diagramme comparé au code. `rank` le numérote quand il y en a plusieurs. */
function conformityMarkdown(conformity: Conformity, rank: string): string {
  const bullets = (key: string, text: string) => {
    const deviations = conformity.deviations.filter((deviation) => deviation.kind === key);

    return deviations.length
      ? [
          `## ${text} (${deviations.length})`,
          '',
          ...deviations.map(
            (deviation) =>
              `- **${deviation.title}** — ${deviation.detail}${deviation.locs.length ? ` ${deviation.locs.map((location) => `\`${location.file}:${location.line}\``).join(', ')}` : ''}`,
          ),
          '',
        ]
      : [];
  };

  return [
    `# Diagramme ${rank}comparé au code`,
    '',
    `${conformity.matched.length} élément(s) reconnu(s), ${conformity.respected} lien(s) respecté(s), ${conformity.deviations.length} écart(s).`,
    '',
    ...bullets('imprévu', 'Dans le code, pas dans le diagramme'),
    ...bullets('manquant', 'Dans le diagramme, pas dans le code'),
    ...bullets('inconnu', 'Éléments non reconnus'),
  ].join('\n');
}

function runCommand(options: Options, positionals: string[]): Promise<number> {
  return new Cli(options).run(positionals);
}

class Cli {
  private readonly flags: Options;
  private argumentList!: string[];
  private readonly failOn: Severity | undefined;

  constructor(options: Options) {
    this.flags = options;
    this.failOn = this.flags['fail-on'] as Severity | undefined;
  }

  async run(positionals: string[]): Promise<number> {
    let command: string | undefined = positionals[0];

    this.argumentList = positionals.slice(1);

    if (this.failOn && !SEVERITIES.includes(this.failOn))
      throw new UserError(`--fail-on attend : ${SEVERITIES.join(', ')}.`);

    // « archlens » seul, ou suivi d'un dossier.
    if (!command || (!COMMANDS.includes(command) && existsSync(command) && statSync(command).isDirectory())) {
      if (this.flags.ref) [command, this.argumentList] = ['analyze', command ? [command] : []];
      else if (this.flags.base || this.flags.head)
        [command, this.argumentList] = ['review', command ? [command] : []];
      else {
        this.arity(0);

        return this.start(command ?? '.');
      }
    }

    switch (command) {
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
      `« ${command} » n’est ni une commande ni un dossier. Commandes : ${COMMANDS.join(', ')}.`,
    );
  }

  private async exportView(): Promise<number> {
    this.arity(2);
    const view = this.argumentList[0];

    if (!['modules', 'interfaces', 'sequence', 'packages', 'classes', 'patterns'].includes(view))
      throw new UserError(
        `Vue inconnue : ${view ?? '(aucune)'}. Attendu : modules, interfaces, sequence, packages, classes, patterns.`,
      );
    const snapshot = await this.snapshot(this.argumentList[1]);

    const project =
      this.flags.module &&
      snapshot.projects.find(
        (project) =>
          project.name === this.flags.module ||
          project.id === this.flags.module ||
          project.aliases.includes(this.flags.module!),
      );

    if (this.flags.module && !project)
      throw new UserError(
        `Module introuvable : ${this.flags.module}. Disponibles : ${snapshot.projects.map((project) => project.name).join(', ')}.`,
      );
    const types = this.selectTypes(snapshot, project);

    const named: [string, string][] = namedDiagrams(view, snapshot, project, types);

    if (!named.length) throw new UserError('Rien à exporter pour cette vue.');
    if (this.formatOf('mermaid') === 'mermaid' && named.length === 1) this.write(named[0][1]);
    // Un fichier .mmd ne contient qu'un diagramme : au-delà, on produit un Markdown.
    else if (path.extname(this.flags.output ?? '') === '.mmd')
      throw new UserError(
        `Cette vue produit ${named.length} diagrammes : utilisez une sortie .md, ou --module.`,
      );
    else
      this.write(
        named
          .map(([text, description]) => `## ${text}\n\n\`\`\`mermaid\n${description}\n\`\`\`\n`)
          .join('\n'),
      );

    return 0;
  }

  private async importDiagram(): Promise<number> {
    this.arity(2);
    if (!this.argumentList[0]) throw new UserError('import attend un fichier Mermaid (.mmd ou .md).');
    const diagrams = parseMermaid(this.read(this.argumentList[0]));

    if (this.flags.print) {
      this.printDiagrams(diagrams, this.flags.print);

      return 0;
    }

    const snapshot = await this.snapshot(this.argumentList[1]);
    const result = diagrams.map((diagram) => conform(snapshot, diagram));

    if (this.formatOf('md') === 'json') this.write(JSON.stringify(result, null, 2));
    else
      this.write(
        result
          .map((conformity, index) =>
            conformityMarkdown(conformity, diagrams.length > 1 ? `${index + 1} ` : ''),
          )
          .join('\n'),
      );

    return this.failOn && result.some((conformity) => conformity.deviations.length) ? 1 : 0;
  }

  private async explain(): Promise<number> {
    this.arity(2);
    if (!this.argumentList[0]) throw new UserError('explain attend un nom de type.');
    const snapshot = await this.snapshot(this.argumentList[1]);
    const hits = snapshot.types.filter(
      (type) => type.id === this.argumentList[0] || type.name === this.argumentList[0],
    );

    if (!hits.length) {
      const near = snapshot.types
        .filter((type) => type.name.toLowerCase().includes(this.argumentList[0].toLowerCase()))
        .slice(0, MAX_SUGGESTIONS)
        .map((type) => type.name);

      throw new UserError(
        `Type introuvable : ${this.argumentList[0]}.${near.length ? ` Proches : ${near.join(', ')}.` : ''}`,
      );
    }

    this.write(hits.map((type) => explainMarkdown(snapshot, type.id)).join('\n---\n\n'));

    return 0;
  }

  private selectTypes(snapshot: Snapshot, project: '' | Project | undefined): TypeDeclaration[] {
    let types = snapshot.types.filter((type) => !project || type.project === project.id);

    if (this.flags.focus) {
      const type = types.find((type) => type.name === this.flags.focus);

      if (!type) throw new UserError(`Type introuvable : ${this.flags.focus}.`);

      const near = new Set([
        type.id,
        ...snapshot.typeEdges
          .filter((edge) => edge.from === type.id || edge.to === type.id)
          .flatMap((edge) => [edge.from, edge.to]),
      ]);

      types = snapshot.types.filter((type) => near.has(type.id));
    }

    return types;
  }

  private decide(): number {
    this.arity(1);
    if (!this.argumentList[0])
      throw new UserError('decide attend une fiche YAML (créée par « review --decisions <dir> »).');
    const decision = parseDecision(this.read(this.argumentList[0]), this.argumentList[0]);
    const evaluation = evaluate(decision);

    this.write(
      this.formatOf('md') === 'json'
        ? JSON.stringify({ ...decision, evaluation: evaluation }, null, 2)
        : adr(decision, evaluation, new Date().toISOString().slice(0, ISO_DAY_LENGTH)),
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

  private printDiagrams(diagrams: Diagram[], format: string): void {
    if (!['json', 'mermaid'].includes(format)) throw new UserError('--print attend json ou mermaid.');
    if (format === 'mermaid' && diagrams.length > 1)
      this.write(diagrams.map((diagram) => `\`\`\`mermaid\n${renderDiagram(diagram)}\n\`\`\`\n`).join('\n'));
    else this.write(format === 'json' ? JSON.stringify(diagrams, null, 2) : renderDiagram(diagrams[0]));
  }

  private readonly log = (line: string): void => {
    if (!this.flags.quiet) process.stderr.write(line + '\n');
  };

  private formatOf(fallback: Format): Format {
    const file =
      this.flags.format ??
      (
        { '.html': 'html', '.json': 'json', '.mmd': 'mermaid', '.mermaid': 'mermaid', '.md': 'md' } as Record<
          string,
          Format
        >
      )[path.extname(this.flags.output ?? '')] ??
      fallback;

    if (!['md', 'html', 'json', 'mermaid'].includes(file))
      throw new UserError(`Format inconnu : ${file}. Attendu : md, html, json, mermaid.`);

    return file as Format;
  }

  private write(text: string): void {
    if (!this.flags.output) {
      process.stdout.write(text.endsWith('\n') ? text : text + '\n');

      return;
    }

    mkdirSync(path.dirname(path.resolve(this.flags.output)), { recursive: true });
    writeFileSync(this.flags.output, text);
    this.log(`Écrit : ${this.flags.output}`);
  }

  private read(file: string): string {
    try {
      return readFileSync(file, 'utf8');
    } catch {
      throw new UserError(`Fichier illisible : ${file}`);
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

  private async snapshot(folder = '.'): Promise<Snapshot> {
    return (await inspectLocal(folder, { ...this.options(), lenient: true, ref: this.flags.ref })).snapshot;
  }

  private exit(findings: Finding[]): 0 | 1 {
    const { failOn } = this;

    return failOn &&
      findings.some((finding) => SEVERITIES.indexOf(finding.severity) <= SEVERITIES.indexOf(failOn))
      ? 1
      : 0;
  }

  private arity(count: number): void {
    if (this.argumentList.length > count)
      throw new UserError(`Argument en trop : « ${this.argumentList[count]} ». Voir « archlens --help ».`);
  }

  private async runReview(root: string, base: string, label?: string): Promise<Inspection> {
    const inspection = await compareLocal(root, {
      ...this.options(),
      base,
      head: this.flags.head,
      label,
      direct: this.flags.direct,
    });

    if (this.flags.decisions) this.writeDecisions(inspection.findings, this.flags.decisions);

    return inspection;
  }

  private writeDecisions(findings: Finding[], folder: string): void {
    mkdirSync(folder, { recursive: true });
    const otherFindings = findings.filter((finding) => finding.decision);

    otherFindings.forEach((finding, index) => {
      // Ne jamais écraser une fiche déjà notée.
      try {
        writeFileSync(
          path.join(folder, `${String(index + 1).padStart(2, '0')}-${slug(finding.decision!.question)}.yaml`),
          toYaml(fromFinding(finding)),
          { flag: 'wx' },
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    });

    this.log(`${otherFindings.length} fiche(s) de décision dans ${folder}`);
  }

  private emit({ snapshot: snapshot, findings, review: review, view }: Inspection, fallback: Format): 0 | 1 {
    const format = this.formatOf(fallback);

    this.write(
      format === 'md'
        ? review
          ? reviewMarkdown(review)
          : analyzeMarkdown(snapshot, findings)
        : format === 'mermaid'
          ? modulesMap(snapshot, review ? { review: review } : { external: true })
          : format === 'json'
            ? JSON.stringify(view, null, 2)
            : html(view),
    );

    return this.exit(findings);
  }

  /** Parcours sans option : l'application s'il y a quelqu'un, sinon un résumé et une page HTML. */
  private async start(folder: string): Promise<number> {
    const at = situation(folder);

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

    const inspection =
      at.mode === 'review'
        ? await this.runReview(at.root, at.base!, at.branch)
        : await inspectLocal(at.root, this.options());

    if (this.flags.output || this.flags.format) return this.emit(inspection, 'md');

    const file = path.join(
      HOME,
      `${slug(path.basename(at.root))}${at.branch ? `-${slug(at.branch)}` : ''}.html`,
    );

    mkdirSync(HOME, { recursive: true, mode: 0o700 });
    writeFileSync(file, html(inspection.view));

    process.stdout.write(
      `${terminal(inspection.view, !!process.stdout.isTTY && !process.env.NO_COLOR)}\n  Page à ouvrir : ${file}\n  Pour la garder ou la partager : archlens -o revue.html\n\n`,
    );

    return this.exit(inspection.findings);
  }
}

function namedDiagrams(
  view: string,
  snapshot: Snapshot,
  project: '' | Project | undefined,
  types: TypeDeclaration[],
): [string, string][] {
  return view === 'modules'
    ? [['Modules', modulesMap(snapshot, { external: true })]]
    : view === 'interfaces'
      ? [['Interfaces', modulesMap(snapshot, { kinds: ['http', 'grpc', 'message'], external: true })]]
      : view === 'sequence'
        ? [['Séquence', interfacesSequence(snapshot)]]
        : view === 'packages'
          ? snapshot.projects
              .filter((otherProject) => otherProject.files && (!project || otherProject === project))
              .map((project) => [project.name, packagesMap(snapshot, project.id)])
          : view === 'classes'
            ? [['Classes', classDiagram(snapshot, types)]]
            : snapshot.patterns
                .filter((pattern) => !project || pattern.project === project.id)
                .map((pattern) => [
                  `${pattern.pattern} : ${pattern.subject}`,
                  patternDiagram(snapshot, pattern),
                ]);
}

process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(
      error instanceof UserError ? `Erreur : ${error.message}\n` : `${(error as Error).stack}\n`,
    );
    process.exitCode = 2;
  },
);
