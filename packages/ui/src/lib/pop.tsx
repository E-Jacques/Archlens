import { render } from 'preact';
import { GLOSSARY } from './glossary.ts';

const GAP = 8;
const EDGE = 12;

let pop: HTMLElement | undefined;

export function closePop(): void {
  if (pop) {
    render(null, pop);
    pop.remove();
    pop = undefined;
  }
}

function popover(anchor: Element, title: string, text: string): void {
  closePop();
  pop = Object.assign(document.createElement('div'), { className: 'pop' });
  pop.setAttribute('role', 'tooltip');
  // Dans une boîte de dialogue, la couche supérieure masquerait un élément posé sur <body>.
  (anchor.closest('dialog') ?? document.body).append(pop);

  render(
    <>
      <strong>{title}</strong>
      <p>{text}</p>
    </>,
    pop,
  );

  const a = anchor.getBoundingClientRect();

  pop.style.left = `${Math.max(GAP, Math.min(innerWidth - pop.offsetWidth - GAP, a.left + a.width / 2 - pop.offsetWidth / 2))}px`;
  pop.style.top = `${a.bottom + pop.offsetHeight + EDGE > innerHeight ? a.top - pop.offsetHeight - GAP : a.bottom + GAP}px`;
}

/** Mot souligné : sa définition apparaît au survol, au focus ou au toucher. */
export function Term({ of, children = of }: { of: string; children?: string }) {
  const [title, def] = GLOSSARY[of];
  const show = (e: { currentTarget: Element }) => popover(e.currentTarget, title, def);

  return (
    <button
      class="term"
      onMouseEnter={show}
      onFocus={show}
      onClick={(e) => {
        e.stopPropagation();
        show(e);
      }}
      onMouseLeave={closePop}
      onBlur={closePop}
    >
      {children}
    </button>
  );
}
