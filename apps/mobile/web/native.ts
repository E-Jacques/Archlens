/** Fourni par MainActivity. C'est la seule partie propre à Android : une app iOS aurait la même à offrir. */
export interface Native {
  /** Les forges connues, en JSON : `[{ kind, url, connected, added }]`. Le jeton n'y est jamais. */
  forges(): string;
  /** Ajoute une instance, après l'accord de l'utilisateur. Faux s'il refuse, ou si l'adresse ne va pas. */
  addForge(kind: string, url: string): boolean;
  removeForge(id: string): void;
  setToken(forge: string, text: string): void;
  clearToken(forge: string): void;
  version(): string;
  busy(on: boolean): void;
  theme(dark: boolean): void;
  save(name: string, type: string, text: string): void;
  share(text: string): void;
}
export const native = (globalThis as unknown as { ArchlensNative: Native }).ArchlensNative;
export const syncTheme = (): void => native.theme(document.documentElement.dataset.theme !== 'light');
