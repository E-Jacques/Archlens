// Les commandes d'un programme Rust : une énumération `clap`, ou un `match` sur les arguments.
import type { Annotation, Callable, FileFacts, Flow, TypeDeclaration } from '../model.ts';
import { wholeOf, type Launch, type TerminalCommand, type Unit } from './commands.ts';
import type { Index } from './index.ts';

const MAX_GROUPS = 5;

const SUBCOMMAND_DERIVE = /\bSubcommand\b/;
const PARSER_DERIVE = /\bParser\b/;
const CLAP_ATTRIBUTE = /^(command|clap)$/;
const CLAP_NAME = /\bname\s*=\s*"([^"]+)"/;
const TYPE_WORD = /\b[A-Z]\w*\b/g;
const WORD_START = /(?<=[a-z\d])(?=[A-Z])/g;
const RUN_METHOD = /^(run|execute|exec|call|handle)$/;

const READS_ARGUMENTS = /\benv::args(_os)?\b|\.subcommand(_name)?\(\)|\bget_matches\b/;
/** `args.next().as_deref() : Some("add")`, `matches.subcommand() : Some(("add", rest))` */
const WORD_CASE = / : (?:Some|Ok|[&([\s])*"([\w][\w:-]*)"/;

const MAIN_FILE = /(^|\/)main\.rs$/;
const BINARY_FILE = /(?:^|\/)([\w-]+)(?:\/main)?\.rs$/;
const NOT_A_PROGRAM = /(^|\/)(build\.rs$|examples\/|benches\/)/;

export const findRustCommands = (index: Index): TerminalCommand[] => {
  const units = [...index.units()].filter((unit) => unit.file.lang === 'rust');

  const declared = new ClapReader(index, units).find();
  const programs = new Map(declared.map(({ unit, program }) => [unit.file.project, program]));

  // `main` aiguille parfois une commande avant `clap` : le programme garde le nom que `clap` lui donne.
  const matched = units.flatMap(matchedWords).map((command) => {
    const program = programs.get(command.unit.file.project);

    return program ? { ...command, program } : command;
  });

  return [...declared, ...matched];
};

/** Chaque `main` : le programme entier, quand rien de plus précis n'est reconnu. */
export const rustPrograms = (index: Index): TerminalCommand[] =>
  index.files.filter(isProgram).flatMap((file) =>
    file.functions
      .filter((callable) => callable.name === 'main')
      .map((callable) => ({
        unit: { file, callable },
        words: [],
        tech: 'Rust',
        launch: wholeOf(callable),
        ...(MAIN_FILE.test(file.path) ? {} : { program: BINARY_FILE.exec(file.path)?.[1] }),
      })),
  );

const isProgram = (file: FileFacts): boolean => file.lang === 'rust' && !NOT_A_PROGRAM.test(file.path);

/** Les cas d'un `match` écrits entre guillemets. Un choix dans une commande n'est pas une commande. */
function matchedWords(unit: Unit): TerminalCommand[] {
  const { file, callable } = unit;

  if (!isProgram(file) || !READS_ARGUMENTS.test(callable.body)) return [];

  const cases = callable.flows.flatMap((flow) => {
    const word = flow.kind === 'si' ? WORD_CASE.exec(flow.label)?.[1] : undefined;

    return word ? [{ flow, word }] : [];
  });

  return cases
    .filter(({ flow }) => !cases.some((other) => other.flow !== flow && contains(other.flow, flow)))
    .map(({ flow, word }) => ({ unit, words: [word], tech: 'Rust', launch: branchOf(flow, callable) }));
}

const contains = (outer: Flow, inner: Flow): boolean => outer.start <= inner.start && outer.end >= inner.end;

const branchOf = (flow: Flow, callable: Callable): Launch => ({
  line: flow.line ?? callable.line,
  range: [flow.start, flow.end],
});

const derives = (type: TypeDeclaration, name: RegExp): boolean =>
  type.annotations.some((annotation) => annotation.name === 'derive' && name.test(annotation.text));

const nameIn = (annotations: Annotation[]): string | undefined => {
  for (const annotation of annotations)
    if (CLAP_ATTRIBUTE.test(annotation.name)) {
      const name = CLAP_NAME.exec(annotation.text)?.[1];

      if (name) return name;
    }

  return undefined;
};

/** Le nom que `clap` donne à une valeur : `RecipeExec` devient `recipe-exec`. */
const kebab = (name: string): string => name.replace(WORD_START, '-').toLowerCase();

/** Les énumérations `#[derive(Subcommand)]` : chaque valeur est une commande, ou un groupe d'autres commandes. */
class ClapReader {
  private readonly index: Index;
  private readonly units: Unit[];
  private readonly groups: Set<TypeDeclaration>;

  constructor(index: Index, units: Unit[]) {
    this.index = index;
    this.units = units;

    this.groups = new Set(
      index.types.filter(
        (type) =>
          type.lang === 'rust' &&
          type.kind === 'enum' &&
          (derives(type, SUBCOMMAND_DERIVE) || derives(type, PARSER_DERIVE)),
      ),
    );
  }

  find(): TerminalCommand[] {
    const nested = new Set(
      [...this.groups].flatMap((group) => group.variants.flatMap((variant) => this.groupsIn(group, variant))),
    );

    return [...this.groups]
      .filter((group) => !nested.has(group))
      .flatMap((group) => this.commandsOf(group, [], this.programOf(group)));
  }

  private commandsOf(group: TypeDeclaration, before: string[], program?: string): TerminalCommand[] {
    if (before.length > MAX_GROUPS) return [];

    return group.variants.flatMap((variant): TerminalCommand[] => {
      const words = [...before, nameIn(group.variantAnnotations?.[variant] ?? []) ?? kebab(variant)];
      const inner = this.groupsIn(group, variant);

      if (inner.length) return inner.flatMap((other) => this.commandsOf(other, words, program));
      const found = this.handlerOf(group, variant);

      return found ? [{ ...found, words, tech: 'clap', ...(program ? { program } : {}) }] : [];
    });
  }

  /** Les types que porte une valeur : `Add(AddArgs)`, `Rules { action: RulesAction }`. */
  private carried(group: TypeDeclaration, variant: string): TypeDeclaration[] {
    const text = group.fields.find((field) => field.name === variant)?.type ?? '';

    return this.typesIn(text, group.file);
  }

  private typesIn(text: string, file: string): TypeDeclaration[] {
    return (text.match(TYPE_WORD) ?? []).flatMap((name) => this.index.resolve(name, file) ?? []);
  }

  /** Les groupes qu'une valeur ouvre, directement ou par la structure de ses arguments. */
  private groupsIn(group: TypeDeclaration, variant: string): TypeDeclaration[] {
    return this.carried(group, variant)
      .flatMap((type) => (this.groups.has(type) ? [type] : this.groupsOf(type)))
      .filter((type) => type !== group);
  }

  private groupsOf(type: TypeDeclaration): TypeDeclaration[] {
    return type.fields
      .flatMap((field) => this.typesIn(field.type, type.file))
      .filter((inner) => this.groups.has(inner));
  }

  /** Le nom donné à la structure qui porte ces commandes. */
  private programOf(group: TypeDeclaration): string | undefined {
    const root = this.index.types.find(
      (type) => type.lang === 'rust' && derives(type, PARSER_DERIVE) && this.groupsOf(type).includes(group),
    );

    return nameIn((root ?? group).annotations);
  }

  /** La branche de `match` qui traite cette valeur. À défaut, la méthode `run` de ses arguments, puis le `main`. */
  private handlerOf(
    group: TypeDeclaration,
    variant: string,
  ): Pick<TerminalCommand, 'unit' | 'launch'> | undefined {
    return this.branchFor(group, variant) ?? this.methodFor(group, variant) ?? this.mainOf(group.project);
  }

  /** Une énumération passe parfois par plusieurs `match` : celui qui appelle le plus est celui qui agit. */
  private branchFor(group: TypeDeclaration, variant: string) {
    const pattern = new RegExp(`\\b(${group.name}|Self)::${variant}\\b`);
    let best: { unit: Unit; flow: Flow; calls: number } | undefined;

    for (const unit of this.units)
      for (const flow of unit.callable.flows) {
        const match = flow.kind === 'si' ? pattern.exec(flow.label) : null;

        if (!match || (match[1] === 'Self' && unit.type !== group)) continue;

        const calls = unit.callable.calls.filter(
          (call) => call.start >= flow.start && call.end <= flow.end,
        ).length;

        if (calls > (best?.calls ?? 0)) best = { unit, flow, calls };
      }

    return best && { unit: best.unit, launch: branchOf(best.flow, best.unit.callable) };
  }

  private methodFor(group: TypeDeclaration, variant: string) {
    for (const type of this.carried(group, variant)) {
      const callable = type.methods.find((callable) => RUN_METHOD.test(callable.name));

      if (callable)
        return {
          unit: { file: this.index.homeOf(type, callable), callable, type },
          launch: wholeOf(callable),
        };
    }

    return undefined;
  }

  private mainOf(project: string) {
    return rustPrograms(this.index).find((program) => program.unit.file.project === project);
  }
}
