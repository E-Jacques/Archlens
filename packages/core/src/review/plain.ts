import { parse as parseToml } from 'smol-toml';
import type { RawChange, SourceTree } from '../source/tree.ts';

/** Ce qui change dans un fichier qui n'est pas du code analysé, dit en clair. */
export interface PlainChange {
  /** « + dépendance x 1.0 », « ~ variable Y », « − DROP TABLE z ». */
  reasons: string[];
  /** Instructions SQL ajoutées qui font perdre des données. */
  losses: { text: string; line: number }[];
}

const MAX_REASONS = 12;
const MAX_STATEMENT = 110;

const PACKAGE_FILE = /(^|\/)package\.json$/;
const CARGO_FILE = /(^|\/)Cargo\.toml$/;
const SQL_FILE = /\.sql$/i;
const ENV_FILE = /(^|\/)[\w.-]*\.env(\.[\w.-]+)?$/;
/** Le retour en arrière d'une migration supprime par nature. */
const ROLLBACK_FILE = /(^|[/._-])(down|undo|rollback|revert)([/._-])/i;

const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=(.*)$/;
/** Commentaires, chaînes et corps `$$ … $$` : un point-virgule n'y termine rien. */
const SQL_OPAQUE = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|\$(\w*)\$[\s\S]*?\$\1\$/g;
const SQL_COMMENT = /^(--|\/\*)/;
const NOT_LINE_FEED = /[^\n]/g;
const BLANKS = /\s+/g;
const TABLE_BODY = /^(CREATE\s+(?:\w+\s+)*?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[^\s(]+)[\s\S]*$/i;
const LOSS = /^(DROP\s+(TABLE|SCHEMA|DATABASE)\b|TRUNCATE\b)|^ALTER\s+TABLE\b[\s\S]*\bDROP\s+COLUMN\b/i;
const DELETE_ALL = /^DELETE\s+FROM\b(?![\s\S]*\bWHERE\b)/i;

type Entries = Map<string, string>;

const SECTIONS: [string, string][] = [
  ['dependencies', ''],
  ['devDependencies', ' (dev)'],
  ['peerDependencies', ' (peer)'],
  ['optionalDependencies', ' (facultative)'],
  ['dev-dependencies', ' (dev)'],
  ['build-dependencies', ' (build)'],
];

const versionOf = (value: any): string => {
  if (typeof value === 'string') return value;

  return [
    value?.version ?? (value?.workspace ? 'workspace' : (value?.git ?? value?.path ?? '')),
    value?.tag ?? value?.branch ?? value?.rev ?? '',
    value?.features?.length ? `[${[...value.features].sort().join(', ')}]` : '',
  ]
    .filter(Boolean)
    .join(' ');
};

function dependencies(source: string, parse: (source: string) => any): Entries | undefined {
  let manifest: any;

  try {
    manifest = parse(source);
  } catch {
    return undefined;
  }

  const out: Entries = new Map();

  for (const holder of [manifest, manifest?.workspace, ...Object.values(manifest?.target ?? {})] as any[])
    for (const [section, suffix] of SECTIONS)
      for (const [name, value] of Object.entries(holder?.[section] ?? {}))
        out.set(`dépendance ${name}${suffix}`, versionOf(value));

  return out;
}

function variables(source: string): Entries {
  return new Map(
    source.split('\n').flatMap((line) => {
      const match = ENV_LINE.exec(line);

      return match ? [[`variable ${match[1]}`, match[2].trim()] as const] : [];
    }),
  );
}

/** Les valeurs d'un `.env` peuvent être des secrets : on n'en dit que le nom. */
function compareEntries(was: Entries, is: Entries, showValues: boolean): string[] {
  const value = (text = '') => (showValues && text ? ` ${text}` : '');

  return [
    ...[...is].filter(([name]) => !was.has(name)).map(([name, text]) => `+ ${name}${value(text)}`),
    ...[...was].filter(([name]) => !is.has(name)).map(([name, text]) => `− ${name}${value(text)}`),
    ...[...is]
      .filter(([name, text]) => was.has(name) && was.get(name) !== text)
      .map(([name, text]) => `~ ${name}${showValues ? ` ${was.get(name)} → ${text}` : ''}`),
  ];
}

function statements(source: string): { text: string; line: number }[] {
  const blank = (text: string) => text.replace(NOT_LINE_FEED, ' ');
  const bare = source.replace(SQL_OPAQUE, (text) => (SQL_COMMENT.test(text) ? blank(text) : text));
  const masked = source.replace(SQL_OPAQUE, blank);
  const out: { text: string; line: number }[] = [];
  let start = 0;

  for (const part of masked.split(';')) {
    const raw = bare.slice(start, start + part.length);
    const text = raw.trim().replace(BLANKS, ' ');

    if (text) {
      const at = start + raw.length - raw.trimStart().length;

      out.push({ text, line: source.slice(0, at).split('\n').length });
    }

    start += part.length + 1;
  }

  return out;
}

const shorten = (statement: string): string => {
  const text = statement.replace(TABLE_BODY, '$1');

  return text.length > MAX_STATEMENT ? `${text.slice(0, MAX_STATEMENT)}…` : text;
};

function compareSql(path: string, before: string, after: string): PlainChange {
  const [was, is] = [statements(before), statements(after)];
  const added = is.filter((item) => !was.some((other) => other.text === item.text));
  const removed = was.filter((item) => !is.some((other) => other.text === item.text));

  return {
    reasons: [
      ...added.map((item) => `+ ${shorten(item.text)}`),
      ...removed.map((item) => `− ${shorten(item.text)}`),
    ],
    losses: ROLLBACK_FILE.test(path)
      ? []
      : added
          .filter((item) => LOSS.test(item.text) || DELETE_ALL.test(item.text))
          .map((item) => ({ text: shorten(item.text), line: item.line })),
  };
}

function compareText(path: string, before: string, after: string): PlainChange | undefined {
  if (SQL_FILE.test(path)) return compareSql(path, before, after);
  if (ENV_FILE.test(path))
    return { reasons: compareEntries(variables(before), variables(after), false), losses: [] };

  const parse = PACKAGE_FILE.test(path) ? JSON.parse : CARGO_FILE.test(path) ? parseToml : undefined;

  if (!parse) return undefined;

  const [was, is] = [before, after].map((source) => (source ? dependencies(source, parse) : new Map()));

  return was && is && { reasons: compareEntries(was, is, true), losses: [] };
}

/** Lit les seuls fichiers changés, des deux côtés. */
export function plainChanges(
  base: SourceTree,
  head: SourceTree,
  changes: RawChange[],
): Map<string, PlainChange> {
  const wanted = changes.filter((change) =>
    [SQL_FILE, ENV_FILE, PACKAGE_FILE, CARGO_FILE].some((pattern) => pattern.test(change.path)),
  );

  const before = base.readAll(
    wanted.filter((change) => change.status !== 'ajouté').map((change) => change.from ?? change.path),
  );

  const after = head.readAll(
    wanted.filter((change) => change.status !== 'supprimé').map((change) => change.path),
  );

  const out = new Map<string, PlainChange>();

  for (const change of wanted) {
    const found = compareText(
      change.path,
      before.get(change.from ?? change.path) ?? '',
      after.get(change.path) ?? '',
    );

    if (!found) continue;
    const more = found.reasons.length - MAX_REASONS;

    out.set(change.path, {
      ...found,
      reasons: more > 0 ? [...found.reasons.slice(0, MAX_REASONS), `et ${more} autres`] : found.reasons,
    });
  }

  return out;
}
