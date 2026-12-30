// Ce qu'on lance à la main : commandes d'un terminal, commandes de VS Code.
// Une bibliothèque connue d'abord, puis les cas d'un `switch` ou d'un `match` sur les arguments, sinon le point d'entrée du programme.
import type { SourceTree } from '../source/tree.ts';
import type { Call, FileFacts, Callable, InterfacePoint, TypeDeclaration } from '../model.ts';
import * as posix from '../posix.ts';
import { findJavaCommands, javaProgram } from './commands-java.ts';
import { findRustCommands, rustPrograms } from './commands-rust.ts';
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

export type Launch = Pick<Command, 'line' | 'range' | 'handler'>;
/** Une fonction, et la classe qui la porte. */
export type Unit = { file: FileFacts; callable: Callable; type?: TypeDeclaration };
/** Une commande de terminal. `words` : ce qu'on tape après le nom du programme ; `program` : ce nom, s'il est écrit dans le code. */
export interface TerminalCommand {
  unit: Unit;
  words: string[];
  tech: string;
  launch: Launch;
  program?: string;
}

/** Toute la fonction. */
export const wholeOf = (callable: Callable): Launch => ({ line: callable.line, range: [-1, Infinity] });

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
const FILE_EXTENSION = /(\.d)?\.\w+$/;
const SOURCE_FOLDER = /(^|\/)src\//;

const COMMANDER_PACKAGE = /^(commander|cac|@commander-js\/.*)$/;
const COMMANDER_NAME = /\.command\((['"`])([\w:-]+)/g;
const YARGS_PACKAGE = /^yargs/;
const YARGS_NAME = /^['"`]([\w:-]+)/;

const VS_CODE_PACKAGE = /^vscode$/;
const VS_CODE_REGISTER = /^register(TextEditor)?Command$/;
const PLACEHOLDER = /\{(\w+)\}/;
const TABLE_LOOP = /^Object\.(?:entries|keys)\((\w+)\)$/;

export const findCommands = (index: Index, tree: SourceTree, interfaces: InterfacePoint[]): Command[] =>
  new CommandFinder(index, tree).find(interfaces);

class CommandFinder {
  private readonly found = new Map<string, Command>();
  private readonly manifests = new Map<string, Manifest>();
  private readonly readers = new Map<FileFacts, boolean>();
  private readonly index: Index;
  private readonly tree: SourceTree;

  constructor(index: Index, tree: SourceTree) {
    this.index = index;
    this.tree = tree;
  }

  find(interfaces: InterfacePoint[]): Command[] {
    for (const unit of this.index.units()) {
      if (unit.file.lang !== 'typescript') continue;

      this.findArgvCases(unit);

      for (const call of unit.callable.calls) this.findRegistration(unit, call);
    }

    for (const command of [...findRustCommands(this.index), ...findJavaCommands(this.index)])
      this.addTerminal(command);

    this.findPrograms(interfaces);

    return [...this.found.values()];
  }

  /** Un programme dont aucune commande n'est reconnue : son point d'entrée. Un serveur se lit déjà par ses routes et ses messages. */
  private findPrograms(interfaces: InterfacePoint[]): void {
    const known = new Set([
      ...[...this.found.values()].map((command) => command.file.project),
      ...interfaces
        .filter((point) => point.role === 'server' || point.role === 'subscribe')
        .map((point) => point.project),
    ]);

    const programs = [...rustPrograms(this.index), ...javaProgram(this.index), ...this.nodePrograms()];

    for (const program of programs) if (!known.has(program.unit.file.project)) this.addTerminal(program);
  }

  /** Les fichiers que `bin` désigne dans un `package.json`, ou la source dont ils sont issus. */
  private nodePrograms(): TerminalCommand[] {
    const projects = new Set(this.index.files.map((file) => file.project));

    return [...projects].flatMap((project) => {
      const { bin } = this.manifest(project);
      const declared = typeof bin === 'string' ? { [this.program(project)]: bin } : (bin ?? {});

      return Object.entries(declared).flatMap(([program, path]): TerminalCommand[] => {
        const file = this.sourceOf(project, path);

        return file
          ? [
              {
                unit: { file, callable: file.top },
                words: [],
                tech: 'Node',
                program,
                launch: wholeOf(file.top),
              },
            ]
          : [];
      });
    });
  }

  private sourceOf(project: string, path: string): FileFacts | undefined {
    const bare = (path: string) => path.replace(FILE_EXTENSION, '');
    const wanted = bare(posix.normalize(posix.join(project, path)));
    const own = this.index.files.filter((file) => file.project === project && file.lang === 'typescript');

    return (
      own.find((file) => bare(file.path) === wanted) ??
      own
        .filter(
          (file) => lastSegment(bare(file.path)) === lastSegment(wanted) && SOURCE_FOLDER.test(file.path),
        )
        .sort((first, second) => first.path.length - second.path.length)[0]
    );
  }

  /** Les cas d'une fonction qui lit elle-même les arguments du programme. */
  private findArgvCases(unit: Unit): void {
    const { callable } = unit;

    if (!this.readsArguments(unit.file)) return;

    for (const flow of callable.flows) {
      if (flow.kind !== 'si') continue;

      const name = NO_COMMAND.test(flow.label) ? '' : COMMAND_CASE.exec(flow.label)?.[2];

      if (name !== undefined)
        this.addTerminal({
          unit,
          words: name ? [name] : [],
          tech: 'Node',
          launch: { line: flow.line ?? callable.line, range: [flow.start, flow.end] },
        });
    }
  }

  /** Les arguments sont parfois lus dans une fonction, et aiguillés dans une autre du même fichier. */
  private readsArguments(file: FileFacts): boolean {
    const old = this.readers.get(file);

    if (old !== undefined) return old;

    const callables = [file.top, ...file.functions, ...file.types.flatMap((type) => type.methods)];

    const reads = callables.some(
      (callable) =>
        callable.calls.some((call) => call.name === 'parseArgs') || READS_ARGV.test(callable.body),
    );

    this.readers.set(file, reads);

    return reads;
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

    if (name) this.addTerminal({ unit, words: [name], tech: 'commander', launch });
  }

  /** `yargs.command('build', '…', {}, run)` */
  private findYargs(unit: Unit, call: Call, launch: Launch): void {
    if (call.name !== 'command' || call.argumentList.length <= 2 || !imports(unit.file, YARGS_PACKAGE))
      return;

    const name = YARGS_NAME.exec(call.argumentList[0].text)?.[1];

    if (name) this.addTerminal({ unit, words: [name], tech: 'yargs', launch });
  }

  /** `commands.registerCommand('archlens.revue', run)` */
  private findVsCode(unit: Unit, call: Call, launch: Launch): void {
    const { file, callable, type } = unit;

    if (!VS_CODE_REGISTER.test(call.name) || call.argumentList.length < 2 || !imports(file, VS_CODE_PACKAGE))
      return;

    const id = this.index.evaluate(call.argumentList[0].string, file, callable, type).value;
    const placeholder = PLACEHOLDER.exec(id)?.[1];

    if (placeholder) this.findVsCodeTable(unit, id, placeholder);
    else if (id) this.addVsCode(unit, id, launch);
  }

  /** `for (const [name, run] of Object.entries(commands))` : une commande par entrée de la table. */
  private findVsCodeTable({ file, callable }: Unit, id: string, placeholder: string): void {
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

  private addTerminal({ unit, words, tech, launch, program }: TerminalCommand): void {
    const label = [program ?? this.program(unit.file.project), ...words].filter(Boolean).join(' ');
    // Deux programmes d'un même module ont chacun leur point d'entrée.
    const name = words.length ? words.join(' ') : (program ?? '');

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

    return declared || lastSegment(String(name ?? '')) || this.projectName(project);
  }

  /** Le nom d'une crate ou d'un artefact, à défaut de `package.json`. */
  private projectName(project: string): string {
    return this.index.projects.find((known) => known.id === project)?.name ?? lastSegment(project);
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
