// Les forges connues de l'extension, et leurs jetons : celui de GitHub vient du compte de VS Code, les autres de son coffre.
import * as vscode from 'vscode';
import type { Instance } from '@archlens/forges/forge.ts';
import {
  guessInstance,
  isToken,
  matchRemote,
  parseRemote,
  providerOf,
  publicInstances,
  type Address,
} from '@archlens/forges/registry.ts';

const STORED = 'forges';

let context: vscode.ExtensionContext;
/** Instances lues sans compte pendant cette session : on ne redemande pas de jeton à chaque lecture. */
const anonymous = new Set<string>();

export const useContext = (extension: vscode.ExtensionContext): void => {
  context = extension;
};

const added = () => context.globalState.get<Instance[]>(STORED, []);

export const instances = (): Instance[] => [...publicInstances(), ...added()];

export function instanceOf(forge: string): Instance {
  const found = instances().find((instance) => instance.id === forge);

  if (!found) throw new Error(`« ${forge} » n’est pas connu ici.`);

  return found;
}

export const remember = async (instance: Instance): Promise<void> => {
  await context.globalState.update(STORED, [...added().filter(({ id }) => id !== instance.id), instance]);
};

/** Le dépôt que désigne le distant git du dossier. */
export async function here(origin: string | undefined): Promise<Address | undefined> {
  const remote = origin ? parseRemote(origin) : undefined;

  if (!remote) return undefined;
  const known = matchRemote(remote, instances());
  const guessed = known ? undefined : guessInstance(remote.origin);

  if (!guessed) return known;
  await remember(guessed);

  return matchRemote(remote, [guessed]);
}

const secretOf = ({ url }: Instance) => `jeton ${url}`;

export async function forgetToken(instance: Instance): Promise<void> {
  anonymous.delete(instance.id);
  await context.secrets.delete(secretOf(instance));
}

/** Le jeton à joindre aux appels, demandé s'il manque. `required` : sans lui, on ne peut pas continuer. */
export async function tokenOf(instance: Instance, required = false): Promise<string | undefined> {
  if (instance.kind === 'github')
    return (await vscode.authentication.getSession('github', ['repo'], { createIfNone: true })).accessToken;
  const kept = await context.secrets.get(secretOf(instance));

  if (kept || (!required && anonymous.has(instance.id))) return kept;
  const { name, token } = providerOf(instance.kind);

  const typed = (
    await vscode.window.showInputBox({
      title: `Jeton d’accès personnel ${name}, pour ${instance.id}`,
      prompt: `À créer sur ${token.page(instance.url).split('?')[0]}. Droit « read_api » pour lire, « ${token.write} » pour commenter.${required ? '' : ' Laissez vide pour un projet public.'}`,
      placeHolder: token.hint,
      password: true,
      ignoreFocusOut: true,
      validateInput: (text) =>
        (text.trim() ? isToken(text.trim()) : !required)
          ? undefined
          : 'Ce texte ne ressemble pas à un jeton.',
    })
  )?.trim();

  if (typed === undefined) throw new vscode.CancellationError();
  if (typed) await context.secrets.store(secretOf(instance), typed);
  else anonymous.add(instance.id);

  return typed || undefined;
}
