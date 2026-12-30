import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sequenceViews, type StepNode } from '@archlens/core/review/sequences.ts';
import { snapshot, type Files } from './helpers.ts';

const calls = (node: StepNode): string[] =>
  'frame' in node
    ? node.parts.flatMap((part) => part.body.flatMap(calls))
    : [node.text, ...node.body.flatMap(calls)];

/** Chaque commande, avec tout ce qu'elle appelle. */
const commands = async (files: Files): Promise<Record<string, string[]>> =>
  Object.fromEntries(
    sequenceViews(await snapshot(files))
      .filter((sequence) => sequence.kind === 'commande')
      .map((sequence) => [sequence.label, calls(sequence.call).slice(1)]),
  );

const cargo = (name: string) => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`;

const reaches = (found: Record<string, string[]>, label: string, name: string) =>
  assert.ok(
    found[label]?.some((call) => call.includes(name)),
    `${label} appelle ${name} : ${JSON.stringify(found)}`,
  );

test('clap : une commande par variante, groupes compris', async () => {
  const found = await commands({
    'Cargo.toml': cargo('tool'),
    'src/main.rs': `mod work;
use clap::{Parser, Subcommand};
use work::{add_one, build, check, list};
#[derive(Parser)]
#[command(name = "lens")]
struct Cli { #[command(subcommand)] command: Command }
#[derive(Subcommand)]
enum Command {
    Check { path: String },
    #[command(name = "make")]
    Build,
    Rules { #[command(subcommand)] action: RuleCommand },
}
#[derive(Subcommand)]
enum RuleCommand { AddOne, List }
fn rules(action: RuleCommand) {
    match action { RuleCommand::AddOne => add_one(), RuleCommand::List => list() }
}
fn main() {
    let cli = Cli::parse();
    match cli.command {
        Command::Check { path } => check(path),
        Command::Build => build(),
        Command::Rules { action } => rules(action),
    }
}`,
    'src/work.rs': 'pub fn check(path: String) {}\npub fn build() {}\npub fn add_one() {}\npub fn list() {}',
  });

  assert.deepEqual(Object.keys(found).sort(), [
    'lens check',
    'lens make',
    'lens rules add-one',
    'lens rules list',
  ]);

  reaches(found, 'lens check', 'check(');
  reaches(found, 'lens make', 'build(');
  reaches(found, 'lens rules add-one', 'add_one(');
});

test('Rust sans bibliothèque : le match sur les arguments donne les commandes', async () => {
  const found = await commands({
    'Cargo.toml': cargo('tool'),
    'src/main.rs': `mod work;
use work::{start, stop};
fn main() {
    let name = std::env::args().nth(1);
    match name.as_deref() {
        Some("start") => start(),
        Some("stop") => stop(),
        _ => {}
    }
}`,
    'src/work.rs': 'pub fn start() {}\npub fn stop() {}',
  });

  reaches(found, 'tool start', 'start(');
  reaches(found, 'tool stop', 'stop(');
});

test('un programme sans commande reconnue est montré depuis son point d’entrée', async () => {
  const rust = await commands({
    'Cargo.toml': cargo('tool'),
    'src/main.rs': 'mod job;\nfn main() { job::work(); }',
    'src/job.rs': 'pub fn work() {}',
  });

  const java = await commands({
    'pom.xml': '<project><artifactId>tool</artifactId></project>',
    'src/main/java/a/Tool.java':
      'package a;\npublic class Tool {\n  public static void main(String[] args) { Job.work(); }\n}',
    'src/main/java/a/Job.java': 'package a;\npublic class Job {\n  static void work() {}\n}',
  });

  const node = await commands({
    'package.json': '{"name":"tool","bin":{"tool":"src/main.ts"}}',
    'src/main.ts': "import { work } from './work.ts';\nfunction main() { work(); }\nmain();",
    'src/work.ts': 'export function work() { return 1; }',
  });

  for (const found of [rust, java, node]) {
    const labels = Object.keys(found);

    assert.equal(labels.length, 1, JSON.stringify(found));
    reaches(found, labels[0], 'work(');
  }
});

test('picocli : les commandes annotées et leurs groupes', async () => {
  const found = await commands({
    'pom.xml': '<project><artifactId>tool</artifactId></project>',
    'src/main/java/a/Lens.java': `package a;
import picocli.CommandLine;
import picocli.CommandLine.Command;
@Command(name = "lens", subcommands = { Check.class })
public class Lens implements Runnable {
  public void run() {}
  public static void main(String[] args) { new CommandLine(new Lens()).execute(args); }
}`,
    'src/main/java/a/Check.java': `package a;
import picocli.CommandLine.Command;
@Command(name = "check")
public class Check implements Runnable {
  public void run() { Rules.verify(); }
}`,
    'src/main/java/a/Rules.java': 'package a;\npublic class Rules {\n  static void verify() {}\n}',
  });

  reaches(found, 'lens check', 'verify(');
});

test('un serveur n’est pas pris pour une commande', async () => {
  const found = await commands({
    'package.json': '{"name":"api","bin":{"api":"src/main.ts"},"dependencies":{"express":"5"}}',
    'src/main.ts':
      "import express from 'express';\nconst app = express();\napp.get('/health', (request, response) => response.send('ok'));\napp.listen(3000);",
  });

  assert.deepEqual(found, {});
});
