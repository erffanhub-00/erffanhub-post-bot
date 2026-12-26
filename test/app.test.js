import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const script = html.match(/<script>\n([\s\S]*)\n<\/script>/)[1];

test('mini app script has no window-colliding globals and hides raw errors', () => {
  // Regression: a top-level `function head()` collided with
  // window.head (HTMLHeadElement) inside Telegram and crashed
  // rendering with «head is not a function».
  assert.doesNotMatch(script, /function\s+head\s*\(/);
  assert.match(script, /\(\(\) => \{/); // IIFE: nothing leaks to window
  assert.doesNotMatch(script, /errText.*e\.message\?e\.message/);
  assert.match(html, /name="app-version" content="3\.3\.0"/);
  // Simple path: setup -> home -> build -> channels, no tab maze.
  for (const id of ['tab-setup', 'tab-home', 'tab-build', 'tab-channels',
    'homeNewBtn', 'templateChips', 'publishBtn', 'tab-templates', 'templateSearch', 'editBar', 'applyEditBtn',
    'tab-guide', 'captionBox', 'importNote']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /data-tab="templates"/);
  assert.match(html, /data-tab="guide"/);
  // Guide teaches every job; forward import is explained.
  for (const phrase of ['افزودن کانال', 'فوروارد و ویرایش پست دیگران',
    'محتوای محافظت‌شده', 'رسانه، آلبوم و کپشن', 'انتشار در چند کانال',
    'ویرایش یا حذف پست منتشرشده', 'کپشن رسانه', 'جایگزینی']) {
    assert.match(html, new RegExp(phrase));
  }
  assert.doesNotMatch(html, /آمار کلیک|data\.stats|stats:/);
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

function runApp(bootstrap) {
  const byId = new Map();
  const tabs = ['home', 'build', 'templates', 'channels', 'guide'].map((name) => {
    const el = new El('button');
    el.dataset.tab = name;
    return el;
  });
  const pages = ['setup', 'home', 'build', 'templates', 'channels', 'guide'].map((name) => {
    const el = new El();
    el.id = `tab-${name}`;
    byId.set(el.id, el);
    return el;
  });
  const document = {
    // The collision from the screenshot: window.head is an element.
    head: new El('head'),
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
    localStorage: { getItem: () => null, setItem() {} },
    scrollTo() {},
    Telegram: {
      WebApp: {
        ready() {}, expand() {},
        Serverless: {
          call(name, payload, cb) {
            calls.push(payload.action);
            if (payload.action === 'bootstrap') cb(null, bootstrap);
            else cb(null, {});
          },
        },
      },
    },
  };
  const context = vm.createContext({
    window, document, console, setTimeout, clearTimeout,
    structuredClone, confirm: () => true, requestAnimationFrame: (fn) => fn(),
    localStorage: window.localStorage,
  });
  context.window = window;
  vm.runInContext(script, context);
  return { byId, pages, calls };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test('init with no channel shows the single setup step, no crash', async () => {
  const { pages } = runApp({
    user: { firstName: 'Erfan' }, channels: [], posts: [],
    publications: [], templates: [], readyTemplates: [], media: [],
  });
  await tick();
  assert.equal(pages[0].classList.contains('on'), true); // setup
});

test('init with channel and post lands on home and renders blocks', async () => {
  const { pages, byId } = runApp({
    user: { firstName: 'Erfan' },
    channels: [{ id: 1, channel: '@erffan_hub', title: 'Erffan Hub' }],
    posts: [{
      id: 9, title: 'سلام', status: 'published',
      content: { blocks: [
        { type: 'text', text: 'سلام دنیا' },
        { type: 'row', buttons: [{ text: 'کانال', type: 'url', value: 'https://t.me/erffan_hub', color: 'green' }] },
      ], media: { mode: 'none', items: [], albumButtons: 'followup' } },
    }],
    publications: [], templates: [],
    readyTemplates: [{ name: 'فروش', content: { blocks: [{ type: 'text', text: 'قیمت' }] } }],
    media: [],
  });
  await tick();
  assert.equal(pages[1].classList.contains('on'), true); // home
  assert.ok(byId.get('postList').children.length >= 1);
  assert.ok(byId.get('templateChips').children.length >= 1);
});
