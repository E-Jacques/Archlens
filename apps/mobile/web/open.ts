// Ouvre une revue gardée sur le téléphone dans la page d'archlens, la même que sur ordinateur.
import type { PageHost } from '@archlens/ui/lib/host.ts';
import { native, syncTheme } from './native.ts';
import { addressIn, shelf } from './shelf.ts';

const key = decodeURIComponent(location.search.slice(1));
const { forge, repo } = addressIn(key);

syncTheme();
native.busy(false);

const host: PageHost = {
  from: repo.split('/').at(-1) || 'Dépôts',
  home: () => {
    location.href = `index.html#depot/${encodeURIComponent(forge)}/${encodeURIComponent(repo)}`;
  },
  theme: syncTheme,
  save: (name, type, text) => native.save(name, type, text),
  share: (text) => native.share(text),
};

Object.assign(globalThis, { archlensHost: host });
const view = await shelf.view(key).catch(() => undefined);

if (!view) location.replace('index.html');
else {
  document.getElementById('data')!.textContent = view;
  for (const source of ['mermaid.js', 'page.js'])
    await new Promise((ok) => {
      document.body.append(Object.assign(document.createElement('script'), { src: source, onload: ok }));
    });
}
