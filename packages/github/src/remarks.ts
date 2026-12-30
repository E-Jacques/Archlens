// Publier des remarques sur une pull request. C'est la seule écriture d'archlens sur GitHub, et elle ne part que d'un clic.
import { linesOf, place, type Commentable, type Placement, type Remark } from '@archlens/core/remarks.ts';
import { Trouble, type GitHub } from './client.ts';

/** Une écriture : `POST` vers une adresse d'api.github.com. */
export type Write = (path: string, body: unknown) => Promise<Response>;
export interface Sent {
  id: string;
  /** Adresses des commentaires publiés. */ urls: string[];
  error?: string;
}

/** Où iraient les remarques, sans rien publier. `sha` : la version relue. */
export async function plan(
  gitHub: GitHub,
  repo: string,
  number: number,
  remarks: Remark[],
): Promise<{ sha: string; places: Map<string, Placement[]> }> {
  const pull = await gitHub.json<{ head: { sha: string } }>(`repos/${repo}/pulls/${number}`);
  const can: Commentable = new Map();

  for (let page = 1; ; page++) {
    const otherPage = await gitHub.list<{ filename: string; patch?: string }>(
      `repos/${repo}/pulls/${number}/files`,
      page,
    );

    for (const item of otherPage.items) can.set(item.filename, linesOf(item.patch));
    if (!otherPage.more) break;
  }

  return { sha: pull.head.sha, places: new Map(remarks.map((remark) => [remark.id, place(remark, can)])) };
}

export async function publish(
  gitHub: GitHub,
  write: Write,
  repo: string,
  number: number,
  remarks: Remark[],
  seen?: string,
): Promise<Sent[]> {
  const { sha, places } = await plan(gitHub, repo, number, remarks);

  if (seen && seen !== sha)
    throw new Trouble(
      'La pull request a changé depuis cette analyse. Rouvrez-la, puis publiez : vos remarques sont gardées.',
    );
  const at = `repos/${repo}`;

  const post: Post = async (placed) =>
    placed.sur === 'général'
      ? write(`${at}/issues/${number}/comments`, { body: placed.corps })
      : write(`${at}/pulls/${number}/comments`, {
          body: placed.corps,
          commit_id: sha,
          path: placed.fichier,
          ...(placed.sur === 'ligne' ? { line: placed.ligne, side: 'RIGHT' } : { subject_type: 'file' }),
        });

  return sendAll(post, remarks, places);
}

type Post = (placed: Placement) => Promise<Response>;

const HTTP = { unauthorized: 401, forbidden: 403, notFound: 404, unprocessable: 422 };

/** Publie à la place demandée ; si elle est refusée, dit la même chose un cran plus haut. */
async function postNearest(post: Post, placed: Placement): Promise<Response> {
  let response = await post(placed);

  if (response.status === HTTP.unprocessable && placed.sur === 'ligne')
    response = await post({
      sur: 'fichier',
      fichier: placed.fichier,
      corps: `Ligne ${placed.ligne} : ${placed.corps}`,
    });
  if (response.status === HTTP.unprocessable && placed.sur !== 'général')
    response = await post({ sur: 'général', corps: `\`${placed.fichier}\` : ${placed.corps}` });

  return response;
}

/** Pourquoi le jeton est refusé, si c'est bien lui. */
function tokenRefusal(status: number): string | undefined {
  if (status === HTTP.unauthorized) return 'GitHub refuse ce jeton.';
  if (status === HTTP.forbidden || status === HTTP.notFound)
    return 'Ce jeton ne permet pas de commenter cette pull request. Il lui faut le droit « Pull requests : écriture ».';

  return undefined;
}

/** Publie les remarques dans l'ordre, et s'arrête à la première panne qui toucherait aussi les suivantes. */
async function sendAll(post: Post, remarks: Remark[], places: Map<string, Placement[]>): Promise<Sent[]> {
  const out: Sent[] = [];

  for (const remark of remarks) {
    const sent: Sent = { id: remark.id, urls: [] };

    out.push(sent);

    for (const placed of places.get(remark.id)!) {
      let response: Response;

      try {
        response = await postNearest(post, placed);
      } catch {
        sent.error = 'GitHub ne répond pas.';

        return out;
      }

      if (response.ok) {
        sent.urls.push(((await response.json()) as { html_url: string }).html_url);
        continue;
      }

      const why = tokenRefusal(response.status);

      sent.error = why ?? `GitHub a refusé ce commentaire (${response.status}).`;
      if (!why) continue;
      if (!out.some((sent) => sent.urls.length)) throw new Trouble(why, 'jeton');

      return out;
    }
  }

  return out;
}
