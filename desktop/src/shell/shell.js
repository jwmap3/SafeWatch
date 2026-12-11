'use strict';
// edenOS's own screens: the bar along the top, Home, and Settings. The web page itself is shown by the app under the bar.
(function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const LEVELS = ['OFF', 'LOW', 'MEDIUM', 'HIGH'];
  const LEVEL_NAMES = ['Off', 'Low', 'Medium', 'High'];

  let settings = {};
  let state = {};
  let mode = 'home';
  let section = 'language';
  let unlocked = false;

  if (eden.platform === 'darwin') document.body.classList.add('mac');

  // ---- Small pieces ----

  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('on'), 2600);
  }

  function seg(labels, selected, onPick) {
    const box = el('div', 'seg');
    labels.forEach((label, i) => {
      const b = el('button', i === selected ? 'on' : '', label);
      b.onclick = () => { [...box.children].forEach((c) => c.classList.remove('on')); b.classList.add('on'); onPick(i); };
      box.appendChild(b);
    });
    return box;
  }

  function toggle(on, onChange) {
    const b = el('button', 'switch' + (on ? ' on' : ''));
    b.setAttribute('role', 'switch');
    b.onclick = (e) => { e.stopPropagation(); b.classList.toggle('on'); onChange(b.classList.contains('on')); };
    return b;
  }

  function line(name, right, sub, onClick) {
    const row = el('div', 'line' + (onClick ? ' click' : ''));
    const n = el('div', 'name', name);
    if (sub) n.appendChild(el('small', '', sub));
    row.appendChild(n);
    if (right) row.appendChild(typeof right === 'string' ? el('span', 'value', right) : right);
    if (onClick) row.onclick = onClick;
    return row;
  }

  function switchLine(name, on, onChange, sub) {
    const sw = toggle(on, onChange);
    const row = line(name, sw, sub);
    row.classList.add('click');
    row.onclick = () => sw.click();
    return row;
  }

  function card(...rows) { const c = el('div', 'card'); rows.filter(Boolean).forEach((r) => c.appendChild(r)); return c; }

  async function save(patch) { settings = await eden.set(patch); }

  const ICONS = {
    mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9.5l5 5m0-5l-5 5"/>',
    eye: '<path d="M2.5 12C5 7.5 8.5 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-6 6.5-9.5 6.5S5 16.5 2.5 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 20L20 4"/>',
    globe: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c-3 3.2-3 12.8 0 16M12 4c3 3.2 3 12.8 0 16"/>',
    play: '<path d="M8 5.5L19 12 8 18.5z"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="1.5"/><path d="M8 10.5v-3a4 4 0 0 1 8 0v3"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
    sparkle: '<path d="M12 3l1.8 4.9L19 9.7l-5.2 1.8L12 16.4l-1.8-4.9L5 9.7l5.2-1.8z"/><path d="M19 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
    film: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M7.5 5v14M16.5 5v14M3.5 9.5h4M3.5 14.5h4M16.5 9.5h4M16.5 14.5h4"/>',
  };
  const svg = (name) => '<svg viewBox="0 0 24 24">' + ICONS[name] + '</svg>';

  // ---- The bar ----

  function show(next) {
    mode = next;
    $('home').classList.toggle('on', mode === 'home');
    $('settings').classList.toggle('on', mode === 'settings');
    $('superclean').classList.toggle('on', mode === 'superclean');
    $('youtube').classList.toggle('on', mode === 'youtube');
    $('review').classList.toggle('on', mode === 'review');
    if (mode !== 'review') { const v = document.getElementById('rvVideo'); if (v) v.pause(); }
    if (mode === 'review') eden.reviewOpen();
    if (mode === 'home') { eden.home(); renderHome(); }
    if (mode === 'youtube') { eden.youtubeOpen(); renderYouTube(); }
    if (mode === 'settings') { eden.openSettings(); renderSettings(); }
    if (mode === 'superclean') eden.superOpen();
    if (mode === 'browse') eden.browse();
    paintBar();
  }

  function paintBar() {
    $('back').disabled = !state.canBack && mode === 'browse';
    $('forward').disabled = !state.canForward;
    const address = $('address');
    if (document.activeElement !== address) address.value = mode === 'browse' ? prettyUrl(state.url || '') : '';
    address.placeholder = mode === 'settings' ? 'Settings' : 'Search or type a web address';
    const progress = $('progress');
    if (state.loading && mode === 'browse') { progress.className = 'progress on'; }
    else if (progress.classList.contains('on')) { progress.className = 'progress done'; }
    $('reloadIcon').innerHTML = state.loading ? '<path d="M6 6l12 12M18 6L6 18"/>' : '<path d="M19 12a7 7 0 1 1-2.05-4.95M19 4v4h-4"/>';
    // What the filter is doing right now.
    const chip = $('chip');
    let text = '', kind = '';
    if (mode === 'browse' && state.url) {
      if (state.hidden) { text = 'Hidden'; kind = 'hide'; }
      else if (state.playing && state.language && state.captions === 'ahead') { text = 'Muting ahead'; kind = 'good'; }
      else if (state.playing && state.language && state.captions === 'screen') { text = 'Muting as spoken'; kind = 'good'; }
      else if (state.playing && state.language && state.captions === 'none') { text = 'No captions'; kind = 'warn'; }
      else if (state.playing) { text = 'Filtering'; kind = 'good'; }
    }
    chip.className = 'chip' + (text ? ' on ' + kind : '');
    chip.title = kind === 'warn' ? 'This video has no captions, so cursing cannot be found. Turn captions on in the player if it has them.' : '';
    chip.querySelector('span').textContent = text;
    $('toSuper').classList.toggle('on', mode === 'browse' && !!state.url && !!state.video);
    $('toYouTube').classList.toggle('on', mode === 'youtube');
    $('toStremio').classList.toggle('on', mode === 'browse' && /^https:\/\/([a-z0-9-]+\.)*(stremio\.com|strem\.io)\//.test(state.url || ''));
  }

  function prettyUrl(url) {
    try {
      const u = new URL(url);
      return (u.hostname.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname) + u.search).slice(0, 300);
    } catch (e) { return url; }
  }

  $('toHome').onclick = () => show('home');
  $('toSettings').onclick = () => show(mode === 'settings' ? (state.url ? 'browse' : 'home') : 'settings');
  $('back').onclick = () => { if (mode !== 'browse' && state.url) show('browse'); else eden.back(); };
  $('forward').onclick = () => { if (mode !== 'browse') show('browse'); eden.forward(); };
  $('reload').onclick = () => eden.reload();
  $('address').onfocus = () => { const a = $('address'); if (mode === 'browse' && state.url) a.value = state.url; setTimeout(() => a.select(), 0); };
  $('address').onblur = paintBar;
  $('addressForm').onsubmit = (e) => { e.preventDefault(); go($('address').value); $('address').blur(); };
  $('searchForm').onsubmit = (e) => { e.preventDefault(); go($('search').value); };

  function go(text) {
    if (!text.trim()) return;
    mode = 'browse';
    for (const id of ['home', 'settings', 'superclean', 'youtube', 'review']) $(id).classList.remove('on');
    eden.navigate(text);
    paintBar();
  }

  eden.on('page-state', (s) => {
    state = s;
    if (s.mode && s.mode !== mode) {
      mode = s.mode;
      $('home').classList.toggle('on', mode === 'home');
      $('settings').classList.toggle('on', mode === 'settings');
      $('superclean').classList.toggle('on', mode === 'superclean');
      $('youtube').classList.toggle('on', mode === 'youtube');
      $('review').classList.toggle('on', mode === 'review');
    }
    paintBar();
  });
  eden.on('copies', (c) => { copiesState = c; if (mode === 'home') paintShelf(); });
  $('toSuper').onclick = async () => {
    const found = await eden.copySource();
    if (found.why) { message('Superclean', found.why); return; }
    openSuperclean(found.source);
  };
  eden.on('settings', (s) => { settings = s; });
  eden.on('model', () => { if (mode === 'settings' && section === 'nudity') renderSettings(); });
  eden.on('key', (what) => {
    if (what === 'home') show('home');
    if (what === 'settings') show('settings');
    if (what === 'address') { if (mode === 'home') $('search').focus(); else $('address').focus(); }
  });
  window.addEventListener('resize', () => document.body.classList.toggle('fullscreen', window.innerHeight >= screen.height - 2));

  // ---- Home ----

  async function renderHome() {
    const services = await eden.services();
    const apps = $('apps');
    apps.textContent = '';
    const chosen = services.filter((s) => (settings.services || []).includes(s.id));
    const all = [...chosen.map((s) => ({ name: s.name, url: s.home, host: new URL(s.home).hostname })),
      { name: 'YouTube', tab: 'youtube', host: 'www.youtube.com' },
      { name: 'Stremio', url: 'https://web.stremio.com/', host: 'web.stremio.com' },
      { name: 'Browser', url: 'https://www.google.com/', glyph: 'globe', color: '#2e5bba' }];
    all.forEach((a, i) => {
      const b = el('button', 'app');
      b.style.animationDelay = (60 + i * 45) + 'ms';
      const tile = el('div', 'tile');
      if (a.glyph) { tile.style.background = a.color; tile.innerHTML = svg(a.glyph); }
      else {
        tile.appendChild(el('b', '', a.name[0]));
        const img = el('img');
        tile.appendChild(img);
        eden.icon(a.host).then((src) => {
          if (!src) return;
          img.onload = () => {
            // A full square picture fills the tile; a small one sits in the middle of its own colour.
            const full = img.naturalWidth >= 120;
            if (!full) img.classList.add('small');
            img.classList.add('on');
            tile.querySelector('b').style.opacity = 0;
            tile.style.background = edgeColour(img) || 'var(--surface-2)';
          };
          img.src = src;
        });
      }
      b.appendChild(tile);
      b.appendChild(el('span', '', a.name));
      b.onclick = () => (a.tab ? show(a.tab) : go(a.url));
      apps.appendChild(b);
    });
    const links = $('links');
    links.textContent = '';
    for (const [name, url] of settings.quickLinks || []) {
      const b = el('button', 'link');
      const img = el('img');
      img.alt = '';
      b.appendChild(img);
      b.appendChild(el('span', '', name));
      try { eden.icon(new URL(url).hostname).then((src) => { if (src) img.src = src; else img.style.visibility = 'hidden'; }); } catch (e) { /* a bad link */ }
      b.onclick = () => go(url);
      links.appendChild(b);
    }
    $('foot').textContent = footText();
    copiesState = await eden.copies();
    paintShelf();
  }

  function footText() {
    const parts = [];
    if (settings.language !== 'OFF') parts.push('Cursing muted');
    if (settings.nudity !== 'OFF') parts.push('nudity ' + (settings.nudityAction === 'SKIP' ? 'skipped' : 'hidden'));
    if (settings.blockAdult) parts.push('adult sites blocked');
    return parts.length ? parts.join(' · ') : 'Filters are off';
  }

  // The colour at an icon's edges, to fill its tile around it.
  function edgeColour(img) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 16;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0, 16, 16);
      const d = x.getImageData(0, 0, 16, 16).data;
      let r = 0, g = 0, b = 0, n = 0, clear = 0;
      for (const [px, py] of [[0, 0], [15, 0], [0, 15], [15, 15], [8, 0], [8, 15], [0, 8], [15, 8]]) {
        const i = (py * 16 + px) * 4;
        if (d[i + 3] < 200) { clear++; continue; }
        r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
      }
      if (clear > 2 || !n) return '';
      return 'rgb(' + Math.round(r / n) + ',' + Math.round(g / n) + ',' + Math.round(b / n) + ')';
    } catch (e) { return ''; }
  }

  // ---- Settings ----

  const SECTIONS = [
    ['language', 'Language', 'mute', '#3d7df0'],
    ['nudity', 'Nudity', 'eye', '#8a5cf0'],
    ['browser', 'Browser', 'globe', '#2e8fd6'],
    ['services', 'Services', 'play', '#e0524a'],
    ['superclean', 'Superclean', 'sparkle', '#1fa36b'],
    ['lock', 'PIN lock', 'lock', '#4b5563'],
    ['report', 'Filter report', 'list', '#1fa36b'],
    ['about', 'About', 'info', '#6b7280'],
  ];

  function summary(id) {
    if (id === 'language') return LEVEL_NAMES[LEVELS.indexOf(settings.language)];
    if (id === 'nudity') return settings.nudity === 'OFF' ? 'Off' : LEVEL_NAMES[LEVELS.indexOf(settings.nudity)];
    if (id === 'lock') return settings.pin ? 'On' : 'Off';
    if (id === 'services') return String((settings.services || []).length);
    if (id === 'superclean') return settings.hasKey ? '' : 'Add a key';
    return '';
  }

  async function renderSettings() {
    settings = await eden.settings();
    const side = $('side');
    const panel = $('panel');
    if (settings.pin && !unlocked) {
      side.style.display = 'none';
      panel.textContent = '';
      const box = el('div', 'pin');
      box.appendChild(el('h2', '', 'Settings are locked'));
      const input = el('input', 'field');
      input.type = 'password';
      input.inputMode = 'numeric';
      input.placeholder = 'PIN';
      box.appendChild(input);
      const b = el('button', 'btn', 'Unlock');
      const tryPin = async () => { if (await eden.checkPin(input.value)) { unlocked = true; renderSettings(); } else { input.value = ''; toast('That PIN is not right'); } };
      b.onclick = tryPin;
      input.onkeydown = (e) => { if (e.key === 'Enter') tryPin(); };
      box.appendChild(b);
      panel.appendChild(box);
      setTimeout(() => input.focus(), 50);
      return;
    }
    side.style.display = '';
    side.textContent = '';
    side.appendChild(el('h1', '', 'Settings'));
    for (const [id, name, icon, colour] of SECTIONS) {
      const b = el('button', 'entry' + (id === section ? ' on' : ''));
      const badge = el('span', 'badge');
      badge.style.background = colour;
      badge.innerHTML = svg(icon);
      b.appendChild(badge);
      b.appendChild(el('span', '', name));
      const s = summary(id);
      if (s) b.appendChild(el('small', '', s));
      b.onclick = () => { section = id; renderSettings(); };
      side.appendChild(b);
    }
    panel.textContent = '';
    const body = el('div');
    panel.appendChild(body);
    await ({ language, nudity, browser, services, superclean: supercleanSettings, lock, report, about })[section](body);
  }

  async function language(body) {
    body.appendChild(el('h2', '', 'Language'));
    const note = el('p', 'lead', languageText(settings.language));
    body.appendChild(note);
    body.appendChild(card(line('', seg(LEVEL_NAMES, LEVELS.indexOf(settings.language), async (i) => {
      await save({ language: LEVELS[i] }); note.textContent = languageText(LEVELS[i]); renderWords();
    })), switchLine('Blasphemy', settings.blasphemy, async (on) => { await save({ blasphemy: on }); renderWords(); })));
    body.lastChild.firstChild.classList.add('wide');

    body.appendChild(el('div', 'group', 'Words'));
    const words = el('div', 'card words');
    body.appendChild(words);
    const reset = el('p', 'note');
    body.appendChild(reset);
    async function renderWords() {
      const list = await eden.words();
      const muted = await eden.wordsMuted();
      words.textContent = '';
      for (const w of list) {
        words.appendChild(switchLine(w.label, muted[w.id], async (on) => {
          await save({ wordChoices: { ...settings.wordChoices, [w.id]: on } });
          paintReset();
        }));
      }
      paintReset();
    }
    function paintReset() {
      reset.textContent = '';
      if (!Object.keys(settings.wordChoices || {}).length) { reset.textContent = 'Set by the level above. Switch any word on or off.'; return; }
      const a = el('a', '', 'Go back to the level’s choices');
      a.href = '#';
      a.style.color = 'var(--green)';
      a.onclick = async (e) => { e.preventDefault(); await save({ wordChoices: {} }); renderWords(); };
      reset.appendChild(a);
    }
    renderWords();

    body.appendChild(el('div', 'group', 'Your own words'));
    const extra = el('textarea');
    extra.rows = 2;
    extra.placeholder = 'Extra words to mute, separated by commas';
    extra.value = (settings.customWords || []).join(', ');
    extra.onchange = () => save({ customWords: splitWords(extra.value) });
    const allow = el('textarea');
    allow.rows = 2;
    allow.placeholder = 'Words to allow, separated by commas';
    allow.value = (settings.allowedWords || []).join(', ');
    allow.onchange = () => save({ allowedWords: splitWords(allow.value) });
    body.appendChild(extra);
    body.appendChild(el('div', '', ' '));
    body.appendChild(allow);

    body.appendChild(el('div', 'group', 'Captions'));
    body.appendChild(card(
      switchLine('Show captions', settings.showCaptions, (on) => save({ showCaptions: on })),
      switchLine('No captions, no sound', settings.silentWithoutCaptions, (on) => save({ silentWithoutCaptions: on }))));
    body.appendChild(el('p', 'note', 'Cursing is found from captions, including words they blank out. A video without them can play silent.'));
  }

  function splitWords(text) { return text.split(/[,\n]/).map((w) => w.trim().toLowerCase()).filter((w) => w); }

  function languageText(level) {
    return { OFF: 'Nothing is muted.', LOW: 'Mutes the strongest profanity.', MEDIUM: 'Mutes strong profanity and common swearing.',
      HIGH: 'Also mutes mild words such as damn and hell.' }[level];
  }

  function nudityText(level) {
    return { OFF: 'Nothing is hidden.', LOW: 'Hides explicit nudity.', MEDIUM: 'Hides explicit nudity, bare breasts and bare buttocks.',
      HIGH: 'Also hides swimwear, underwear and shirtless scenes.' }[level];
  }

  async function nudity(body) {
    body.appendChild(el('h2', '', 'Nudity'));
    const note = el('p', 'lead', nudityText(settings.nudity));
    body.appendChild(note);
    const level = line('', seg(LEVEL_NAMES, LEVELS.indexOf(settings.nudity), async (i) => { await save({ nudity: LEVELS[i] }); note.textContent = nudityText(LEVELS[i]); }));
    level.classList.add('wide');
    body.appendChild(card(level,
      line('When found', seg(['Hide', 'Skip'], settings.nudityAction === 'SKIP' ? 1 : 0, (i) => save({ nudityAction: i ? 'SKIP' : 'BLUR' }))),
      line('Hidden pictures', seg(['Blurred', 'Black'], settings.hideStyle === 'black' ? 1 : 0, (i) => save({ hideStyle: i ? 'black' : 'blur' }))),
      switchLine('Pictures on web pages', settings.checkPictures !== false, (on) => save({ checkPictures: on }),
        'Photos stay blurred until checked; those with nudity stay blurred')));
    const status = await eden.model();
    body.appendChild(el('div', 'group', 'Detection'));
    const getIt = el('button', 'btn', status === 'failed' ? 'Try again' : 'Set up');
    getIt.onclick = async () => { getIt.textContent = 'Setting up…'; await eden.getModel(); renderSettings(); };
    body.appendChild(card(
      line('Detection', status === 'ready' ? 'Ready' : status === 'downloading' ? 'Setting up…' : getIt,
        status === 'ready' ? '' : 'Downloads once, about 11 MB'),
      line('Test the blur', (() => { const b = el('button', 'btn quiet', 'Start'); b.onclick = () => { eden.testBlur(); toast('For two minutes, faces are hidden too. Play any video with people in it.'); }; return b; })(),
        'Faces count as nudity for two minutes')));
    body.appendChild(el('p', 'note', 'The paid services lock their picture, so on them only cursing can be filtered.'));
  }

  async function browser(body) {
    body.appendChild(el('h2', '', 'Browser'));
    body.appendChild(el('p', 'lead', 'Searches always use safe search.'));
    const engines = [['google', 'Google'], ['duckduckgo', 'DuckDuckGo'], ['bing', 'Bing']];
    const search = line('Search with', seg(engines.map((e) => e[1]), Math.max(0, engines.findIndex((e) => e[0] === settings.searchEngine)),
      (i) => save({ searchEngine: engines[i][0] })));
    body.appendChild(card(search));
    body.appendChild(el('div', 'group', 'Block'));
    body.appendChild(card(
      switchLine('Adult websites', settings.blockAdult, (on) => save({ blockAdult: on })),
      switchLine('Twitter, Reddit and Instagram', settings.blockSocial, (on) => save({ blockSocial: on })),
      switchLine('Pop-ups and redirects', settings.blockPopups, (on) => save({ blockPopups: on }))));
    body.appendChild(el('p', 'note', 'Set a PIN to keep these on.'));
  }

  async function services(body) {
    body.appendChild(el('h2', '', 'Services'));
    body.appendChild(el('p', 'lead', 'Shown on Home. Sign in on each service’s own page.'));
    const list = await eden.services();
    const grid = el('div', 'card services');
    for (const s of list) {
      grid.appendChild(switchLine(s.name, (settings.services || []).includes(s.id), (on) => {
        const now = new Set(settings.services || []);
        if (on) now.add(s.id); else now.delete(s.id);
        save({ services: list.filter((x) => now.has(x.id)).map((x) => x.id) });
      }));
    }
    body.appendChild(grid);
  }

  async function lock(body) {
    body.appendChild(el('h2', '', 'PIN lock'));
    body.appendChild(el('p', 'lead', 'Settings ask for the PIN before opening.'));
    const input = el('input', 'field');
    input.type = 'password';
    input.inputMode = 'numeric';
    input.placeholder = settings.pin ? 'New PIN' : 'At least four digits';
    const saveIt = el('button', 'btn', settings.pin ? 'Change PIN' : 'Set PIN');
    saveIt.onclick = async () => {
      if (!/^\d{4,8}$/.test(input.value)) { toast('Use four to eight digits'); return; }
      await save({ pin: input.value });
      unlocked = true;
      toast('Settings are locked with your PIN');
      renderSettings();
    };
    const row = el('div');
    row.style.cssText = 'display:flex;gap:10px;align-items:center';
    input.style.maxWidth = '220px';
    row.appendChild(input);
    row.appendChild(saveIt);
    if (settings.pin) {
      const off = el('button', 'btn danger', 'Remove PIN');
      off.onclick = async () => { await save({ pin: '' }); toast('PIN removed'); renderSettings(); };
      row.appendChild(off);
    }
    body.appendChild(row);
  }

  async function report(body) {
    body.appendChild(el('h2', '', 'Filter report'));
    body.appendChild(el('p', 'lead', 'What the filters did lately.'));
    const pre = el('pre', 'report', (await eden.report()) || 'Nothing yet. Play a video.');
    body.appendChild(card(pre));
    pre.scrollTop = pre.scrollHeight;
    const row = el('div');
    row.style.cssText = 'display:flex;gap:10px;margin-top:12px';
    const copy = el('button', 'btn quiet', 'Copy');
    copy.onclick = async () => { await navigator.clipboard.writeText(pre.textContent); toast('Report copied'); };
    const clear = el('button', 'btn quiet', 'Clear');
    clear.onclick = async () => { await eden.clearReport(); renderSettings(); };
    const again = el('button', 'btn quiet', 'Refresh');
    again.onclick = () => renderSettings();
    row.append(copy, again, clear);
    body.appendChild(row);
  }

  async function about(body) {
    const info = await eden.about();
    body.appendChild(el('h2', '', 'About'));
    body.appendChild(card(
      line('Version', info.version),
      line('Protected video', { ready: 'Ready', 'getting ready': 'Getting ready…', 'not available': 'Not available', 'not needed': 'Not included' }[info.widevine] || info.widevine,
        'What paid services need to play')));
    body.appendChild(el('p', 'note', 'edenOS for your computer. The same filters as the phone app.'));
  }

  // ---- Dialogs ----

  function openModal(build) {
    const box = $('sheetBox');
    box.textContent = '';
    build(box);
    $('modal').classList.add('on');
  }
  function closeModal() { $('modal').classList.remove('on'); }
  $('modal').onclick = (e) => { if (e.target === $('modal')) closeModal(); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('modal').classList.contains('on')) closeModal(); });

  function buttons(box, list) {
    const row = el('div', 'foot-buttons');
    for (const [label, cls, fn] of list) {
      const b = el('button', 'btn' + (cls ? ' ' + cls : ''), label);
      b.onclick = fn;
      row.appendChild(b);
    }
    box.appendChild(row);
  }

  function message(title, text) {
    openModal((box) => {
      box.appendChild(el('h3', '', title));
      box.appendChild(el('p', '', text));
      buttons(box, [['OK', '', closeModal]]);
    });
  }

  function tickLine(name, detail, on, onChange) {
    const row = el('label', 'tick');
    const n = el('div', 'name', name);
    if (detail) n.appendChild(el('small', '', detail));
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !!on;
    box.onchange = () => onChange(box.checked);
    row.append(n, box);
    return row;
  }

  // ---- Your scrubbed movies ----

  let copiesState = { copies: [], job: null, failure: null };

  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s';
  }

  function paintShelf() {
    const shelf = $('shelf');
    if (!shelf) return;
    shelf.textContent = '';
    const c = copiesState || {};
    if (c.job) shelf.appendChild(makingCard(c.job));
    if (c.failure && !c.job) shelf.appendChild(failedCard(c.failure));
    for (const d of c.drafts || []) shelf.appendChild(draftCard(d));
    for (const copy of c.copies || []) shelf.appendChild(copyCard(copy));
    if (!shelf.children.length) {
      shelf.appendChild(el('div', 'empty', 'Clean copies you make show here. Play a video on a website, then press Superclean in the bar.'));
    }
  }

  function makingCard(job) {
    const card = el('div', 'movie making');
    const poster = el('div', 'poster');
    poster.innerHTML = svg('sparkle');
    const info = el('div', 'info');
    info.appendChild(el('b', '', job.title));
    info.appendChild(el('small', '', job.step + (job.percent >= 0 ? ' · ' + job.percent + '%' : '')));
    const track = el('div', 'bar-track');
    const fill = el('div', 'bar-fill' + (job.percent < 0 ? ' unknown' : ''));
    fill.style.width = Math.max(0, job.percent) + '%';
    track.appendChild(fill);
    info.appendChild(track);
    if (job.detail) info.appendChild(el('small', '', job.detail));
    const age = el('div', 'age');
    age.dataset.moved = job.movedAt;
    paintAge(age);
    info.appendChild(age);
    const stop = el('button', 'btn danger', 'Stop');
    stop.style.cssText = 'padding:0;height:28px;margin-top:4px';
    stop.onclick = () => openModal((box) => {
      box.appendChild(el('h3', '', 'Stop making this copy?'));
      box.appendChild(el('p', '', 'What was downloaded is kept for two days, so starting it again carries on from there.'));
      buttons(box, [['Keep going', 'quiet', closeModal], ['Stop', 'danger', () => { closeModal(); eden.copyStop(); }]]);
    });
    info.appendChild(stop);
    card.append(poster, info);
    return card;
  }

  function paintAge(age) {
    const since = Date.now() - Number(age.dataset.moved || Date.now());
    age.textContent = 'Last moved ' + ago(since) + ' ago';
    age.classList.toggle('stall', since > 90000);
    if (since > 90000) age.textContent += ' · it may be stuck; it keeps trying';
  }
  setInterval(() => document.querySelectorAll('.age[data-moved]').forEach(paintAge), 1000);

  function failedCard(f) {
    const card = el('div', 'movie failed');
    const poster = el('div', 'poster');
    poster.innerHTML = svg('info');
    const info = el('div', 'info');
    info.appendChild(el('b', '', 'Not made: ' + f.title));
    info.appendChild(el('small', '', f.why));
    const again = el('button', 'btn', 'Try again');
    again.style.marginTop = '10px';
    again.onclick = async () => { await eden.copyRetry(); };
    info.appendChild(again);
    card.append(poster, info);
    return card;
  }

  function copyCard(copy) {
    const card = el('button', 'movie');
    const poster = el('div', 'poster');
    poster.innerHTML = svg('film');
    eden.copyCover(copy.id).then((src) => { if (src) { poster.innerHTML = ''; poster.style.backgroundImage = 'url(' + src + ')'; } });
    if (copy.superclean) card.appendChild(el('span', 'tagline', 'Supercleaned'));
    const info = el('div', 'info');
    info.appendChild(el('b', '', copy.title));
    info.appendChild(el('small', '', copy.count || copy.summary));
    info.appendChild(el('small', '', new Date(copy.madeAt).toLocaleDateString() + ' · ' + copy.sizeText));
    card.append(poster, info);
    card.onclick = () => copyDetails(copy);
    return card;
  }

  function copyDetails(copy) {
    openModal((box) => {
      box.appendChild(el('h3', '', copy.title));
      box.appendChild(el('p', '', copy.summary));
      box.appendChild(card(
        line('Play', null, 'Opens in your video player', () => { closeModal(); eden.copyPlay(copy.id); }),
        line('Send to TV', null, 'Plays on a smart TV on your home network', () => sendToTv(copy)),
        line('What was taken out', copy.count, 'Read before watching', () => removedList(copy)),
        line('Show in folder', null, 'Where the file is on this computer', () => { closeModal(); eden.copyShow(copy.id); }),
        line('Superclean again', null, 'Pick differently and make it again', async () => {
          const source = await eden.copyAgain(copy.id);
          closeModal();
          if (source) openSuperclean({ ...source, superclean: undefined });
        })));
      buttons(box, [['Delete', 'danger', () => {
        box.textContent = '';
        box.appendChild(el('h3', '', 'Delete this copy?'));
        box.appendChild(el('p', '', copy.title + ' will be deleted from this computer.'));
        buttons(box, [['Keep it', 'quiet', closeModal], ['Delete', 'danger', async () => { closeModal(); await eden.copyRemove(copy.id); }]]);
      }], ['Close', 'quiet', closeModal]]);
    });
  }

  // ---- Send to TV ----

  async function sendToTv(copy) {
    openModal((box) => {
      box.appendChild(el('h3', '', 'Send to TV'));
      const row = el('div', 'loading');
      row.append(el('div', 'spinner'), el('span', '', 'Looking for TVs on your home network…'));
      box.appendChild(row);
    });
    const found = await eden.tvFind();
    openModal((box) => {
      box.appendChild(el('h3', '', 'Send to TV'));
      if (!found.length) {
        box.appendChild(el('p', '', 'No TV that can play a video from this computer was found. Check that the TV is on and on the same Wi-Fi as this computer. ' +
          'Samsung, LG, Sony and most other smart TVs work; Roku and Fire TV do not take videos this way.'));
        buttons(box, [['Close', 'quiet', closeModal], ['Look again', '', () => sendToTv(copy)]]);
        return;
      }
      box.appendChild(el('p', '', copy.title));
      box.appendChild(card(...found.map((tv) => line(tv.name, null, tv.host, async () => {
        box.textContent = '';
        box.appendChild(el('h3', '', 'Sending to ' + tv.name + '…'));
        const answer = await eden.tvPlay(copy.id, tv);
        if (answer.error) { message('The TV did not play it', answer.error); return; }
        playingOnTv(copy, tv);
      }))));
      buttons(box, [['Close', 'quiet', closeModal]]);
    });
  }

  function playingOnTv(copy, tv) {
    let paused = false;
    const startedAt = Date.now();
    openModal((box) => {
      box.appendChild(el('h3', '', 'Playing on ' + tv.name));
      box.appendChild(el('p', '', copy.title));
      const status = el('p', 'note', 'Starting…');
      box.appendChild(status);
      const pause = el('button', 'btn quiet', 'Pause');
      pause.onclick = async () => { const r = await eden.tvControl(paused ? 'resume' : 'pause'); if (r.error) toast(r.error); else { paused = !paused; pause.textContent = paused ? 'Play' : 'Pause'; } };
      const stop = el('button', 'btn danger', 'Stop');
      stop.onclick = async () => { clearInterval(timer); await eden.tvControl('stop'); closeModal(); };
      const hide = el('button', 'btn', 'Close');
      hide.onclick = () => { clearInterval(timer); closeModal(); toast('Still playing on ' + tv.name + '. Keep edenOS open until it ends.'); };
      const row = el('div', 'foot-buttons');
      row.append(pause, stop, hide);
      box.appendChild(row);
      const timer = setInterval(async () => {
        if (!$('modal').classList.contains('on')) { clearInterval(timer); return; }
        const s = await eden.tvState();
        if (!s) { status.textContent = 'Stopped.'; clearInterval(timer); return; }
        if (!s.fetched && Date.now() - startedAt > 15000) {
          status.textContent = 'The TV has not asked for the video yet. If your computer asked whether edenOS may use the network, choose Allow ' +
            '(private networks). Check that the TV and this computer are on the same Wi-Fi.';
          status.style.color = 'var(--amber)';
        } else if (s.position != null) {
          status.textContent = (paused ? 'Paused at ' : 'At ') + stamp(s.position) + ' of ' + stamp(copy.durationMs) + '. Keep edenOS open while it plays.';
          status.style.color = '';
        }
      }, 2000);
    });
  }

  function stamp(ms) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    return (h ? h + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') : Math.floor(s / 60)) + ':' + String(s % 60).padStart(2, '0');
  }

  async function removedList(copy) {
    const items = await eden.copyRemoved(copy.id);
    openModal((box) => {
      box.appendChild(el('h3', '', 'What was taken out'));
      box.appendChild(el('p', '', copy.title + ' · ' + (copy.count || 'Nothing was taken out')));
      let showWords = false;
      const list = el('div', 'card');
      const paint = () => {
        list.textContent = '';
        const shown = items.filter((i) => showWords || i.kind === 'SCENE');
        if (!shown.length) list.appendChild(el('div', 'empty', showWords ? 'Nothing.' : 'No scenes were taken out.'));
        for (const i of shown) {
          const row = el('div', 'removed-item');
          row.appendChild(el('time', '', stamp(i.at)));
          const what = el('div', 'what', i.kind === 'WORD' ? '“' + i.what + '”' : i.what);
          if (i.detail) what.appendChild(el('small', '', i.detail));
          row.appendChild(what);
          row.appendChild(el('em', '', ({ CUT: 'cut', BLURRED: 'blurred', MUTED: 'muted' })[i.done] + (i.len > 0 && i.kind === 'SCENE' ? ' ' + Math.max(1, Math.round(i.len / 1000)) + ' s' : '')));
          list.appendChild(row);
        }
      };
      paint();
      const words = items.filter((i) => i.kind !== 'SCENE').length;
      if (words) box.appendChild(card(switchLine('Show the words', false, (on) => { showWords = on; paint(); }, words + (words === 1 ? ' word or line muted' : ' words and lines muted'))));
      box.appendChild(list);
      buttons(box, [['Close', 'quiet', closeModal]]);
    });
  }

  // ---- Superclean: picking what goes, before anything starts ----

  let lists = null;
  async function supercleanLists() { if (!lists) lists = await eden.superclean(); return lists; }

  let pick = null; // { source, remove: Set, cut, guide, guideError, loading, ticked: Set }

  async function openSuperclean(source) {
    settings = await eden.settings();
    if (!settings.hasKey) {
      openModal((box) => {
        box.appendChild(el('h3', '', 'Superclean needs a Claude key'));
        box.appendChild(el('p', '', 'Add your key in Settings › Superclean. It stays on this computer and is sent only to Anthropic.'));
        buttons(box, [['Cancel', 'quiet', closeModal], ['Open Settings', '', () => { closeModal(); section = 'superclean'; show('settings'); }]]);
      });
      return;
    }
    const L = await supercleanLists();
    pick = { source, remove: new Set(settings.supercleanChoices || L.defaults), cut: !!settings.supercleanCut, guide: null, guideError: null, loading: true, ticked: new Set() };
    show('superclean');
    renderPick();
    lookUpGuide(false);
  }

  async function lookUpGuide(fresh) {
    const mine = pick;
    mine.loading = true; mine.guideError = null;
    renderPick();
    const answer = await eden.guide(mine.source.title, mine.source.referrer || mine.source.key || '', fresh);
    if (pick !== mine) return;
    mine.loading = false;
    if (answer.error) mine.guideError = answer.error; else mine.guide = answer.guide;
    renderPick();
  }

  const TONES = { severe: '#E5484D', moderate: '#F08C2E', mild: '#2FA36B' };

  async function renderPick() {
    const L = await supercleanLists();
    const root = $('superclean');
    const scroll = root.scrollTop;
    root.textContent = '';
    if (!pick) return;
    const body = el('div');
    root.appendChild(body);
    body.appendChild(el('h1', '', 'Superclean'));
    body.appendChild(el('div', 'title', pick.source.title));

    // Language.
    body.appendChild(el('div', 'group', 'Language'));
    const lang = el('div', 'card');
    for (const id of L.language) {
      const c = L.choices.find((x) => x.id === id);
      lang.appendChild(tickLine(c.name, c.detail, pick.remove.has(id), (on) => { if (on) pick.remove.add(id); else pick.remove.delete(id); }));
    }
    body.appendChild(lang);
    body.appendChild(el('p', 'note', 'Muted from the captions.'));

    // The Parents Guide.
    body.appendChild(el('div', 'group', 'IMDb Parents Guide'));
    if (pick.loading) {
      const c = el('div', 'card');
      const row = el('div', 'loading');
      row.append(el('div', 'spinner'), el('span', '', 'Claude is finding and reading the Parents Guide…'));
      c.appendChild(row);
      body.appendChild(c);
      body.appendChild(el('p', 'note', 'About a minute. You can start without it.'));
    } else if (pick.guide && pick.guide.sections.some((x) => x.items.length)) {
      const g = pick.guide;
      body.appendChild(el('p', 'note', 'Found: ' + g.title + (g.year ? ' (' + g.year + ')' : '') + '. Tap each moment you want gone and Claude will look for it. Only the moment itself is blurred.'));
      for (const section of g.sections) {
        const c = el('div', 'card');
        c.style.marginTop = '10px';
        const head = el('div', 'section-head');
        head.appendChild(el('b', '', section.name));
        if (section.severity) {
          const badge = el('span', 'severity', section.severity);
          badge.style.background = TONES[section.severity.toLowerCase()] || '#8E8E93';
          head.appendChild(badge);
        }
        c.appendChild(head);
        if (!section.items.length) { const n = el('div', 'tick'); n.appendChild(el('div', 'name', 'Nothing listed.')); n.style.cursor = 'default'; c.appendChild(n); }
        const boxes = [];
        for (const item of section.items) {
          const id = section.name + ': ' + item;
          const row = tickLine(item, null, pick.ticked.has(id), (on) => { if (on) pick.ticked.add(id); else pick.ticked.delete(id); });
          boxes.push(row.querySelector('input'));
          c.appendChild(row);
        }
        if (section.items.length) c.appendChild(line('Tick all', null, null, () => {
          const all = boxes.every((b) => b.checked);
          boxes.forEach((b) => { b.checked = !all; b.onchange(); });
        }));
        body.appendChild(c);
      }
    } else {
      const c = el('div', 'card');
      c.appendChild(line(pick.guideError ? 'The Parents Guide could not be looked up. ' + pick.guideError
        : 'Claude could not find a Parents Guide for this title. Your other choices still apply.', null));
      c.appendChild(line('Try again', null, null, () => lookUpGuide(true)));
      body.appendChild(c);
    }

    // Always looked for.
    body.appendChild(el('div', 'group', 'Always looked for'));
    const pictures = L.choices.filter((c) => c.pictures && pick.remove.has(c.id));
    body.appendChild(card(
      line('Pictures', pictures.length > 3 ? pictures.length + ' kinds' : pictures.map((c) => c.name).join(', ') || 'None', null,
        () => editChoices('For this title', pick.remove, (ids) => { pick.remove = new Set(ids); renderPick(); })),
      line('Scenes', seg(['Blur', 'Cut out'], pick.cut ? 1 : 0, (i) => { pick.cut = i === 1; }))));
    body.appendChild(el('p', 'note', 'Blur hides only the moment itself; the story carries on. Changes here are for this title only.'));

    const go = el('button', 'btn big', 'Review and Superclean');
    go.onclick = review;
    const back = el('button', 'btn quiet big', 'Back to the video');
    back.onclick = () => { pick = null; show('browse'); };
    const actions = el('div', 'actions');
    actions.append(go, back);
    body.appendChild(actions);
    body.appendChild(el('p', 'note', 'About ' + L.costPerHour + ' an hour of video with ' + (/haiku/.test(settings.claudeModel) ? 'Haiku' : 'Sonnet') +
      ', billed to your Anthropic account. Keeps going in the background.'));
    root.scrollTop = scroll;
  }

  /** The last step before anything goes to Claude: everything about to be taken out, ticked; nothing starts until approved. */
  async function review() {
    const L = await supercleanLists();
    const items = pick.guide ? pick.guide.sections.flatMap((s) => s.items.map((i) => s.name + ': ' + i)).filter((i) => pick.ticked.has(i)) : [];
    if (!pick.remove.size && !items.length) { toast('Pick something for Superclean to take out'); return; }
    const go = (keepIds, keepItems) => {
      if (!keepIds.length && !keepItems.length) { toast('Nothing was left ticked, so Superclean did not start'); return; }
      const source = { ...pick.source, superclean: { remove: keepIds, guide: keepItems, cut: pick.cut } };
      eden.copyStart(source).then((problem) => {
        closeModal();
        if (problem) { message('A copy is being made', problem); return; }
        toast('Supercleaning ' + source.title + '. Follow it on Home.');
        pick = null;
        show('home');
      });
    };
    if (pick.loading) {
      openModal((box) => {
        box.appendChild(el('h3', '', 'Start without the Parents Guide?'));
        box.appendChild(el('p', '', 'Claude is still reading it. Wait a moment to pick moments from it, or start with your other choices.'));
        buttons(box, [['Wait', 'quiet', closeModal], ['Continue without it', '', () => { closeModal(); confirm([]); }]]);
      });
      return;
    }
    confirm(items);
    function confirm(guideItems) {
      const ids = new Map();
      const its = new Map();
      openModal((box) => {
        box.appendChild(el('h3', '', 'Superclean will take out'));
        box.appendChild(el('p', '', 'Everything below will be ' + (pick.cut ? 'cut out' : 'blurred') + ' or muted. Untick anything that should stay, then approve. Nothing is sent to Claude until you do.'));
        if (guideItems.length) {
          box.appendChild(el('div', 'group', 'From the Parents Guide'));
          const c = el('div', 'card');
          for (const i of guideItems) { its.set(i, true); c.appendChild(tickLine(i.slice(i.indexOf(': ') + 2), i.slice(0, i.indexOf(': ')), true, (on) => its.set(i, on))); }
          box.appendChild(c);
        }
        for (const group of L.groups) {
          const chosen = L.choices.filter((c) => c.group === group && pick.remove.has(c.id));
          if (!chosen.length) continue;
          box.appendChild(el('div', 'group', group));
          const c = el('div', 'card');
          for (const ch of chosen) { ids.set(ch.id, true); c.appendChild(tickLine(ch.name, ch.detail, true, (on) => ids.set(ch.id, on))); }
          box.appendChild(c);
        }
        buttons(box, [['Go back', 'quiet', closeModal], ['Approve and start', '', () => go([...ids].filter(([, on]) => on).map(([k]) => k), [...its].filter(([, on]) => on).map(([k]) => k))]]);
      });
    }
  }

  /** The full list of what Superclean can take out, grouped, with ready-made sets to start from. */
  async function editChoices(title, initial, onSave) {
    const L = await supercleanLists();
    const now = new Set(initial);
    openModal((box) => {
      box.appendChild(el('h3', '', title));
      const presets = el('div', 'presets');
      const boxes = new Map();
      const tick = (ids) => { now.clear(); ids.forEach((i) => now.add(i)); boxes.forEach((b, id) => { b.checked = now.has(id); }); };
      for (const [name, ids] of L.presets) { const b = el('button', '', name); b.onclick = () => tick(ids); presets.appendChild(b); }
      const none = el('button', '', 'None');
      none.onclick = () => tick([]);
      presets.appendChild(none);
      box.appendChild(presets);
      for (const group of L.groups) {
        box.appendChild(el('div', 'group', group));
        const c = el('div', 'card');
        for (const ch of L.choices.filter((x) => x.group === group)) {
          const row = tickLine(ch.name, ch.detail, now.has(ch.id), (on) => { if (on) now.add(ch.id); else now.delete(ch.id); });
          boxes.set(ch.id, row.querySelector('input'));
          c.appendChild(row);
        }
        box.appendChild(c);
      }
      buttons(box, [['Cancel', 'quiet', closeModal], ['Save', '', () => { closeModal(); onSave([...now]); }]]);
    });
  }

  // ---- Settings › Superclean ----

  async function supercleanSettings(body) {
    const L = await supercleanLists();
    body.appendChild(el('h2', '', 'Superclean'));
    body.appendChild(el('p', 'lead', 'Claude goes through a movie and takes out what you pick. You get a clean copy to watch in any player.'));

    body.appendChild(el('div', 'group', 'Choices'));
    const chosen = settings.supercleanChoices || L.defaults;
    body.appendChild(card(
      line('What it takes out', chosen.length + ' of ' + L.choices.length, null, () => editChoices('What Superclean takes out', chosen, async (ids) => { await save({ supercleanChoices: ids }); renderSettings(); })),
      line('Scenes', seg(['Blur', 'Cut out'], settings.supercleanCut ? 1 : 0, (i) => save({ supercleanCut: i === 1 }))),
      switchLine('Review before the copy is made', settings.supercleanReview !== false, (on) => save({ supercleanReview: on }),
        'Go through what was found, fix any blur or cut that misses, add your own, then finalize')));
    body.appendChild(el('p', 'note', 'The usual: cursing, real nudity, sex, and severe gore only while it happens. Before each Superclean, the movie’s IMDb Parents Guide is listed so you can pick exactly which moments go.'));

    body.appendChild(el('div', 'group', 'Keep scrubbed movies'));
    const days = [1, 7, 30, 0];
    body.appendChild(card(line('', seg(['1 day', '1 week', '1 month', 'Always'], Math.max(0, days.indexOf(settings.keepCopiesDays)), (i) => save({ keepCopiesDays: days[i] })))));
    body.lastChild.firstChild.classList.add('wide');
    const folderNote = el('p', 'note', 'Then they are deleted to free up space. ');
    const open = el('a', '', 'Open the folder');
    open.href = '#';
    open.style.color = 'var(--green)';
    open.onclick = (e) => { e.preventDefault(); eden.copiesFolder(); };
    folderNote.appendChild(open);
    body.appendChild(folderNote);

    body.appendChild(el('div', 'group', 'Claude'));
    const keyRow = el('div', 'keyrow');
    const input = el('input', 'field');
    input.type = 'password';
    input.placeholder = settings.hasKey ? 'Added. Paste a new key to replace it' : 'Paste your Claude API key (sk-ant-…)';
    const saveKey = el('button', 'btn', 'Save');
    saveKey.onclick = async () => {
      const key = input.value.trim();
      if (!key) { toast('Paste a key first'); return; }
      await eden.setKey(key);
      input.value = '';
      settings = await eden.settings();
      testKey(true);
    };
    keyRow.append(input, saveKey);
    const keyCard = card(keyRow,
      line('Test key', null, 'Checks it in a few seconds', () => testKey(false)),
      line('Model', seg(['Sonnet', 'Haiku'], /haiku/.test(settings.claudeModel) ? 1 : 0, async (i) => { await save({ claudeModel: i ? 'claude-haiku-5-5' : 'claude-sonnet-5-5' }); lists = null; })));
    body.appendChild(keyCard);
    if (settings.hasKey) {
      const remove = el('a', '', 'Remove the key');
      remove.href = '#';
      remove.style.color = 'var(--red)';
      remove.onclick = async (e) => { e.preventDefault(); await eden.setKey(''); toast('Key removed'); renderSettings(); };
      const p = el('p', 'note', 'The key stays on this computer and is sent only to Anthropic. ');
      p.appendChild(remove);
      body.appendChild(p);
    } else body.appendChild(el('p', 'note', 'Make one at console.anthropic.com → API Keys. It stays on this computer and is sent only to Anthropic.'));
    const spent = (settings.supercleanSpentCents || 0) / 100;
    body.appendChild(card(line('Spent so far', '$' + spent.toFixed(2), 'Worked out from each Superclean on this computer', () => openModal((box) => {
      box.appendChild(el('h3', '', 'Spent so far'));
      box.appendChild(el('p', '', 'Worked out from each Superclean on this computer. Your real balance is at console.anthropic.com.'));
      buttons(box, [['Close', 'quiet', closeModal], ['Reset', 'danger', async () => { closeModal(); await save({ supercleanSpentCents: 0 }); renderSettings(); }]]);
    }))));
    body.appendChild(el('p', 'note', 'About ' + L.costPerHour + ' an hour of video.'));

    body.appendChild(el('div', 'group', 'From a link'));
    const linkRow = el('div', 'keyrow');
    const link = el('input', 'field');
    link.placeholder = 'A video’s own address (.mp4, or an .m3u8 or .mpd stream)';
    const linkGo = el('button', 'btn', 'Superclean');
    linkGo.onclick = async () => {
      const found = await eden.copyLink(link.value);
      if (found.why) { message('Superclean', found.why); return; }
      openModal((box) => {
        box.appendChild(el('h3', '', 'What is the video called?'));
        box.appendChild(el('p', '', 'Used to find its Parents Guide and to name the clean copy.'));
        const name = el('input', 'field');
        name.value = found.source.title;
        box.appendChild(name);
        const go = () => { found.source.title = name.value.trim() || found.source.title; closeModal(); openSuperclean(found.source); };
        name.onkeydown = (e) => { if (e.key === 'Enter') go(); };
        buttons(box, [['Cancel', 'quiet', closeModal], ['Continue', '', go]]);
        setTimeout(() => name.select(), 50);
      });
    };
    linkRow.append(link, linkGo);
    body.appendChild(card(linkRow));
  }

  async function testKey(justSaved) {
    openModal((box) => {
      box.appendChild(el('h3', '', justSaved ? 'Checking the new key…' : 'Checking the key…'));
      const row = el('div', 'loading');
      row.append(el('div', 'spinner'), el('span', '', 'Asking Claude one tiny question.'));
      box.appendChild(row);
    });
    const r = await eden.testKey('');
    openModal((box) => {
      box.appendChild(el('h3', '', r.ok ? '✓ Key works' : 'Key not working'));
      box.appendChild(el('p', '', r.ok ? 'Claude answered in ' + (r.ms / 1000).toFixed(1) + ' s with ' + (/haiku/.test(r.model) ? 'Haiku' : 'Sonnet') + '. Superclean is ready to use.' : r.problem));
      buttons(box, [['Close', '', () => { closeModal(); renderSettings(); }]]);
    });
  }

  // ---- The YouTube tab: YouTube's videos in edenOS's own layout ----

  let ytQuery = '';
  let ytLoad = 0;
  const STREMIO = 'https://web.stremio.com/';

  $('toYouTube').onclick = () => { show('youtube'); };
  $('toStremio').onclick = () => go(STREMIO);

  // Thumbnails stay blurred until the computer has checked them for nudity, like pictures on web pages.
  let thumbsOn = false;
  const thumbs = new Map(); // address → [img, ...]
  async function checkThumbs() {
    if (!thumbs.size) return;
    const list = [...thumbs.keys()].map((a) => [a, a, 'https://www.youtube.com/']);
    const answers = await eden.picturesAsk(list);
    for (const [address, imgs] of thumbs) {
      const a = answers[address];
      if (a === 'ok' || a === 'hide') {
        thumbs.delete(address);
        for (const img of imgs) {
          if (a === 'ok') img.classList.remove('held');
          else img.parentElement.appendChild(el('div', 'hidden-note', 'Hidden'));
        }
      }
    }
  }
  setInterval(() => { if (mode === 'youtube' && thumbsOn) checkThumbs(); }, 700);

  function videoCard(v) {
    const b = el('div', 'video');
    b.tabIndex = 0;
    const thumb = el('div', 'thumb');
    if (v) {
      const img = el('img');
      const address = 'https://i.ytimg.com/vi/' + v.id + '/mqdefault.jpg';
      if (thumbsOn) {
        img.classList.add('held');
        if (!thumbs.has(address)) thumbs.set(address, []);
        thumbs.get(address).push(img);
      }
      img.src = address;
      img.alt = '';
      thumb.appendChild(img);
      if (v.duration) thumb.appendChild(el('em', '', v.duration));
    }
    b.appendChild(thumb);
    if (!v) { b.classList.add('skeleton'); return b; }
    b.appendChild(el('b', '', v.title));
    b.appendChild(el('small', '', v.channel));
    if (v.meta) b.appendChild(el('small', '', v.meta));
    b.onclick = () => go('https://www.youtube.com/watch?v=' + v.id);
    b.onkeydown = (e) => { if (e.key === 'Enter') b.onclick(); };
    if (v.channelId) {
      const more = el('button', 'more', '⋯');
      more.title = 'More';
      more.onclick = (e) => {
        e.stopPropagation();
        const following = !!(settings.ytFollowing || {})[v.channelId];
        openModal((box) => {
          box.appendChild(el('h3', '', v.channel || 'This channel'));
          box.appendChild(el('p', '', following ? 'You follow this channel here. Its newest videos show on the YouTube tab.'
            : 'Follow it here and its newest videos show on the YouTube tab, without signing in.'));
          buttons(box, [['Close', 'quiet', closeModal], [following ? 'Unfollow' : 'Follow', following ? 'danger' : '', async () => {
            closeModal();
            settings.ytFollowing = await eden.ytFollow(v.channelId, v.channel, !following);
            toast(following ? 'Unfollowed ' + v.channel : 'Following ' + v.channel);
            if (!ytQuery) renderYouTube();
          }]]);
        });
      };
      b.appendChild(more);
    }
    return b;
  }

  /** A titled row of videos that fills in when its list has loaded, and goes away if it cannot be loaded. */
  function shelf(body, title, load, grid, extra) {
    const head = el('div', 'shelf-title', title);
    if (extra) head.appendChild(extra);
    const row = el('div', grid ? 'videos' : 'strip');
    for (let i = 0; i < 4; i++) row.appendChild(videoCard(null));
    body.append(head, row);
    const mine = ytLoad;
    load().then((answer) => {
      if (mine !== ytLoad) return;
      row.textContent = '';
      const videos = (answer && answer.videos) || [];
      if (!videos.length) {
        if (grid) row.appendChild(el('div', 'empty', answer && answer.error ? answer.error : 'Nothing to show.'));
        else { head.remove(); row.remove(); }
        return;
      }
      videos.slice(0, grid ? 40 : 15).forEach((v) => row.appendChild(videoCard(v)));
      checkThumbs();
    });
  }

  async function renderYouTube() {
    ytLoad++;
    thumbs.clear();
    settings = await eden.settings();
    thumbsOn = await eden.picturesOn();
    const root = $('youtube');
    root.textContent = '';
    const body = el('div');
    root.appendChild(body);
    body.appendChild(el('h1', '', 'YouTube'));
    const form = el('form', 'yt-search');
    form.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>';
    const input = el('input');
    input.placeholder = 'Search YouTube';
    input.value = ytQuery;
    form.appendChild(input);
    form.onsubmit = (e) => { e.preventDefault(); ytQuery = input.value.trim(); renderYouTube(); };
    body.appendChild(form);

    if (ytQuery) {
      const clear = el('a', '', 'Clear search');
      clear.onclick = () => { ytQuery = ''; renderYouTube(); };
      shelf(body, 'Results for “' + ytQuery + '”', () => eden.ytSearch(ytQuery), true, clear);
      return;
    }
    if (await eden.ytSignedIn()) {
      shelf(body, 'Subscriptions', () => eden.ytOwn('subscriptions'));
      shelf(body, 'For you', () => eden.ytOwn('home'), true);
      return;
    }
    const sign = card(line('Sign in to YouTube', null, 'Your own feed and subscriptions, here', () => go('https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F')));
    sign.style.cssText = 'max-width:640px;margin-top:16px';
    body.appendChild(sign);
    body.appendChild(el('p', 'note', 'Sign in on Google’s own page and this tab shows your own YouTube. The sign-in stays on this computer, the way a browser keeps it; edenOS never sees your password.'));
    const following = Object.entries(settings.ytFollowing || {});
    if (following.length) {
      shelf(body, 'Following', async () => {
        const lists = await Promise.all(following.map(([id]) => eden.ytChannel(id)));
        const videos = lists.flatMap((l) => (l.videos || []).slice(0, 6)).sort((a, b) => (a.meta < b.meta ? 1 : -1));
        return { videos };
      });
    }
    for (const topic of settings.ytTopics || []) shelf(body, topic, () => eden.ytSearch(topic));
    const edit = el('a', '', 'Change the subjects');
    edit.onclick = () => openModal((box) => {
      box.appendChild(el('h3', '', 'Subjects on the YouTube tab'));
      box.appendChild(el('p', '', 'One a line. Each becomes a row of videos.'));
      const t = el('textarea');
      t.rows = 6;
      t.value = (settings.ytTopics || []).join('\n');
      box.appendChild(t);
      buttons(box, [['Cancel', 'quiet', closeModal], ['Save', '', async () => {
        closeModal();
        await save({ ytTopics: t.value.split('\n').map((x) => x.trim()).filter((x) => x).slice(0, 12) });
        renderYouTube();
      }]]);
    });
    const foot = el('p', 'note', 'Follow a channel with ⋯ on any of its videos and its newest videos appear here. ');
    foot.style.marginTop = '28px';
    edit.style.cssText = 'color:var(--green);cursor:pointer';
    foot.appendChild(edit);
    body.appendChild(foot);
  }

  // ---- The review before a Superclean's copy is written ----

  const ACT_COLOUR = { BLUR: '#E89A2C', CUT: '#D64541', MUTE: '#3D8BFD' };
  const ACT_WORD = { BLUR: 'Blurred', CUT: 'Cut', MUTE: 'Muted' };
  let rv = null; // { id, title, durationMs, edits, selected, preview, showWords, stopAt, dragging }

  function draftCard(d) {
    const c = el('button', 'movie');
    const poster = el('div', 'poster');
    poster.innerHTML = svg('sparkle');
    c.appendChild(poster);
    const tag = el('span', 'tagline', 'Ready to review');
    tag.style.color = '#FFD08A';
    c.appendChild(tag);
    const info = el('div', 'info');
    info.appendChild(el('b', '', d.title));
    info.appendChild(el('small', '', 'Check, fix, then finalize'));
    c.appendChild(info);
    c.onclick = () => openReview(d.id);
    return c;
  }

  const seconds = (ms) => (ms < 10000 ? (ms / 1000).toFixed(1) : Math.round(ms / 1000)) + ' s';
  function stampT(ms, tenths) {
    ms = Math.max(0, ms);
    const s = Math.floor(ms / 1000);
    const base = s >= 3600 ? Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
      : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    return tenths ? base + '.' + Math.floor((ms % 1000) / 100) : base;
  }
  const clampN = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

  async function openReview(id) {
    const d = await eden.draftGet(id);
    if (!d) { toast('This review is no longer here'); return; }
    rv = { ...d, selected: -1, preview: true, showWords: false, stopAt: -1, dragging: false, saveTimer: 0 };
    const first = rv.edits.filter((e) => e.act !== 'MUTE' && !e.checked).sort((a, b) => a.start - b.start)[0];
    show('review');
    buildReview();
    if (first) selectEdit(first.id, false);
  }

  function saveSoon() {
    clearTimeout(rv.saveTimer);
    const mine = rv;
    rv.saveTimer = setTimeout(() => eden.draftSave(mine.id, mine.edits), 250);
  }

  function buildReview() {
    const root = $('review');
    root.textContent = '';
    const page = el('div', 'rv');
    root.appendChild(page);
    const top = el('div', 'rv-top');
    const back = el('button', 'btn quiet', '‹ Back');
    back.onclick = () => { eden.draftSave(rv.id, rv.edits); rv = null; show('home'); };
    const heading = el('div', 'rv-heading');
    heading.appendChild(el('b', '', 'Review before finishing'));
    heading.appendChild(el('small', '', rv.title));
    const moreB = el('button', 'btn quiet', 'Throw away');
    moreB.onclick = () => openModal((box) => {
      box.appendChild(el('h3', '', 'Throw this Superclean away?'));
      box.appendChild(el('p', '', 'The download and everything found are deleted, and no copy is made.'));
      buttons(box, [['Keep it', 'quiet', closeModal], ['Throw away', 'danger', async () => { closeModal(); await eden.draftDrop(rv.id); rv = null; show('home'); }]]);
    });
    const fin = el('button', 'btn', 'Finalize');
    fin.onclick = confirmFinalize;
    top.append(back, heading, moreB, fin);
    page.appendChild(top);

    const grid = el('div', 'rv-grid');
    page.appendChild(grid);
    const left = el('div', 'rv-left');
    const right = el('div', 'rv-right');
    grid.append(left, right);

    // The player, shown as the copy will be, with a chip saying what the copy does here.
    const stage = el('div', 'rv-stage');
    const video = el('video');
    video.id = 'rvVideo';
    video.src = 'eden://app/__draft/' + rv.id + '.mp4';
    video.preload = 'auto';
    video.onclick = () => (video.paused ? (rv.stopAt = -1, video.play()) : video.pause());
    const chip = el('div', 'rv-chip');
    chip.id = 'rvChip';
    stage.append(video, chip);
    left.appendChild(stage);

    const controls = el('div', 'rv-controls');
    const step = (label, by) => { const b = el('button', 'btn quiet', label); b.onclick = () => { video.pause(); video.currentTime = clampN(video.currentTime + by, 0, rv.durationMs / 1000); }; return b; };
    const play = el('button', 'btn', '▶');
    play.id = 'rvPlay';
    play.onclick = () => (video.paused ? (rv.stopAt = -1, video.play()) : video.pause());
    const clock = el('span', 'rv-clock');
    clock.id = 'rvClock';
    controls.append(step('−5s', -5), step('−0.1', -0.1), play, step('+0.1', 0.1), step('+5s', 5), clock);
    left.appendChild(controls);

    const overview = el('canvas', 'rv-overview');
    overview.id = 'rvOverview';
    left.appendChild(overview);
    overviewEvents(overview, video);

    const modes = el('div', 'rv-modes');
    modes.id = 'rvModes';
    left.appendChild(modes);
    paintModes();

    const editor = el('div', 'card rv-editor');
    editor.id = 'rvEditor';
    left.appendChild(editor);

    const adds = el('div', 'rv-adds');
    for (const [label, act] of [['+ Blur here', 'BLUR'], ['+ Cut here', 'CUT'], ['+ Mute here', 'MUTE']]) {
      const b = el('button', 'btn quiet', label);
      b.style.color = ACT_COLOUR[act];
      b.onclick = () => addEdit(act);
      adds.appendChild(b);
    }
    left.appendChild(adds);

    right.appendChild(el('div', 'rv-counts'));
    const list = el('div', 'card rv-list');
    list.id = 'rvList';
    right.appendChild(list);

    video.addEventListener('play', () => { play.textContent = '❚❚'; });
    video.addEventListener('pause', () => { play.textContent = '▶'; });
    requestAnimationFrame(reviewTick);
    paintList();
    paintEditor();
  }

  function paintModes() {
    const box = $('rvModes');
    if (!box) return;
    box.textContent = '';
    box.appendChild(seg(['As the copy will be', 'Show everything'], rv.preview ? 0 : 1, (i) => {
      if (i === 1 && rv.preview) {
        openModal((m) => {
          m.appendChild(el('h3', '', 'Show everything?'));
          m.appendChild(el('p', '', 'The video plays as it is, with nothing blurred, cut or muted, so you can see exactly where each moment starts and ends. What will be taken out is marked on the video.'));
          buttons(m, [['Cancel', 'quiet', () => { closeModal(); paintModes(); }], ['Show everything', '', () => { closeModal(); rv.preview = false; paintModes(); }]]);
        });
        return;
      }
      rv.preview = i === 0;
    }));
  }

  function selectedEdit() { return rv && rv.edits.find((e) => e.id === rv.selected); }

  function selectEdit(id, seek) {
    rv.selected = id;
    const e = selectedEdit();
    if (e) {
      frameZoom(e);
      if (seek) {
        rv.preview = true;
        paintModes();
        rv.stopAt = e.end + 1500;
        const v = $('rvVideo');
        v.currentTime = Math.max(0, e.start - 2000) / 1000;
        v.play();
      }
    }
    paintEditor();
    paintList();
  }

  function paintList() {
    const list = $('rvList');
    if (!list) return;
    list.textContent = '';
    const scenes = rv.edits.filter((e) => e.act !== 'MUTE');
    const unchecked = scenes.filter((e) => !e.checked).length;
    const words = rv.edits.length - scenes.length;
    document.querySelector('.rv-counts').textContent = scenes.length + (scenes.length === 1 ? ' scene' : ' scenes') +
      (unchecked ? ' · ' + unchecked + ' not checked yet' : ' · all checked') + ' · ' + words + (words === 1 ? ' word' : ' words') + ' muted';
    const shown = rv.edits.filter((e) => rv.showWords || e.act !== 'MUTE').sort((a, b) => a.start - b.start);
    if (!shown.length) list.appendChild(el('div', 'empty', 'Nothing is being taken out here. Add a blur or cut where you want one.'));
    for (const e of shown) {
      const row = el('button', 'rv-row' + (e.id === rv.selected ? ' on' : ''));
      row.appendChild(el('time', '', stampT(e.start)));
      const mid = el('div', 'rv-what');
      const head = el('div');
      const badge = el('span', 'rv-badge', ACT_WORD[e.act]);
      badge.style.background = ACT_COLOUR[e.act];
      head.append(badge, el('b', '', e.act === 'MUTE' ? '“' + e.what + '”' : e.what));
      mid.appendChild(head);
      mid.appendChild(el('small', '', [e.detail, seconds(e.end - e.start) + (e.source ? ' · ' + e.source : '')].filter((x) => x).join(' · ')));
      row.appendChild(mid);
      const tick = el('span', 'rv-tick' + (e.checked ? ' done' : ''), '✓');
      row.appendChild(tick);
      row.onclick = () => selectEdit(e.id, true);
      list.appendChild(row);
    }
    const toggle = el('button', 'rv-row rv-more', rv.showWords ? 'Hide the muted words' : 'Show the muted words (' + words + ')');
    toggle.onclick = () => { rv.showWords = !rv.showWords; paintList(); };
    list.appendChild(toggle);
  }

  function paintEditor() {
    const box = $('rvEditor');
    if (!box) return;
    const e = selectedEdit();
    box.style.display = e ? '' : 'none';
    if (!e) return;
    box.textContent = '';
    const head = el('div', 'rv-edit-head');
    const badge = el('span', 'rv-badge', ACT_WORD[e.act]);
    badge.style.background = ACT_COLOUR[e.act];
    head.append(badge, el('b', '', e.act === 'MUTE' ? '“' + e.what + '”' : e.what));
    box.appendChild(head);
    if (e.detail) box.appendChild(el('p', 'note', e.detail));
    const zoom = el('canvas', 'rv-zoom');
    zoom.id = 'rvZoom';
    box.appendChild(zoom);
    zoomEvents(zoom);
    box.appendChild(el('p', 'note', 'From ' + stampT(e.start, true) + ' to ' + stampT(e.end, true) + ' · ' + seconds(e.end - e.start) +
      '. Drag the edges, or the middle to move it. Or pause on the right frame and use Start here or End here.'));
    const row1 = el('div', 'rv-buttons');
    const btn = (label, cls, fn) => { const b = el('button', 'btn ' + (cls || 'quiet'), label); b.onclick = fn; return b; };
    const v = $('rvVideo');
    row1.append(
      btn('Start here', '', () => changeEdit({ ...e, start: clampN(Math.round(v.currentTime * 1000), 0, e.end - 200) })),
      btn('End here', '', () => changeEdit({ ...e, end: clampN(Math.round(v.currentTime * 1000), e.start + 200, rv.durationMs) })),
      btn('Play it', '', () => { rv.stopAt = e.end + 1500; v.currentTime = Math.max(0, e.start - 2000) / 1000; v.play(); }));
    box.appendChild(row1);
    const row2 = el('div', 'rv-buttons');
    if (e.act !== 'MUTE') row2.appendChild(btn(e.act === 'BLUR' ? 'Cut it instead' : 'Blur it instead', 'quiet', () => changeEdit({ ...e, act: e.act === 'BLUR' ? 'CUT' : 'BLUR' })));
    row2.appendChild(btn('Keep it in', 'quiet', () => keepIn(e)));
    row2.appendChild(btn(e.checked ? '✓ Checked' : '✓ Looks right', e.checked ? 'quiet' : '', () => looksRight(e)));
    box.appendChild(row2);
  }

  function changeEdit(e, quiet) {
    const i = rv.edits.findIndex((x) => x.id === e.id);
    if (i < 0) return;
    rv.edits[i] = e;
    if (!quiet) { saveSoon(); paintEditor(); paintList(); }
  }

  function keepIn(e) {
    rv.edits = rv.edits.filter((x) => x.id !== e.id);
    saveSoon();
    const next = rv.edits.filter((x) => x.act !== 'MUTE' && !x.checked && x.start > e.start).sort((a, b) => a.start - b.start)[0];
    selectEdit(next ? next.id : -1, false);
    openModal((box) => {
      box.appendChild(el('h3', '', ACT_WORD[e.act] + ' removed'));
      box.appendChild(el('p', '', 'This part stays in the copy.'));
      buttons(box, [['Undo', 'quiet', () => { closeModal(); rv.edits.push(e); saveSoon(); selectEdit(e.id, false); }], ['OK', '', closeModal]]);
    });
  }

  function looksRight(e) {
    changeEdit({ ...e, checked: true });
    const rest = rv.edits.filter((x) => x.act !== 'MUTE' && !x.checked);
    const next = rest.filter((x) => x.start >= e.start).sort((a, b) => a.start - b.start)[0] || rest.sort((a, b) => a.start - b.start)[0];
    if (next) selectEdit(next.id, true); else { toast('Every scene is checked. Finalize when you are ready.'); paintList(); }
  }

  function addEdit(act) {
    const v = $('rvVideo');
    v.pause();
    const start = clampN(Math.round(v.currentTime * 1000), 0, Math.max(0, rv.durationMs - 200));
    const e = { id: rv.edits.reduce((m, x) => Math.max(m, x.id), 0) + 1, start, end: Math.min(rv.durationMs, start + (act === 'MUTE' ? 1000 : 3000)),
      act, what: 'Added by you', detail: '', source: 'you', checked: true };
    rv.edits.push(e);
    saveSoon();
    selectEdit(e.id, false);
    toast('Added. Drag its edges to fit the moment.');
  }

  function confirmFinalize() {
    const scenes = rv.edits.filter((e) => e.act !== 'MUTE');
    const unchecked = scenes.filter((e) => !e.checked).length;
    const n = (act) => rv.edits.filter((e) => e.act === act).length;
    openModal((box) => {
      box.appendChild(el('h3', '', 'Make the clean copy?'));
      box.appendChild(el('p', '', n('BLUR') + ' blurred, ' + n('CUT') + ' cut, ' + n('MUTE') + ' muted.' +
        (unchecked ? ' ' + unchecked + (unchecked === 1 ? ' scene has' : ' scenes have') + ' not been checked yet.' : '')));
      box.appendChild(el('p', '', 'The copy is written as you left it.'));
      buttons(box, [['Keep reviewing', 'quiet', closeModal], ['Finalize', '', async () => {
        closeModal();
        $('rvVideo').pause();
        const problem = await eden.draftFinalize(rv.id, rv.edits);
        if (problem) { message('Not yet', problem); return; }
        toast('Making the clean copy of ' + rv.title + '. Follow it on Home.');
        rv = null;
        show('home');
      }]]);
    });
  }

  // As the copy will be: a blur is shown blurred, a cut is jumped over, a silence is silent.
  function reviewTick() {
    if (!rv || mode !== 'review') return;
    const v = $('rvVideo');
    if (!v) return;
    const at = v.currentTime * 1000;
    if (rv.stopAt >= 0 && at >= rv.stopAt && !v.paused) { v.pause(); rv.stopAt = -1; }
    const here = rv.edits.filter((e) => at >= e.start && at < e.end);
    const cut = here.find((e) => e.act === 'CUT');
    const blur = here.some((e) => e.act === 'BLUR');
    const mute = here.some((e) => e.act === 'MUTE');
    const live = rv.preview && !rv.dragging;
    if (live && cut && !v.paused) v.currentTime = Math.min(cut.end, rv.durationMs - 1) / 1000;
    v.style.filter = live && blur ? 'blur(34px)' : '';
    v.muted = live && (mute || !!cut);
    const chip = $('rvChip');
    const label = cut ? (live ? 'CUT · skipped in the copy' : 'WILL BE CUT') : blur ? (live ? 'BLURRED in the copy' : 'WILL BE BLURRED') : mute ? (live ? 'MUTED in the copy' : 'WILL BE MUTED') : '';
    chip.textContent = label;
    chip.style.display = label ? '' : 'none';
    chip.style.background = ACT_COLOUR[cut ? 'CUT' : blur ? 'BLUR' : 'MUTE'];
    $('rvClock').textContent = stampT(at, true) + ' / ' + stampT(rv.durationMs);
    drawOverview();
    drawZoom();
    requestAnimationFrame(reviewTick);
  }

  function fitCanvas(c) {
    const r = c.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return [g, r.width, r.height];
  }

  function drawOverview() {
    const c = $('rvOverview');
    if (!c) return;
    const [g, w, h] = fitCanvas(c);
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#26262b';
    g.fillRect(0, h * 0.2, w, h * 0.6);
    const x = (t) => clampN(t / rv.durationMs * w, 0, w);
    for (const e of rv.edits) {
      g.fillStyle = ACT_COLOUR[e.act];
      const top = e.act === 'MUTE' ? h * 0.62 : h * 0.2;
      g.fillRect(x(e.start), top, Math.max(2, x(e.end) - x(e.start)), h * 0.8 - top);
    }
    const s = selectedEdit();
    if (s) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.strokeRect(x(s.start) - 2, h * 0.08, Math.max(4, x(s.end) - x(s.start)) + 4, h * 0.84); }
    g.fillStyle = '#fff';
    g.fillRect(x($('rvVideo').currentTime * 1000) - 1, 0, 2, h);
  }

  function overviewEvents(c, v) {
    const at = (ev) => clampN((ev.clientX - c.getBoundingClientRect().left) / c.getBoundingClientRect().width, 0, 1) * rv.durationMs;
    let down = false;
    c.onpointerdown = (ev) => { down = true; c.setPointerCapture(ev.pointerId); rv.stopAt = -1; v.pause(); v.currentTime = at(ev) / 1000; };
    c.onpointermove = (ev) => { if (down) v.currentTime = at(ev) / 1000; };
    c.onpointerup = (ev) => {
      down = false;
      const t = at(ev);
      const slop = rv.durationMs / 200;
      const hit = rv.edits.filter((e) => (rv.showWords || e.act !== 'MUTE') && t >= e.start - slop && t <= e.end + slop).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
      if (hit && hit.id !== rv.selected) selectEdit(hit.id, false);
    };
  }

  // A close-up of the timeline around the one being checked, to drag its edges on.
  let zoomFrom = 0, zoomTo = 10000;
  function frameZoom(e) {
    const pad = Math.max(3000, (e.end - e.start) / 2);
    zoomFrom = Math.max(0, e.start - pad);
    zoomTo = Math.min(rv.durationMs, e.end + pad);
    if (zoomTo - zoomFrom < 6000) zoomTo = Math.min(rv.durationMs, zoomFrom + 6000);
  }

  function drawZoom() {
    const c = $('rvZoom');
    const e = selectedEdit();
    if (!c || !e) return;
    const [g, w, h] = fitCanvas(c);
    g.clearRect(0, 0, w, h);
    const top = h * 0.32, bottom = h * 0.92;
    const x = (t) => (t - zoomFrom) / Math.max(1, zoomTo - zoomFrom) * w;
    g.fillStyle = '#2a2a2f';
    g.fillRect(0, top, w, bottom - top);
    g.font = '11px system-ui';
    for (let s = Math.ceil(zoomFrom / 1000) * 1000; s < zoomTo; s += 1000) {
      const tall = s % 5000 === 0;
      g.fillStyle = '#5a5a62';
      g.fillRect(x(s) - 0.5, top - (tall ? 10 : 5), 1, tall ? 10 : 5);
      if (tall) { g.fillStyle = '#9a9aa4'; g.fillText(stampT(s), x(s) + 3, top - 12); }
    }
    for (const o of rv.edits) if (o.id !== e.id && o.end > zoomFrom && o.start < zoomTo) {
      g.fillStyle = ACT_COLOUR[o.act] + '55';
      g.fillRect(x(o.start), top, x(o.end) - x(o.start), bottom - top);
    }
    g.fillStyle = ACT_COLOUR[e.act] + '88';
    g.fillRect(x(e.start), top, x(e.end) - x(e.start), bottom - top);
    g.fillStyle = ACT_COLOUR[e.act];
    for (const edge of [x(e.start), x(e.end)]) {
      g.beginPath();
      g.roundRect(edge - 4, top - 6, 8, bottom - top + 12, 4);
      g.fill();
    }
    g.fillStyle = '#fff';
    const p = x($('rvVideo').currentTime * 1000);
    if (p >= 0 && p <= w) g.fillRect(p - 1, top - 14, 2, h);
  }

  function zoomEvents(c) {
    let grab = 0, grabAt = 0, original = null;
    const v = $('rvVideo');
    const tAt = (ev) => { const r = c.getBoundingClientRect(); return clampN(zoomFrom + (ev.clientX - r.left) / r.width * (zoomTo - zoomFrom), 0, rv.durationMs); };
    const xOf = (t) => (t - zoomFrom) / Math.max(1, zoomTo - zoomFrom) * c.getBoundingClientRect().width;
    c.onpointerdown = (ev) => {
      const e = selectedEdit();
      if (!e) return;
      c.setPointerCapture(ev.pointerId);
      v.pause();
      rv.stopAt = -1;
      const px = ev.clientX - c.getBoundingClientRect().left;
      const ds = Math.abs(px - xOf(e.start)), de = Math.abs(px - xOf(e.end));
      grab = ds <= 12 && ds <= de ? 1 : de <= 12 ? 2 : px > xOf(e.start) && px < xOf(e.end) ? 3 : 4;
      grabAt = tAt(ev);
      original = e;
      rv.dragging = grab !== 4;
      if (grab === 4) v.currentTime = grabAt / 1000;
    };
    c.onpointermove = (ev) => {
      if (!grab) return;
      const t = Math.round(tAt(ev) / 100) * 100;
      if (grab === 1) { const m = { ...original, start: clampN(t, 0, original.end - 200) }; changeEdit(m, true); v.currentTime = m.start / 1000; }
      if (grab === 2) { const m = { ...original, end: clampN(t, original.start + 200, rv.durationMs) }; changeEdit(m, true); v.currentTime = m.end / 1000; }
      if (grab === 3) {
        const by = clampN(Math.round((tAt(ev) - grabAt) / 100) * 100, -original.start, rv.durationMs - original.end);
        const m = { ...original, start: original.start + by, end: original.end + by };
        changeEdit(m, true);
        v.currentTime = m.start / 1000;
      }
      if (grab === 4) v.currentTime = tAt(ev) / 1000;
    };
    c.onpointerup = () => {
      const was = grab;
      grab = 0;
      rv.dragging = false;
      if (was >= 1 && was <= 3) {
        const e = selectedEdit();
        if (e && (e.start < zoomFrom + 500 || e.end > zoomTo - 500)) frameZoom(e);
        saveSoon();
        paintEditor();
        paintList();
      }
    };
  }

  // ---- Start ----

  (async () => {
    settings = await eden.settings();
    state = await eden.state();
    show('home');
    paintBar();
    $('search').focus();
  })();
})();
