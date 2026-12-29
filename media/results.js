// Renders the state sent by the extension. Scanned code is only ever added as text, never as HTML.
(() => {
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');
  const PAGE = 50;
  /** How many results start with their code showing. */
  const OPEN_CODE = 3;
  const LEVELS = [[95, 'high', 'Nearly identical'], [85, 'high', 'Very similar'], [70, 'mid', 'Similar'], [0, 'low', 'Loosely similar']];
  const MEASURES = [
    ['structural', 'Structure', '50% of score', 'Shape of the code, ignoring names'],
    ['semantic', 'Meaning', '30% of score', 'Functions called and number of names used'],
    ['metric', 'Metrics', '20% of score', 'Statements, arguments, complexity and nesting'],
  ];
  const TOKENS = new RegExp([
    /(?<comment>#.*)/, /(?<string>[rbfuRBFU]{0,2}(?:"""[^]*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'))/,
    /(?<=\bdef\s+)(?<function>[\p{L}_][\p{L}\p{N}_]*)/,
    /\b(?<keyword>and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield|None|True|False)\b/,
    /\b(?<number>\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b/,
  ].map(r => r.source).join('|'), 'gu');

  /** el('p', 'muted', child, ...) with strings added as text. */
  function el(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children.filter(child => child !== null && child !== undefined));
    return node;
  }

  function button(label, className, onClick) {
    const node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  const send = (type, data) => vscode.postMessage({ type, ...data });

  function highlight(source) {
    const pre = el('pre');
    pre.tabIndex = 0;
    let end = 0;
    for (const match of source.matchAll(TOKENS)) {
      const kind = Object.keys(match.groups).find(key => match.groups[key] !== undefined);
      pre.append(source.slice(end, match.index), el('span', kind, match[0]));
      end = match.index + match[0].length;
    }
    pre.append(source.slice(end));
    return pre;
  }

  function track(percent) {
    const fill = el('div', percent === null ? 'fill busy' : 'fill');
    if (percent !== null) fill.style.width = `${percent}%`;
    return el('div', 'track', fill);
  }

  function breakdown(score) {
    return el('div', 'why', ...MEASURES.flatMap(([key, label, weight, hint]) => [
      el('div', 'measure', el('span', '', label, el('span', 'muted', ` (${weight})`)), el('strong', '', `${score[key]}%`)),
      track(score[key]),
      el('p', 'muted small', hint),
    ]));
  }

  function svg(name, attributes, ...children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...children);
    return node;
  }

  /** A ring filled to the score, with the number inside. */
  function ring(composite, level) {
    const circle = (className, dash) => svg('circle', { class: className, cx: 22, cy: 22, r: 20, pathLength: 100, 'stroke-dasharray': dash });
    return el('div', `ring ${level}`, svg('svg', { viewBox: '0 0 44 44', 'aria-hidden': 'true' },
      circle('ring-track', '100 0'), circle('ring-fill', `${composite} 100`)), el('span', '', `${Math.round(composite)}%`));
  }

  function side(fn, index, name) {
    let place = el('span', 'muted small', fn.path);
    if (fn.file) {
      place = button(`${fn.path}:${fn.start}`, 'link small', () => send('open', { index, side: name }));
      place.title = `Open ${fn.name}`;
    }
    return el('div', 'side', el('div', 'name', fn.name), place);
  }

  /** A button that shows and hides `content`. */
  function disclosure(label, content, open) {
    const set = value => {
      content.hidden = !value;
      toggle.setAttribute('aria-expanded', String(value));
    };
    const toggle = button(label, 'action', () => set(content.hidden));
    set(open);
    return { toggle, set };
  }

  function card(match, index, single) {
    const { composite } = match.score;
    const [, level, label] = LEVELS.find(([minimum]) => composite >= minimum);
    const why = breakdown(match.score);
    const reason = disclosure('Why similar?', why, false);
    const code = single ? highlight(match.b.source) : null;
    const node = el('article', 'card',
      el('div', 'head', ring(composite, level), el('div', 'names',
        single ? null : side(match.a, index, 'a'), side(match.b, index, 'b'), el('div', `level small ${level}`, label))),
      code,
      el('div', 'actions',
        button('Compare', 'action main', () => send('compare', { index })),
        code && disclosure('Code', code, index < OPEN_CODE).toggle, reason.toggle),
      why);
    node.dataset.index = index;
    node.expand = () => {
      root.querySelector('.card.active')?.classList.remove('active');
      node.classList.add('active');
      reason.set(true);
      node.scrollIntoView({ block: 'nearest' });
    };
    return node;
  }

  function thresholdSlider(value) {
    const input = el('input', 'slider');
    Object.assign(input, { type: 'range', id: 'threshold', min: Math.min(50, value), max: 100, step: 1, value });
    const output = el('output', '', `${value}%`);
    input.addEventListener('input', () => { output.textContent = `${input.value}%`; });
    input.addEventListener('change', () => send('threshold', { value: Number(input.value) }));
    const label = el('label', 'muted', 'Minimum score');
    label.htmlFor = input.id;
    return el('div', 'threshold', label, input, output);
  }

  function results(state) {
    const { scope, matches } = state;
    const single = scope.kind === 'function';
    const count = state.total.toLocaleString('en');
    const noun = single ? 'similar function' : 'similar pair';
    const subject = single
      ? el('p', 'muted', 'to ', el('strong', 'subject', scope.name), ' in ',
        matches.length ? button(scope.file, 'link', () => send('open', { index: 0, side: 'a' })) : scope.file)
      : el('p', 'muted', { workspace: `in ${scope.name}`, file: `involving ${scope.name}`, clipboard: 'to the code on your clipboard' }[scope.kind]);
    root.append(el('header', '',
      state.canGoBack ? button('← All results', 'link small back', () => send('back')) : null,
      el('h1', '', `${count} ${noun}${state.total === 1 ? '' : 's'}`), subject, thresholdSlider(state.threshold)));
    if (state.summary) root.append(el('p', 'muted small summary', state.summary));

    if (!matches.length) {
      root.append(el('div', 'message', el('p', '', single
        ? 'No other function is this similar. Lower the minimum score to see looser matches.'
        : 'No similar functions found. Lower the minimum score to see looser matches.')));
      if (scope.kind !== 'workspace') root.append(button('Scan workspace', 'primary secondary', () => send('scan')));
      return;
    }
    if (state.total > matches.length) {
      root.append(el('p', 'muted small', `Showing the ${matches.length.toLocaleString('en')} best. Raise the minimum score to narrow the list.`));
    }

    const list = el('div');
    let limit = PAGE;
    let query = '';
    const draw = () => {
      list.replaceChildren();
      const found = matches.map((match, index) => ({ match, index })).filter(({ match: { a, b } }) =>
        `${a.name} ${a.path} ${b.name} ${b.path}`.toLowerCase().includes(query));
      const shown = found.slice(0, limit);
      if (single || scope.kind === 'workspace') {
        list.append(...shown.map(({ match, index }) => card(match, index, single)));
      } else {
        const groups = new Map();
        for (const item of shown) {
          const { a, b } = item.match;
          const title = a.path === b.path ? `Within ${a.path}` : b.path;
          groups.set(title, [...(groups.get(title) ?? []), item]);
        }
        for (const [title, items] of groups) {
          list.append(el('h2', 'group', el('span', '', title), el('span', 'muted', String(items.length))),
            ...items.map(({ match, index }) => card(match, index, false)));
        }
      }
      if (!found.length) list.append(el('div', 'message', el('p', 'muted', 'No result matches this filter.')));
      if (found.length > limit) {
        list.append(button(`Show ${Math.min(PAGE, found.length - limit)} more`, 'primary secondary', () => { limit += PAGE; draw(); }));
      }
    };

    if (matches.length > 5) {
      const filter = el('input', 'filter');
      filter.type = 'search';
      filter.placeholder = 'Filter by function or file';
      filter.setAttribute('aria-label', filter.placeholder);
      filter.addEventListener('input', () => { query = filter.value.trim().toLowerCase(); limit = PAGE; draw(); });
      root.append(filter);
    }
    root.append(list);
    draw();
    if (state.expanded !== undefined) expand(state.expanded);
  }

  const expand = index => root.querySelector(`.card[data-index="${index}"]`)?.expand();

  const screens = {
    empty: () => root.append(el('div', 'message',
      el('h1', '', 'Find similar Python functions'),
      el('p', 'muted', 'Find copies and near-copies across your project, even when names were changed.'),
      button('Scan workspace', 'primary', () => send('scan')),
      el('h2', 'group', 'Other ways to search'),
      el('ul', 'tips',
        el('li', '', el('strong', '', 'One function: '), 'place the cursor in it and press ', el('kbd', '', 'Shift+Alt+D')),
        el('li', '', el('strong', '', 'One file: '), 'right-click it in the Explorer'),
        el('li', '', el('strong', '', 'Copied code: '), 'right-click in the editor and choose DeepCSIM')))),
    scanning: ({ percent }) => {
      // Reuse the screen between updates, so that Cancel keeps its focus and clicks.
      const existing = root.querySelector('[role=progressbar]');
      if (existing && percent !== null) {
        const fresh = track(percent);
        existing.replaceChildren(...fresh.children);
        existing.setAttribute('aria-valuenow', percent);
        root.querySelector('h1').textContent = `Comparing functions (${percent}%)`;
        return;
      }
      root.replaceChildren();
      const bar = track(percent);
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', 'Scan progress');
      if (percent !== null) bar.setAttribute('aria-valuenow', percent);
      root.append(el('div', 'message',
        el('h1', '', percent === null ? 'Reading files' : `Comparing functions (${percent}%)`),
        bar, button('Cancel', 'primary secondary', () => send('cancel'))));
    },
    error: ({ message, action }) => root.append(el('div', 'message',
      el('h1', '', 'The scan could not finish'), el('p', '', message),
      action ? button(action.label, 'primary', () => send(action.command)) : null)),
    results,
  };

  window.addEventListener('message', ({ data }) => {
    if (data.type === 'expand') {
      expand(data.index);
      return;
    }
    if (data.state.kind !== 'scanning') root.replaceChildren();
    screens[data.state.kind](data.state);
  });
  send('ready');
})();
