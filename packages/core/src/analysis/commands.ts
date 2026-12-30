// Ce qu'on lance à la main : commandes d'un terminal, commandes de VS Code. TypeScript seulement.
import type { SourceTree } from '../source/tree.ts';
import type { FileFacts, Fn, TypeDecl } from '../model.ts';
import type { Index } from './index.ts';
import { isLambda } from './resolver.ts';

export interface Command {
  key: string;
  label: string;
  tech: string;
  /** Qui la lance. */ actor: string;
  line: number;
  file: FileFacts;
  fn: Fn;
  type?: TypeDecl;
  /** Fonction donnée par son nom, sinon le morceau de `fn` qui s'exécute. */
  handler?: string;
  range: [number, number];
}

/** `switch (cmd)` ou `if (cmd === 'analyze')`, dans une fonction qui lit les arguments du programme. */
const CASE = /^(?:cmd|command|commande|sub_?command|verb)\s*(?:={2,3}|:)\s*(['"])([\w:-]+)\1$/i;
const NONE = /^!(?:cmd|command|commande|sub_?command|verb)\b/i;

export function findCommands(ix: Index, tree: SourceTree): Command[] {
  const out = new Map<string, Command>();
  const manifests = new Map<string, any>();

  const manifest = (project: string) => {
    if (!manifests.has(project)) {
      const f = project === '.' ? 'package.json' : `${project}/package.json`;
      let m: unknown;

      try {
        m = JSON.parse(tree.readAll([f]).get(f) ?? '{}');
      } catch {
        m = {};
      }

      manifests.set(project, m);
    }

    return manifests.get(project);
  };

  /** Le mot tapé dans le terminal pour lancer ce programme. */
  const program = (project: string): string => {
    const { bin, name } = manifest(project);

    return (
      (bin && typeof bin === 'object' && Object.keys(bin)[0]) ||
      String(name ?? '')
        .split('/')
        .pop() ||
      project.split('/').pop()!
    );
  };

  for (const { file, fn, type } of ix.units()) {
    if (file.lang !== 'typescript') continue;
    const uses = (re: RegExp) => file.imports.some((i) => re.test(i.source));

    const add = (
      name: string,
      c: Pick<Command, 'label' | 'tech' | 'actor' | 'line' | 'range' | 'handler'>,
    ) => {
      const key = `${file.project}|commande|${name}`;

      if (!out.has(key)) out.set(key, { key, file, fn, type, ...c });
    };

    const terminal = (name: string, c: Pick<Command, 'tech' | 'line' | 'range' | 'handler'>) =>
      add(name, { label: [program(file.project), name].filter(Boolean).join(' '), actor: 'Terminal', ...c });

    if (fn.calls.some((c) => c.name === 'parseArgs') || /\bprocess\.argv\b/.test(fn.body))
      for (const f of fn.flows) {
        const name = f.kind !== 'si' ? undefined : NONE.test(f.label) ? '' : CASE.exec(f.label)?.[2];

        if (name !== undefined)
          terminal(name, { tech: 'Node', line: f.line ?? fn.line, range: [f.start, f.end] });
      }

    for (const c of fn.calls) {
      const run = c.args.at(-1);

      if (!run) continue;

      const how = {
        line: c.line,
        range: [run.start, run.end] as [number, number],
        ...(isLambda(run.text) ? {} : { handler: run.text }),
      };

      // program.command('build <dir>').action(run) ; yargs.command('build', '…', {}, run)
      if (c.name === 'action' && uses(/^(commander|cac|@commander-js\/.*)$/)) {
        const name = [...(c.recv ?? '').matchAll(/\.command\((['"`])([\w:-]+)/g)].at(-1)?.[2];

        if (name) terminal(name, { tech: 'commander', ...how });
      }

      if (c.name === 'command' && c.args.length > 2 && uses(/^yargs/)) {
        const name = /^['"`]([\w:-]+)/.exec(c.args[0].text)?.[1];

        if (name) terminal(name, { tech: 'yargs', ...how });
      }

      if (/^register(TextEditor)?Command$/.test(c.name) && uses(/^vscode$/) && c.args.length > 1) {
        const titles: { command: string; title: string }[] =
          manifest(file.project).contributes?.commands ?? [];

        const put = (id: string, x: typeof how) =>
          add(id, {
            label: titles.find((t) => t.command === id)?.title ?? id,
            tech: 'VS Code',
            actor: 'VS Code',
            ...x,
          });

        const id = ix.str(c.args[0].str, file, fn, type).value;
        const hole = /\{(\w+)\}/.exec(id)?.[1];

        if (!hole) {
          if (id) put(id, how);
          continue;
        }

        // `for (const [name, run] of Object.entries(commands))` : une commande par entrée de la table.
        const table = /^Object\.(?:entries|keys)\((\w+)\)$/.exec(
          fn.loops.find((l) => l.vars.includes(hole))?.over ?? '',
        )?.[1];

        for (const [k, w] of Object.entries(file.top.closures ?? {}))
          if (table && k.startsWith(`${table}.`)) {
            const name = id.replace(`{${hole}}`, k.slice(table.length + 1));
            const label = titles.find((t) => t.command === name)?.title ?? name;
            const key = `${file.project}|commande|${name}`;

            if (!out.has(key))
              out.set(key, {
                key,
                label,
                tech: 'VS Code',
                actor: 'VS Code',
                line: w.line,
                file,
                fn: file.top,
                range: [w.start, w.end],
              });
          }
      }
    }
  }

  return [...out.values()];
}
