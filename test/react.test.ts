import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Screen, Snapshot } from '../packages/core/src/model.ts';
import { snapshot, type Files } from './helpers.ts';

const SHARED: Files = {
  'package.json': '{"name":"shop","dependencies":{"react":"19"}}',
  'src/api.ts': `import Axios from 'axios'; export const api = Axios.create({ baseURL: '/v1' });`,
  'src/cart.store.ts': `import { create } from 'zustand'; import { persist } from 'zustand/middleware'; import { api } from './api';
export const useCart = create<CartState>()(persist((set, get) => ({ items: [], late: false,
  load: async () => { const r = await api.get('/cart'); set({ items: r.data }); },
  clear: async () => { await api.delete('/cart'); await get().load(); } }), { name: 'cart' }));`,
  'src/loans.api.ts': `import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'; import { api } from './api';
const getLoans = () => api.get('/loans');
export const extendLoan = (id: string) => api.patch(\`/loans/\${id}\`);
export const useLoans = () => useQuery({ queryKey: ['loans'], queryFn: getLoans });
export function useExtendLoan(options = {}) { const client = useQueryClient(); return useMutation({ mutationFn: extendLoan, ...options }); }`,
  'src/confirm.tsx': `export function Confirm({ text, onConfirm }: Props) { return <dialog><button onClick={onConfirm}>{text ?? 'Continuer'}</button></dialog>; }`,
  'src/loans.page.tsx': `import { useEffect, useState } from 'react'; import { useNavigate, Link } from 'react-router';
import { useLoans, useExtendLoan } from './loans.api'; import { useCart } from './cart.store'; import { Confirm } from './confirm';
export default function LoansPage() {
  const navigate = useNavigate(); const [query, setQuery] = useState('');
  const { data: loans, isLoading } = useLoans(); const count = useCart((s) => s.items); const load = useCart((s) => s.load);
  const extend = useExtendLoan({ onSuccess: () => navigate('/done') });
  useEffect(() => { load(); }, []);
  if (isLoading) return <p>Patience</p>;
  return <main><h1>Prêts {count.length}</h1><input aria-label="Chercher" value={query} onChange={(e) => setQuery(e.target.value)} />
    <ul>{loans.map((loan) => <li key={loan.id}>{loan.title}<button onClick={() => extend.mutate(loan.id)}>Prolonger</button><Link to={\`/loans/\${loan.id}\`}>Détail</Link></li>)}</ul>
    <Confirm text="Vider le panier" onConfirm={() => useCart.getState().clear()} /></main>;
}`,
  'src/loan.page.tsx': `export const LoanPage = () => <p>Un prêt</p>;`,
  'src/done.page.tsx': `export const DonePage = () => <p>Fait</p>;`,
};

const at = (analysis: Snapshot, path: string): Screen => {
  const screen = analysis.screens.find((screen) => screen.path === path);

  assert.ok(screen, `${path} parmi ${analysis.screens.map((screen) => screen.path)}`);

  return screen;
};

const reach = (screen: Screen, action: string): string[] => {
  const node = screen.nodes.find((node) => node.side === 'agit' && node.name === action);

  assert.ok(
    node,
    `${action} parmi ${screen.nodes.filter((node) => node.side === 'agit').map((node) => node.name)}`,
  );

  const use = screen.uses.find((use) => use.node === node.id)!;

  assert.ok(use.sequence, `séquence de ${action}`);

  return screen.edges
    .filter(
      (edge) =>
        use.edges.includes(`${edge.from}→${edge.to}`) ||
        use.edges.some((otherEdge) => otherEdge.includes(edge.from) && otherEdge.includes(edge.to)),
    )
    .map((edge) => screen.nodes.find((node) => node.id === edge.to)!.name);
};

const check = (analysis: Snapshot) => {
  const screen = at(analysis, '/loans');

  assert.ok(reach(screen, 'Prolonger').includes('PATCH /v1/loans/{}'), 'la mutation mène au serveur');
  assert.ok(reach(screen, 'Prolonger').includes('Done'), 'puis à l’écran suivant');

  assert.ok(
    reach(screen, 'Vider le panier').includes('useCart'),
    'le bouton de l’enfant porte le texte du parent',
  );

  assert.ok(reach(screen, 'Ouvrir l’écran').includes('useCart'), 'useEffect remplit le magasin');
  assert.ok(reach(screen, 'Détail').includes('Loan'), 'le lien ouvre l’écran');
  reach(screen, 'Chercher');

  const seen = screen.nodes
    .filter((node) => node.side === 'voit')
    .map((node) => `${node.name}:${(node.shows ?? []).join()}`);

  assert.ok(
    seen.some((item) => /^loans:.*title/.test(item)),
    seen.join(' ; '),
  );

  assert.ok(seen.includes('query:') && seen.includes('items:nombre'), seen.join(' ; '));
};

test('React Router, TanStack Query et Zustand : gestes, données et appels', async () => {
  check(
    await snapshot({
      ...SHARED,
      'src/router.tsx': `import { createBrowserRouter } from 'react-router'; import { LoanPage } from './loan.page'; import { DonePage } from './done.page';
export const router = createBrowserRouter([{ path: '/', element: <Layout />, children: [{ path: 'loans', lazy: () => import('./loans.page') }, { path: 'loans/:id', element: <LoanPage /> }, { path: 'done', Component: DonePage }] }]);`,
    }),
  );
});

test('les routes écrites en JSX', async () => {
  check(
    await snapshot({
      ...SHARED,
      'src/app.tsx': `import { Routes, Route } from 'react-router-dom'; import { lazy } from 'react'; import { LoanPage } from './loan.page'; import { DonePage } from './done.page'; const Loans = lazy(() => import('./loans.page'));
export function App() { return <Routes><Route path="/"><Route path="loans" element={<Loans />} /><Route path="loans/:id" element={<LoanPage />} /><Route path="done" element={<DonePage />} /></Route></Routes>; }`,
    }),
  );
});

test('TanStack Router : un fichier par route', async () => {
  const analysis = await snapshot({
    ...SHARED,
    'src/routes/_app/route.tsx': `import { createFileRoute, redirect } from '@tanstack/react-router'; import { useCart } from '../../cart.store'; export const Route = createFileRoute('/_app')({ beforeLoad: () => { useCart.getState().load(); throw redirect({ to: '/done' }); }, component: Frame }); function Frame() { return <Outlet />; }`,
    'src/routes/_app/loans.index.tsx': `import { createFileRoute } from '@tanstack/react-router'; import LoansPage from '../../loans.page'; export const Route = createFileRoute('/_app/loans/')({ component: LoansPage });`,
    'src/routes/_app/loans.$id.tsx': `import { createFileRoute } from '@tanstack/react-router'; import { LoanPage } from '../../loan.page'; export const Route = createFileRoute('/_app/loans/$id')({ component: LoanPage });`,
    'src/routes/done.tsx': `import { createFileRoute } from '@tanstack/react-router'; import { DonePage } from '../done.page'; export const Route = createFileRoute('/done')({ component: DonePage });`,
  });

  check(analysis);
  assert.deepEqual(analysis.screens.map((screen) => screen.path).sort(), ['/done', '/loans', '/loans/:id']);
  assert.ok(reach(at(analysis, '/loans'), 'Ouvrir l’écran').includes('Done'), 'la garde du cadre redirige');
});
