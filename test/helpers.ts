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

process.on('exit', () => made.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

export function folder(files: Files = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), 'archlens-test-'));

  made.push(root);

  for (const [file, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), source);
  }

  return root;
}

export const snapshot = (files: Files): Promise<Snapshot> => analyze(new DiskTree(folder(files)));
/** « Pattern:Sujet » de tout ce qui est reconnu. */
export const found = (analysis: Snapshot): string[] =>
  analysis.patterns.map((pattern) => `${pattern.pattern}:${pattern.subject}`);

export const cli = (argumentList: string[], workingFolder = folder()) => {
  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, '../apps/cli/src/cli.ts'), ...argumentList],
    {
      cwd: workingFolder,
      encoding: 'utf8',
      env: { ...process.env, CI: '1', NO_COLOR: '1' },
    },
  );

  return { code: result.status, out: result.stdout, err: result.stderr };
};
