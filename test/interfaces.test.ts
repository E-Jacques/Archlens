import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshot } from './helpers.ts';

const rootPackage = { 'package.json': '{"name":"r","workspaces":["*"]}' };
const packageJson = (name: string) => `{"name":"${name}"}`;

const links = (analysis: Awaited<ReturnType<typeof snapshot>>) =>
  analysis.links
    .filter((link) => link.kind !== 'library')
    .map(
      (link) =>
        `${analysis.projects.find((project) => project.id === link.from)!.name}>${analysis.projects.find((project) => project.id === link.to)!.name} ${link.label}`,
    )
    .sort();

test('HTTP : Express servi, fetch et axios appelants', async () => {
  const analysis = await snapshot({
    ...rootPackage,
    'api/package.json': packageJson('api'),
    'api/index.ts': `import express from 'express';\nconst app = express(); const r = express.Router();\nr.get('/:id', (q, s) => {}); app.use('/users', r); app.post('/login', (q, s) => {});`,
    'web/package.json': packageJson('web'),
    'web/index.ts':
      'import axios from "axios";\nexport const u = (id: string) => fetch(`http://api:3000/users/${id}`);\nexport const l = () => axios.post("http://api:3000/login", {});',
  });

  assert.deepEqual(links(analysis), ['web>api GET /users/{}', 'web>api POST /login']);
});

test('HTTP entre langages : axum et reqwest, Spring et Feign', async () => {
  const analysis = await snapshot({
    'Cargo.toml': '[workspace]\nmembers=["stock","orders"]',
    'stock/Cargo.toml': '[package]\nname="stock"',
    'stock/src/main.rs':
      'use axum::{Router, routing::get};\nfn app() -> Router { Router::new().route("/stock/{sku}", get(find)) }\nasync fn find() {}',
    'orders/Cargo.toml': '[package]\nname="orders"',
    'orders/src/main.rs':
      'async fn check(sku: &str) { reqwest::get(format!("http://stock:80/stock/{}", sku)).await; }',
    'billing/pom.xml':
      '<project><groupId>g</groupId><artifactId>billing</artifactId><version>1</version></project>',
    'billing/src/main/java/g/InvoiceController.java':
      '@RestController @RequestMapping("/invoices") class InvoiceController { @GetMapping("/{id}") String get(@PathVariable String id) { return id; } }',
    'crm/pom.xml': '<project><groupId>g</groupId><artifactId>crm</artifactId><version>1</version></project>',
    'crm/src/main/java/g/BillingClient.java':
      '@FeignClient(name = "billing") interface BillingClient { @GetMapping("/invoices/{id}") String invoice(@PathVariable String id); }',
  });

  assert.deepEqual(links(analysis), ['crm>billing GET /invoices/{}', 'orders>stock GET /stock/{}']);
});

test('messages : Kafka Java vers KafkaJS, constante de topic résolue', async () => {
  const analysis = await snapshot({
    ...rootPackage,
    'pub/pom.xml': '<project><groupId>g</groupId><artifactId>pub</artifactId><version>1</version></project>',
    'pub/src/main/java/g/P.java':
      'import org.springframework.kafka.core.KafkaTemplate; class P { static final String TOPIC = "user.created"; private KafkaTemplate<String, String> kafka; void go() { kafka.send(TOPIC, "x"); } }',
    'sub/package.json': packageJson('sub'),
    'sub/index.ts': `import { Kafka } from 'kafkajs';\nconst consumer = new Kafka({ brokers: [] }).consumer({ groupId: 'g' });\nexport async function run() { await consumer.subscribe({ topic: 'user.created' }); }`,
  });

  assert.deepEqual(links(analysis), ['pub>sub user.created']);
});

test('gRPC : service tonic et client généré', async () => {
  const analysis = await snapshot({
    'Cargo.toml': '[workspace]\nmembers=["srv","cli"]',
    'proto/greeter.proto':
      'syntax = "proto3";\npackage hello;\nservice Greeter { rpc SayHello (Req) returns (Res); }\nmessage Req {} message Res {}',
    'srv/Cargo.toml': '[package]\nname="srv"',
    'srv/src/main.rs':
      'use tonic::{Request, Response, Status};\npub struct My;\n#[tonic::async_trait]\nimpl Greeter for My { async fn say_hello(&self, r: Request<Req>) -> Result<Response<Res>, Status> { todo!() } }',
    'cli/Cargo.toml': '[package]\nname="cli"',
    'cli/src/main.rs':
      'use hello::greeter_client::GreeterClient;\nasync fn run() { let mut c = GreeterClient::connect("http://srv:50051").await.unwrap(); c.say_hello(Req {}).await; }',
  });

  assert.ok(
    links(analysis).some((link) => link.startsWith('cli>srv')),
    JSON.stringify([
      links(analysis),
      analysis.interfaces.map((point) => [point.kind, point.role, point.label]),
    ]),
  );
});
