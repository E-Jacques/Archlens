import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { analyze } from '@archlens/core/analysis/snapshot.ts';
import '@archlens/node/grammars.ts';
import { DiskTree } from '@archlens/node/local.ts';
import type { Snapshot } from '@archlens/core/model.ts';

export type Files = Record<string, string>;
const made: string[] = [];

process.on('exit', () => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

export function dir(files: Files = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), 'archlens-test-'));

  made.push(root);

  for (const [f, src] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), src);
  }

  return root;
}

export const snap = (files: Files): Promise<Snapshot> => analyze(new DiskTree(dir(files)));
/** « Pattern:Sujet » de tout ce qui est reconnu. */
export const found = (s: Snapshot): string[] => s.patterns.map((p) => `${p.pattern}:${p.subject}`);

export const cli = (args: string[], cwd = dir()) => {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '../apps/cli/src/cli.ts'), ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });

  return { code: r.status, out: r.stdout, err: r.stderr };
};
