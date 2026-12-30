import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS } from '@archlens/core/config.ts';
import { audit } from '@archlens/core/review/audit.ts';
import { snapshot, type Files } from './helpers.ts';

const style = async (files: Files, name: string) => {
  const analysis = await snapshot({ 'package.json': '{"name":"app"}', ...files });
  const pattern = analysis.patterns.find((pattern) => pattern.pattern === name);

  assert.ok(pattern, `trouvé : ${analysis.patterns.map((pattern) => pattern.pattern).join(', ') || 'rien'}`);

  return { s: analysis, p: pattern };
};

test('atomic design : niveaux reconnus, atome qui utilise un organisme signalé', async () => {
  const component = (name: string, imported = '') => `${imported}\nexport const ${name} = () => null;`;

  const { s: analysis, p: pattern } = await style(
    {
      'src/components/atoms/Button.tsx': component('Button'),
      'src/components/atoms/Input.tsx': component('Input', `import { Header } from '../organisms/Header';`),
      'src/components/molecules/Search.tsx': component(
        'Search',
        `import { Button } from '../atoms/Button';\nimport { Input } from '../atoms/Input';`,
      ),
      'src/components/organisms/Header.tsx': component(
        'Header',
        `import { Search } from '../molecules/Search';`,
      ),
    },
    'Atomic Design',
  );

  assert.equal(pattern.violations?.length, 1);
  assert.match(pattern.violations![0].from, /Input|atoms/);
  assert.ok(audit(analysis, DEFAULTS).some((finding) => finding.rule === 'COUCHE-INVERSEE'));
});

test('hexagonale : saine sans écart, domaine qui importe un adaptateur signalé', async () => {
  const files = {
    'src/domain/order.ts': 'export class Order { id = "" }',
    'src/domain/ports/order-store.ts': `import { Order } from '../order';\nexport interface OrderStore { save(o: Order): void }`,
    'src/application/place-order.ts': `import { OrderStore } from '../domain/ports/order-store';\nimport { Order } from '../domain/order';\nexport class PlaceOrder { constructor(private s: OrderStore) {} run() { this.s.save(new Order()); } }`,
    'src/adapters/pg/pg-order-store.ts': `import { OrderStore } from '../../domain/ports/order-store';\nimport { Order } from '../../domain/order';\nexport class PgOrderStore implements OrderStore { save(o: Order) {} }`,
  };

  assert.equal((await style(files, 'Architecture hexagonale')).p.violations?.length ?? 0, 0);

  const bad = await style(
    {
      ...files,
      'src/domain/order.ts': `import { PgOrderStore } from '../adapters/pg/pg-order-store';\nexport class Order { id = ""; s = new PgOrderStore() }`,
    },
    'Architecture hexagonale',
  );

  assert.ok(bad.p.violations!.length > 0);
});

test('couches Java : contrôleur → service → dépôt', async () => {
  await style(
    {
      'pom.xml': '<project><groupId>a</groupId><artifactId>app</artifactId><version>1</version></project>',
      'src/main/java/a/controller/UserController.java':
        'package a.controller; import a.service.UserService; public class UserController { private UserService s; }',
      'src/main/java/a/service/UserService.java':
        'package a.service; import a.repository.UserRepository; public class UserService { private UserRepository r; }',
      'src/main/java/a/repository/UserRepository.java':
        'package a.repository; public class UserRepository { }',
    },
    'Architecture en couches',
  );
});

test('feature-sliced design', async () => {
  await style(
    {
      'src/app/index.ts': `import '../pages/home';`,
      'src/pages/home/index.ts': `import { login } from '../../features/login';\nexport const home = login;`,
      'src/features/login/index.ts': `import { user } from '../../entities/user';\nexport const login = user;`,
      'src/entities/user/index.ts': `import { api } from '../../shared/api';\nexport const user = api;`,
      'src/shared/api/index.ts': 'export const api = 1;',
    },
    'Feature-Sliced Design',
  );
});

test('CQRS', async () => {
  await style(
    {
      'src/commands/create-user.command.ts':
        'export class CreateUserCommand { constructor(readonly name: string) {} }',
      'src/commands/create-user.handler.ts': `import { CreateUserCommand } from './create-user.command';\nexport class CreateUserHandler { execute(c: CreateUserCommand): void {} }`,
      'src/queries/get-user.query.ts': 'export class GetUserQuery { constructor(readonly id: string) {} }',
      'src/queries/get-user.handler.ts': `import { GetUserQuery } from './get-user.query';\nexport class GetUserHandler { execute(q: GetUserQuery): string { return q.id; } }`,
    },
    'CQRS',
  );
});
