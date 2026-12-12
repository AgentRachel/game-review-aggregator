const socialUI = (() => {
  function element(tag, text, className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function request(path, method = 'GET', body) {
    const response = await fetch(path, {
      method,
      ...(body === undefined ? {} : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  }

  function actionButton(label, submit, run, disabled = false) {
    const node = element('button', label);
    node.type = 'button';
    node.disabled = disabled;
    if (!disabled) node.onclick = () => submit(node, run);
    return node;
  }

  function textAction(label, fieldLabel, maxLength, submit, run) {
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

  function interactions(item, kind, path, canInteract, submit) {
    const content = document.createDocumentFragment();
    const count = Number(item.likeCount);
    const post = (action, body) => request(path + '/' + action, 'POST', body);
    content.append(element('p', `${count} ${count === 1 ? 'like' : 'likes'}`));
    if (canInteract) {
      content.append(
        actionButton(item.liked ? 'Liked' : 'Like ' + kind, submit, () => post('likes', {}), Boolean(item.liked)),
        textAction('Comment', 'Comment text', 2000, submit, text => post('comments', {text})),
        textAction('Report ' + kind, 'Reason', 1000, submit, reason => post('reports', {reason}))
      );
    }
    if (item.comments.length) {
      const comments = element('ul', '', 'comments');
      for (const comment of item.comments) {
        const entry = document.createElement('li');
        entry.append(element('strong', comment.username), element('p', comment.text, 'review-text'));
        if (canInteract) entry.append(textAction('Report comment', 'Reason', 1000, submit,
          reason => post('reports', {reason, commentId: comment.id})));
        comments.append(entry);
      }
      content.append(comments);
    }
    return content;
  }

  function reportCard(report, kind, path, submit) {
    const card = element('article', '', 'review-card');
    const target = report.commentId === null ? kind : 'comment';
    card.append(element('h3', 'Reported ' + target));
    if (Number(report.reporterCount) > 1) {
      card.append(element('p', `${report.reporterCount} users reported this ${target}.`));
    }
    card.append(
      element('p', report.text ?? '', 'review-text'),
      element('p', report.reason, 'report-reason'),
      actionButton('Dismiss report', submit, () => request(path, 'POST', {action: 'dismiss'})),
      actionButton('Remove ' + target, submit, () => request(path, 'POST', {action: 'remove'}))
    );
    return card;
  }

  return {element, request, interactions, reportCard};
})();
