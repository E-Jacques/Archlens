import { spawn } from 'node:child_process';
import type { Finding } from '@archlens/core/model.ts';
import type { View } from '@archlens/core/report/view.ts';

const MAX_FINDINGS = 5;

/** Vrai s'il y a quelqu'un devant le terminal. */
export const interactive = (): boolean => !!process.stdout.isTTY && !process.env.CI;

/** Ouvre le navigateur seulement s'il y a quelqu'un devant l'écran. */
export function openInBrowser(target: string): boolean {
  if (!interactive() || process.env.SSH_CONNECTION) return false;

  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [target]]
      : process.platform === 'win32'
        ? ['explorer.exe', [target]]
        : ['xdg-open', [target]];

  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const p = spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore' });

  p.on('error', () => {});
  p.unref();

  return true;
}

/** Résumé de terminal : l'essentiel en un écran. */
export function terminal(v: View, color: boolean): string {
  const c = (code: string) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const [bold, dim, red, yellow, green] = ['1', '2', '31', '33', '32'].map(c);

  const DOT: Record<Finding['severity'], string> = {
    critique: red('●'),
    haute: yellow('●'),
    moyenne: yellow('○'),
    faible: dim('○'),
    info: dim('·'),
  };

  const n = (x: number, s: string, p = s + 's') => `${x} ${x > 1 ? p : s}`;
  const code = v.projects.filter((p) => p.files);
  const lines: string[] = [''];

  if (v.review) {
    const paint = { bloquant: red, 'à discuter': yellow, fluide: green }[v.review.verdict.level];

    const read = v.review.files.filter(
      (f) => f.impact === 'structure' || (f.impact === 'build' && f.reasons.length),
    ).length;

    lines.push(
      `  ${paint(bold(v.review.verdict.text))}`,
      `  ${dim(`${n(v.review.files.length, 'fichier modifié', 'fichiers modifiés')}, dont ${read} à lire pour l’architecture`)}`,
    );
  } else
    lines.push(
      `  ${bold(`${n(code.length, 'module')}, ${n(v.types.length, 'type')}, ${n(v.interfaces.length, 'interface')}, ${n(v.patterns.filter((p) => !p.missing).length, 'pattern')}`)}`,
      `  ${dim(v.findings.length ? n(v.findings.length, 'constat') : 'Aucun constat')}`,
    );
  lines.push('');
  for (const f of v.findings.slice(0, MAX_FINDINGS))
    lines.push(
      `  ${DOT[f.severity]} ${f.title}${f.locs[0] ? `\n    ${dim(`${f.locs[0].file}:${f.locs[0].line}`)}` : ''}`,
    );
  if (v.findings.length > MAX_FINDINGS)
    lines.push(`  ${dim(`+ ${v.findings.length - MAX_FINDINGS} dans la page`)}`);
  if (v.findings.length) lines.push('');

  return lines.join('\n');
}
