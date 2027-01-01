import type { Callable, FileFacts, SourceLocation, TypeDeclaration } from '../model.ts';

/** NestJS, Spring Security et JAX-RS. */
const GUARD =
  /^(UseGuards|Roles|Permissions|RequirePermissions?|Auth|PreAuthorize|Secured|RolesAllowed|DenyAll)$/;

const OPEN = /^(Public|PermitAll)$/;

const has = (holder: { annotations: { name: string }[] }, pattern: RegExp) =>
  holder.annotations.some((annotation) => pattern.test(annotation.name));

const isGuarded = (type: TypeDeclaration, callable: Callable) =>
  !has(callable, OPEN) && (has(callable, GUARD) || (has(type, GUARD) && !has(type, OPEN)));

/** NestJS : une garde posée pour toute l'application protège aussi les routes sans décorateur. */
export const guardsEverything = (files: FileFacts[]): boolean =>
  files.some(
    (file) =>
      file.imports.some((imported) => imported.name === 'APP_GUARD') ||
      [file.top, ...file.functions].some((callable) =>
        callable.calls.some((call) => call.name === 'useGlobalGuards'),
      ),
  );

/** Méthodes annotées qui étaient gardées, directement ou par leur classe, et ne le sont plus. */
export function unguarded(before: TypeDeclaration, after: TypeDeclaration, everywhere: boolean) {
  const out: { name: string; at: SourceLocation }[] = [];

  for (const callable of after.methods) {
    if (!callable.annotations.length || isGuarded(after, callable)) continue;
    if (everywhere && !has(callable, OPEN) && !has(after, OPEN)) continue;
    const old = before.methods.find((other) => other.name === callable.name);

    if (old?.annotations.length && isGuarded(before, old))
      out.push({ name: `${after.name}.${callable.name}`, at: { file: after.file, line: callable.line } });
  }

  return out;
}
