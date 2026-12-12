const el = id => document.getElementById(id);
const {element, request, interactions, reportCard} = socialUI;
const params = new URLSearchParams(location.search);
const id = params.get('id');
const api = '/api/lists' + (id === null ? '' : '/' + encodeURIComponent(id));
const searchForm = el('find-games');
const saveForm = el('save-list');
const select = saveForm.elements.gameId;
let page = 1;
let busy = false;

function link(label, href) {
  const anchor = element('a', label);
  anchor.href = href;
  return anchor;
}

function listEntry(list, showOwner = true) {
  const entry = document.createElement('li');
  entry.append(link(list.name, './lists.html?id=' + list.id));
  if (showOwner) entry.append(` by ${list.username}${list.isPublic ? '' : ' (private)'}`);
  return entry;
}

function showError(error) {
  el('load-error').textContent = error.message;
  el('load-error').hidden = false;
}

async function refresh() {
  const data = await request(api + (id === null ? '?page=' + page : ''));
  el('load-error').hidden = true;
  el('guest').hidden = Boolean(data.viewer);
  el('editor').hidden = id === null ? !data.viewer : !data.list.canAdd;
  el('moderation').hidden = !data.flaggedLists && !data.reports;
  if (id === null) {
    el('directory').hidden = false;
    el('lists').replaceChildren(...data.lists.map(list => listEntry(list)));
    el('empty-lists').hidden = data.lists.length > 0;
    el('prev').disabled = page <= 1;
    el('next').disabled = !data.hasMore;
    const flags = document.createElement('ul');
    flags.append(...(data.flaggedLists ?? []).map(list => listEntry(list, false)));
    el('reports').replaceChildren(flags.children.length ? flags : element('p', 'No flagged lists or list comments.'));
    return;
  }

  const {list, games, comments, viewer, reports} = data;
  el('list-details').hidden = false;
  el('social-section').hidden = false;
  el('heading').textContent = list.name;
  document.title = list.name + ' · Game Review Aggregator';
  el('list-owner').textContent = `By ${list.username}${list.isPublic ? '' : ' (private)'}`;
  el('list-description').textContent = list.description ?? '';
  el('list-description').hidden = !list.description;
  el('empty-games').hidden = games.length > 0;
  el('games').replaceChildren(...games.map(game => {
    const entry = document.createElement('li');
    entry.append(link(game.title, './game.html?id=' + game.id));
    return entry;
  }));
  el('actions').replaceChildren(interactions({...list, comments}, 'list', api, Boolean(viewer && list.isPublic), submit));
  if (!comments.length) el('actions').append(element('p', 'No comments yet.'));
  el('reports').replaceChildren(...(reports?.length
    ? reports.map(report => reportCard(report, 'list', api + '/reports/' + report.id, submit))
    : [element('p', 'No flagged content.')]));
}

async function submit(control, run, reset) {
  if (busy) return;
  busy = true;
  control.disabled = true;
  try {
    const result = await run();
    reset?.();
    el('feedback').textContent = result.message;
    if (id === null && result.id) {
      location.assign('./lists.html?id=' + result.id + '&created=1');
      return;
    }
    if (result.listRemoved) {
      location.assign('./lists.html?removed=1');
      return;
    }
    try { await refresh(); }
    catch (error) { showError(error); }
  } catch (error) {
    el('feedback').textContent = error.message;
  } finally {
    busy = false;
    control.disabled = control === el('save') && !select.value;
  }
}

function clearPicker() {
  select.replaceChildren(new Option('Select a result', ''));
  el('save').disabled = true;
  el('picker-feedback').textContent = '';
}

searchForm.onsubmit = async event => {
  event.preventDefault();
  const query = searchForm.elements.q.value.trim();
  clearPicker();
  if (!query) {
    el('picker-feedback').textContent = 'Enter a game title.';
    return;
  }
  const button = searchForm.querySelector('button');
  button.disabled = true;
  try {
    const results = await request('/api/games/search?' + new URLSearchParams({q: query}));
    if (query !== searchForm.elements.q.value.trim()) return;
    for (const game of results.games) select.add(new Option(game.title, game.id));
    el('picker-feedback').textContent = results.games.length
      ? (results.hasMore ? 'Refine the title to narrow the results.' : 'Choose a game from the results.')
      : 'No matching games.';
  } catch (error) {
    el('picker-feedback').textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

searchForm.oninput = clearPicker;
select.onchange = () => { el('save').disabled = !select.value; };
saveForm.onsubmit = event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(saveForm));
  submit(el('save'), () => request(id === null ? api : api + '/games', 'POST', data), () => {
    searchForm.reset();
    saveForm.reset();
    clearPicker();
  });
};

async function changePage(offset) {
  if (busy) return;
  busy = true;
  page += offset;
  try { await refresh(); }
  catch (error) { page -= offset; showError(error); }
  finally { busy = false; }
}

el('prev').onclick = () => changePage(-1);
el('next').onclick = () => changePage(1);
el('sign-in').href = './account.html?next=' + encodeURIComponent(location.pathname + location.search);
el('back').hidden = id === null;
el('name-field').hidden = id !== null;
saveForm.elements.name.disabled = id !== null;
el('editor-heading').textContent = id === null ? 'Create a list' : 'Add a game';
el('save').textContent = id === null ? 'Create list' : 'Add game';
if (params.has('created') || params.has('removed')) {
  el('feedback').textContent = params.has('created') ? 'List created.' : 'List removed.';
  params.delete('created');
  params.delete('removed');
  history.replaceState(null, '', location.pathname + (params.size ? '?' + params : ''));
}
refresh().then(() => {
  if (location.hash === '#moderation' && !el('moderation').hidden) el('moderation').scrollIntoView();
}).catch(showError);
