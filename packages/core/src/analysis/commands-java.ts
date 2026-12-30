// Les commandes d'un programme Java : des classes picocli, des méthodes Spring Shell, sinon son `main`.
import type { Annotation, Argument, FileFacts, TypeDeclaration } from '../model.ts';
import { wholeOf, type TerminalCommand } from './commands.ts';
import type { Index } from './index.ts';

const MAX_GROUPS = 5;

const PICOCLI_PACKAGE = /^picocli\b/;
const RUN_METHOD = /^(run|call)$/;
const CLASS_LITERAL = /\b(\w+)\.class\b/g;
const SHELL_ANNOTATION = /^(ShellMethod|Command)$/;
const SHELL_PACKAGE = /^org\.springframework\.shell\b/;
const WORD_START = /(?<=[a-z\d])(?=[A-Z])/g;
const SPRING_APPLICATION = /^SpringBootApplication$/;

export const findJavaCommands = (index: Index): TerminalCommand[] => {
  const types = index.types.filter((type) => type.lang === 'java');

  return [...picocli(index, types), ...types.flatMap((type) => shellMethods(index, type))];
};

/** Chaque `main`, sauf celui qui ne fait que démarrer Spring. */
export const javaProgram = (index: Index): TerminalCommand[] =>
  index.types
    .filter(
      (type) =>
        type.lang === 'java' &&
        !type.annotations.some((annotation) => SPRING_APPLICATION.test(annotation.name)),
    )
    .flatMap((type) =>
      type.methods
        .filter((callable) => callable.name === 'main' && callable.isStatic)
        .map((callable) => ({
          unit: { file: index.homeOf(type, callable), callable, type },
          words: [],
          tech: 'Java',
          program: type.name,
          launch: wholeOf(callable),
        })),
    );

const imports = (file: FileFacts | undefined, source: RegExp): boolean =>
  !!file?.imports.some((imported) => source.test(imported.source));

/** Le texte d'un argument d'annotation : `name = "add"`, `key = { "add", "new" }`. */
const textOf = (argument: Argument | undefined): string | undefined => {
  const parts = (argument?.items?.[0] ?? argument)?.string;

  return parts?.[0] && 'literal' in parts[0] ? parts[0].literal : undefined;
};

function picocli(index: Index, types: TypeDeclaration[]): TerminalCommand[] {
  const commands = new Map<TypeDeclaration, Annotation>();

  for (const type of types) {
    const declared = type.annotations.find((annotation) => annotation.name === 'Command');

    if (declared && imports(index.byPath.get(type.file), PICOCLI_PACKAGE)) commands.set(type, declared);
  }

  const parents = new Map<TypeDeclaration, TypeDeclaration>();

  for (const [type, { text }] of commands)
    for (const [, name] of text.matchAll(CLASS_LITERAL)) {
      const inner = index.resolve(name, type.file);

      if (inner && commands.has(inner)) parents.set(inner, type);
    }

  return [...commands.keys()].flatMap((type): TerminalCommand[] => {
    const callable = type.methods.find((callable) => RUN_METHOD.test(callable.name));

    if (!callable) return [];

    const line = lineage(type, parents).map(
      (type) => textOf(commands.get(type)!.properties.name) ?? type.name,
    );

    return [
      {
        unit: { file: index.homeOf(type, callable), callable, type },
        words: line.slice(1),
        program: line[0],
        tech: 'picocli',
        launch: wholeOf(callable),
      },
    ];
  });
}

/** De la commande principale à celle-ci. */
function lineage(type: TypeDeclaration, parents: Map<TypeDeclaration, TypeDeclaration>): TypeDeclaration[] {
  const line = [type];

  for (let up = parents.get(type); up && line.length < MAX_GROUPS; up = parents.get(up)) line.unshift(up);

  return line;
}

function shellMethods(index: Index, type: TypeDeclaration): TerminalCommand[] {
  if (!imports(index.byPath.get(type.file), SHELL_PACKAGE)) return [];

  return type.methods.flatMap((callable): TerminalCommand[] => {
    const declared = callable.annotations.find((annotation) => SHELL_ANNOTATION.test(annotation.name));

    if (!declared) return [];
    const { key, command } = declared.properties;

    return [
      {
        unit: { file: index.homeOf(type, callable), callable, type },
        words: [textOf(key ?? command) ?? callable.name.replace(WORD_START, '-').toLowerCase()],
        tech: 'Spring Shell',
        launch: wholeOf(callable),
      },
    ];
  });
}
