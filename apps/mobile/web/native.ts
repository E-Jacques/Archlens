/** Fourni par MainActivity. C'est la seule partie propre à Android : une app iOS aurait la même à offrir. */
export interface Native {
  hasToken(): boolean;
  setToken(text: string): void;
  clearToken(): void;
  version(): string;
  busy(on: boolean): void;
  theme(dark: boolean): void;
  save(name: string, type: string, text: string): void;
  share(text: string): void;
}
export const native = (globalThis as unknown as { ArchlensNative: Native }).ArchlensNative;
export const syncTheme = (): void => native.theme(document.documentElement.dataset.theme !== 'light');
