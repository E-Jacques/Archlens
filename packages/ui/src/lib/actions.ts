import { STORED } from './keys.ts';
import { HOST } from './host.ts';
import { typo } from './text.ts';

const TOAST_MS = 1800;
/** Le temps que le navigateur ait lu le fichier. */
const DOWNLOAD_MS = 1000;

export const store = {
  get<T>(k: string): T | null {
    try {
      return JSON.parse(localStorage.getItem(k)!) as T;
    } catch {
      return null;
    }
  },
  set(k: string, v: unknown): void {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* stockage refusé : la page reste utilisable */
    }
  },
};

const box = Object.assign(document.createElement('div'), { className: 'toast' });

box.setAttribute('role', 'status');
let timer: ReturnType<typeof setTimeout>;

/** Message bref en bas de l'écran. */
export function toast(text: string): void {
  if (!box.isConnected) document.body.append(box);
  box.textContent = typo(text);
  box.classList.add('on');
  clearTimeout(timer);
  timer = setTimeout(() => box.classList.remove('on'), TOAST_MS);
}

export function save(name: string, text: string, type = 'text/plain'): void {
  if (HOST?.save) return HOST.save(name, type, text);

  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([text], { type })),
    download: name,
  });

  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), DOWNLOAD_MS);
}

export async function copy(text: string, done = 'Copié'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    // file:// sans presse-papiers : on retombe sur la sélection.
    const t = Object.assign(document.createElement('textarea'), { value: text });

    t.style.cssText = 'position:fixed;opacity:0';
    document.body.append(t);
    t.select();
    toast(document.execCommand('copy') ? done : 'Copie refusée par le navigateur');
    t.remove();
  }
}

export const isDark = (): boolean => document.documentElement.dataset.theme !== 'light';

export function flipTheme(): void {
  const t = isDark() ? 'light' : 'dark';

  document.documentElement.dataset.theme = t;

  try {
    localStorage.setItem(STORED.theme, t);
  } catch {
    /* idem */
  }

  HOST?.theme?.();
}
