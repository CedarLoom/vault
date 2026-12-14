// The dashboard page: renders the data that `sb dashboard` embeds, with Chart.js on the CedarLoom tokens.
// Names, decision and task text reach the page as text nodes and attribute values only; markup comes from the fixed icons.
// ?share=1 names each person by rank, hides organizations, decision and task text and the notes of a folder project; it
// keeps project names. In roles mode the people are group labels: the page drops the People tab and ?share=1, and Needs
// attention lists the groups not heard from.
(() => {
  'use strict';
  const data = JSON.parse(document.getElementById('data').textContent);
  const share = !data.roles && new URLSearchParams(location.search).get('share') === '1';
  const DAY = 864e5;
  const today = data.today;
  const TODAY = Date.parse(`${today}T00:00:00Z`);
  const YEAR = new Date(TODAY).getUTCFullYear();
  // Each period: days, its label on wide and narrow screens, and its name in text.
  const PERIODS = [
    [30, ' days', ' d', 'last 30 days'],
    [90, ' days', ' d', 'last 90 days'],
    [365, ' year', ' yr', 'last 12 months'],
  ];
  const SOURCES = { log: 'Log entry', meeting: 'Meeting', owe: 'I owe', wait: 'I wait for', seen: 'Saw a win' };
  // An open task due within this many days is due soon.
  const SOON = 7;
  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const dark = matchMedia('(prefers-color-scheme: dark)');
  // taskProject and decProject: a project index, -1 for all.
  const state = { tab: 'home', period: 90, att: 'all', attAll: false, taskProject: -1, decProject: -1 };
  // The keys of the "Show values" tables a reader opened; they stay open across renders.
  const opened = new Set();

  // ---------- helpers ----------
  const ms = (d) => Date.parse(`${d}T00:00:00Z`);
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  const ago = (d) => Math.round((TODAY - ms(d)) / DAY);
  const monday = (t) => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;
  const since = () => iso(TODAY - (state.period - 1) * DAY);
  const inPeriod = (d) => Boolean(d) && d >= since() && d <= today;
  const periodName = () => PERIODS.find(([d]) => d === state.period)[3];
  const plural = (n, w, p = `${w}s`) => `${n} ${n === 1 ? w : p}`;
  const fmt = (d) => {
    const t = new Date(ms(d));
    return t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC', ...(t.getUTCFullYear() !== YEAR ? { year: 'numeric' } : {}) }).replace('Sept', 'Sep');
  };
  const lateText = (n) => `${plural(n, 'day')} late`;
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const series = (i) => `--cl-chart-${(i % 6) + 1}`;

  // An element: class, text, style (CSSOM, which the policy allows), on (listeners), else attributes; kids as nodes or
  // text, any other value left out.
  const el = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'style') for (const [p, x] of Object.entries(v)) e.style.setProperty(p, x);
      else if (k === 'on') for (const [ev, f] of Object.entries(v)) e.addEventListener(ev, f);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    e.append(...kids.flat(Infinity).filter((x) => typeof x === 'string' || x instanceof Node));
    return e;
  };
  const sr = (text) => el('span', { class: 'sr', text });

  const svg = (size, body, width = 1.6) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
  const ICON = {
    mark: svg(15, '<path d="M8 2.5v11M4 5.5c0-1.7 1.8-3 4-3s4 1.3 4 3M3 10.5c0 1.7 2.2 3 5 3s5-1.3 5-3M2.5 8h11"/>'),
    moon: svg(16, '<path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z"/>'),
    sun: svg(16, '<circle cx="8" cy="8" r="2.8"/><path d="M8 1.5v1.3M8 13.2v1.3M1.5 8h1.3M13.2 8h1.3M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9"/>'),
    clock: svg(14, '<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/>'),
    alert: svg(14, '<path d="M8 2 1.8 13h12.4L8 2Z"/><path d="M8 6.5v3M8 11.6v.1"/>'),
    person: svg(14, '<circle cx="8" cy="5.5" r="2.8"/><path d="M2.8 14c.6-2.6 2.7-4.2 5.2-4.2s4.6 1.6 5.2 4.2"/>'),
    out: svg(14, '<path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5"/>'),
    in: svg(14, '<path d="M13 8H4M7.5 4.5 4 8l3.5 3.5"/>'),
    check: svg(14, '<path d="m3.5 8.5 3 3 6-7"/>', 1.8),
    star: svg(14, '<path d="m8 2 1.8 3.8 4.1.5-3 2.8.8 4.1L8 11.2l-3.7 2 .8-4.1-3-2.8 4.1-.5L8 2Z"/>', 1.5),
    list: svg(14, '<path d="M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01"/>'),
    play: svg(14, '<circle cx="8" cy="8" r="6"/><path d="M6.8 5.6v4.8L10.4 8 6.8 5.6Z"/>'),
    pause: svg(14, '<circle cx="8" cy="8" r="6"/><path d="M6.6 5.8v4.4M9.4 5.8v4.4"/>'),
    done: svg(14, '<circle cx="8" cy="8" r="6"/><path d="m5.6 8.2 1.7 1.7 3.2-3.6"/>'),
    q: svg(14, '<circle cx="8" cy="8" r="6"/><path d="M6.4 6.4a1.7 1.7 0 1 1 2.3 1.6c-.5.2-.7.6-.7 1.1M8 11.3v.1"/>'),
    open: svg(14, '<circle cx="8" cy="8" r="6"/>'),
    ext: svg(13, '<path d="M6 3H3.5v9.5H13V10M9 3h4v4M13 3 7.5 8.5"/>'),
    gap: svg(14, '<path d="M8 3.5v5.5M8 12v.1"/>', 1.7),
    inbox: svg(22, '<path d="M2 9.5 3.8 3.5h8.4L14 9.5V13H2V9.5Z"/><path d="M2 9.5h3.5l.8 1.5h3.4l.8-1.5H14"/>', 1.2),
  };
  // A fixed icon; no vault text ever passes through this markup.
  const icon = (n, cls) => {
    const t = document.createElement('template');
    t.innerHTML = ICON[n];
    if (cls) t.content.firstChild.setAttribute('class', cls);
    return t.content.firstChild;
  };
  const chip = (kind, ic, text) => el('span', { class: `chip chip-${kind}` }, ic && icon(ic), text);
  const empty = (title, text) => el('div', { class: 'empty' }, icon('inbox'), el('b', { text: title }), text);

  // A link that opens a note of the vault in Obsidian; the page knows a note exists only for projects and their tasks.
  const OBSIDIAN = ', opens in Obsidian';
  const noteHref = (note) => `obsidian://open?vault=${encodeURIComponent(data.vault)}&file=${encodeURIComponent(note.replace(/\.md$/, ''))}`;
  const projectNote = (j) => data.projects[j].note;
  const projectLink = (j) => el('a', { class: 'proj', href: noteHref(projectNote(j)) }, data.projects[j].name, sr(OBSIDIAN));

  // ---------- derived data ----------
  // A person's rank by interactions up to today; share mode shows the rank in place of the name.
  const past = data.interactions.filter((x) => x.d <= today);
  const total = data.people.map((_, i) => past.filter((x) => x.p === i).length);
  const order = data.people.map((_, i) => i).sort((a, b) => total[b] - total[a] || a - b);
  const name = [];
  order.forEach((p, r) => (name[p] = share ? `Person ${r + 1}` : data.people[p].name));
  const org = (p) => (share ? null : data.people[p].org);
  const last = data.people.map((_, p) => past.filter((x) => x.p === p).reduce((m, x) => (x.d > m ? x.d : m), '') || null);
  const daysSince = (p) => (last[p] ? ago(last[p]) : null);
  // Never contacted first, then the longest silence.
  const byContact = () => order.slice().sort((a, b) => (daysSince(b) ?? Infinity) - (daysSince(a) ?? Infinity));
  const openTasks = data.tasks.filter((t) => t.state !== 'done');
  const overdueTasks = openTasks.filter((t) => t.overdue);
  const openCommits = data.commitments.filter((c) => c.open);
  const lateCommits = openCommits.filter((c) => c.due && c.due < today);
  const winsIn = () => data.wins.filter((w) => inPeriod(w.d));
  const criterion = (c) => (c >= 0 ? data.criteria[c] : 'No criterion');
  const soon = (t) => t.state !== 'done' && t.due && t.due >= today && ago(t.due) >= -SOON;

  // The trend rows of the period, one per week from the first run, with null where a week has no run.
  function trendRows() {
    if (!data.trend.length) return [];
    const first = Math.max(ms(data.trend[0].w), monday(ms(since())));
    const rows = [];
    for (let t = first; t <= TODAY; t += 7 * DAY) {
      const w = iso(t);
      rows.push(data.trend.find((r) => r.w === w) ?? { w, open: null, done: null });
    }
    return rows;
  }
  // Counts per Monday week of the dates, over n weeks that end `ahead` weeks after this one.
  function weekly(dates, n, ahead = 0) {
    const end = monday(TODAY) + ahead * 7 * DAY;
    const out = Array(n).fill(0);
    for (const d of dates) {
      if (!d) continue;
      const k = n - 1 - Math.round((end - monday(ms(d))) / (7 * DAY));
      if (k >= 0 && k < n) out[k]++;
    }
    return out;
  }

  // ---------- tooltip ----------
  const tip = el('div', { class: 'tip', id: 'tip', role: 'tooltip' });
  let tipFor = null;
  function showTip(t) {
    if (tipFor && tipFor !== t) tipFor.removeAttribute('aria-describedby');
    tipFor = t;
    if (!t) return tip.classList.remove('on');
    tip.replaceChildren(...(t.dataset.tipValue ? [el('b', { text: t.dataset.tipValue }), ` ${t.dataset.tipUnit}`, el('br'), el('span', { text: t.dataset.tip })] : [t.dataset.tip]));
    t.setAttribute('aria-describedby', 'tip');
    tip.classList.add('on');
    const r = t.getBoundingClientRect();
    tip.style.left = `${Math.min(innerWidth - tip.offsetWidth - 8, Math.max(8, r.left + r.width / 2 - tip.offsetWidth / 2))}px`;
    tip.style.top = `${r.top - tip.offsetHeight - 8 < 8 ? r.bottom + 8 : r.top - tip.offsetHeight - 8}px`;
  }

  // ---------- charts ----------
  // Each chart keeps its builder, so a theme change rebuilds it in its canvas with the new colors and no animation.
  let charts = [];
  function chart(canvas, make) {
    // A later render may have replaced the canvas before this chart was due.
    if (!canvas.isConnected) return;
    const c = { canvas, make };
    c.chart = new Chart(canvas, make(true));
    charts.push(c);
  }
  function dropCharts(scope) {
    charts = charts.filter((c) => {
      if (scope.contains(c.canvas)) return c.chart.destroy(), false;
      return true;
    });
  }
  function recolor() {
    for (const c of charts) {
      c.chart.destroy();
      c.chart = new Chart(c.canvas, c.make(false));
    }
  }
  const merge = (a, b) => {
    for (const k of Object.keys(b)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      a[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? merge(a[k] || {}, b[k]) : b[k];
    }
    return a;
  };
  function base(animate, extra) {
    Chart.defaults.font.family = css('--cl-font-family');
    Chart.defaults.font.size = 12;
    Chart.defaults.color = css('--cl-ink-2');
    const grid = css('--grid');
    return merge(
      {
        responsive: true,
        maintainAspectRatio: false,
        animation: animate && !REDUCED ? { duration: 450 } : false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: css('--card'),
            titleColor: css('--cl-ink-2'),
            bodyColor: css('--cl-ink'),
            borderColor: css('--cl-line'),
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            boxPadding: 4,
            titleFont: { weight: '500', size: 12 },
            bodyFont: { weight: '600', size: 13 },
            usePointStyle: true,
          },
        },
        scales: {
          x: { grid: { color: grid, drawTicks: false }, border: { display: false }, ticks: { padding: 6, precision: 0 }, beginAtZero: true },
          y: { grid: { color: grid, drawTicks: false }, border: { display: false }, ticks: { padding: 8, precision: 0 }, beginAtZero: true },
        },
      },
      extra,
    );
  }
  // Stacked bars: only the outer end of the top segment is round; a 2px card-colored gap parts the segments.
  const topIndex = (c, i) => {
    let t = -1;
    c.data.datasets.forEach((ds, k) => {
      if (ds.data[i] > 0 && c.isDatasetVisible(k)) t = k;
    });
    return t;
  };
  const stackStyle = (horizontal) => ({
    borderRadius: (c) => (topIndex(c.chart, c.dataIndex) === c.datasetIndex ? (horizontal ? { topRight: 4, bottomRight: 4 } : { topLeft: 4, topRight: 4 }) : 0),
    borderSkipped: false,
    borderWidth: (c) => (topIndex(c.chart, c.dataIndex) === c.datasetIndex ? 0 : horizontal ? { right: 2 } : { top: 2 }),
    borderColor: css('--card'),
    maxBarThickness: 22,
  });
  const crosshair = {
    id: 'crosshair',
    afterDatasetsDraw(c) {
      const a = c.tooltip?.getActiveElements();
      if (!a?.length) return;
      const { top, bottom } = c.chartArea;
      c.ctx.save();
      c.ctx.strokeStyle = css('--cl-control-line');
      c.ctx.lineWidth = 1;
      c.ctx.beginPath();
      c.ctx.moveTo(a[0].element.x, top);
      c.ctx.lineTo(a[0].element.x, bottom);
      c.ctx.stroke();
      c.ctx.restore();
    },
  };
  // A chart in its canvas; the canvas names the chart and points to its values.
  const canvas = (label, height) => el('div', { class: 'chart', style: height ? { height: `${height}px` } : {} }, el('canvas', { role: 'img', 'aria-label': `${label}. Show values lists the values.` }));
  // A horizontal bar chart grows with its rows, so no label is skipped or drawn over another.
  const rowsHeight = (n, least) => Math.max(least, 60 + n * 28);

  // A legend entry: kind line, dash (dashed line) or outline (outlined bar), else a solid bar.
  const legend = (items) =>
    el(
      'ul',
      { class: 'legend' },
      items.map(([label, color, kind]) => el('li', {}, el('span', { class: `key${kind ? ` ${kind}` : ''}`, style: { '--k': `var(${color})` } }), label)),
    );

  // The values of a chart under it, collapsed until the reader opens them.
  function values(key, caption, head, rows) {
    const d = el(
      'details',
      { class: 'values', on: { toggle: () => (d.open ? opened.add(key) : opened.delete(key)) } },
      el('summary', {}, 'Show values', sr(`: ${caption}`)),
      el(
        'div',
        { class: 'tbl-wrap', tabindex: rows.length ? 0 : null, role: rows.length ? 'group' : null, 'aria-label': rows.length ? caption : null },
        rows.length
          ? el(
              'table',
              {},
              el('caption', { class: 'sr', text: caption }),
              el('thead', {}, el('tr', {}, head.map((h, i) => el('th', { scope: 'col', class: i ? 'n' : null, text: h })))),
              el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c, i) => (i ? el('td', { class: 'n', text: String(c) }) : el('th', { scope: 'row', text: String(c) })))))),
            )
          : el('p', { class: 'sub', text: 'No values in this period.' }),
      ),
    );
    d.open = opened.has(key);
    return d;
  }

  // A card with its heading and a one-line takeaway.
  const card = (id, title, takeaway, ...body) =>
    el('section', { class: 'card', 'aria-labelledby': `${id}-h` }, el('div', { class: 'card-head' }, el('div', {}, el('h2', { id: `${id}-h`, text: title }), takeaway && el('p', { class: 'sub', text: takeaway }))), body);
  const pageHead = (eyebrow, title, lede, ...tools) =>
    el('div', { class: 'page-head' }, el('div', {}, el('p', { class: 'eyebrow', text: eyebrow }), el('h1', { text: title }), lede && el('p', { class: 'lede', text: lede })), tools);

  // ---------- sparkline ----------
  function spark(vals, label, endColor) {
    const w = 96;
    const h = 30;
    const pad = 4;
    const nums = vals.filter((v) => v !== null);
    const max = Math.max(1, ...nums);
    const min = Math.min(0, ...nums);
    const X = (i) => pad + (i * (w - 2 * pad)) / Math.max(1, vals.length - 1);
    const Y = (v) => h - pad - ((v - min) * (h - 2 * pad)) / (max - min || 1);
    // One line and one area per run of weeks between gaps.
    let d = '';
    let area = '';
    let start = -1;
    vals.forEach((v, i) => {
      if (v === null) return (start = -1);
      if (start < 0) start = i;
      const pt = `${start === i ? 'M' : 'L'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`;
      d += pt;
      area += pt;
      if (i === vals.length - 1 || vals[i + 1] === null) area += `L${X(i).toFixed(1)},${h - pad}L${X(start).toFixed(1)},${h - pad}Z`;
    });
    const li = vals.findLastIndex((v) => v !== null);
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'spark');
    s.setAttribute('viewBox', `0 0 ${w} ${h}`);
    s.setAttribute('aria-hidden', 'true');
    const add = (tag, attrs) => {
      const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      s.append(e);
    };
    if (d) {
      add('path', { class: 'area', d: area });
      add('path', { class: 'line', d });
      add('circle', { class: `end${endColor ? ` ${endColor}` : ''}`, cx: X(li).toFixed(1), cy: Y(vals[li]).toFixed(1), r: 3 });
    }
    return el('span', { class: 'spark-wrap', tabindex: 0, role: 'img', 'aria-label': label, 'data-tip': label }, s);
  }

  // ---------- Home ----------
  function viewHome() {
    const wins = winsIn();
    const owe = openCommits.filter((c) => c.dir === 'owe');
    const wait = openCommits.filter((c) => c.dir === 'wait');
    const waitLate = wait.filter((c) => c.due && c.due < today).length;
    const doing = data.tasks.filter((t) => t.state === 'doing');
    const nextOwe = owe.map((c) => c.due).filter(Boolean).sort()[0];
    const oldest = overdueTasks.map((t) => t.due).sort()[0];
    const rows = trendRows();
    const openTrend = rows.map((r) => r.open);
    // Tasks overdue today, counted by the end of each of the last 8 weeks whose due date had passed by then.
    const overdueTrend = Array.from({ length: 8 }, (_, k) => {
      const end = Math.min(monday(TODAY) - (6 - k) * 7 * DAY, TODAY);
      return overdueTasks.filter((t) => ms(t.due) < end).length;
    });
    // Every Monday week the period touches, so a win on its first day counts too.
    const winWeeks = Math.max(4, Math.round((monday(TODAY) - monday(ms(since()))) / (7 * DAY)) + 1);
    const byDue = (what) => `${what} by due week, 8 weeks up to 2 weeks ahead. The vault keeps no history, so this estimates from due dates.`;
    // Each tile's weekly series ends `ahead` weeks after this one; caption names it in its Show values table.
    const tiles = [
      { label: 'Open tasks', icon: 'list', value: openTasks.length, note: `${openTasks.length - doing.length} to do, ${doing.length} doing`, series: openTrend, ahead: 0, caption: 'Open tasks per week', tip: `Open tasks per week, ${plural(rows.length, 'week')}: ${openTrend.map((v) => v ?? 'no run').join(', ')}.` },
      { label: 'Doing', icon: 'play', value: doing.length, note: `in ${plural(new Set(doing.map((t) => t.j)).size, 'project')}`, series: weekly(doing.map((t) => t.due), 8, 2), ahead: 2, caption: 'Tasks in progress by due week', tip: byDue('Tasks in progress') },
      { label: 'Overdue', icon: 'clock', value: overdueTasks.length, danger: overdueTasks.length > 0, note: oldest ? `oldest due ${fmt(oldest)}` : 'all on time', series: overdueTrend, ahead: 0, caption: 'Tasks overdue today by the week their due date passed', tip: 'Tasks overdue today, counted by the week their due date passed, last 8 weeks.' },
      { label: 'I owe', icon: 'out', value: owe.length, note: nextOwe ? `next due ${fmt(nextOwe)}` : 'nothing due', series: weekly(owe.map((c) => c.due), 8, 2), ahead: 2, caption: 'Commitments you owe by due week', tip: byDue('Commitments you owe') },
      { label: 'I wait for', icon: 'in', value: wait.length, note: waitLate ? chip('warn', 'alert', `${waitLate} past due`) : 'all on time', series: weekly(wait.map((c) => c.due), 8, 2), ahead: 2, caption: 'Commitments you wait for by due week', tip: byDue('Commitments you wait for') },
      { label: 'Wins', icon: 'star', value: wins.length, note: periodName(), series: weekly(wins.map((w) => w.d), winWeeks), ahead: 0, caption: 'Wins per week', tip: `Wins per week, last ${winWeeks} weeks.` },
    ];
    // The Monday that starts week i of a series of n weeks ending `ahead` weeks after this one.
    const weekOf = (i, n, ahead) => fmt(iso(monday(TODAY) + (ahead - (n - 1 - i)) * 7 * DAY));
    const quiet = byContact().filter((p) => daysSince(p) === null || daysSince(p) >= 14);
    const lede = [];
    if (overdueTasks.length) lede.push(plural(overdueTasks.length, 'overdue task'));
    if (lateCommits.length) lede.push(plural(lateCommits.length, 'late commitment'));
    if (quiet.length) lede.push(`${data.roles ? plural(quiet.length, 'group') : plural(quiet.length, 'person', 'people')} to get back to`);
    const hour = new Date().getHours();
    return [
      pageHead(
        new Date(TODAY).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
        hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening',
        lede.length ? `Today: ${lede.join(', ')}.` : 'Nothing is late. A good day to move something forward.',
      ),
      el(
        'section',
        { class: 'grid tiles', 'aria-label': 'Summary' },
        tiles.map((t) =>
          el(
            'div',
            { class: `card tile${t.danger ? ' is-danger' : ''}` },
            el('div', { class: 'tile-label' }, icon(t.icon), t.label),
            el('div', { class: 'tile-value', text: String(t.value) }),
            el('div', { class: 'tile-note' }, t.note),
            spark(t.series, t.tip, t.danger ? 'danger' : null),
            values(`tile-${t.icon}`, t.caption, ['Week of', t.label], t.series.map((v, i) => [weekOf(i, t.series.length, t.ahead), v ?? 'no run'])),
          ),
        ),
      ),
      el('div', { class: 'grid g-home' }, attention(quiet), el('div', { class: 'stack' }, trendCard(rows), winsCard(wins))),
    ];
  }

  // Needs attention: overdue tasks, late commitments and the people not heard from, with filters.
  function attention(quiet) {
    const sec = el('section', { class: 'card', 'aria-labelledby': 'att-h' });
    const items = [
      ...overdueTasks.map((t) => ({
        due: t.due,
        kind: 'tasks',
        row: el(
          'a',
          { class: 'att-row', href: noteHref(t.note) },
          el('span', { class: 'att-ic danger' }, icon('clock')),
          el('span', { class: 'min0' }, el('span', { class: 'att-title', text: share ? 'Task text hidden' : t.text }), el('span', { class: 'att-meta' }, el('span', { class: 'proj', text: data.projects[t.j].name }), el('span', { text: `${t.state === 'doing' ? 'Doing' : 'To do'}, due ${fmt(t.due)}` }))),
          el('span', { class: 'att-late' }, lateText(ago(t.due)), el('small', { text: 'Overdue task' })),
          el('span', { class: 'go' }, icon('ext')),
          sr(OBSIDIAN),
        ),
      })),
      ...lateCommits.map((c) => ({
        due: c.due,
        kind: 'commitments',
        row: el(
          'div',
          { class: 'att-row' },
          el('span', { class: 'att-ic danger' }, icon(c.dir === 'owe' ? 'out' : 'in')),
          el('span', { class: 'min0' }, el('span', { class: 'att-title', text: c.dir === 'owe' ? `You owe ${name[c.p]}` : `${name[c.p]} owes you` }), el('span', { class: 'att-meta' }, el('span', { text: [org(c.p), data.people[c.p].relation, `due ${fmt(c.due)}`].filter(Boolean).join(', ') }))),
          el('span', { class: 'att-late' }, lateText(ago(c.due)), el('small', { text: c.dir === 'owe' ? 'I owe' : 'I wait for' })),
        ),
      })),
    ].sort((a, b) => a.due.localeCompare(b.due));
    const LIMIT = 6;
    const fill = (focus) => {
      const f = state.att;
      const late = f === 'all' ? items : items.filter((x) => x.kind === f);
      const shown = state.attAll ? late : late.slice(0, LIMIT);
      const nTasks = items.filter((x) => x.kind === 'tasks').length;
      const filters = [['all', 'All', items.length + quiet.length], ['tasks', 'Tasks', nTasks], ['commitments', 'Commitments', items.length - nTasks], ['people', data.roles ? 'Groups' : 'People', quiet.length]];
      const groups = [];
      if (f !== 'people') {
        groups.push(
          el(
            'div',
            { class: 'att-group' },
            el('h3', { class: 'att-group-head' }, el('span', { text: f === 'tasks' ? 'Overdue tasks' : f === 'commitments' ? 'Late commitments' : 'Overdue' }), el('span', { text: String(late.length) })),
            late.length ? el('ul', { class: 'att' }, shown.map((x) => el('li', {}, x.row))) : empty('Nothing overdue', 'Every item here is on time.'),
            late.length > LIMIT &&
              el('button', {
                type: 'button',
                class: 'more',
                id: 'att-more',
                'aria-expanded': String(state.attAll),
                text: state.attAll ? 'Show fewer' : `Show all ${late.length}`,
                on: { click: () => ((state.attAll = !state.attAll), fill('att-more')) },
              }),
          ),
        );
      }
      if (f === 'all' || f === 'people') {
        groups.push(
          el(
            'div',
            { class: 'att-group' },
            el('h3', { class: 'att-group-head' }, el('span', { text: 'Not heard from' }), el('span', { text: String(quiet.length) })),
            quiet.length
              ? el(
                  'ul',
                  { class: 'att' },
                  quiet.map((p) => {
                    const d = daysSince(p);
                    const meta = [data.people[p].relation, org(p), d === null ? 'never contacted' : `last contact ${fmt(last[p])}`].filter(Boolean).join(', ');
                    return el(
                      'li',
                      {},
                      el(
                        'div',
                        { class: 'att-row' },
                        el('span', { class: `att-ic ${d === null || d >= 30 ? 'danger' : 'warn'}` }, icon('person')),
                        el('span', { class: 'min0' }, el('span', { class: 'att-title', text: name[p] }), el('span', { class: 'att-meta' }, el('span', { text: meta }))),
                        el('span', { class: 'att-late' }, d === null ? 'never' : plural(d, 'day'), el('small', { text: d === null ? 'No contact' : d >= 30 ? 'Past 30 days' : 'Past 14 days' })),
                      ),
                    );
                  }),
                )
              : el('p', { class: 'sub quiet', text: `${data.roles ? 'Every group' : 'Everyone'} heard from you in the last 14 days.` }),
          ),
        );
      }
      sec.replaceChildren(
        el('div', { class: 'card-head' }, el('div', {}, el('h2', { id: 'att-h', text: 'Needs attention' }), el('p', { class: 'sub', text: 'Oldest first. Select a task to open its note in Obsidian.' }))),
        el(
          'div',
          { class: 'filters', role: 'group', 'aria-label': 'Show' },
          filters.map(([id, label, n]) =>
            el('button', { type: 'button', class: 'fchip', id: `att-${id}`, 'aria-pressed': String(f === id), on: { click: () => ((state.att = id), (state.attAll = false), fill(`att-${id}`)) } }, label, el('span', { text: String(n) })),
          ),
        ),
        ...groups,
      );
      if (focus) document.getElementById(focus)?.focus();
    };
    fill();
    return sec;
  }

  function trendCard(rows) {
    if (!rows.length) return card('trend', 'Is work getting done?', 'No dashboard run has counted the tasks yet.');
    const have = rows.filter((r) => r.open !== null);
    const first = have[0];
    const lastRow = have.at(-1);
    const gap = rows.find((r) => r.open === null);
    const takeaway = have.length > 1 ? `Open tasks went from ${first.open} to ${lastRow.open} and done tasks from ${first.done} to ${lastRow.done} since ${fmt(first.w)}.` : `${lastRow.open} open and ${lastRow.done} done this week.`;
    const sec = card(
      'trend',
      'Is work getting done?',
      takeaway,
      legend([['Open', series(1), 'line'], ['Done', series(0), 'dash']]),
      canvas('Line chart of open and done tasks per week'),
      gap && el('p', { class: 'sub', text: `No run in the week of ${fmt(gap.w)}; the lines break there.` }),
      values('trend', 'Open and done tasks per week', ['Week of', 'Open', 'Done'], rows.map((r) => [fmt(r.w), r.open ?? 'no run', r.done ?? 'no run'])),
    );
    // The value at the end of each line, in text ink beside its end dot.
    const ends = {
      id: 'ends',
      afterDatasetsDraw(c) {
        const { ctx } = c;
        ctx.save();
        ctx.font = `600 12px ${css('--cl-font-family')}`;
        ctx.fillStyle = css('--cl-ink');
        ctx.textBaseline = 'middle';
        let above = -Infinity;
        c.data.datasets.forEach((ds, k) => {
          const i = ds.data.length - 1;
          const pt = c.getDatasetMeta(k).data[i];
          if (ds.data[i] === null || !pt) return;
          // Two lines that end close together get their labels apart.
          const y = Math.abs(pt.y - above) < 14 ? above + 14 : pt.y;
          ctx.fillText(`${ds.data[i]} ${ds.label.toLowerCase()}`, pt.x + 9, y);
          above = y;
        });
        ctx.restore();
      },
    };
    const line = (label, key, color, dash) => ({
      label,
      borderDash: dash ? [6, 4] : [],
      data: rows.map((r) => r[key]),
      borderColor: css(color),
      backgroundColor: css(color),
      borderWidth: 2,
      pointRadius: rows.map((_, i) => (i === rows.length - 1 ? 4 : 0)),
      pointHoverRadius: 5,
      pointBorderColor: css('--card'),
      pointBorderWidth: 2,
      tension: 0.25,
      spanGaps: false,
    });
    queueMicrotask(() =>
      chart(sec.querySelector('canvas'), (a) => ({
        type: 'line',
        plugins: [crosshair, ends],
        data: { labels: rows.map((r) => fmt(r.w)), datasets: [line('Open', 'open', series(1)), line('Done', 'done', series(0), true)] },
        options: base(a, { interaction: { mode: 'index', intersect: false }, scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 10 } } }, layout: { padding: { right: 62, top: 6 } } }),
      })),
    );
    return sec;
  }

  // Wins per month by review criterion; a win without a known criterion counts as "No criterion".
  function winsCard(wins) {
    const months = [];
    const start = new Date(ms(since()));
    for (let y = start.getUTCFullYear(), m = start.getUTCMonth(); y * 12 + m <= YEAR * 12 + new Date(TODAY).getUTCMonth(); m === 11 ? ((m = 0), y++) : m++) {
      months.push({ key: `${y}-${String(m + 1).padStart(2, '0')}`, label: new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC', ...(y !== YEAR ? { year: 'numeric' } : {}) }).replace('Sept', 'Sep') });
    }
    const cs = [...data.criteria.keys(), ...(wins.some((w) => w.c < 0) ? [-1] : [])];
    const count = (mo, c) => wins.filter((w) => w.d.startsWith(mo.key) && w.c === c).length;
    const top = months.reduce((b, mo) => (cs.reduce((n, c) => n + count(mo, c), 0) > cs.reduce((n, c) => n + count(b, c), 0) ? mo : b), months[0]);
    const takeaway = wins.length ? `${plural(wins.length, 'win')} in the ${periodName()}, most in ${top.label}.` : `No win in the ${periodName()}.`;
    const sec = card(
      'wins',
      'Wins per month',
      takeaway,
      legend(cs.map((c, i) => [criterion(c), series(i)])),
      canvas('Stacked column chart of wins per month by review criterion'),
      values('wins', 'Wins per month by criterion', ['Month', ...cs.map(criterion), 'Total'], wins.length ? months.map((mo) => [mo.label, ...cs.map((c) => count(mo, c)), cs.reduce((n, c) => n + count(mo, c), 0)]) : []),
    );
    queueMicrotask(() =>
      chart(sec.querySelector('canvas'), (a) => ({
        type: 'bar',
        data: { labels: months.map((mo) => mo.label), datasets: cs.map((c, i) => ({ label: criterion(c), data: months.map((mo) => count(mo, c)), backgroundColor: css(series(i)), ...stackStyle(false) })) },
        options: base(a, { interaction: { mode: 'index', intersect: false }, scales: { x: { stacked: true, grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 6 } }, y: { stacked: true, ticks: { stepSize: 1 } } }, plugins: { tooltip: { filter: (i) => i.raw > 0 } } }),
      })),
    );
    return sec;
  }

  // ---------- Projects ----------
  const STATUS = { active: ['Active', 'play'], paused: ['Paused', 'pause'], done: ['Done', 'done'], none: ['No status', 'q'] };
  function viewProjects() {
    const wins = winsIn();
    const decs = data.decisions.filter((x) => inPeriod(x.d));
    const projectCard = (p, j) => {
      const w = wins.filter((x) => x.j === j).length;
      const dc = decs.filter((x) => x.j === j).length;
      const all = p.open + p.done;
      const lastText = p.last ? `Last entry ${fmt(p.last)}, ${ago(p.last) === 0 ? 'today' : `${plural(ago(p.last), 'day')} ago`}` : 'No dated entry';
      return el(
        'article',
        { class: 'kcard pcard' },
        // The shared view's cards carry no link.
        share
          ? el('div', { class: 'kcard-title', text: p.name })
          : el(
              'div',
              { class: 'kcard-title' },
              el('a', { class: 'stretch', href: noteHref(projectNote(j)), 'aria-label': `${p.name}: ${p.open} open, ${p.overdue} overdue, ${plural(w, 'win')} in the ${periodName()}${OBSIDIAN}`, text: p.name }),
              el('span', { class: 'go' }, icon('ext')),
            ),
        el(
          'div',
          { class: 'stats' },
          el('div', { class: 'stat' }, el('b', { text: String(p.open) }), el('span', { text: 'open' })),
          el('div', { class: `stat${p.overdue ? ' is-danger' : ''}` }, el('b', { text: String(p.overdue) }), el('span', {}, p.overdue && icon('clock'), 'overdue')),
          el('div', { class: 'stat' }, el('b', { text: String(w) }), el('span', { text: w === 1 ? 'win' : 'wins' })),
        ),
        el(
          'div',
          { class: 'kcard-meta spread' },
          el('span', { text: `${p.done} of ${plural(all, 'task')} done` }),
          el('button', { type: 'button', class: 'to-tasks', 'aria-label': `Show the tasks of ${p.name}`, on: { click: () => ((state.taskProject = j), setTab('tasks'), document.getElementById('task-project').focus()) } }, 'Tasks', el('span', { 'aria-hidden': 'true', text: '→' })),
        ),
        el('div', { class: 'prog', 'aria-hidden': 'true' }, el('i', { style: { width: `${all ? (p.done / all) * 100 : 0}%` } })),
        el('div', { class: 'kcard-foot' }, el('span', { text: lastText }), dc && el('span', { text: plural(dc, 'decision') })),
        // A folder project's other notes, by their path in its folder; a note's name could be a person's, so the shared view hides them.
        !share && p.notes.length && el('div', { class: 'kcard-foot' }, el('span', { text: `Notes: ${p.notes.join(', ')}` })),
      );
    };
    return [
      pageHead(`${plural(data.projects.length, 'project')}, wins and decisions in the ${periodName()}`, 'Projects'),
      el(
        'div',
        { class: 'board-scroll' },
        el(
          'div',
          { class: 'board' },
          Object.entries(STATUS).map(([s, [label, ic]]) => {
            const ps = data.projects.map((p, j) => [p, j]).filter(([p]) => (p.status ?? 'none') === s).sort((a, b) => b[0].overdue - a[0].overdue);
            return el(
              'section',
              { class: 'col', 'aria-labelledby': `col-${s}` },
              el('h2', { class: 'col-head', id: `col-${s}` }, icon(ic), el('span', { text: label }), el('span', { class: 'n' }, sr(', '), String(ps.length))),
              el('div', { class: 'col-body' }, ps.length ? ps.map(([p, j]) => projectCard(p, j)) : empty('No projects here', s === 'none' ? 'A project whose note has no status lands here.' : 'Nothing in this state.')),
            );
          }),
        ),
      ),
    ];
  }

  // ---------- Tasks ----------
  function viewTasks() {
    const select = el(
      'select',
      { class: 'select', id: 'task-project', on: { change: () => ((state.taskProject = Number(select.value)), fill()) } },
      [-1, ...data.projects.keys()].map((j) => el('option', { value: String(j), text: j < 0 ? 'All projects' : data.projects[j].name, selected: j === state.taskProject })),
    );
    // Without links in the shared view, the board itself takes the tab stop, so the keyboard can scroll it.
    const board = el('div', { class: 'board-scroll', tabindex: share ? 0 : null, role: share ? 'group' : null, 'aria-label': share ? 'Tasks by state' : null });
    const eyebrow = el('p', { class: 'eyebrow' });
    const taskCard = (t) => {
      const due = t.due ? `${t.state === 'done' && t.due < today ? 'was due' : 'due'} ${fmt(t.due)}` : 'no due date';
      // The shared view's cards carry no link.
      return el(
        share ? 'div' : 'a',
        { class: `kcard${t.overdue ? ' is-overdue' : ''}`, href: !share && noteHref(t.note) },
        el('span', { class: 'kcard-title' }, el('span', { class: `kcard-text${share ? ' hidden' : ''}`, text: share ? 'Task text hidden' : t.text }), !share && el('span', { class: 'go' }, icon('ext'))),
        el(
          'span',
          { class: 'kcard-meta' },
          t.overdue ? chip('danger', 'clock', lateText(ago(t.due))) : soon(t) && chip('warn', 'alert', t.due === today ? 'Due today' : 'Due soon'),
          t.state === 'done' && chip('ok', 'check', 'Done'),
          el('span', { class: 'proj', text: data.projects[t.j].name }),
          el('span', { text: due }),
        ),
        !share && sr(OBSIDIAN),
      );
    };
    const fill = () => {
      const ts = data.tasks.filter((t) => state.taskProject < 0 || t.j === state.taskProject);
      const doneSince = since();
      const nOver = ts.filter((t) => t.overdue).length;
      eyebrow.textContent = `${ts.filter((t) => t.state !== 'done').length} open${nOver ? `, ${nOver} overdue` : ''}`;
      const cols = [['open', 'To do', 'open'], ['doing', 'Doing', 'play'], ['done', 'Done', 'done']];
      board.replaceChildren(
        el(
          'div',
          { class: 'board' },
          cols.map(([s, label, ic]) => {
            let list = ts.filter((t) => t.state === s);
            let hidden = 0;
            if (s === 'done') {
              const n = list.length;
              list = list.filter((t) => !t.due || t.due >= doneSince);
              hidden = n - list.length;
            }
            list.sort((a, b) => b.overdue - a.overdue || (a.due ?? '9999').localeCompare(b.due ?? '9999'));
            return el(
              'section',
              { class: 'col', 'aria-labelledby': `col-${s}` },
              el('h2', { class: 'col-head', id: `col-${s}` }, icon(ic), el('span', { text: label }), s === 'done' && el('small', { text: `due since ${fmt(doneSince)}` }), el('span', { class: 'n' }, sr(', '), String(list.length))),
              el(
                'div',
                { class: 'col-body' },
                list.length ? list.map(taskCard) : empty(s === 'done' ? 'Nothing done in this period' : 'Clear', s === 'done' ? 'Try a longer period.' : 'No tasks in this column.'),
                hidden > 0 && el('p', { class: 'sub hidden-note', text: `${plural(hidden, 'older task')} outside the period` }),
              ),
            );
          }),
        ),
      );
    };
    fill();
    return [
      el('div', { class: 'page-head' }, el('div', {}, eyebrow, el('h1', { text: 'Tasks' })), el('div', { class: 'toolbar' }, el('label', { class: 'tool-label', for: 'task-project', text: 'Project' }), select)),
      board,
    ];
  }

  // ---------- People ----------
  function peopleData() {
    const ints = data.interactions.filter((x) => inPeriod(x.d));
    const keys = Object.keys(SOURCES);
    const bySrc = data.people.map((_, i) => keys.map((s) => ints.filter((x) => x.p === i && x.s === s).length));
    const used = keys.map((s, k) => [s, k]).filter(([, k]) => bySrc.some((r) => r[k] > 0));
    const weeks = [];
    for (let t = monday(ms(since())); t <= TODAY; t += 7 * DAY) weeks.push(t);
    const heat = data.people.map((_, i) => weeks.map((w) => ints.filter((x) => x.p === i && monday(ms(x.d)) === w).length));
    return { ints, bySrc, used, weeks, heat };
  }
  function viewPeople() {
    const { ints, bySrc, used, weeks, heat } = peopleData();
    const lc = byContact();
    const label = (p) => {
      const d = daysSince(p);
      return d === null ? 'never' : `${d} d`;
    };
    const band = (d) => (d === null ? 'Never' : d >= 30 ? 'Past 30 days' : d >= 14 ? 'Past 14 days' : 'Recent');
    const late = lc.filter((p) => daysSince(p) === null || daysSince(p) >= 14);
    const dslTake = late.length ? `${plural(late.length, 'person', 'people')} past 14 days or never contacted, the longest ${name[late[0]]} (${label(late[0])}).` : 'Everyone heard from you in the last 14 days.';
    const totals = bySrc.map(sum);
    const lead = order.slice().sort((a, b) => totals[b] - totals[a])[0];
    const bySource = used.map(([s, k]) => [s, sum(bySrc.map((r) => r[k]))]).sort((a, b) => b[1] - a[1]);
    const srcTake = ints.length ? `${name[lead]} leads with ${plural(totals[lead], 'interaction')}; the most common source is ${SOURCES[bySource[0][0]].toLowerCase()}.` : `No interaction in the ${periodName()}.`;
    const quietWeeks = weeks.filter((_, k) => heat.every((r) => r[k] === 0)).length;
    const heatTake = `${plural(ints.length, 'interaction')} in ${plural(weeks.length, 'week')}${quietWeeks ? `; ${plural(quietWeeks, 'week')} without any` : ''}.`;

    const dsl = card('dsl', 'Days since last contact', dslTake, canvas('Bar chart of days since last contact per person, with lines at 14 and 30 days', rowsHeight(lc.length, 230)), values('dsl', 'Days since last contact', ['Person', 'Last contact', 'Days', 'Status'], lc.map((p) => [name[p], last[p] ? fmt(last[p]) : 'never', daysSince(p) ?? '', band(daysSince(p))])));
    const src = card(
      'src',
      'Interactions by source',
      srcTake,
      used.length ? [legend(used.map(([s, k]) => [SOURCES[s], series(k)])), canvas('Stacked bar chart of interactions per person by source', rowsHeight(order.length, 230))] : empty('No interactions', 'Nothing logged in this period.'),
      values('src', 'Interactions per person by source', ['Person', ...used.map(([s]) => SOURCES[s]), 'Total'], ints.length ? order.map((p) => [name[p], ...used.map(([, k]) => bySrc[p][k]), totals[p]]) : []),
    );

    // The heatmap: one tab stop; the arrow keys move between the cells, each named by its person, week and count.
    const level = (v) => (v === 0 ? 0 : v === 1 ? 1 : v === 2 ? 2 : v <= 4 ? 3 : 4);
    const every = weeks.length > 20 ? 4 : weeks.length > 8 ? 2 : 1;
    const cells = [];
    const grid = el(
      'div',
      { class: 'heat', style: { 'grid-template-columns': `auto repeat(${weeks.length}, minmax(${weeks.length > 30 ? '16px' : weeks.length > 14 ? '22px' : '36px'}, 1fr))` } },
      el('span', { class: 'who' }),
      weeks.map((w, k) => el('span', { class: 'wk', 'aria-hidden': 'true', text: k % every === 0 ? fmt(iso(w)) : '' })),
      order.map((p) => [
        el('span', { class: 'who', 'aria-hidden': 'true', text: name[p] }),
        heat[p].map((v, k) => {
          const c = el('span', { class: 'cell', role: 'img', tabindex: -1, 'data-v': level(v), 'data-tip-value': v, 'data-tip-unit': v === 1 ? 'interaction' : 'interactions', 'data-tip': `${name[p]}, week of ${fmt(iso(weeks[k]))}`, 'aria-label': `${name[p]}, week of ${fmt(iso(weeks[k]))}: ${plural(v, 'interaction')}` });
          cells.push(c);
          return c;
        }),
      ]),
    );
    // The newest week of the first person takes the tab stop.
    if (cells.length) cells[weeks.length - 1].tabIndex = 0;
    grid.addEventListener('keydown', (e) => {
      const i = cells.indexOf(e.target);
      if (i < 0) return;
      const n = weeks.length;
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + n, ArrowUp: i - n, Home: i - (i % n), End: i - (i % n) + n - 1 }[e.key];
      if (to === undefined || to < 0 || to >= cells.length || (e.key === 'ArrowRight' && to % n === 0) || (e.key === 'ArrowLeft' && i % n === 0)) return;
      e.preventDefault();
      cells[to].focus();
    });
    // The focused cell, by keyboard, click or tap, holds the one tab stop.
    grid.addEventListener('focusin', (e) => {
      if (!cells.includes(e.target)) return;
      for (const c of cells) c.tabIndex = c === e.target ? 0 : -1;
    });
    const heatScroll = el('div', { class: 'heat-scroll', role: 'group', 'aria-label': 'Contact per person and week; the arrow keys move between weeks and people' }, grid);
    const heatCard = card(
      'heat',
      'Contact per week',
      heatTake,
      heatScroll,
      el('div', { class: 'heat-scale', 'aria-hidden': 'true' }, el('span', { text: 'None' }), [0, 1, 2, 3, 4].map((v) => el('span', { class: 'cell', 'data-v': v })), el('span', { text: '5+' })),
      values('heat', 'Interactions per person and week', ['Person', ...weeks.map((w) => fmt(iso(w)))], ints.length ? order.map((p) => [name[p], ...heat[p]]) : []),
    );
    heatCard.classList.add('mt');
    // The newest weeks first in view.
    queueMicrotask(() => (heatScroll.scrollLeft = heatScroll.scrollWidth));

    const warn = () => css('--cl-warn-line');
    const danger = () => css('--cl-danger');
    const thresholds = {
      id: 'thresholds',
      afterDatasetsDraw(c) {
        const { ctx, chartArea: a, scales } = c;
        for (const [v, color, t] of [[14, warn(), '14 d'], [30, danger(), '30 d']]) {
          const px = scales.x.getPixelForValue(v);
          if (px > a.right) continue;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.setLineDash(v === 30 ? [] : [4, 3]);
          ctx.beginPath();
          ctx.moveTo(px, a.top - 4);
          ctx.lineTo(px, a.bottom);
          ctx.stroke();
          ctx.fillStyle = css('--cl-ink-2');
          ctx.font = `500 11px ${css('--cl-font-family')}`;
          ctx.textAlign = 'center';
          ctx.fillText(t, px, a.top - 8);
          ctx.restore();
        }
      },
    };
    // The days at each bar's end; the layout keeps room for them at 390 px.
    const endLabels = {
      id: 'endLabels',
      afterDatasetsDraw(c) {
        const { ctx } = c;
        ctx.save();
        ctx.font = `600 12px ${css('--cl-font-family')}`;
        ctx.fillStyle = css('--cl-ink');
        ctx.textBaseline = 'middle';
        c.getDatasetMeta(0).data.forEach((bar, i) => ctx.fillText(label(lc[i]), (daysSince(lc[i]) === null ? c.chartArea.left : bar.x) + 6, bar.y));
        ctx.restore();
      },
    };
    const max = Math.max(40, ...lc.map((p) => daysSince(p) ?? 0)) + 5;
    queueMicrotask(() => {
      chart(dsl.querySelector('canvas'), (a) => ({
        type: 'bar',
        plugins: [thresholds, endLabels],
        data: {
          labels: lc.map((p) => name[p]),
          datasets: [{ label: 'Days since last contact', data: lc.map((p) => daysSince(p)), backgroundColor: lc.map((p) => (daysSince(p) >= 30 ? danger() : daysSince(p) >= 14 ? warn() : css(series(1)))), borderRadius: { topRight: 4, bottomRight: 4 }, borderSkipped: 'start', maxBarThickness: 20 }],
        },
        options: base(a, {
          indexAxis: 'y',
          layout: { padding: { top: 18, right: 48 } },
          scales: { x: { max, ticks: { stepSize: 10 } }, y: { grid: { display: false }, beginAtZero: false } },
          plugins: { tooltip: { callbacks: { label: (c) => (c.raw === null ? ' never contacted' : ` ${c.raw} days since ${fmt(last[lc[c.dataIndex]])}`) } } },
        }),
      }));
      if (used.length) {
        chart(src.querySelector('canvas'), (a) => ({
          type: 'bar',
          data: { labels: order.map((p) => name[p]), datasets: used.map(([s, k]) => ({ label: SOURCES[s], data: order.map((p) => bySrc[p][k]), backgroundColor: css(series(k)), ...stackStyle(true) })) },
          options: base(a, { indexAxis: 'y', interaction: { mode: 'index', intersect: false }, scales: { x: { stacked: true }, y: { stacked: true, grid: { display: false }, beginAtZero: false } }, plugins: { tooltip: { filter: (i) => i.raw > 0 } } }),
        }));
      }
    });
    return [pageHead(`${plural(data.people.length, 'person', 'people')}, interactions in the ${periodName()}`, 'People'), el('div', { class: 'grid g-2' }, dsl, src), heatCard];
  }

  // ---------- Review ----------
  function viewReview() {
    const wins = winsIn();
    const aud = data.audience.map((p) => name[p]);
    const cs = [...data.criteria.keys(), ...(wins.some((w) => w.c < 0) ? [-1] : [])];
    const per = cs.map((c) => {
      const w = wins.filter((x) => x.c === c);
      const withE = w.filter((x) => x.e).length;
      return { c, with: withE, without: w.length - withE, total: w.length };
    });
    const sorted = per.filter((p) => p.c >= 0).sort((a, b) => b.total - a.total);
    const strengths = [];
    const gaps = [];
    if (!data.criteria.length) gaps.push('goals.md lists no criteria under ## Review criteria, ### Criteria.');
    if (wins.length) {
      if (sorted.length && sorted[0].total) {
        const tops = sorted.filter((p) => p.total === sorted[0].total);
        const projs = new Set(wins.filter((w) => w.j >= 0 && tops.some((t) => t.c === w.c)).map((w) => w.j)).size;
        const names = tops.map((p) => data.criteria[p.c]).join(' and ');
        strengths.push(tops.length > 1 ? `${names} lead with ${plural(tops[0].total, 'win')} each, across ${plural(projs, 'project')}.` : `${names} is your strongest criterion: ${plural(tops[0].total, 'win')} across ${plural(projs, 'project')}.`);
      }
      const seen = wins.filter((w) => w.seen.some((s) => data.audience.includes(s))).length;
      if (aud.length && seen === wins.length) strengths.push(`Every win has been seen by someone in your review audience (${aud.join(', ')}).`);
      else if (aud.length) gaps.push(`${plural(wins.length - seen, 'win')} not seen by anyone in your review audience (${aud.join(', ')}) yet.`);
      const withE = wins.filter((w) => w.e).length;
      if (withE === 0) gaps.push(`None of your ${plural(wins.length, 'win')} has a measured effect. Add a number to the strongest ones before the review.`);
      else if (withE / wins.length < 0.5) gaps.push(`Only ${withE} of ${plural(wins.length, 'win')} have a measured effect.`);
      else strengths.push(`${withE} of ${plural(wins.length, 'win')} have a measured effect.`);
      for (const p of sorted.filter((x) => x.total === 0)) gaps.push(`No wins for ${data.criteria[p.c]} in the ${periodName()}.`);
      for (const p of sorted.filter((x) => x.total > 0 && x.total < sorted[0].total / 2)) gaps.push(`${data.criteria[p.c]} has only ${plural(p.total, 'win')}, the thinnest evidence of your criteria.`);
    } else gaps.push(`No wins logged in the ${periodName()}. Try a longer period, or log a win in today's note.`);
    const insights = (cls, ic, items, none) => (items.length ? el('ul', { class: 'insights' }, items.map((s) => el('li', {}, el('span', { class: `ic ${cls}` }, icon(ic)), el('span', { text: s })))) : el('p', { class: 'sub', text: none }));
    const list = wins.slice().sort((a, b) => b.d.localeCompare(a.d));
    const best = sorted[0];
    const effect = `${sum(per.map((p) => p.with))} of ${plural(wins.length, 'win')} have a measured effect.`;
    const critTake = !wins.length ? `No win in the ${periodName()}.` : best?.total ? `${data.criteria[best.c]} leads; ${effect}` : `No win names a review criterion; ${effect}`;
    const crit = card(
      'crit',
      'Wins per criterion',
      critTake,
      legend([['With measured effect', series(0)], ['Without effect', series(0), 'outline']]),
      canvas('Stacked bar chart of wins per criterion, with and without a measured effect', rowsHeight(per.length, 180)),
      values('crit', 'Wins per criterion', ['Criterion', 'With effect', 'Without', 'Total'], wins.length ? per.map((p) => [criterion(p.c), p.with, p.without, p.total]) : []),
    );
    queueMicrotask(() =>
      chart(crit.querySelector('canvas'), (a) => {
        const c1 = css(series(0));
        return {
          type: 'bar',
          data: {
            labels: per.map((p) => criterion(p.c)),
            datasets: [
              { label: 'With measured effect', data: per.map((p) => p.with), backgroundColor: c1, ...stackStyle(true) },
              { label: 'Without effect', data: per.map((p) => p.without), backgroundColor: `${c1}40`, ...stackStyle(true), borderColor: c1, borderWidth: 1.5 },
            ],
          },
          options: base(a, { indexAxis: 'y', interaction: { mode: 'index', intersect: false }, scales: { x: { stacked: true, ticks: { stepSize: 1 } }, y: { stacked: true, grid: { display: false }, beginAtZero: false } }, plugins: { tooltip: { filter: (i) => i.raw > 0 } } }),
        };
      }),
    );
    const audText = data.audience.map((p) => `${name[p]}${data.people[p].relation ? ` (${data.people[p].relation})` : ''}`).join(', ');
    const evidence = card(
      'ev',
      'Evidence',
      `Every win in the ${periodName()}, newest first.`,
      list.length
        ? el(
            'ul',
            { class: 'wins' },
            list.map((w) =>
              el(
                'li',
                {},
                el('time', { datetime: w.d, text: fmt(w.d) }),
                el('span', { class: 'min0' }, el('b', { text: criterion(w.c) }), ' ', el('span', { class: 'sub', text: w.k >= 0 ? data.kinds[w.k] : 'no kind' }), w.j >= 0 && [' ', projectLink(w.j)]),
                w.e ? chip('ok', 'check', 'Effect measured') : chip('muted', null, 'No effect yet'),
              ),
            ),
          )
        : empty('No wins in this period', 'Try a longer period.'),
    );
    evidence.classList.add('mt');
    return [
      pageHead(`Next review${audText ? ` with ${audText}` : ''}`, 'What you bring', `${plural(wins.length, 'win')} in the ${periodName()}, across ${plural(new Set(wins.filter((w) => w.j >= 0).map((w) => w.j)).size, 'project')}.`),
      el(
        'div',
        { class: 'grid g-2' },
        crit,
        card('sg', 'Strengths and gaps', 'Read from your wins; check them before you use them.', el('h3', { text: 'Strengths' }), insights('ok', 'check', strengths, 'No strength stands out in this period.'), el('h3', { text: 'Gaps' }), insights('gap', 'gap', gaps, 'No gap in this period.')),
      ),
      evidence,
    ];
  }

  // ---------- Decisions ----------
  const DSTATUS = { accepted: ['ok', 'check', 'Accepted'], superseded: ['muted', null, 'Superseded'] };
  function viewDecisions() {
    const select = el(
      'select',
      { class: 'select', id: 'dec-project', on: { change: () => ((state.decProject = Number(select.value)), fill()) } },
      [-1, ...data.projects.keys()].map((j) => el('option', { value: String(j), text: j < 0 ? 'All projects' : data.projects[j].name, selected: j === state.decProject })),
    );
    const body = el('div', { class: 'grid g-dec' });
    const eyebrow = el('p', { class: 'eyebrow' });
    // Dated decisions of the period and every undated one, which no period holds.
    const shown = (j) => data.decisions.filter((x) => (x.d === null || inPeriod(x.d)) && (j < 0 || x.j === j));
    const fill = (focus) => {
      select.value = String(state.decProject);
      const list = shown(state.decProject);
      const undated = list.filter((x) => x.d === null).length;
      eyebrow.textContent = `${plural(list.length - undated, 'decision')} in the ${periodName()}${undated ? `, ${undated} undated` : ''}`;
      const groups = new Map();
      for (const x of list) {
        const m = x.d ? new Date(ms(x.d)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : 'Undated';
        if (!groups.has(m)) groups.set(m, []);
        groups.get(m).push(x);
      }
      const counts = data.projects.map((_, j) => shown(j).length);
      const most = Math.max(1, ...counts);
      const pick = (j) => {
        state.decProject = state.decProject === j ? -1 : j;
        fill(`dec-pick-${j}`);
      };
      body.replaceChildren(
        el(
          'div',
          {},
          list.length
            ? [...groups].map(([m, xs]) => [
                el('h2', { class: 'month-sep', text: m }),
                el(
                  'ol',
                  { class: 'dlog' },
                  xs.map((x) =>
                    el(
                      'li',
                      {},
                      x.d ? el('time', { datetime: x.d, text: fmt(x.d) }) : el('span'),
                      el('span', { class: 'rail', 'aria-hidden': 'true' }),
                      el('div', { class: 'card dcard' }, el('p', { class: share ? 'kcard-text hidden' : null, text: share ? 'Decision text hidden' : x.t }), el('div', { class: 'kcard-meta' }, projectLink(x.j), x.s && chip(...DSTATUS[x.s]))),
                    ),
                  ),
                ),
              ])
            : empty('No decisions', 'Nothing decided in this period for this project. Try a longer period.'),
        ),
        el(
          'aside',
          { class: 'card', 'aria-labelledby': 'dp-h' },
          el('h2', { id: 'dp-h', text: 'By project' }),
          el('p', { class: 'sub', text: `${periodName()}; select one to filter` }),
          el(
            'ul',
            { class: 'plist' },
            data.projects.map((p, j) =>
              el(
                'li',
                {},
                el(
                  'button',
                  { type: 'button', id: `dec-pick-${j}`, 'aria-pressed': String(state.decProject === j), on: { click: () => pick(j) } },
                  el('span', { text: p.name }),
                  el('span', { class: 'pbar', 'aria-hidden': 'true' }, el('i', { style: { width: `${(counts[j] / most) * 100}%` } })),
                  el('b', { text: String(counts[j]) }),
                ),
              ),
            ),
          ),
          state.decProject >= 0 && el('button', { type: 'button', class: 'more', id: 'dec-all', text: 'Show all projects', on: { click: () => ((state.decProject = -1), fill('dec-project')) } }),
        ),
      );
      if (focus) document.getElementById(focus)?.focus();
    };
    fill();
    return [el('div', { class: 'page-head' }, el('div', {}, eyebrow, el('h1', { text: 'Decisions' })), el('div', { class: 'toolbar' }, el('label', { class: 'tool-label', for: 'dec-project', text: 'Project' }), select)), body];
  }

  // ---------- shell ----------
  const TABS = [
    ['home', 'Home', viewHome],
    ['projects', 'Projects', viewProjects],
    ['tasks', 'Tasks', viewTasks],
    ...(data.roles ? [] : [['people', 'People', viewPeople]]),
    ['review', 'Review', viewReview],
    ['decisions', 'Decisions', viewDecisions],
  ];
  // Each badge counts what its tab lists; the screen reader text says what is counted.
  const tabCount = (id) =>
    ({
      projects: [data.projects.length, 'projects'],
      tasks: [openTasks.length, 'open tasks'],
      decisions: [data.decisions.filter((x) => x.d === null || inPeriod(x.d)).length, `decisions in the ${periodName()} or undated`],
    })[id];

  const tabs = el('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Views' });
  const themeBtn = el('button', { type: 'button', class: 'icon-btn', id: 'theme' }, icon('moon', 'moon'), icon('sun', 'sun'));
  const periodGroup = el(
    'div',
    { class: 'seg', role: 'radiogroup', 'aria-labelledby': 'period-label', id: 'period' },
    PERIODS.map(([d, lg, sm]) => el('label', {}, el('input', { type: 'radio', name: 'period', value: d, checked: d === state.period }), el('span', {}, String(d === 365 ? 1 : d), el('i', { class: 'lg', text: lg }), el('i', { class: 'sm', text: sm })))),
  );
  const main = el('main', { class: 'wrap', id: 'main' });
  document.body.replaceChildren(
    el(
      'header',
      { class: 'top' },
      el('div', { class: 'wrap top-row' }, el('div', { class: 'brand' }, el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, icon('mark')), 'Second brain'), tabs, el('span', { class: 'seg-label', id: 'period-label', text: 'Period' }), periodGroup, themeBtn),
    ),
    main,
    el('footer', { class: 'wrap' }, el('p', { text: `Read only. Generated from your vault on ${new Date(TODAY).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}. Edit notes in Obsidian; the next run updates this page.${share ? ' Shared view: people are named by rank.' : ''}` })),
    tip,
  );

  const fadeTabs = () => {
    tabs.classList.toggle('fade-l', tabs.scrollLeft > 4);
    tabs.classList.toggle('fade-r', tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 4);
  };
  tabs.addEventListener('scroll', fadeTabs, { passive: true });
  addEventListener('resize', fadeTabs);

  function renderTabs() {
    tabs.replaceChildren(
      ...TABS.map(([id, label]) => {
        const c = tabCount(id);
        const on = id === state.tab;
        return el(
          'button',
          { type: 'button', class: 'tab', role: 'tab', id: `tab-${id}`, 'aria-controls': 'panel', 'aria-selected': String(on), tabindex: on ? 0 : -1, on: { click: () => setTab(id, true) } },
          label,
          c && [el('span', { class: 'count', 'aria-hidden': 'true', text: String(c[0]) }), sr(`, ${c[0]} ${c[1]}`)],
        );
      }),
    );
  }

  // Renders the tab's panel; focusTab keeps the keyboard on the tab strip.
  function render(focusTab, enter) {
    showTip(null);
    dropCharts(main);
    renderTabs();
    const tab = tabs.querySelector(`#tab-${state.tab}`);
    tab.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    fadeTabs();
    const view = TABS.find(([id]) => id === state.tab)[2];
    const panel = el('div', { class: `panel${enter ? ' enter' : ''}`, role: 'tabpanel', id: 'panel', 'aria-labelledby': `tab-${state.tab}` }, view());
    main.replaceChildren(panel);
    if (focusTab) tab.focus({ preventScroll: true });
  }
  function setTab(id, focusTab) {
    state.tab = id;
    try {
      history.replaceState(null, '', `#${id}`);
    } catch {
      // A page opened from a file may refuse the change of its address; the tab still shows.
    }
    render(focusTab, true);
    scrollTo(0, 0);
  }
  tabs.addEventListener('keydown', (e) => {
    const ids = TABS.map(([id]) => id);
    const i = ids.indexOf(state.tab);
    const k = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: ids.length - 1 }[e.key];
    if (k === undefined) return;
    e.preventDefault();
    setTab(ids[(k + ids.length) % ids.length], true);
  });
  periodGroup.addEventListener('change', (e) => {
    state.period = Number(e.target.value);
    const y = scrollY;
    render();
    scrollTo(0, y);
  });

  // The theme: the system's, until the reader picks the other one with the switch; switching back follows the system again.
  const isDark = () => (document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : dark.matches);
  function syncTheme() {
    const d = isDark();
    const label = d === dark.matches ? `Switch to ${d ? 'light' : 'dark'} theme` : `Follow the system theme (${d ? 'light' : 'dark'})`;
    document.documentElement.classList.toggle('is-dark', d);
    themeBtn.setAttribute('aria-label', label);
    themeBtn.title = label;
  }
  themeBtn.addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark';
    const system = next === (dark.matches ? 'dark' : 'light');
    if (system) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = next;
    try {
      if (system) localStorage.removeItem('sb-theme');
      else localStorage.setItem('sb-theme', next);
    } catch {
      // Without storage the choice lasts until the page reloads.
    }
    syncTheme();
    recolor();
  });
  dark.addEventListener('change', () => {
    syncTheme();
    recolor();
  });

  // Tooltips: on hover, focus and tap; Escape, a tap elsewhere and scrolling close them.
  const TIP = '[data-tip]';
  main.addEventListener('pointerover', (e) => e.pointerType === 'mouse' && showTip(e.target.closest(TIP)));
  main.addEventListener('pointerleave', () => showTip(null));
  main.addEventListener('focusin', (e) => showTip(e.target.closest(TIP)));
  main.addEventListener('focusout', () => showTip(null));
  document.addEventListener('click', (e) => showTip(e.target.closest?.(TIP) ?? null));
  addEventListener('scroll', () => showTip(null), { passive: true, capture: true });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    showTip(null);
    for (const { chart: c } of charts) {
      if (!c.tooltip?.getActiveElements().length) continue;
      c.tooltip.setActiveElements([], { x: 0, y: 0 });
      c.setActiveElements([]);
      c.update('none');
    }
  });

  try {
    const t = localStorage.getItem('sb-theme');
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  } catch {
    // Without storage the page follows the system.
  }
  syncTheme();
  const fromHash = () => location.hash.slice(1);
  if (TABS.some(([id]) => id === fromHash())) state.tab = fromHash();
  render();
  addEventListener('hashchange', () => {
    const id = fromHash();
    if (TABS.some(([t]) => t === id) && id !== state.tab) setTab(id);
  });
})();
