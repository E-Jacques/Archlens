const PATHS = {
  search: ['M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14', 'M20 20l-4-4'],
  critique: ['M8 3h8l5 5v8l-5 5H8l-5-5V8z', 'M12 7.5v5.5M12 16.5v.1'],
  haute: ['M12 4l9.5 16h-19z', 'M12 10v4.5M12 17v.1'],
  moyenne: ['M12 3.5l8.5 8.5-8.5 8.5L3.5 12z'],
  faible: ['M12 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14'],
  ok: ['M5 12.5l4.5 4.5L19 7.5'],
  next: ['M5 12h14M13 6l6 6-6 6'],
  back: ['M19 12H5M11 6l-6 6 6 6'],
  map: ['M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z', 'M9 4v14M15 6v14'],
  swap: ['M4 8h15M15 4l4 4-4 4', 'M20 16H5M9 12l-4 4 4 4'],
  more: ['M5 12v.1M12 12v.1M19 12v.1'],
  fit: ['M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'],
  fix: ['M6 6l12 12M18 6L6 18'],
  talk: ['M4 5h16v11H11l-5 4v-4H4z'],
  none: ['M6 12h12'],
  copy: ['M9 9h11v11H9zM5 15H4V4h11v1'],
  down: ['M6 9l6 6 6-6'],
  sequences: ['M6 3v18M18 3v18', 'M6 8h12M14.5 5l3.5 3-3.5 3M18 16H6M9.5 13L6 16l3.5 3'],
  out: ['M14 4h6v6M20 4l-9 9', 'M18 14v6H4V6h6'],
  tree: ['M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6z', 'M12 8v4M6 16v-4h12v4'],
  classes: ['M4 4h7v6H4zM13 14h7v6h-7z', 'M7.5 10v7H13'],
};

const ICON = { ...PATHS, info: PATHS.faible, close: PATHS.fix };

export type IconName = keyof typeof ICON;

export const Icon = ({ name, size = 20 }: { name: IconName; size?: number }) => (
  <svg class="ico" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    {ICON[name].map((path) => (
      <path key={path} d={path} />
    ))}
  </svg>
);
