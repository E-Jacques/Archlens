import { spawn } from 'node:child_process';
import type { Finding } from '@archlens/core/model.ts';
import type { View } from '@archlens/core/report/view.ts';

const MAX_FINDINGS = 5;

/** Vrai s'il y a quelqu'un devant le terminal. */
export const interactive = (): boolean => !!process.stdout.isTTY && !process.env.CI;

/** Ouvre le navigateur seulement s'il y a quelqu'un devant l'écran. */
export function openInBrowser(target: string): boolean {
  if (!interactive() || process.env.SSH_CONNECTION) return false;

  const [command, argumentList] =
    process.platform === 'darwin'
      ? ['open', [target]]
      : process.platform === 'win32'
        ? ['explorer.exe', [target]]
        : ['xdg-open', [target]];

  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const child = spawn(command as string, argumentList as string[], { detached: true, stdio: 'ignore' });

  child.on('error', () => {});
  child.unref();

  return true;
}

/** Résumé de terminal : l'essentiel en un écran. */
export function terminal(view: View, color: boolean): string {
  const paint = (code: string) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const [bold, dim, red, yellow, green] = ['1', '2', '31', '33', '32'].map(paint);

  const DOT: Record<Finding['severity'], string> = {
    critique: red('●'),
    haute: yellow('●'),
    moyenne: yellow('○'),
    faible: dim('○'),
    info: dim('·'),
  };

  const counted = (x: number, text: string, path = text + 's') => `${x} ${x > 1 ? path : text}`;
  const code = view.projects.filter((project) => project.files);
  const lines: string[] = [''];

  if (view.review) {
    const paint = { bloquant: red, 'à discuter': yellow, fluide: green }[view.review.verdict.level];

    const read = view.review.files.filter(
      (file) => file.impact === 'structure' || (file.impact === 'build' && file.reasons.length),
    ).length;

    lines.push(
      `  ${paint(bold(view.review.verdict.text))}`,
      `  ${dim(`${counted(view.review.files.length, 'fichier modifié', 'fichiers modifiés')}, dont ${read} à lire pour l’architecture`)}`,
    );
  } else
    lines.push(
      `  ${bold(`${counted(code.length, 'module')}, ${counted(view.types.length, 'type')}, ${counted(view.interfaces.length, 'interface')}, ${counted(view.patterns.filter((pattern) => !pattern.missing).length, 'pattern')}`)}`,
      `  ${dim(view.findings.length ? counted(view.findings.length, 'constat') : 'Aucun constat')}`,
    );
  lines.push('');
  for (const finding of view.findings.slice(0, MAX_FINDINGS))
    lines.push(
      `  ${DOT[finding.severity]} ${finding.title}${finding.locs[0] ? `\n    ${dim(`${finding.locs[0].file}:${finding.locs[0].line}`)}` : ''}`,
    );
  if (view.findings.length > MAX_FINDINGS)
    lines.push(`  ${dim(`+ ${view.findings.length - MAX_FINDINGS} dans la page`)}`);
  if (view.findings.length) lines.push('');

  return lines.join('\n');
}
