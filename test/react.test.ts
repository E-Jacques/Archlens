import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Screen, Snapshot } from '../packages/core/src/model.ts';
import { snap, type Files } from './helpers.ts';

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

const at = (s: Snapshot, path: string): Screen => {
  const x = s.screens.find((y) => y.path === path);

  assert.ok(x, `${path} parmi ${s.screens.map((y) => y.path)}`);

  return x;
};

const reach = (s: Screen, action: string): string[] => {
  const n = s.nodes.find((x) => x.side === 'agit' && x.name === action);

  assert.ok(n, `${action} parmi ${s.nodes.filter((x) => x.side === 'agit').map((x) => x.name)}`);
  const use = s.uses.find((u) => u.node === n.id)!;

  assert.ok(use.sequence, `séquence de ${action}`);

  return s.edges
    .filter(
      (e) =>
        use.edges.includes(`${e.from}→${e.to}`) ||
        use.edges.some((k) => k.includes(e.from) && k.includes(e.to)),
    )
    .map((e) => s.nodes.find((x) => x.id === e.to)!.name);
};

const check = (s: Snapshot) => {
  const p = at(s, '/loans');

  assert.ok(reach(p, 'Prolonger').includes('PATCH /v1/loans/{}'), 'la mutation mène au serveur');
  assert.ok(reach(p, 'Prolonger').includes('Done'), 'puis à l’écran suivant');

  assert.ok(
    reach(p, 'Vider le panier').includes('useCart'),
    'le bouton de l’enfant porte le texte du parent',
  );

  assert.ok(reach(p, 'Ouvrir l’écran').includes('useCart'), 'useEffect remplit le magasin');
  assert.ok(reach(p, 'Détail').includes('Loan'), 'le lien ouvre l’écran');
  reach(p, 'Chercher');
  const seen = p.nodes.filter((n) => n.side === 'voit').map((n) => `${n.name}:${(n.shows ?? []).join()}`);

  assert.ok(
    seen.some((x) => /^loans:.*title/.test(x)),
    seen.join(' ; '),
  );

  assert.ok(seen.includes('query:') && seen.includes('items:nombre'), seen.join(' ; '));
};

test('React Router, TanStack Query et Zustand : gestes, données et appels', async () => {
  check(
    await snap({
      ...SHARED,
      'src/router.tsx': `import { createBrowserRouter } from 'react-router'; import { LoanPage } from './loan.page'; import { DonePage } from './done.page';
export const router = createBrowserRouter([{ path: '/', element: <Layout />, children: [{ path: 'loans', lazy: () => import('./loans.page') }, { path: 'loans/:id', element: <LoanPage /> }, { path: 'done', Component: DonePage }] }]);`,
    }),
  );
});

test('les routes écrites en JSX', async () => {
  check(
    await snap({
      ...SHARED,
      'src/app.tsx': `import { Routes, Route } from 'react-router-dom'; import { lazy } from 'react'; import { LoanPage } from './loan.page'; import { DonePage } from './done.page'; const Loans = lazy(() => import('./loans.page'));
export function App() { return <Routes><Route path="/"><Route path="loans" element={<Loans />} /><Route path="loans/:id" element={<LoanPage />} /><Route path="done" element={<DonePage />} /></Route></Routes>; }`,
    }),
  );
});

test('TanStack Router : un fichier par route', async () => {
  const s = await snap({
    ...SHARED,
    'src/routes/_app/route.tsx': `import { createFileRoute, redirect } from '@tanstack/react-router'; import { useCart } from '../../cart.store'; export const Route = createFileRoute('/_app')({ beforeLoad: () => { useCart.getState().load(); throw redirect({ to: '/done' }); }, component: Frame }); function Frame() { return <Outlet />; }`,
    'src/routes/_app/loans.index.tsx': `import { createFileRoute } from '@tanstack/react-router'; import LoansPage from '../../loans.page'; export const Route = createFileRoute('/_app/loans/')({ component: LoansPage });`,
    'src/routes/_app/loans.$id.tsx': `import { createFileRoute } from '@tanstack/react-router'; import { LoanPage } from '../../loan.page'; export const Route = createFileRoute('/_app/loans/$id')({ component: LoanPage });`,
    'src/routes/done.tsx': `import { createFileRoute } from '@tanstack/react-router'; import { DonePage } from '../done.page'; export const Route = createFileRoute('/done')({ component: DonePage });`,
  });

  check(s);
  assert.deepEqual(s.screens.map((x) => x.path).sort(), ['/done', '/loans', '/loans/:id']);
  assert.ok(reach(at(s, '/loans'), 'Ouvrir l’écran').includes('Done'), 'la garde du cadre redirige');
});
