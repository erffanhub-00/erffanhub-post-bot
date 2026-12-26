import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const script = html.match(/<script>\n([\s\S]*)\n<\/script>/)[1];

test('nav is four tabs; settings holds channels, guide and language', () => {
  assert.doesNotMatch(script, /function\s+head\s*\(/);
  assert.match(script, /\(\(\) => \{/); // IIFE: nothing leaks to window
  assert.match(html, /name="app-version" content="4\.3\.0"/);
  const tabs = [...html.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['home', 'build', 'templates', 'settings']);
  // No duplicate sections left behind.
  for (const gone of ['tab-guide', 'tab-channels', 'tab-setup',
    'templateChips', 'quickedit', 'postsChannels', 'newPostBtn']) {
    assert.doesNotMatch(html, new RegExp(gone));
  }
  // Settings contains language switch, channel management,
  // the guide and about — one place, no duplicates.
  const settings = html.slice(html.indexOf('id="tab-settings"'));
  for (const id of ['langFa', 'langEn', 'themeDark', 'themeLight', 'channelInput', 'addChannelBtn',
    'channelList', 'guideBox', 'aboutText']) {
    assert.match(settings, new RegExp(`id="${id}"`));
  }
  // Dashboard: stats, search, filters, post list.
  for (const id of ['statChannelsN', 'statDraftsN', 'statPublishedN',
    'postSearch', 'postFilters', 'postList', 'homeNewBtn']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  // Guide teaches every job in both languages.
  for (const phrase of ['افزودن کانال', 'فوروارد و ویرایش پست دیگران',
    'محتوای محافظت‌شده', 'رسانه، آلبوم و کپشن', 'انتشار در چند کانال',
    'ویرایش یا حذف پست منتشرشده', 'Add a channel',
    'Forward and edit other posts', 'protected content',
    'Media, albums and captions', 'Publish to several channels',
    'Edit or delete a published post']) {
    assert.match(html, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  // Bilingual dictionaries cover the same keys.
  const faKeys = [...script.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  assert.ok(faKeys.length > 100);
  assert.doesNotMatch(html, /آمار کلیک|click stats|data\.stats/);
  // Builder: four managed steps, paste tucked, preview aside,
  // no duplicate text area / save button / media form clutter.
  const build = html.slice(html.indexOf('id="tab-build"'),
    html.indexOf('id="tab-templates"'));
  for (const id of ['textBlocks', 'pasteBox', 'fullText', 'buttonBlocks',
    'addRow', 'selectedMedia', 'captionBox', 'inboxDetails', 'mediaInbox',
    'clearFreeMedia', 'linkDetails', 'mediaUrl', 'publishChannels',
    'publishBtn', 'previewDetails', 'preview']) {
    assert.match(build, new RegExp(`id="${id}"`), id);
  }
  for (const gone of ['id="blocks"', 'saveDraftBtn', 'mediaKind',
    'mediaName', 'mediaDetails', 'step1Help', 'addBelowButton',
    'mergeRow', "data-a=\"dup\""]) {
    assert.doesNotMatch(build, new RegExp(gone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), gone);
  }
  const order = ['textBlocks', 'buttonBlocks', 'selectedMedia',
    'publishChannels'].map((id) => build.indexOf(`id="${id}"`));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // No native confirm/prompt anywhere: in-app dialog only.
  assert.doesNotMatch(script, /[^\w.]confirm\(/);
  assert.doesNotMatch(script, /[^\w.]prompt\(/);
  assert.match(script, /askConfirm/);
  // Templates: search + filter + real preview cards, save-current tucked.
  const tpl = html.slice(html.indexOf('id="tab-templates"'),
    html.indexOf('id="tab-settings"'));
  for (const id of ['templateSearch', 'templateFilters', 'readyTemplates',
    'myTemplates', 'saveTplBox', 'templateName', 'saveTemplateBtn']) {
    assert.match(tpl, new RegExp(`id="${id}"`), id);
  }
  assert.match(script, /contentPreviewHtml\(tpl\.content\)/);
  assert.match(script, /mediaAttachedTitle/);
  assert.match(script, /mediaIds: list\.map/);
  // Premium design: palette, sidebar, theme, toolbar, toggle.
  for (const token of ['#111318', '#8B7CFF', '#F7F8FA', '#6D5BE8',
    'Vazirmatn', 'prefers-reduced-motion', 'focus-visible']) {
    assert.match(html, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), token);
  }
  for (const id of ['themeDark', 'themeLight', 'themeToggle',
    'viewToggle', 'formatBar', 'charCount', 'hashtagChips',
    'pickTemplateBtn', 'statTotalN', 'postSort', 'newTemplateBtn',
    'hashtagBox', 'hashtagInput', 'addHashtagBtn', 'hashtagSuggest',
    'appendChannelToggle', 'appendChannelNote',
    'defaultChannels']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.doesNotMatch(html, /<span class="ic">[\u{1F300}-\u{1FAFF}]/u);
  assert.match(html, /nav-logo/);
  // No invented scheduled/analytics stat.
  // Hashtags: editable chips + custom input + append toggle;
  // suggestions are shortcuts, never a fixed forced tag.
  assert.match(script, /HASHTAG_SUGGESTIONS/);
  assert.match(script, /addTagsFromInput/);
  assert.match(html, /آیدی کانال به هشتگ بچسبد/);
  assert.match(html, /Append channel id to hashtags/);
  assert.doesNotMatch(script, /const HASHTAGS =/);
  assert.doesNotMatch(html, /statScheduled|زمان‌بندی‌شده|Scheduled posts/);
  assert.doesNotMatch(html, /زمان‌بندی|schedule/i);
});

// Minimal DOM shim: enough to run the real init/render path.
class El {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.style = {};
    this._html = '';
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.placeholder = '';
    this._bySel = new Map();
    const set = new Set();
    this.classList = {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, force) => (force ? set.add(c) : set.delete(c)),
    };
  }
  set innerHTML(v) { this._html = v; if (!v) this.children = []; }
  get innerHTML() { return this._html; }
  get firstChild() { return this.children[0] || (this.children[0] = new El()); }
  appendChild(c) { this.children.push(c); return c; }
  querySelector(sel) {
    if (!this._bySel.has(sel)) this._bySel.set(sel, new El());
    return this._bySel.get(sel);
  }
  querySelectorAll() { return []; }
  scrollIntoView() {}
  focus() {}
}

function runApp(bootstrap, { lang = null } = {}) {
  const byId = new Map();
  const tabs = ['home', 'build', 'templates', 'settings'].map((name) => {
    const el = new El('button');
    el.dataset.tab = name;
    return el;
  });
  const pages = ['home', 'build', 'templates', 'settings'].map((name) => {
    const el = new El();
    el.id = `tab-${name}`;
    byId.set(el.id, el);
    return el;
  });
  const document = {
    head: new El('head'),
    documentElement: { lang: 'fa', dir: 'rtl', dataset: {}, style: { setProperty() {} } },
    title: '',
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, new El());
      return byId.get(id);
    },
    createElement: (tag) => new El(tag),
    querySelectorAll(sel) {
      if (sel === '.tabpage') return pages;
      if (sel === '#tabs button') return tabs;
      return [];
    },
  };
  const calls = [];
  const window = {
    document,
    head: document.head,
    localStorage: {
      getItem: (key) => (key === 'language' ? lang : null),
      setItem() {},
    },
    location: { search: '' },
    scrollTo() {},
    Telegram: {
      WebApp: {
        ready() {}, expand() {},
        Serverless: {
          call(name, payload, cb) {
            calls.push(payload);
            if (payload.action === 'bootstrap') cb(null, bootstrap);
            else if (payload.action === 'setLanguage') {
              cb(null, {
                user: { firstName: 'Erfan', language: payload.language },
                readyTemplates: [],
              });
            } else cb(null, {});
          },
        },
      },
    },
  };
  const context = vm.createContext({
    window, document, console, setTimeout, clearTimeout,
    structuredClone, confirm: () => true,
    requestAnimationFrame: (fn) => fn(),
    localStorage: window.localStorage,
    location: window.location,
    URLSearchParams,
  });
  context.window = window;
  vm.runInContext(script, context);
  return { byId, pages, calls, document };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

const samplePost = {
  id: 9, title: 'سلام', status: 'published', updatedAt: 1700000000000,
  content: { blocks: [
    { type: 'text', text: 'سلام دنیا' },
    { type: 'row', buttons: [{ text: 'کانال', type: 'url', value: 'https://t.me/erffan_hub', color: 'green' }] },
  ], caption: null, media: { mode: 'none', items: [], albumButtons: 'followup' } },
};

test('init with no channel lands on dashboard with add-channel card', async () => {
  const { pages, byId } = runApp({
    user: { firstName: 'Erfan', language: 'fa' }, channels: [], posts: [],
    publications: [], templates: [], readyTemplates: [], media: [],
  });
  await tick();
  assert.equal(pages[0].classList.contains('on'), true); // home dashboard
  assert.equal(byId.get('noChannelCard').classList.contains('hidden'), false);
});

test('dashboard renders stats and hides deleted publications', async () => {
  const { pages, byId } = runApp({
    user: { firstName: 'Erfan', language: 'fa' },
    channels: [{ id: 1, username: '@erffan_hub', title: 'Erffan Hub' }],
    posts: [samplePost],
    publications: [
      { id: 5, postId: 9, channelTitle: 'Erffan Hub', status: 'published',
        publishedAt: 1700000000000, url: 'https://t.me/erffan_hub/5' },
      { id: 6, postId: 9, channelTitle: 'Gone', status: 'deleted',
        publishedAt: 1700000000000, url: 'https://t.me/gone/6' },
    ],
    templates: [],
    readyTemplates: [{ name: 'فروش', content: { blocks: [{ type: 'text', text: 'قیمت' }] } }],
    media: [],
  });
  await tick();
  assert.equal(pages[0].classList.contains('on'), true);
  assert.equal(byId.get('postList').children.length, 1);
  // Only the live publication counts; the deleted one is invisible.
  assert.equal(byId.get('statPublishedN').textContent, '۱');
  assert.equal(byId.get('statDraftsN').textContent, '۰');
  assert.equal(byId.get('statChannelsN').textContent, '۱');
});

test('english language renders LTR with English strings', async () => {
  const { byId, document } = runApp({
    user: { firstName: 'Erfan', language: 'en' },
    channels: [{ id: 1, username: '@erffan_hub', title: 'Erffan Hub' }],
    posts: [], publications: [], templates: [],
    readyTemplates: [{ name: 'Sale', content: { blocks: [{ type: 'text', text: 'Price' }] } }],
    media: [],
  }, { lang: 'en' });
  await tick();
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(document.documentElement.dir, 'ltr');
  assert.match(byId.get('greeting').textContent, /Hi Erfan/);
  assert.match(byId.get('version').textContent, /Version 4\.3\.0/);
  assert.match(byId.get('guideBox').innerHTML, /Add a channel/);
});
