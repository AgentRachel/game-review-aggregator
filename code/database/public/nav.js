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
  const next = here === 'account.html' ? '' : '?next=' + encodeURIComponent(location.pathname + location.search);
  window.refreshNav = () => fetch(base + '/api/session', {credentials: 'include'})
    .then(response => response.ok ? response.json() : {viewer: null})
    .then(({viewer}) => {
      const items = [link('Search', (base || '.') + '/')];
      if (viewer?.canModerate) items.push(link('Accounts', base + '/admin.html'));
      items.push(viewer ? link(viewer.username, base + '/account.html') : link('Sign in / Register', base + '/account.html' + next));
      for (const item of items) if (item.getAttribute('href').endsWith(here)) item.setAttribute('aria-current', 'page');
      nav.replaceChildren(...items);
    })
    .catch(() => {});
  window.refreshNav();
})();
