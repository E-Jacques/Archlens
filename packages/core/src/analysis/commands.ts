// Ce qu'on lance à la main : commandes d'un terminal, commandes de VS Code. TypeScript seulement.
import type { SourceTree } from '../source/tree.ts';
import type { Call, FileFacts, Callable, TypeDeclaration } from '../model.ts';
import type { Index } from './index.ts';
import { isLambda } from './resolver.ts';

export interface Command {
  key: string;
  label: string;
  tech: string;
  /** Qui la lance. */
  actor: string;
  line: number;
  file: FileFacts;
  callable: Callable;
  type?: TypeDeclaration;
  /** Fonction donnée par son nom, sinon le morceau de `fn` qui s'exécute. */
  handler?: string;
  range: [number, number];
}

type Launch = Pick<Command, 'line' | 'range' | 'handler'>;
type Unit = { file: FileFacts; callable: Callable; type?: TypeDeclaration };

interface VsCodeCommand {
  command: string;
  title: string;
}

interface Manifest {
  name?: string;
  bin?: string | Record<string, string>;
  contributes?: { commands?: VsCodeCommand[] };
}

const TERMINAL = 'Terminal';
const VS_CODE = 'VS Code';
const ROOT_PROJECT = '.';
const MANIFEST_FILE = 'package.json';

/** `switch (cmd)` ou `if (cmd === 'analyze')`, dans une fonction qui lit les arguments du programme. */
const COMMAND_CASE = /^(?:cmd|command|commande|sub_?command|verb)\s*(?:={2,3}|:)\s*(['"])([\w:-]+)\1$/i;
const NO_COMMAND = /^!(?:cmd|command|commande|sub_?command|verb)\b/i;
const READS_ARGV = /\bprocess\.argv\b/;

const COMMANDER_PACKAGE = /^(commander|cac|@commander-js\/.*)$/;
const COMMANDER_NAME = /\.command\((['"`])([\w:-]+)/g;
const YARGS_PACKAGE = /^yargs/;
const YARGS_NAME = /^['"`]([\w:-]+)/;

const VS_CODE_PACKAGE = /^vscode$/;
const VS_CODE_REGISTER = /^register(TextEditor)?Command$/;
const PLACEHOLDER = /\{(\w+)\}/;
const TABLE_LOOP = /^Object\.(?:entries|keys)\((\w+)\)$/;

export const findCommands = (index: Index, tree: SourceTree): Command[] =>
  new CommandFinder(index, tree).find();

class CommandFinder {
  private readonly found = new Map<string, Command>();
  private readonly manifests = new Map<string, Manifest>();
  private readonly index: Index;
  private readonly tree: SourceTree;

  constructor(index: Index, tree: SourceTree) {
    this.index = index;
    this.tree = tree;
  }

  find(): Command[] {
    for (const unit of this.index.units()) {
      if (unit.file.lang !== 'typescript') continue;

      this.findArgvCases(unit);

      for (const call of unit.callable.calls) this.findRegistration(unit, call);
    }

    return [...this.found.values()];
  }

  /** Les cas d'une fonction qui lit elle-même les arguments du programme. */
  private findArgvCases(unit: Unit): void {
    const { callable: callable } = unit;

    if (!callable.calls.some((call) => call.name === 'parseArgs') && !READS_ARGV.test(callable.body)) return;

    for (const flow of callable.flows) {
      if (flow.kind !== 'si') continue;

      const name = NO_COMMAND.test(flow.label) ? '' : COMMAND_CASE.exec(flow.label)?.[2];

      if (name !== undefined)
        this.addTerminal(unit, name, 'Node', {
          line: flow.line ?? callable.line,
          range: [flow.start, flow.end],
        });
    }
  }

  /** Une commande déclarée par un appel de bibliothèque, dont le dernier argument est ce qui s'exécute. */
  private findRegistration(unit: Unit, call: Call): void {
    const run = call.argumentList.at(-1);

    if (!run) return;

    const launch: Launch = {
      line: call.line,
      range: [run.start, run.end],
      ...(isLambda(run.text) ? {} : { handler: run.text }),
    };

    this.findCommander(unit, call, launch);
    this.findYargs(unit, call, launch);
    this.findVsCode(unit, call, launch);
  }

  /** `program.command('build <dir>').action(run)` */
  private findCommander(unit: Unit, call: Call, launch: Launch): void {
    if (call.name !== 'action' || !imports(unit.file, COMMANDER_PACKAGE)) return;

    const name = [...(call.receiver ?? '').matchAll(COMMANDER_NAME)].at(-1)?.[2];

    if (name) this.addTerminal(unit, name, 'commander', launch);
  }

  /** `yargs.command('build', '…', {}, run)` */
  private findYargs(unit: Unit, call: Call, launch: Launch): void {
    if (call.name !== 'command' || call.argumentList.length <= 2 || !imports(unit.file, YARGS_PACKAGE))
      return;

    const name = YARGS_NAME.exec(call.argumentList[0].text)?.[1];

    if (name) this.addTerminal(unit, name, 'yargs', launch);
  }

  /** `commands.registerCommand('archlens.revue', run)` */
  private findVsCode(unit: Unit, call: Call, launch: Launch): void {
    const { file, callable: callable, type } = unit;

    if (!VS_CODE_REGISTER.test(call.name) || call.argumentList.length < 2 || !imports(file, VS_CODE_PACKAGE))
      return;

    const id = this.index.evaluate(call.argumentList[0].string, file, callable, type).value;
    const placeholder = PLACEHOLDER.exec(id)?.[1];

    if (placeholder) this.findVsCodeTable(unit, id, placeholder);
    else if (id) this.addVsCode(unit, id, launch);
  }

  /** `for (const [name, run] of Object.entries(commands))` : une commande par entrée de la table. */
  private findVsCodeTable({ file, callable: callable }: Unit, id: string, placeholder: string): void {
    const loop = callable.loops.find((loop) => loop.variables.includes(placeholder));
    const table = TABLE_LOOP.exec(loop?.over ?? '')?.[1];

    if (!table) return;

    const prefix = `${table}.`;

    for (const [key, closure] of Object.entries(file.top.closures ?? {})) {
      if (!key.startsWith(prefix)) continue;

      const name = id.replace(`{${placeholder}}`, key.slice(prefix.length));

      this.addVsCode({ file, callable: file.top }, name, {
        line: closure.line,
        range: [closure.start, closure.end],
      });
    }
  }

  private addTerminal(unit: Unit, name: string, tech: string, launch: Launch): void {
    const label = [this.program(unit.file.project), name].filter(Boolean).join(' ');

    this.add(unit, name, { label, tech, actor: TERMINAL, ...launch });
  }

  private addVsCode(unit: Unit, id: string, launch: Launch): void {
    const declared = this.manifest(unit.file.project).contributes?.commands ?? [];
    const label = declared.find((entry) => entry.command === id)?.title ?? id;

    this.add(unit, id, { label, tech: VS_CODE, actor: VS_CODE, ...launch });
  }

  /** La première déclaration d'une commande l'emporte. */
  private add(unit: Unit, name: string, command: Omit<Command, 'key' | keyof Unit>): void {
    const key = `${unit.file.project}|commande|${name}`;

    if (!this.found.has(key)) this.found.set(key, { key, ...unit, ...command });
  }

  /** Le mot tapé dans le terminal pour lancer ce programme. */
  private program(project: string): string {
    const { bin, name } = this.manifest(project);
    const declared = bin && typeof bin === 'object' ? Object.keys(bin)[0] : undefined;

    return declared || lastSegment(String(name ?? '')) || lastSegment(project);
  }

  private manifest(project: string): Manifest {
    const known = this.manifests.get(project);

    if (known) return known;

    const manifest = this.readManifest(project);

    this.manifests.set(project, manifest);

    return manifest;
  }

  private readManifest(project: string): Manifest {
    const file = project === ROOT_PROJECT ? MANIFEST_FILE : `${project}/${MANIFEST_FILE}`;

    try {
      return JSON.parse(this.tree.readAll([file]).get(file) ?? '{}');
    } catch {
      return {};
    }
  }
}

const imports = (file: FileFacts, source: RegExp): boolean =>
  file.imports.some((imported) => source.test(imported.source));
const lastSegment = (name: string): string => name.split('/').at(-1) ?? '';
