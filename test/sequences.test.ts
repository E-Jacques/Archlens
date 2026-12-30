import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SequenceView, StepNode } from '@archlens/core/review/sequences.ts';
import { sequenceViews } from '@archlens/core/review/sequences.ts';
import { review } from '@archlens/core/review/diff.ts';
import { snapshot, type Files } from './helpers.ts';

const SIGN: Record<string, string> = { ajouté: '+', retiré: '-', modifié: '~' };

/** Une séquence en texte : une ligne par flèche ou par branche, `*` quand l'appelé a changé à l'intérieur. */
function lines(sequence: SequenceView): string[] {
  const names = new Map(sequence.lanes.map((lane) => [lane.id, lane.name]));
  const out: string[] = [];

  const walk = (node: StepNode, depth: number) => {
    const pad = '  '.repeat(depth);

    if ('frame' in node) {
      for (const part of node.parts) {
        out.push(`${pad}${SIGN[part.status ?? ''] ?? ''}[${part.label}]`);
        part.body.forEach((node) => walk(node, depth + 1));
      }

      return;
    }

    out.push(
      `${pad}${SIGN[node.status ?? ''] ?? ''}${names.get(node.to)}.${node.text}${node.inside ? ' *' : ''}`,
    );

    node.body.forEach((node) => walk(node, depth + 1));
  };

  walk(sequence.call, 0);

  return out;
}

const lanes = (sequence: SequenceView) =>
  sequence.lanes.map((lane) => `${SIGN[lane.status ?? ''] ?? ''}${lane.name}`);

const one = async (files: Files) => {
  const sequences = sequenceViews(await snapshot(files));

  assert.equal(sequences.length, 1);

  return sequences[0];
};

const diff = async (first: Files, second: Files) => {
  const [firstSnapshot, secondSnapshot] = [await snapshot(first), await snapshot(second)];

  return sequenceViews(secondSnapshot, review(firstSnapshot, secondSnapshot, []));
};

const javaClass = (name: string, body: string, imports = ''): Files => ({
  [`src/main/java/shelf/${name}.java`]: `package shelf;\n${imports}\n${body}`,
});

const BOOKS = (over: Files = {}): Files => ({
  'pom.xml':
    '<project><modelVersion>4.0.0</modelVersion><groupId>a</groupId><artifactId>shelf</artifactId><version>1</version></project>',
  ...javaClass(
    'BookController',
    `@RestController @RequestMapping("/books") public class BookController {
  private final BookService service; private final BookMapper mapper;
  public BookController(BookService service, BookMapper mapper) { this.service = service; this.mapper = mapper; }
  @GetMapping("/{id}") public BookView find(@PathVariable String id) { return mapper.toView(service.find(id)); }
}`,
    'import org.springframework.web.bind.annotation.*;',
  ),
  ...javaClass(
    'BookMapper',
    'public class BookMapper { public BookView toView(Book b) { return new BookView(b.getTitle()); } }',
  ),
  ...javaClass('BookView', 'public record BookView(String title) {}'),
  ...javaClass(
    'Book',
    'public class Book { private String title; public String getTitle() { return title; } public boolean late(int days) { return days > 30; } }',
  ),
  ...javaClass(
    'BookRepository',
    'public interface BookRepository { Book load(String id); void save(Book b); }',
  ),
  ...javaClass(
    'SqlBookRepository',
    'public class SqlBookRepository implements BookRepository { public Book load(String id) { return null; } public void save(Book b) { log(b); } private void log(Book b) {} }',
  ),
  ...javaClass(
    'BookService',
    `public class BookService {
  private final BookRepository repository;
  public Book find(String id) { return check(repository.load(id)); }
  private Book check(Book b) { if (b.late(3)) { repository.save(b); } return b; }
}`,
  ),
  ...over,
});

test('séquence Java : ordre réel, méthode privée effacée, accesseur caché, interface résolue', async () => {
  const sequence = await one(BOOKS());

  assert.deepEqual(lines(sequence), [
    'BookController.GET /books/{}',
    '  BookService.find(id)',
    '    SqlBookRepository.load(id)',
    '    Book.late(days)',
    '    [b.late(3)]',
    '      SqlBookRepository.save(b)',
    '  BookMapper.toView(b)',
  ]);

  assert.equal(sequence.lanes.find((lane) => lane.name === 'SqlBookRepository')!.via, 'BookRepository');
});

test('séquence : deux implémentations, on s’arrête à l’interface', async () => {
  const sequence = await one(
    BOOKS(
      javaClass(
        'MemoryBookRepository',
        'public class MemoryBookRepository implements BookRepository { public Book load(String id) { return null; } public void save(Book b) {} }',
      ),
    ),
  );

  assert.ok(sequence.lanes.some((lane) => lane.name === 'BookRepository' && lane.open));
});

const withPackage = (files: Files): Files => ({
  'package.json': '{"name":"desk","private":true,"workspaces":["libs/*"]}',
  'libs/pricing/package.json': '{"name":"@desk/pricing"}',
  ...files,
});

test('séquence TypeScript : gestionnaires, fonctions exportées, sinon, boucle, appel sortant', async () => {
  const sequences = sequenceViews(
    await snapshot(
      withPackage({
        'libs/pricing/src/index.ts': "export * from './pricing';\n",
        'libs/pricing/src/pricing.ts':
          'const round = (n: number) => n;\nexport function total(n: number): number { return round(n); }\nexport const label = (n: number) => String(n);\n',
        'src/service.ts': `import axios from 'axios';\nimport { label, total } from '@desk/pricing';\nexport class Desk {\n  async open(items: number[]) {\n    if (items.length) { for (const i of items) total(i); } else { await this.tell(); }\n    return items.map(label);\n  }\n  private async tell() { await axios.post('https://mail.example.com/send', {}); }\n}\n`,
        'src/controller.ts':
          "import { Desk } from './service';\nexport class DeskController {\n  constructor(private readonly desk: Desk) {}\n  open = async (req: any, res: any) => { res.json(await this.desk.open(req.body)); };\n}\n",
        'src/guard.ts': 'export function guard(req: any, res: any, next: any) { next(); }\n',
        'src/main.ts':
          "import express from 'express';\nimport { DeskController } from './controller';\nimport { Desk } from './service';\nimport { guard } from './guard';\nconst app = express();\nconst desk = new Desk();\nconst controller = new DeskController(desk);\napp.post('/desk', controller.open);\napp.get('/desk', guard, async (req, res) => res.json(await desk.open([])));\n",
      }),
    ),
  );

  const inner = [
    '  [items.length]',
    '    [pour chaque i de items]',
    '      pricing.ts.total(n)',
    '  [sinon]',
    '    mail.example.com.POST /send',
    '  [pour chaque élément de items]',
    '    pricing.ts.label(n)',
  ];

  assert.deepEqual(lines(sequences.find((sequence) => sequence.label === 'POST /desk')!), [
    'DeskController.POST /desk',
    '  Desk.open(items)',
    ...inner.map((label) => `  ${label}`),
  ]);

  assert.deepEqual(lines(sequences.find((sequence) => sequence.label === 'GET /desk')!).slice(0, 3), [
    'main.ts.GET /desk',
    '  guard.ts.guard(req, res, next)',
    '  Desk.open(items)',
  ]);
});

test('séquence Rust et message écouté', async () => {
  const sequences = sequenceViews(
    await snapshot({
      'Cargo.toml': '[package]\nname = "shelf"\nversion = "0.1.0"\n',
      'src/main.rs':
        'use axum::{Router, routing::get};\nmod service;\nmod pricing;\nuse crate::service::Service;\nasync fn show() -> String { let s = Service::new(); s.show(1) }\nfn app() -> Router { Router::new().route("/shelf", get(show)) }\n',
      'src/service.rs':
        'use crate::pricing;\npub struct Service { n: u32 }\nimpl Service {\n  pub fn new() -> Self { Service { n: 0 } }\n  pub fn show(&self, k: u32) -> String { match k { 0 => String::new(), _ => pricing::total(k) } }\n}\n',
      'src/pricing.rs': 'pub fn total(k: u32) -> String { k.to_string() }\n',
    }),
  );

  assert.deepEqual(lines(sequences[0]).slice(0, 2), ['main.rs.GET /shelf', '  Service.show(k)']);
  assert.match(lines(sequences[0]).at(-1)!, /pricing\.rs\.total\(k\)/);

  const sequence = await one(
    BOOKS({
      ...javaClass(
        'BookController',
        `public class BookController { private final BookService service; @KafkaListener(topics = "books.asked") public void on(String id) { service.find(id); } }`,
      ),
    }),
  );

  assert.deepEqual(
    [sequence.kind, ...lines(sequence).slice(0, 2)],
    ['message', 'BookController.books.asked', '  BookService.find(id)'],
  );
});

test('diff : appel nouveau en vert, service en bleu, reste neutre', async () => {
  const [sequence] = await diff(
    BOOKS(),
    BOOKS({
      ...javaClass(
        'Pricing',
        'public class Pricing { public int price(Book b) { return compute(b); } private int compute(Book b) { return 1; } }',
      ),
      ...javaClass(
        'BookService',
        `public class BookService {
  private final BookRepository repository; private final Pricing pricing;
  public Book find(String id) { Book b = check(repository.load(id)); pricing.price(b); return b; }
  private Book check(Book b) { if (b.late(3)) { repository.save(b); } return b; }
}`,
      ),
    }),
  );

  assert.equal(sequence.status, 'modifié');

  assert.deepEqual(lanes(sequence), [
    'Appelant',
    'BookController',
    '~BookService',
    'SqlBookRepository',
    'Book',
    '+Pricing',
    'BookMapper',
  ]);

  assert.ok(lines(sequence).includes('    +Pricing.price(b)'));
  assert.ok(lines(sequence).includes('  BookService.find(id) *'));
});

test('diff : signature modifiée en bleu, appel mis sous condition, retrait en rouge', async () => {
  const [sequence] = await diff(
    BOOKS(),
    BOOKS({
      ...javaClass(
        'Book',
        'public class Book { private String title; public String getTitle() { return title; } public boolean late(int days, boolean strict) { return days > 30; } }',
      ),
      ...javaClass(
        'BookService',
        `public class BookService {
  private final BookRepository repository;
  public Book find(String id) { if (id != null) { return check(repository.load(id)); } return null; }
  private Book check(Book b) { b.late(3, true); return b; }
}`,
      ),
    }),
  );

  assert.deepEqual(lines(sequence), [
    'BookController.GET /books/{}',
    '  BookService.find(id) *',
    '    +[id != null]',
    '      SqlBookRepository.load(id)',
    '      ~Book.late(days, strict) *',
    '    -[b.late(3)]',
    '      -SqlBookRepository.save(b)',
    '  BookMapper.toView(b)',
  ]);
});

test('diff : la suite d’un `if` qui passe dans son `sinon` ne change pas', async () => {
  const service = (body: string) =>
    BOOKS(
      javaClass(
        'BookService',
        `public class BookService {\n  private final BookRepository repository;\n  public Book find(String id) { ${body} return null; }\n}`,
      ),
    );

  const [sequence] = await diff(
    service('if (id == null) { repository.save(null); return null; } repository.load(id);'),
    service('if (id == null) { repository.save(null); } else { repository.load(id); }'),
  );

  assert.deepEqual(lines(sequence).slice(2, -1), [
    '    [id == null]',
    '      SqlBookRepository.save(b)',
    '    +[sinon]',
    '      SqlBookRepository.load(id)',
  ]);
});

test('Rust : un trait réalisé dans un autre fichier que le type, sans compter le double de test', async () => {
  const [sequence] = sequenceViews(
    await snapshot({
      'Cargo.toml': '[package]\nname = "shelf"\nversion = "0.1.0"\n',
      'src/main.rs':
        'use axum::{Router, routing::get, extract::State};\nuse crate::state::AppState;\nasync fn show(State(state): State<AppState>) -> String { state.store.load(1).await }\nfn app() -> Router { Router::new().route("/shelf", get(show)) }\n',
      'src/state.rs':
        'use std::sync::Arc;\nuse crate::port::Store;\npub struct Inner { pub store: Arc<dyn Store> }\npub struct AppState(Arc<Inner>);\n',
      'src/port.rs': 'pub trait Store { async fn load(&self, id: u32) -> String; }\n',
      'src/pg.rs': 'pub struct PgStore { n: u32 }\n',
      'src/pg_store.rs':
        'use crate::pg::PgStore;\nuse crate::port::Store;\nimpl Store for PgStore { async fn load(&self, id: u32) -> String { id.to_string() } }\n',
      'src/testing.rs':
        'use crate::port::Store;\npub struct InMemory { n: u32 }\nimpl Store for InMemory { async fn load(&self, id: u32) -> String { id.to_string() } }\n',
    }),
  );

  assert.deepEqual(lines(sequence), ['main.rs.GET /shelf', '  PgStore.load(id)']);

  assert.equal(
    sequence.call.body.length && 'def' in sequence.call.body[0] && sequence.call.body[0].def!.file,
    'src/pg_store.rs',
  );
});

test('diff : route déplacée, commentaires et mise en forme sans effet', async () => {
  const character = BOOKS()['src/main/java/shelf/BookController.java'];

  const [sequence] = await diff(
    BOOKS(),
    BOOKS({ 'src/main/java/shelf/BookController.java': character.replace('"/books"', '"/v2/books"') }),
  );

  assert.deepEqual(
    [sequence.was, sequence.label, sequence.status, sequence.call.status],
    ['GET /books/{}', 'GET /v2/books/{}', 'modifié', 'modifié'],
  );

  const [same] = await diff(
    BOOKS(),
    BOOKS({
      'src/main/java/shelf/BookController.java': character.replace(
        '{ return mapper',
        '{\n    // rien de neuf\n    return   mapper',
      ),
    }),
  );

  assert.equal(same.status, undefined);

  assert.deepEqual(
    lanes(same).filter((lane) => /^[+~-]/.test(lane)),
    [],
  );
});
