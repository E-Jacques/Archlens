// Ce qu'est une classe dans les mots de son framework : « Component » en dit plus que « classe ».
import type { TypeDeclaration } from '../model.ts';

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
export function roleOf(type: TypeDeclaration): { role: string; by: string } | undefined {
  const annotation = type.annotations.find((annotation) => Object.hasOwn(NAMES, annotation.name));

  if (!annotation) return undefined;

  return {
    role:
      annotation.name === 'Injectable' && SERVICE_SUFFIX.test(type.name) ? 'Service' : NAMES[annotation.name],
    by: annotation.name,
  };
}
