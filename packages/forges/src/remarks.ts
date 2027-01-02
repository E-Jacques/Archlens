// Publier des remarques sur une demande de fusion. C'est la seule écriture d'archlens sur une forge, et elle ne part que d'un clic.
import { place, type Placement, type Remark } from '@archlens/core/remarks.ts';
import { Trouble, type ForgeClient, type Posted, type Provider, type Review } from './forge.ts';

export interface Sent {
  id: string;
  /** Adresses des commentaires publiés. */ urls: string[];
  error?: string;
}

/** Publie les remarques dans l'ordre. `seen` : la version relue ; rien ne part si elle a changé. */
export async function publish(
  provider: Provider,
  client: ForgeClient,
  repo: string,
  number: number,
  remarks: Remark[],
  seen?: string,
): Promise<Sent[]> {
  const review = await client.review(repo, number);

  if (seen && seen !== review.sha)
    throw new Trouble(
      `La ${provider.words.request} a changé depuis cette analyse. Rouvrez-la, puis publiez : vos remarques sont gardées.`,
    );

  return sendAll(provider, review, remarks);
}

const HTTP = { unauthorized: 401, forbidden: 403, notFound: 404 };

/** Publie à la place demandée ; si elle est refusée, dit la même chose un cran plus haut. */
async function postNearest(review: Review, placed: Placement): Promise<Posted> {
  let posted = await review.post(placed);

  if ('place' in posted && posted.place && placed.sur === 'ligne')
    posted = await review.post({
      sur: 'fichier',
      fichier: placed.fichier,
      corps: `Ligne ${placed.ligne} : ${placed.corps}`,
    });
  if ('place' in posted && posted.place && placed.sur !== 'général')
    posted = await review.post({ sur: 'général', corps: `\`${placed.fichier}\` : ${placed.corps}` });

  return posted;
}

/** Pourquoi le jeton est refusé, si c'est bien lui. */
function tokenRefusal({ name, words, token }: Provider, status: number): string | undefined {
  if (status === HTTP.unauthorized) return `${name} refuse ce jeton.`;
  if (status === HTTP.forbidden || status === HTTP.notFound)
    return `Ce jeton ne permet pas de commenter cette ${words.request}. Pour l’écriture, il lui faut le droit « ${token.write} ».`;

  return undefined;
}

/** S'arrête à la première panne qui toucherait aussi les suivantes. */
async function sendAll(provider: Provider, review: Review, remarks: Remark[]): Promise<Sent[]> {
  const out: Sent[] = [];

  for (const remark of remarks) {
    const sent: Sent = { id: remark.id, urls: [] };

    out.push(sent);

    for (const placed of place(remark, review.can)) {
      let posted: Posted;

      try {
        posted = await postNearest(review, placed);
      } catch {
        sent.error = `${provider.name} ne répond pas.`;

        return out;
      }

      if ('url' in posted) {
        sent.urls.push(posted.url);
        continue;
      }

      const why = tokenRefusal(provider, posted.status);

      sent.error = why ?? `${provider.name} a refusé ce commentaire (${posted.status}).`;
      if (!why) continue;
      if (!out.some((sent) => sent.urls.length)) throw new Trouble(why, 'jeton');

      return out;
    }
  }

  return out;
}
