// archlens dans VS Code : des commandes, et un onglet par analyse.
import { fork } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { Remark } from '@archlens/core/remarks.ts';
import { GITHUB_API, gitHub, gitHubHeaders, parseTarget } from '@archlens/github/client.ts';
import { publish } from '@archlens/github/remarks.ts';
import { saveRemarks } from '@archlens/node/remarks.ts';
import type { Folder, Request } from '@archlens/ui/protocol.ts';
import type { Answer, Ask, FromPage } from './protocol.ts';

/** On garde la fin des messages d'erreur : la cause y est. */
const ERROR_TAIL = 2000;

const PULL_REQUEST_NUMBER = /^\s*#?(\d+)\s*$/;

let context: vscode.ExtensionContext;

type Of<Key extends string> = Extract<Answer, Record<Key, unknown>>;

/** Pose une question au processus d'analyse. */
function ask<Key extends 'folder' | 'title'>(
  question: Ask,
  want: Key,
  say: (text: string) => void = () => {},
  stop?: vscode.CancellationToken,
): Promise<Of<Key>> {
  return new Promise((ok, no) => {
    const child = fork(context.asAbsolutePath('dist/worker.mjs'), [], {
      cwd: question.root,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });

    let error = '';

    child.stderr!.on('data', (bytes: Buffer) => {
      error = (error + bytes).slice(-ERROR_TAIL);
    });

    stop?.onCancellationRequested(() => {
      child.kill();
      no(new vscode.CancellationError());
    });

    child.on('message', (answer: Answer) => {
      if ('detail' in answer) say(answer.detail);
      else if ('error' in answer) no(Object.assign(new Error(answer.error), { jeton: answer.jeton }));
      else if (want in answer) ok(answer as Of<Key>);
    });

    child.on('error', no);

    child.on('exit', (code) =>
      no(new Error(`L’analyse s’est arrêtée (${code}). ${error.trim().split('\n').at(-1) ?? ''}`)),
    );

    child.send(question);
  });
}

/** Le dossier à lire : celui du fichier ouvert, sinon le seul, sinon on demande. */
async function rootOf(): Promise<string | undefined> {
  const all =
    vscode.workspace.workspaceFolders?.filter((workspaceFolder) => workspaceFolder.uri.scheme === 'file') ??
    [];

  if (!all.length) {
    void vscode.window.showInformationMessage('archlens : ouvrez d’abord un dossier.');

    return undefined;
  }

  const at =
    vscode.window.activeTextEditor &&
    vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri);

  return (
    at && all.includes(at)
      ? at
      : all.length === 1
        ? all[0]
        : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Quel dossier relire ?' })
  )?.uri.fsPath;
}

/** Ce qui relie la page à l'éditeur, exécuté avant elle. */
const boot = (kind: Request['kind']) => `(() => {
  const vs = acquireVsCodeApi(); const dark = () => !document.body.classList.contains('vscode-light') && !document.body.classList.contains('vscode-high-contrast-light');
  document.documentElement.dataset.theme = dark() ? 'dark' : 'light';
  const waiting = new Map(); let count = 0;
  addEventListener('message', (e) => { const w = waiting.get(e.data?.ask); if (!w) return; waiting.delete(e.data.ask); if (e.data.error) w[1](new Error(e.data.error)); else w[0](e.data.ok); });
  const ask = (m) => new Promise((ok, no) => { waiting.set(++count, [ok, no]); vs.postMessage({ ...m, ask: count }); });
  globalThis.archlensHost = { ${kind === 'distant' ? 'publish: (remarks, sha) => ask({ publish: remarks, sha })' : 'remarks: (text) => ask({ remarks: text })'}, from: 'Autre analyse', home: () => vs.postMessage({ home: true }), open: (at) => vs.postMessage({ open: at }), save: (name, type, text) => vs.postMessage({ save: { name, text } }), refresh: () => new Promise(() => vs.postMessage({ again: true })) };
  // VS Code garde pour lui les liens internes : on change l'adresse nous-mêmes.
  addEventListener('click', (e) => { const a = e.target.closest?.('a[href^="#"]'); if (a) { e.preventDefault(); setTimeout(() => { location.hash = a.getAttribute('href'); }); } }, true);
})()`;

const titles: Record<Request['kind'], string> = {
  depot: 'archlens : lecture du dépôt',
  branche: 'archlens : lecture de la branche',
  distant: 'archlens : lecture de la pull request',
};

async function show(root: string, request: Request, panel?: vscode.WebviewPanel): Promise<void> {
  const to = path.join(tmpdir(), `archlens-${randomUUID()}.html`);

  try {
    const token =
      request.kind === 'distant'
        ? (await vscode.authentication.getSession('github', ['repo'], { createIfNone: true })).accessToken
        : undefined;

    const { title } = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: titles[request.kind], cancellable: true },
      (bar, stop) =>
        ask(
          { kind: 'analyse', root, request, token, boot: boot(request.kind), to },
          'title',
          (message) => bar.report({ message }),
          stop,
        ),
    );

    const html = await readFile(to, 'utf8');

    const otherPanel =
      panel ??
      vscode.window.createWebviewPanel('archlens', title, vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      });

    otherPanel.title = title;
    otherPanel.webview.html = html;
    if (!panel)
      otherPanel.webview.onDidReceiveMessage((message: FromPage) => {
        void answer(message, root, request, otherPanel);
      });
  } catch (error) {
    if (!(error instanceof vscode.CancellationError))
      void vscode.window.showErrorMessage(`archlens : ${(error as Error).message}`);
  } finally {
    await rm(to, { force: true });
  }
}

/** Publie les remarques sur la pull request ouverte, avec le compte GitHub de VS Code. */
async function send(request: Request, remarks: Remark[], sha?: string) {
  if (request.kind !== 'distant' || !request.number)
    throw new Error('Cette analyse ne vient pas d’une pull request.');
  const { accessToken } = await vscode.authentication.getSession('github', ['repo'], { createIfNone: true });

  const call = (path: string, requestOptions: RequestInit = {}) =>
    fetch(GITHUB_API + path, {
      ...requestOptions,
      headers: gitHubHeaders(accessToken),
    });

  return publish(
    gitHub(
      (path, signal) => call(path, { signal }),
      () => true,
    ),
    (path, body) => call(path, { method: 'POST', body: JSON.stringify(body) }),
    request.repo,
    request.number,
    remarks,
    sha,
  );
}

async function answer(
  message: FromPage,
  root: string,
  request: Request,
  panel: vscode.WebviewPanel,
): Promise<void> {
  if ('again' in message) return show(root, request, panel);
  if ('home' in message)
    return void vscode.commands.executeCommand('workbench.action.quickOpen', '>archlens: ');

  if ('save' in message) {
    await savePage(root, message.save);

    return;
  }

  if ('ask' in message) {
    try {
      await panel.webview.postMessage({
        ask: message.ask,
        ok:
          'remarks' in message
            ? saveRemarks(root, message.remarks)
            : await send(request, message.publish, message.sha),
      });
    } catch (error) {
      await panel.webview.postMessage({ ask: message.ask, error: (error as Error).message });
    }

    return;
  }

  await openBeside(root, message.open);
}

async function openBeside(root: string, place: { file: string; line: number }): Promise<void> {
  const file = path.resolve(root, place.file);

  if (path.relative(root, file).startsWith('..')) return;
  const at = new vscode.Position(Math.max(0, place.line - 1), 0);

  try {
    await vscode.window.showTextDocument(vscode.Uri.file(file), {
      viewColumn: vscode.ViewColumn.Beside,
      preview: true,
      selection: new vscode.Range(at, at),
    });
  } catch {
    void vscode.window.showInformationMessage(`archlens : ${place.file} n’est pas dans la copie de travail.`);
  }
}

async function savePage(root: string, page: { name: string; text: string }): Promise<void> {
  const uri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(root, path.basename(page.name))),
  });

  if (uri) await vscode.workspace.fs.writeFile(uri, Buffer.from(page.text));
}

const folder = async (root: string): Promise<Folder> =>
  (await ask({ kind: 'dossier', root }, 'folder')).folder;

const ago = (iso: string) =>
  new Date(iso).toLocaleDateString('fr', { day: 'numeric', month: 'long', year: 'numeric' });

const commands: Record<string, (root: string) => Promise<void>> = {
  async revue(root) {
    const otherFolder = await folder(root);

    if (otherFolder.request.kind === 'depot')
      void vscode.window.showInformationMessage(`archlens : ${otherFolder.why}.`);
    await show(root, otherFolder.request);
  },
  depot: (root) => show(root, { kind: 'depot' }),
  async branche(root) {
    const otherFolder = await folder(root);

    if (!otherFolder.base) {
      void vscode.window.showInformationMessage(
        'archlens : aucune branche principale trouvée (main, master, develop…).',
      );

      return;
    }

    const picked = await vscode.window.showQuickPick(
      otherFolder.branches
        .filter((branch) => branch.name !== otherFolder.base)
        .map((branch) => ({
          label: branch.name,
          description: branch.current ? 'en cours' : ago(branch.at),
          detail: branch.subject,
        })),
      { placeHolder: `Branche à comparer à ${otherFolder.base}`, matchOnDetail: true },
    );

    if (picked) await show(root, { kind: 'branche', base: otherFolder.base, head: picked.label });
  },
  async pr(root) {
    const otherFolder = await folder(root);

    const text = await vscode.window.showInputBox({
      prompt: 'Adresse de la pull request, ou son numéro',
      placeHolder: otherFolder.gitHub
        ? `12, ou https://github.com/${otherFolder.gitHub}/pull/12`
        : 'https://github.com/proprietaire/depot/pull/12',
    });

    if (!text) return;
    const name = PULL_REQUEST_NUMBER.exec(text)?.[1];

    const target =
      name && otherFolder.gitHub ? { repo: otherFolder.gitHub, number: Number(name) } : parseTarget(text);

    if (!target?.number) {
      void vscode.window.showErrorMessage('archlens : ce n’est pas une pull request GitHub.');

      return;
    }

    await show(root, { kind: 'distant', repo: target.repo, number: target.number });
  },
};

export function activate(extension: vscode.ExtensionContext): void {
  context = extension;
  for (const [name, run] of Object.entries(commands))
    extension.subscriptions.push(
      vscode.commands.registerCommand(`archlens.${name}`, async () => {
        const root = await rootOf();

        if (!root) return;

        try {
          await run(root);
        } catch (error) {
          void vscode.window.showErrorMessage(`archlens : ${(error as Error).message}`);
        }
      }),
    );
}
