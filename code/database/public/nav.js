// Shared site header: links to search, the account page and (for staff) account administration.
(() => {
  const header = document.querySelector('header');
  if (!header) return;
  const base = (window.GAME_SEARCH_API || '').replace(/\/$/, '');
  if (!base && location.hostname.endsWith('.github.io')) return;
  const link = (text, href) => Object.assign(document.createElement('a'), {textContent: text, href});
  const brand = link('Game Review Aggregator', (base || '.') + '/');
  brand.className = 'brand';
  const nav = document.createElement('nav');
  nav.className = 'site-nav';
  nav.setAttribute('aria-label', 'Site');
  header.replaceChildren(brand, nav);
  const here = location.pathname.split('/').pop() || 'index.html';
  const sameOrigin = !base || new URL(base, location.href).origin === location.origin;
  const next = sameOrigin && here !== 'account.html'
    ? '?next=' + encodeURIComponent(location.pathname + location.search) : '';
  function render(viewer) {
    const items = [link('Search', (base || '.') + '/'), link('Lists', base + '/lists.html')];
    if (viewer?.canModerate) items.push(link('Accounts', base + '/admin.html'));
    items.push(viewer ? link(viewer.username, base + '/account.html') : link('Sign in / Register', base + '/account.html' + next));
    for (const item of items) if (item.getAttribute('href').endsWith(here)) item.setAttribute('aria-current', 'page');
    nav.replaceChildren(...items);
  }
  render(null);
  if (!sameOrigin) return;
  let generation = 0;
  window.refreshNav = async () => {
    const current = ++generation;
    try {
      const response = await fetch('/api/session');
      if (!response.ok) return;
      const {viewer} = await response.json();
      if (current === generation) render(viewer);
    } catch {
      // Guest navigation is already available.
    }
  };
  window.refreshNav();
})();
