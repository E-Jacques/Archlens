// Ce qu'est une classe dans les mots de son framework : « Component » en dit plus que « classe ».
import type { TypeDecl } from '../model.ts';

const SERVICE_SUFFIX = /Service$/;

const NAMES: Record<string, string> = {
  Component: 'Component',
  Directive: 'Directive',
  Pipe: 'Pipe',
  NgModule: 'Module',
  Injectable: 'Injectable',
  signalStore: 'SignalStore',
  zustand: 'Zustand',
  Controller: 'Controller',
  RestController: 'Controller',
  Module: 'Module',
  Resolver: 'Resolver',
  WebSocketGateway: 'Gateway',
  Entity: 'Entity',
  Service: 'Service',
  Repository: 'Repository',
  Configuration: 'Configuration',
  SpringBootApplication: 'Application',
};

/** Le rôle et l'annotation qui le donne. */
export function roleOf(t: TypeDecl): { role: string; by: string } | undefined {
  const a = t.annotations.find((x) => Object.hasOwn(NAMES, x.name));

  if (!a) return undefined;

  return {
    role: a.name === 'Injectable' && SERVICE_SUFFIX.test(t.name) ? 'Service' : NAMES[a.name],
    by: a.name,
  };
}
