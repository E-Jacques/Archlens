import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { folder, type Files } from './helpers.ts';

/** Prêts d'une bibliothèque : un portail TypeScript (Nx), un service Java (Maven), un worker Rust (Cargo). */
const pom = (id: string, parent: string, more: string) =>
  `<project><modelVersion>4.0.0</modelVersion>${parent && `<parent><groupId>org.library</groupId><artifactId>${parent}</artifactId><version>1</version></parent>`}<groupId>org.library</groupId><artifactId>${id}</artifactId><version>1</version>${more}</project>`;

const dependency = (id: string) =>
  `<dependencies><dependency><groupId>org.library</groupId><artifactId>${id}</artifactId><version>1</version></dependency></dependencies>`;

const nxProject = (name: string, type: 'app' | 'lib') =>
  JSON.stringify({ name, projectType: type === 'app' ? 'application' : 'library', tags: [`type:${type}`] });

const java = (module: string, packageName: string, name: string, body: string): Files => ({
  [`backend/${module}/src/main/java/org/library/${packageName.replaceAll('.', '/')}/${name}.java`]: `package org.library.${packageName};\n${body}\n`,
});

const loan = (imports: string, method: string) =>
  java(
    'loans-core',
    'loans.model',
    'Loan',
    `import org.library.calendar.Period;
import java.util.UUID;
${imports}public class Loan {
    private final UUID id;
    private final Period period;
    public Loan(UUID id, Period period) { this.id = id; this.period = period; }
${method}    public UUID getId() { return id; }
    public Period getPeriod() { return period; }
}`,
  );

const controller = (route: string, view: string) =>
  java(
    'loans-service',
    'loans.web',
    'LoanController',
    `import org.library.loans.messaging.LoanPublisher;
import org.library.loans.port.LoanRepository;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("${route}")
public class LoanController {
    private final LoanRepository repository;
    private final LoanPublisher publisher;
    public LoanController(LoanRepository repository, LoanPublisher publisher) { this.repository = repository; this.publisher = publisher; }
    @PostMapping
    public ResponseEntity<LoanView> open(@RequestBody OpenLoanRequest request) {
        publisher.opened(request.bookId());
        return ResponseEntity.accepted().build();
    }
    @GetMapping("/{id}")
    public ResponseEntity<LoanView> find(@PathVariable UUID id) {
        return repository.findById(id).map(l -> ResponseEntity.ok(new LoanView(${view}))).orElseGet(() -> ResponseEntity.notFound().build());
    }
}`,
  );

const repository = (packageName: string, name: string, mark = '') =>
  java(
    'loans-service',
    packageName,
    name,
    `import org.library.loans.model.Loan;
import org.library.loans.port.LoanRepository;
import java.util.Optional;
import java.util.UUID;
${mark}public class ${name} implements LoanRepository {
    @Override public Loan save(Loan loan) { return loan; }
    @Override public Optional<Loan> findById(UUID id) { return Optional.empty(); }
}`,
  );

const fines = (late: string) => `export interface FinePolicy { fine(days: number): number; }
export class NoFine implements FinePolicy { fine(days: number): number { return 0; } }
export class DailyFine implements FinePolicy {
  constructor(private readonly rate: number) {}
  fine(days: number): number { ${late} }
}
`;

const MAIN: Files = {
  'package.json': '{"name":"library","private":true,"workspaces":["apps/*","libs/*"]}',
  'nx.json': '{}',
  'tsconfig.base.json':
    '{"compilerOptions":{"baseUrl":".","paths":{"@library/fines":["libs/fines/src/index.ts"]}}}',
  'eslint.config.mjs':
    "export default [{ rules: { '@nx/enforce-module-boundaries': ['error', { depConstraints: [{ sourceTag: 'type:app', onlyDependOnLibsWithTags: ['type:lib'] }] }] } }];\n",
  'libs/fines/project.json': nxProject('fines', 'lib'),
  'libs/fines/src/index.ts': "export * from './fines';\n",
  'libs/fines/src/fines.ts': fines('return days * this.rate;'),
  'apps/portal/project.json': nxProject('portal', 'app'),
  'apps/portal/src/main.ts':
    "import express from 'express';\nimport { DailyFine } from '@library/fines';\nimport { LoansClient } from './loans/loans.client';\nimport { listen } from './reminders/reminders';\n\nconst app = express();\nconst loans = new LoansClient();\napp.get('/api/fines/:days', (req, res) => res.json(new DailyFine(0.2).fine(Number(req.params.days))));\napp.post('/api/desk', async (req, res) => res.json(await loans.open(req.body)));\nlisten();\napp.listen(3000);\n",
  'apps/portal/src/loans/loans.client.ts':
    "import axios from 'axios';\n\nconst LOANS_URL = process.env.LOANS_URL ?? 'http://localhost:8080';\nexport interface NewLoan { bookId: string; }\nexport class LoansClient {\n  async open(loan: NewLoan) { return (await axios.post(`${LOANS_URL}/api/loans`, loan)).data; }\n  async find(id: string) { return (await axios.get(`${LOANS_URL}/api/loans/${encodeURIComponent(id)}`)).data; }\n}\n",
  'apps/portal/src/reminders/reminders.ts':
    "import { Kafka } from 'kafkajs';\n\nexport const TOPICS = { sent: 'reminders.sent' } as const;\nexport async function listen(): Promise<void> {\n  const consumer = new Kafka({ brokers: ['kafka:9092'] }).consumer({ groupId: 'portal' });\n  await consumer.subscribe({ topic: TOPICS.sent });\n  await consumer.run({ eachMessage: async () => undefined });\n}\n",
  'backend/pom.xml': pom(
    'backend',
    '',
    '<packaging>pom</packaging><modules><module>calendar</module><module>loans-core</module><module>loans-service</module></modules>',
  ),
  'backend/calendar/pom.xml': pom('calendar', 'backend', ''),
  'backend/loans-core/pom.xml': pom('loans-core', 'backend', dependency('calendar')),
  'backend/loans-service/pom.xml': pom('loans-service', 'backend', dependency('loans-core')),
  ...java(
    'calendar',
    'calendar',
    'Period',
    'import java.time.LocalDate;\npublic record Period(LocalDate start, LocalDate end) {\n    public boolean contains(LocalDate day) { return !day.isBefore(start) && !day.isAfter(end); }\n}',
  ),
  ...loan('', ''),
  ...java(
    'loans-core',
    'loans.port',
    'LoanRepository',
    'import org.library.loans.model.Loan;\nimport java.util.Optional;\nimport java.util.UUID;\npublic interface LoanRepository {\n    Loan save(Loan loan);\n    Optional<Loan> findById(UUID id);\n}',
  ),
  ...repository(
    'loans.persistence',
    'JpaLoanRepository',
    'import org.springframework.stereotype.Repository;\n@Repository\n',
  ),
  ...controller('/api/loans', 'l.getId(), l.getPeriod().start(), l.getPeriod().end()'),
  ...java('loans-service', 'loans.web', 'OpenLoanRequest', 'public record OpenLoanRequest(String bookId) {}'),
  ...java(
    'loans-service',
    'loans.web',
    'LoanView',
    'import java.time.LocalDate;\nimport java.util.UUID;\npublic record LoanView(UUID id, LocalDate start, LocalDate end) {}',
  ),
  ...java(
    'loans-service',
    'loans.messaging',
    'LoanPublisher',
    'import org.springframework.kafka.core.KafkaTemplate;\nimport org.springframework.stereotype.Component;\n@Component\npublic class LoanPublisher {\n    private final KafkaTemplate<String, String> kafka;\n    public LoanPublisher(KafkaTemplate<String, String> kafka) { this.kafka = kafka; }\n    public void opened(String bookId) { kafka.send("loans.opened", bookId); }\n}',
  ),
  'workers/Cargo.toml': '[workspace]\nmembers = ["reminders"]\n',
  'workers/reminders/Cargo.toml':
    '[package]\nname = "reminders"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nrdkafka = "0.37"\n',
  'workers/reminders/src/main.rs':
    'use rdkafka::consumer::{Consumer, StreamConsumer};\nuse rdkafka::producer::{FutureProducer, FutureRecord};\nuse rdkafka::ClientConfig;\n\n#[tokio::main]\nasync fn main() {\n    let consumer: StreamConsumer = ClientConfig::new().create().unwrap();\n    consumer.subscribe(&["loans.opened"]).unwrap();\n    let producer: FutureProducer = ClientConfig::new().create().unwrap();\n    while let Ok(_message) = consumer.recv().await {\n        let record = FutureRecord::to("reminders.sent").payload("ok").key("loan");\n        producer.send(record, std::time::Duration::from_secs(5)).await.ok();\n    }\n}\n',
};

/** La branche : un défaut par règle vérifiée, et un changement purement interne (`DailyFine`). */
const FEATURE: Files = {
  'apps/alerts/project.json': nxProject('alerts', 'app'),
  'apps/alerts/src/main.ts':
    "import { Kafka } from 'kafkajs';\nimport { TOPICS } from '../../portal/src/reminders/reminders';\n\nconst consumer = new Kafka({ brokers: ['kafka:9092'] }).consumer({ groupId: 'alerts' });\nasync function start(): Promise<void> {\n  await consumer.subscribe({ topics: [TOPICS.sent, 'loans.closed'] });\n  await consumer.run({ eachMessage: async () => undefined });\n}\nstart();\n",
  'libs/fines/src/fines.ts': fines('const due = days * this.rate; return Math.round(due * 100) / 100;'),
  ...loan(
    'import org.library.loans.port.LoanRepository;\n',
    '    public void store(LoanRepository repository) { repository.save(this); }\n',
  ),
  ...controller('/api/v2/loans', 'l.getId(), l.getPeriod().start()'),
  ...java(
    'loans-service',
    'loans.web',
    'LoanView',
    'import java.time.LocalDate;\nimport java.util.UUID;\npublic record LoanView(UUID id, LocalDate start) {}',
  ),
  ...java(
    'loans-service',
    'loans.web',
    'Period',
    'import java.time.LocalDate;\npublic record Period(LocalDate start, LocalDate end) {}',
  ),
  ...repository('loans.web', 'InMemoryLoanRepository'),
};

/** Dépôt git dans un dossier `library` : `main`, puis `feature`, extraite. */
export function libraryRepo(): string {
  const root = path.join(folder(), 'library');

  const git = (...argumentList: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...argumentList,
      ],
      { cwd: root, stdio: 'pipe' },
    );

  const commit = (files: Files, message: string) => {
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), source);
    }

    git('add', '-A');
    git('commit', '-qm', message);
  };

  mkdirSync(root);
  git('init', '-q', '-b', 'main');
  commit(MAIN, 'main');
  git('checkout', '-qb', 'feature');
  commit(FEATURE, 'feature');

  return root;
}
