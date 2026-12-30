import { isSource } from '../extract/index.ts';
import { WANTED } from '../analysis/projects.ts';
import { ALWAYS_SKIP, MAX_FILE, UserError, type SourceTree } from './tree.ts';

const HTML_FILE = /\.html$/;
const EXPORT_IGNORE = /\bexport-ignore\b/;

/** Seuls ces fichiers sont lus par l'analyse ; des autres, on ne garde que le chemin. */
const KEEP = /(^|\/)(archlens\.json|\.gitignore)$|\.(proto|mmd|mermaid|md)$/;
const text = new TextDecoder();

/** Dépôt lu dans l'archive `.tar.gz` que GitHub fournit pour un commit : ni disque, ni git. */
export class ArchiveTree implements SourceTree {
  label: string;
  root: string;
  /** Vrai si des fichiers ont pu être écartés de l'archive par `.gitattributes`. */
  partial = false;
  #files = new Map<string, Uint8Array | undefined>();

  private constructor(root: string, label: string) {
    this.root = root;
    this.label = label;
  }

  static async read(gz: ReadableStream<Uint8Array>, root: string, label: string): Promise<ArchiveTree> {
    const tree = new ArchiveTree(root, label);

    try {
      for await (const [name, body] of entries(
        gz.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>),
      )) {
        // GitHub range tout sous un dossier « propriétaire-dépôt-sha ».
        const path = name.slice(name.indexOf('/') + 1);

        if (!path || ALWAYS_SKIP.test(path)) continue;

        const wanted =
          (isSource(path) || WANTED.test(path) || KEEP.test(path) || HTML_FILE.test(path)) &&
          body.size <= MAX_FILE;

        if (path.endsWith('.gitattributes'))
          tree.partial ||= EXPORT_IGNORE.test(text.decode(await body.bytes()));
        tree.#files.set(path, wanted ? await body.bytes() : undefined);
      }
    } catch (e) {
      throw new UserError(`L'archive de ${label} est illisible ou incomplète (${(e as Error).message}).`);
    }

    return tree;
  }

  list(): string[] {
    return [...this.#files.keys()].sort();
  }

  readAll(paths: string[]): Map<string, string> {
    const m = new Map<string, string>();

    for (const p of paths) {
      const b = this.#files.get(p);

      if (b) m.set(p, text.decode(b));
    }

    return m;
  }
}

interface Body {
  size: number;
  bytes(): Promise<Uint8Array>;
}

/** Un en-tête de tar, réduit à ce qui sert ici. */
interface Header {
  type: string;
  size: number;
  name: string;
}

// Format ustar : des blocs de 512 octets, et des champs à place fixe dans l'en-tête.
const BLOCK_SIZE = 512;
const NAME_FIELD = { from: 0, length: 100 };
const SIZE_FIELD = { from: 124, length: 12 };
const PREFIX_FIELD = { from: 345, length: 155 };
const TYPE_OFFSET = 156;

const REGULAR_FILE = '0';
const PAX_HEADER = 'x';
const PAX_GLOBAL_HEADER = 'g';
const GNU_LONG_NAME = 'L';

const SPACE_CODE = 32;
const PAX_PATH = 'path=';
const TRUNCATED = 'fin inattendue';

function field(b: Uint8Array, { from, length }: { from: number; length: number }): string {
  const s = b.subarray(from, from + length);
  const end = s.indexOf(0);

  return text.decode(end < 0 ? s : s.subarray(0, end));
}

/** Le chemin donné par un enregistrement pax : « longueur clé=valeur\n », la longueur étant en octets. */
function paxPath(b: Uint8Array): string | undefined {
  let found: string | undefined;

  for (let i = 0; i < b.length;) {
    const space = b.indexOf(SPACE_CODE, i);
    const length = parseInt(text.decode(b.subarray(i, space)), 10);

    if (!(length > 0)) break;
    const line = text.decode(b.subarray(space + 1, i + length - 1));

    if (line.startsWith(PAX_PATH)) found = line.slice(PAX_PATH.length);
    i += length;
  }

  return found;
}

function parseHeader(head: Uint8Array): Header {
  const size = parseInt(field(head, SIZE_FIELD).trim() || '0', 8);

  if (!Number.isSafeInteger(size)) throw new Error('en-tête invalide');
  const prefix = field(head, PREFIX_FIELD);
  const name = field(head, NAME_FIELD);

  return {
    type: String.fromCharCode(head[TYPE_OFFSET] || REGULAR_FILE.charCodeAt(0)),
    size,
    name: prefix ? `${prefix}/${name}` : name,
  };
}

/** Lit un flux d'octets par morceaux de la taille demandée. */
class ByteReader {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  #buffer: Uint8Array = new Uint8Array(0);
  #position = 0;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.#reader = stream.getReader();
  }

  /** Les `n` octets suivants, ou rien si le flux est fini. `keep` à faux : on les saute. */
  async take(n: number, keep = true): Promise<Uint8Array | undefined> {
    const out = new Uint8Array(keep ? n : 0);

    for (let got = 0; got < n;) {
      if (this.#position === this.#buffer.length) {
        const r = await this.#reader.read();

        if (r.done) {
          if (got) throw new Error(TRUNCATED);

          return undefined;
        }

        [this.#buffer, this.#position] = [r.value, 0];
        continue;
      }

      const k = Math.min(n - got, this.#buffer.length - this.#position);

      if (keep) out.set(this.#buffer.subarray(this.#position, this.#position + k), got);
      got += k;
      this.#position += k;
    }

    return out;
  }

  /** Vide la fin du flux, sinon la décompression ne signale pas une archive tronquée. */
  async drain(): Promise<void> {
    while (!(await this.#reader.read()).done);
  }
}

/** Fichiers ordinaires d'un tar (ustar, avec les extensions pax et GNU pour les noms longs), sans tout garder en mémoire. */
async function* entries(tar: ReadableStream<Uint8Array>): AsyncGenerator<[string, Body]> {
  const reader = new ByteReader(tar);
  let longName: string | undefined;

  for (;;) {
    const head = await reader.take(BLOCK_SIZE);

    if (!head) throw new Error(TRUNCATED);
    if (head.every((x) => x === 0)) break;
    const { type, size, name } = parseHeader(head);
    const padding = (BLOCK_SIZE - (size % BLOCK_SIZE)) % BLOCK_SIZE;

    if (type === PAX_HEADER || type === GNU_LONG_NAME) {
      const b = (await reader.take(size))!;

      longName = type === GNU_LONG_NAME ? field(b, { from: 0, length: size }) : (paxPath(b) ?? longName);

      await reader.take(padding, false);
      continue;
    }

    let body: Uint8Array | undefined;

    if (type === REGULAR_FILE) {
      const bytes = async () => (body ??= (await reader.take(size)) ?? new Uint8Array(0));

      yield [longName ?? name, { size, bytes }];
    }

    if (type !== PAX_GLOBAL_HEADER) longName = undefined;
    if (!body && size) await reader.take(size, false);
    if (padding) await reader.take(padding, false);
  }

  await reader.drain();
}
