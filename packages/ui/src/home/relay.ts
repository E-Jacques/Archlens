import type { ForgeClient, Instance } from '@archlens/forges/forge.ts';
import { connect } from '@archlens/forges/registry.ts';

/** Lit une forge par le relais de l'appli, qui ajoute le jeton hors de la page. */
export const relayed = (instance: Instance, connected: () => boolean): ForgeClient =>
  connect(instance, {
    connected,
    read: (path, signal) =>
      fetch(`/forge/${encodeURIComponent(instance.id)}/${path}`, { signal, cache: 'no-store' }),
  });
