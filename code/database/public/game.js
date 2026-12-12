const el = id => document.getElementById(id);
const gameId = new URLSearchParams(location.search).get('id');
const gamePath = '/api/games/' + encodeURIComponent(gameId ?? '');
const sort = el('sort');
const date = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'});
let busy = false;

const {element, request, interactions, reportCard} = socialUI;

function reviewCard(review, viewer) {
  const card = document.createElement('article');
  card.className = 'review-card';
  card.append(
    element('h3', review.username),
    element('p', `${review.rating} / 10 · ${date.format(new Date(review.createdAt))}`, 'score')
  );
  if (review.text) card.append(element('p', review.text, 'review-text'));
  card.append(interactions(review, 'review', gamePath + '/reviews/' + review.id, Boolean(viewer), submit));
  return card;
}

function externalReviewCard(review) {
  const card = document.createElement('article');
  card.className = 'review-card';
  card.append(element('h3', review.source));
  const facts = [];
  if (review.rating != null) facts.push(`${review.rating} / 100`);
  if (review.publishedAt) facts.push(date.format(new Date(review.publishedAt)));
  if (facts.length) card.append(element('p', facts.join(' · '), 'score'));
  if (review.text) card.append(element('p', review.text, 'review-text'));
  if (/^https?:\/\//i.test(review.url ?? '')) {
    const link = element('a', 'Read review on ' + review.source);
    link.href = review.url;
    card.append(link);
  }
  return card;
}

async function refresh() {
  const data = await request(gamePath + '?sort=' + encodeURIComponent(sort.value));
  const {game, reviews, externalReviews, viewer} = data;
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
  const ratingCount = Number(game.ratingCount);
  el('game-aggregate').textContent = game.rating === null
    ? 'No ratings'
    : `Aggregate rating ${game.rating} / 10 · ${ratingCount} ${ratingCount === 1 ? 'rating' : 'ratings'}`;

  const likeCount = data.likes.count;
  el('game-likes').replaceChildren(element('p', `${likeCount} game ${likeCount === 1 ? 'like' : 'likes'}`));
  if (viewer) {
    const button = element('button', data.likes.liked ? 'Game liked' : 'Like game');
    button.type = 'button';
    button.disabled = data.likes.liked;
    button.onclick = () => submit(button, () => request(gamePath + '/likes', 'POST', {}));
    el('game-likes').append(button);
  }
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
  el('external-reviews').replaceChildren(...externalReviews.map(externalReviewCard));
  el('external-review-empty').hidden = externalReviews.length > 0;
  el('moderation').hidden = !viewer?.canModerate;
  const reports = data.reports ?? [];
  el('reports').replaceChildren(...(reports.length ? reports.map(report => reportCard(report, 'review', gamePath + '/reports/' + report.id, submit)) : [element('p', 'No flagged content.')]));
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

if (gameId) refresh().then(() => {
  if (location.hash === '#moderation' && !el('moderation').hidden) el('moderation').scrollIntoView();
}).catch(showLoadError);
else showLoadError(new Error('Game not found.'));
