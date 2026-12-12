const el = id => document.getElementById(id);
const gameId = new URLSearchParams(location.search).get('id');
const gamePath = '/api/games/' + encodeURIComponent(gameId ?? '');
const sort = el('sort');
const date = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'});
let busy = false;

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    ...(body === undefined ? {} : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, run, disabled = false) {
  const node = element('button', label);
  node.type = 'button';
  node.disabled = disabled;
  if (run) node.onclick = () => submit(node, run);
  return node;
}

function textAction(label, fieldLabel, maxLength, run) {
  const panel = document.createElement('details');
  const form = document.createElement('form');
  form.className = 'stacked';
  const field = element('label', fieldLabel);
  const input = document.createElement('textarea');
  input.required = true;
  input.maxLength = maxLength;
  input.rows = 3;
  field.append(input);
  const send = element('button', label);
  form.append(field, send);
  form.onsubmit = event => {
    event.preventDefault();
    submit(send, () => run(input.value), () => form.reset());
  };
  panel.append(element('summary', label), form);
  return panel;
}

function reviewCard(review, viewer) {
  const card = document.createElement('article');
  card.className = 'review-card';
  card.append(
    element('h3', review.username),
    element('p', `${review.rating} / 10 · ${date.format(new Date(review.createdAt))}`, 'score')
  );
  if (review.text) card.append(element('p', review.text, 'review-text'));
  const likeCount = Number(review.likeCount);
  card.append(element('p', `${likeCount} ${likeCount === 1 ? 'like' : 'likes'}`));
  const path = `${gamePath}/reviews/${review.id}`;
  if (viewer) {
    card.append(
      button(review.liked ? 'Liked' : 'Like review', () => request(path + '/likes', 'POST', {}), Boolean(review.liked)),
      textAction('Comment', 'Comment text', 2000, text => request(path + '/comments', 'POST', {text})),
      textAction('Report review', 'Reason', 1000, reason => request(path + '/reports', 'POST', {reason}))
    );
  }
  if (review.comments.length) {
    const comments = document.createElement('ul');
    comments.className = 'comments';
    for (const comment of review.comments) {
      const item = document.createElement('li');
      item.append(element('strong', comment.username), element('p', comment.text, 'review-text'));
      if (viewer) item.append(textAction('Report comment', 'Reason', 1000,
        reason => request(path + '/reports', 'POST', {reason, commentId: comment.id})));
      comments.append(item);
    }
    card.append(comments);
  }
  return card;
}

function reportCard(report) {
  const card = document.createElement('article');
  card.className = 'review-card';
  const target = report.commentId === null ? 'review' : 'comment';
  const path = `${gamePath}/reports/${report.id}`;
  card.append(element('h3', target === 'review' ? 'Reported review' : 'Reported comment'));
  if (Number(report.reporterCount) > 1) {
    card.append(element('p', `${report.reporterCount} users reported this review.`));
  }
  card.append(
    element('p', report.text ?? '', 'review-text'),
    element('p', report.reason, 'report-reason'),
    button('Dismiss report', () => request(path, 'POST', {action: 'dismiss'})),
    button('Remove ' + target, () => request(path, 'POST', {action: 'remove'}))
  );
  return card;
}

async function refresh() {
  const data = await request(gamePath + '?sort=' + encodeURIComponent(sort.value));
  const {game, reviews, viewer} = data;
  el('game-title').textContent = game.title;
  document.title = game.title + ' · Game Review Aggregator';
  const image = el('game-image');
  if (/^https?:\/\//i.test(game.image_url ?? '') && image.getAttribute('src') !== game.image_url) {
    image.src = game.image_url;
    image.hidden = false;
    image.onerror = () => { image.hidden = true; };
  }
  el('game-description').textContent = game.description ?? '';
  const facts = [['Developer', game.developer], ['Publisher', game.publisher], ['Release date', game.releaseDate]];
  el('game-facts').replaceChildren(...facts.filter(([, value]) => value).flatMap(([key, value]) =>
    [element('dt', key), element('dd', value)]));
  el('game-aggregate').textContent = game.rating === null
    ? 'No community ratings'
    : `Community score ${game.rating} / 10 · ${game.reviews} ${Number(game.reviews) === 1 ? 'review' : 'reviews'}`;

  el('sign-in').hidden = Boolean(viewer);
  el('signed-in').hidden = !viewer;
  el('username').textContent = viewer?.username ?? '';
  el('playthrough').elements.status.value = data.playthrough ?? 'Not Played';
  const canReview = Boolean(viewer) && !data.hasReview && data.playthrough !== 'Not Played';
  el('write-review').hidden = !canReview;
  el('review-eligibility').textContent = data.hasReview ? 'You already have a review for this game.'
    : canReview ? '' : 'Log this game as Playing or Played to write a review.';
  el('reviews').replaceChildren(...reviews.map(review => reviewCard(review, viewer)));
  el('review-empty').hidden = reviews.length > 0;
  el('moderation').hidden = !viewer?.canModerate;
  const reports = data.reports ?? [];
  el('reports').replaceChildren(...(reports.length ? reports.map(reportCard) : [element('p', 'No flagged content.')]));
  el('game-page').hidden = false;
}

async function submit(control, run, reset) {
  if (busy) return;
  busy = true;
  control.disabled = true;
  sort.disabled = true;
  try {
    const result = await run();
    reset?.();
    el('feedback').textContent = result.message;
    try { await refresh(); }
    catch { el('feedback').textContent += ' Reload the page to see the latest reviews.'; }
  } catch (error) {
    el('feedback').textContent = error.message;
  } finally {
    control.disabled = false;
    sort.disabled = false;
    busy = false;
  }
}

function bindForm(id, run, reset = false) {
  const form = el(id);
  form.onsubmit = event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    submit(event.submitter ?? form.querySelector('button'), () => run(data), reset ? () => form.reset() : undefined);
  };
}

bindForm('sign-in', data => request('/api/session', 'POST', data).finally(() => window.refreshNav?.()), true);
el('register-link').href = './account.html?mode=register&next=' + encodeURIComponent(location.pathname + location.search);
el('sign-out').onclick = event => submit(event.currentTarget, () => request('/api/session', 'DELETE').finally(() => window.refreshNav?.()),
  () => el('write-review').reset());
bindForm('playthrough', data => request(gamePath + '/playthrough', 'PUT', data));
bindForm('write-review', data => request(gamePath + '/reviews', 'POST', {...data, rating: Number(data.rating)}), true);

function showLoadError(error) {
  el('load-error').textContent = error.message;
  el('load-error').hidden = false;
}

sort.onchange = async () => {
  if (busy) return;
  busy = true;
  sort.disabled = true;
  try {
    await refresh();
    el('load-error').hidden = true;
  } catch (error) {
    showLoadError(error);
  } finally {
    sort.disabled = false;
    busy = false;
  }
};

if (gameId) refresh().catch(showLoadError);
else showLoadError(new Error('Game not found.'));
