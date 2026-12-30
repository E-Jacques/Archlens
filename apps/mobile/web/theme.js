// Avant le premier affichage. Un fichier à part : l'app n'autorise aucun script écrit dans la page.
try {
  const t = localStorage.getItem('archlens:theme');
  if (t) document.documentElement.dataset.theme = t;
} catch {
  /* thème par défaut */
}
