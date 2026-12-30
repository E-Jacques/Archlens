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
  gh: GitHub,
  repo: string,
  number: number,
  remarks: Remark[],
): Promise<{ sha: string; places: Map<string, Placement[]> }> {
  const pull = await gh.json<{ head: { sha: string } }>(`repos/${repo}/pulls/${number}`);
  const can: Commentable = new Map();

  for (let page = 1; ; page++) {
    const x = await gh.list<{ filename: string; patch?: string }>(
      `repos/${repo}/pulls/${number}/files`,
      page,
    );

    for (const f of x.items) can.set(f.filename, linesOf(f.patch));
    if (!x.more) break;
  }

  return { sha: pull.head.sha, places: new Map(remarks.map((r) => [r.id, place(r, can)])) };
}

export async function publish(
  gh: GitHub,
  write: Write,
  repo: string,
  number: number,
  remarks: Remark[],
  seen?: string,
): Promise<Sent[]> {
  const { sha, places } = await plan(gh, repo, number, remarks);

  if (seen && seen !== sha)
    throw new Trouble(
      'La pull request a changé depuis cette analyse. Rouvrez-la, puis publiez : vos remarques sont gardées.',
    );
  const at = `repos/${repo}`;

  const post = async (p: Placement): Promise<Response> =>
    p.sur === 'général'
      ? write(`${at}/issues/${number}/comments`, { body: p.corps })
      : write(`${at}/pulls/${number}/comments`, {
          body: p.corps,
          commit_id: sha,
          path: p.fichier,
          ...(p.sur === 'ligne' ? { line: p.ligne, side: 'RIGHT' } : { subject_type: 'file' }),
        });

  const out: Sent[] = [];

  for (const r of remarks) {
    const sent: Sent = { id: r.id, urls: [] };

    out.push(sent);

    for (const p of places.get(r.id)!) {
      let a: Response;

      try {
        a = await post(p);
        // La place est refusée : on dit la même chose un cran plus haut.
        if (a.status === 422 && p.sur === 'ligne')
          a = await post({ sur: 'fichier', fichier: p.fichier, corps: `Ligne ${p.ligne} : ${p.corps}` });
        if (a.status === 422 && p.sur !== 'général')
          a = await post({ sur: 'général', corps: `\`${p.fichier}\` : ${p.corps}` });
      } catch {
        sent.error = 'GitHub ne répond pas.';

        return out;
      }

      if (a.ok) {
        sent.urls.push(((await a.json()) as { html_url: string }).html_url);
        continue;
      }

      if (a.status === 401 || a.status === 403 || a.status === 404) {
        const why =
          a.status === 401
            ? 'GitHub refuse ce jeton.'
            : 'Ce jeton ne permet pas de commenter cette pull request. Il lui faut le droit « Pull requests : écriture ».';

        if (!out.some((s) => s.urls.length)) throw new Trouble(why, 'jeton');
        sent.error = why;

        return out;
      }

      sent.error = `GitHub a refusé ce commentaire (${a.status}).`;
    }
  }

  return out;
}
