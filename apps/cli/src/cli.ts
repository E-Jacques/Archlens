#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { adr, evaluate, fromFinding, parseDecision, toYaml } from '@archlens/core/decide.ts';
import type { Inspection } from '@archlens/core/inspect.ts';
import { conform } from '@archlens/core/mermaid/conform.ts';
import {
  classDiagram,
  interfacesSequence,
  modulesMap,
  packagesMap,
  patternDiagram,
  renderDiagram,
} from '@archlens/core/mermaid/export.ts';
import { parseMermaid } from '@archlens/core/mermaid/parse.ts';
import { SEVERITIES, type Finding, type Severity, type Snapshot } from '@archlens/core/model.ts';
import { analyzeMd, explainMd, reviewMd } from '@archlens/core/report/markdown.ts';
import { UserError } from '@archlens/core/source/tree.ts';
import { compareLocal, inspectLocal, situation } from '@archlens/node/repo.ts';
import { html } from '@archlens/ui/html.ts';
import { serve } from './server.ts';
import { interactive, openInBrowser, terminal } from './start.ts';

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
    .slice(0, 60) || 'depot';

type Format = 'md' | 'html' | 'json' | 'mermaid';

async function main(argv: string[]): Promise<number> {
  const str = { type: 'string' } as const;
  const bool = { type: 'boolean' } as const;
  let parsed;

  try {
    parsed = parseArgs({
      args: argv,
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

  const { values: o, positionals } = parsed;
  let [cmd, ...args] = positionals as [string | undefined, ...string[]];

  if (o.help) {
    process.stdout.write(HELP);

    return 0;
  }

  const failOn = o['fail-on'] as Severity | undefined;

  if (failOn && !SEVERITIES.includes(failOn))
    throw new UserError(`--fail-on attend : ${SEVERITIES.join(', ')}.`);

  const log = (m: string) => {
    if (!o.quiet) process.stderr.write(m + '\n');
  };

  const formatOf = (dflt: Format): Format => {
    const f =
      o.format ??
      (
        { '.html': 'html', '.json': 'json', '.mmd': 'mermaid', '.mermaid': 'mermaid', '.md': 'md' } as Record<
          string,
          Format
        >
      )[path.extname(o.output ?? '')] ??
      dflt;

    if (!['md', 'html', 'json', 'mermaid'].includes(f))
      throw new UserError(`Format inconnu : ${f}. Attendu : md, html, json, mermaid.`);

    return f as Format;
  };

  const write = (s: string) => {
    if (!o.output) {
      process.stdout.write(s.endsWith('\n') ? s : s + '\n');

      return;
    }

    mkdirSync(path.dirname(path.resolve(o.output)), { recursive: true });
    writeFileSync(o.output, s);
    log(`Écrit : ${o.output}`);
  };

  const read = (f: string) => {
    try {
      return readFileSync(f, 'utf8');
    } catch {
      throw new UserError(`Fichier illisible : ${f}`);
    }
  };

  const options = () => ({
    includeTests: o['include-tests'],
    exclude: o.exclude,
    onProgress: log,
    reference: o.reference ? parseMermaid(read(o.reference))[0] : undefined,
  });

  const snapshot = async (dir = '.'): Promise<Snapshot> =>
    (await inspectLocal(dir, { ...options(), lenient: true, ref: o.ref })).snapshot;

  const exit = (fs: Finding[]) =>
    failOn && fs.some((f) => SEVERITIES.indexOf(f.severity) <= SEVERITIES.indexOf(failOn)) ? 1 : 0;

  const arity = (n: number) => {
    if (args.length > n) throw new UserError(`Argument en trop : « ${args[n]} ». Voir « archlens --help ».`);
  };

  const runReview = async (root: string, base: string, label?: string): Promise<Inspection> => {
    const x = await compareLocal(root, { ...options(), base, head: o.head, label, direct: o.direct });

    if (o.decisions) writeDecisions(x.findings, o.decisions);

    return x;
  };

  const writeDecisions = (findings: Finding[], dir: string) => {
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

    log(`${ds.length} fiche(s) de décision dans ${dir}`);
  };

  const emit = ({ snapshot: s, findings, review: r, view }: Inspection, dflt: Format) => {
    const f = formatOf(dflt);

    write(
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

    return exit(findings);
  };

  /** Parcours sans option : l'application s'il y a quelqu'un, sinon un résumé et une page HTML. */
  const start = async (dir: string): Promise<number> => {
    const at = situation(dir);

    if (!o.output && !o.format && !failOn && (interactive() || o.port)) {
      const port = Number(o.port ?? 0);

      if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw new UserError('--port attend un nombre entre 0 et 65535.');
      const app = await serve(at.root, { port, exclude: o.exclude, includeTests: o['include-tests'] });
      const opened = !o['no-open'] && openInBrowser(app.url);

      process.stdout.write(
        `\n  archlens ${opened ? 'est ouvert dans le navigateur' : 'est prêt'} : ${app.url}\n  Dossier : ${at.root}\n  Ctrl C pour arrêter.\n\n`,
      );

      await app.closed;

      return 0;
    }

    log(`archlens : ${at.why}.`);

    const x =
      at.mode === 'review'
        ? await runReview(at.root, at.base!, at.branch)
        : await inspectLocal(at.root, options());

    if (o.output || o.format) return emit(x, 'md');

    const file = path.join(
      HOME,
      `${slug(path.basename(at.root))}${at.branch ? `-${slug(at.branch)}` : ''}.html`,
    );

    mkdirSync(HOME, { recursive: true, mode: 0o700 });
    writeFileSync(file, html(x.view));

    process.stdout.write(
      `${terminal(x.view, !!process.stdout.isTTY && !process.env.NO_COLOR)}\n  Page à ouvrir : ${file}\n  Pour la garder ou la partager : archlens -o revue.html\n\n`,
    );

    return exit(x.findings);
  };

  // « archlens » seul, ou suivi d'un dossier.
  if (!cmd || (!COMMANDS.includes(cmd) && existsSync(cmd) && statSync(cmd).isDirectory())) {
    if (o.ref) [cmd, args] = ['analyze', cmd ? [cmd] : []];
    else if (o.base || o.head) [cmd, args] = ['review', cmd ? [cmd] : []];
    else {
      arity(0);

      return start(cmd ?? '.');
    }
  }

  switch (cmd) {
    case 'analyze': {
      arity(1);

      return emit(await inspectLocal(args[0] ?? '.', { ...options(), ref: o.ref }), 'md');
    }
    case 'review': {
      arity(1);
      const at = situation(args[0] ?? '.');
      const base = o.base ?? at.base;

      if (!base)
        throw new UserError(
          'Rien à comparer : aucune différence avec la branche principale. Précisez --base <ref>, ou lancez « archlens analyze ».',
        );

      return emit(await runReview(at.root, base, at.branch), 'md');
    }
    case 'explain': {
      arity(2);
      if (!args[0]) throw new UserError('explain attend un nom de type.');
      const s = await snapshot(args[1]);
      const hits = s.types.filter((t) => t.id === args[0] || t.name === args[0]);

      if (!hits.length) {
        const near = s.types
          .filter((t) => t.name.toLowerCase().includes(args[0].toLowerCase()))
          .slice(0, 8)
          .map((t) => t.name);

        throw new UserError(
          `Type introuvable : ${args[0]}.${near.length ? ` Proches : ${near.join(', ')}.` : ''}`,
        );
      }

      write(hits.map((t) => explainMd(s, t.id)).join('\n---\n\n'));

      return 0;
    }
    case 'export': {
      arity(2);
      const view = args[0];

      if (!['modules', 'interfaces', 'sequence', 'packages', 'classes', 'patterns'].includes(view))
        throw new UserError(
          `Vue inconnue : ${view ?? '(aucune)'}. Attendu : modules, interfaces, sequence, packages, classes, patterns.`,
        );
      const s = await snapshot(args[1]);

      const p =
        o.module &&
        s.projects.find((x) => x.name === o.module || x.id === o.module || x.aliases.includes(o.module!));

      if (o.module && !p)
        throw new UserError(
          `Module introuvable : ${o.module}. Disponibles : ${s.projects.map((x) => x.name).join(', ')}.`,
        );
      let types = s.types.filter((t) => !p || t.project === p.id);

      if (o.focus) {
        const t = types.find((x) => x.name === o.focus);

        if (!t) throw new UserError(`Type introuvable : ${o.focus}.`);

        const near = new Set([
          t.id,
          ...s.typeEdges.filter((e) => e.from === t.id || e.to === t.id).flatMap((e) => [e.from, e.to]),
        ]);

        types = s.types.filter((x) => near.has(x.id));
      }

      const named: [string, string][] =
        view === 'modules'
          ? [['Modules', modulesMap(s, { external: true })]]
          : view === 'interfaces'
            ? [['Interfaces', modulesMap(s, { kinds: ['http', 'grpc', 'message'], external: true })]]
            : view === 'sequence'
              ? [['Séquence', interfacesSequence(s)]]
              : view === 'packages'
                ? s.projects
                    .filter((x) => x.files && (!p || x === p))
                    .map((x) => [x.name, packagesMap(s, x.id)])
                : view === 'classes'
                  ? [['Classes', classDiagram(s, types)]]
                  : s.patterns
                      .filter((x) => !p || x.project === p.id)
                      .map((x) => [`${x.pattern} : ${x.subject}`, patternDiagram(s, x)]);

      if (!named.length) throw new UserError('Rien à exporter pour cette vue.');
      if (formatOf('mermaid') === 'mermaid' && named.length === 1) write(named[0][1]);
      // Un fichier .mmd ne contient qu'un diagramme : au-delà, on produit un Markdown.
      else if (path.extname(o.output ?? '') === '.mmd')
        throw new UserError(
          `Cette vue produit ${named.length} diagrammes : utilisez une sortie .md, ou --module.`,
        );
      else write(named.map(([t, d]) => `## ${t}\n\n\`\`\`mermaid\n${d}\n\`\`\`\n`).join('\n'));

      return 0;
    }
    case 'import': {
      arity(2);
      if (!args[0]) throw new UserError('import attend un fichier Mermaid (.mmd ou .md).');
      const ds = parseMermaid(read(args[0]));

      if (o.print) {
        if (!['json', 'mermaid'].includes(o.print)) throw new UserError('--print attend json ou mermaid.');
        if (o.print === 'mermaid' && ds.length > 1)
          write(ds.map((d) => `\`\`\`mermaid\n${renderDiagram(d)}\n\`\`\`\n`).join('\n'));
        else write(o.print === 'json' ? JSON.stringify(ds, null, 2) : renderDiagram(ds[0]));

        return 0;
      }

      const s = await snapshot(args[1]);
      const res = ds.map((d) => conform(s, d));

      if (formatOf('md') === 'json') write(JSON.stringify(res, null, 2));
      else
        write(
          res
            .map((c, i) => {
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
                `# Diagramme ${ds.length > 1 ? `${i + 1} ` : ''}comparé au code`,
                '',
                `${c.matched.length} élément(s) reconnu(s), ${c.respected} lien(s) respecté(s), ${c.deviations.length} écart(s).`,
                '',
                ...g('imprévu', 'Dans le code, pas dans le diagramme'),
                ...g('manquant', 'Dans le diagramme, pas dans le code'),
                ...g('inconnu', 'Éléments non reconnus'),
              ].join('\n');
            })
            .join('\n'),
        );

      return failOn && res.some((c) => c.deviations.length) ? 1 : 0;
    }
    case 'decide': {
      arity(1);
      if (!args[0])
        throw new UserError('decide attend une fiche YAML (créée par « review --decisions <dir> »).');
      const d = parseDecision(read(args[0]), args[0]);
      const e = evaluate(d);

      write(
        formatOf('md') === 'json'
          ? JSON.stringify({ ...d, evaluation: e }, null, 2)
          : adr(d, e, new Date().toISOString().slice(0, 10)),
      );

      return 0;
    }
  }

  throw new UserError(`« ${cmd} » n’est ni une commande ni un dossier. Commandes : ${COMMANDS.join(', ')}.`);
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
