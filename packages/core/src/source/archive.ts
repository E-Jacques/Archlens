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

/** Fichiers ordinaires d'un tar (ustar, avec les extensions pax et GNU pour les noms longs), sans tout garder en mémoire. */
async function* entries(tar: ReadableStream<Uint8Array>): AsyncGenerator<[string, Body]> {
  const reader = tar.getReader();
  let buf: Uint8Array = new Uint8Array(0);
  let at = 0;

  /** Les `n` octets suivants, ou rien si l'archive est finie. `keep` à faux : on les saute. */
  const take = async (n: number, keep = true): Promise<Uint8Array | undefined> => {
    const out = new Uint8Array(keep ? n : 0);

    for (let got = 0; got < n;) {
      if (at === buf.length) {
        const r = await reader.read();

        if (r.done) {
          if (got) throw new Error('fin inattendue');

          return undefined;
        }

        [buf, at] = [r.value, 0];
        continue;
      }

      const k = Math.min(n - got, buf.length - at);

      if (keep) out.set(buf.subarray(at, at + k), got);
      got += k;
      at += k;
    }

    return out;
  };

  const str = (b: Uint8Array, from: number, len: number) => {
    const s = b.subarray(from, from + len);
    const end = s.indexOf(0);

    return text.decode(end < 0 ? s : s.subarray(0, end));
  };

  let long: string | undefined;

  for (;;) {
    const head = await take(512);

    if (!head) throw new Error('fin inattendue');
    if (head.every((x) => x === 0)) break;
    const size = parseInt(str(head, 124, 12).trim() || '0', 8);

    if (!Number.isSafeInteger(size)) throw new Error('en-tête invalide');
    const type = String.fromCharCode(head[156] || 48);
    const pad = (512 - (size % 512)) % 512;

    if (type === 'x' || type === 'L') {
      const b = (await take(size))!;

      if (type === 'L') long = str(b, 0, size);
      // Un enregistrement pax s'écrit « longueur clé=valeur\n », la longueur étant en octets.
      else
        for (let i = 0; i < b.length;) {
          const sp = b.indexOf(32, i);
          const len = parseInt(text.decode(b.subarray(i, sp)), 10);

          if (!(len > 0)) break;
          const line = text.decode(b.subarray(sp + 1, i + len - 1));

          if (line.startsWith('path=')) long = line.slice(5);
          i += len;
        }

      await take(pad, false);
      continue;
    }

    let read = false;

    if (type === '0') {
      const prefix = str(head, 345, 155);
      const name = long ?? (prefix ? `${prefix}/${str(head, 0, 100)}` : str(head, 0, 100));
      let body: Uint8Array | undefined;

      yield [
        name,
        {
          size,
          bytes: async () => {
            if (!read) {
              read = true;
              body = (await take(size)) ?? new Uint8Array(0);
            }

            return body!;
          },
        },
      ];
    }

    if (type !== 'g') long = undefined;
    if (!read && size) await take(size, false);
    if (pad) await take(pad, false);
  }

  // Vider la fin du flux, sinon la décompression ne signale pas une archive tronquée.
  while (!(await reader.read()).done);
}
