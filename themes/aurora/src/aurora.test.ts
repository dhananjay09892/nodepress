import type { TemplateProps } from '@nodepress/core';
import { describe, expect, it } from 'vitest';
import NotFound from './404.js';
import Front from './front.js';
import Index from './index.js';
import { customCss, jsonLdScript } from './layout.js';
import style from './style.js';
import Page from './page.js';
import Search from './search.js';
import Single from './single.js';

type Item = NonNullable<TemplateProps['content']>;
const theme = { name: 'aurora', version: '0.1.0', assetsUrl: '/themes/aurora/assets' };
const base: TemplateProps = { siteName: 'My <Site>', path: '/blog/hi', status: 200, theme };
const post = (title: string, extra: Partial<Item> = {}): Item =>
  ({
    title,
    excerpt: null,
    publishedAt: new Date('2026-03-04T10:00:00Z'),
    ...extra,
  }) as Item;

async function render(node: unknown): Promise<string> {
  return String(await (node as { toString(): string | Promise<string> }).toString());
}

describe('Aurora page frame', () => {
  it('has a language, a skip link, one main landmark and the stylesheet', async () => {
    const html = await render(Single({ ...base, content: post('Hello') }));
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain('href="#main"');
    expect(html.match(/<main /g)).toHaveLength(1);
    expect(html).toContain('id="main"');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('name="color-scheme" content="light dark"');
    expect(html).toContain('href="/themes/aurora/assets/style.css"');
    expect(html).toContain('<nav aria-label="Primary">');
  });

  it('draws the assigned menus, marks the current page and escapes labels', async () => {
    const primary = [
      { label: 'Home', url: '/', children: [] },
      {
        label: 'Blog <b>',
        url: '/blog/hi',
        children: [
          { label: 'Docs', url: 'https://example.com', target: '_blank' as const, children: [] },
        ],
      },
    ];
    const html = await render(
      Single({
        ...base,
        content: post('Hello'),
        menus: { primary, footer: [{ label: 'Contact', url: '/contact', children: [] }] },
      }),
    );
    expect(html).toContain('<ul class="np-aurora-menu">');
    expect(html).toContain('<a href="/blog/hi" aria-current="page">Blog &lt;b&gt;</a>');
    expect(html).not.toContain('<a href="/" aria-current');
    expect(html).toContain('<ul class="np-aurora-submenu">');
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('<nav aria-label="Footer">');
    expect(html).toContain('>Contact</a>');
  });

  it('falls back to a Home link and no footer menu when none is assigned', async () => {
    const html = await render(Single({ ...base, content: post('Hello'), menus: {} }));
    expect(html).toContain('>Home</a>');
    expect(html).not.toContain('np-aurora-menu"');
    expect(html).not.toContain('aria-label="Footer"');
  });

  it('escapes text but keeps trusted body HTML', async () => {
    const html = await render(
      Single({
        ...base,
        content: post('Hello <b>', { excerpt: 'A & B' }),
        html: '<p>Body</p>',
      }),
    );
    expect(html).toContain('<h1>Hello &lt;b&gt;</h1>');
    expect(html).toContain('A &amp; B');
    expect(html).toContain('<p>Body</p>');
    expect(html).toContain('<title>Hello &lt;b&gt; | My &lt;Site&gt;</title>');
    expect(html).toContain('<time class="np-aurora-date" datetime="2026-03-04">');
  });

  it('draws pages without a date, and the 404 with the path as text', async () => {
    const page = await render(Page({ ...base, content: post('About') }));
    expect(page).toContain('<h1>About</h1>');
    expect(page).not.toContain('<time');
    const missing = await render(NotFound({ ...base, status: 404, path: '/<script>' }));
    expect(missing).toContain('Page not found');
    expect(missing).toContain('&lt;script&gt;');
    expect(missing).not.toContain('<script>');
  });

  it('index falls back to the 404 or single template by status', async () => {
    expect(await render(Index({ ...base, status: 404 }))).toContain('Page not found');
    expect(await render(Index({ ...base, content: post('T') }))).toContain('<h1>T</h1>');
  });
});

describe('Aurora front page', () => {
  const posts = [
    { content: post('First <post>', { excerpt: 'Intro' }), url: '/blog/first' },
    { content: post('Second'), url: '/blog/second' },
  ];
  const front: TemplateProps = {
    ...base,
    path: '/',
    tagline: 'Just "words"',
    html: '<p>Welcome</p>',
    posts,
  };

  it('blog layout (default): site title, tagline, intro and the post list', async () => {
    const html = await render(Front({ ...front, settings: { layout: 'blog' } }));
    expect(html).toContain('<title>My &lt;Site&gt;</title>');
    expect(html).toContain('<h1 class="np-aurora-site-title">My &lt;Site&gt;</h1>');
    expect(html).toContain('<p>Welcome</p>');
    expect(html).toContain('<a href="/blog/first">First &lt;post&gt;</a>');
    expect(html).toContain('class="np-aurora-posts"');
    expect(html).not.toContain('np-aurora-hero');
    expect(html).toContain('name="description" content="Just &quot;words&quot;"');
  });

  it('business layout: hero with the tagline and the news as cards', async () => {
    const html = await render(Front({ ...front, settings: { layout: 'business' } }));
    expect(html).toContain('np-aurora-hero');
    expect(html).toContain('Latest news');
    expect(html).toContain('class="np-aurora-cards"');
    expect(html).toContain('Just &quot;words&quot;');
  });

  it('falls back to the blog layout and shows an empty state', async () => {
    const html = await render(Front({ ...base, path: '/', posts: [] }));
    expect(html).toContain('Latest posts');
    expect(html).toContain('No posts yet.');
  });

  it('uses one h1 and headings in order on both layouts', async () => {
    for (const layout of ['blog', 'business']) {
      const html = await render(Front({ ...front, settings: { layout } }));
      expect(html.match(/<h1[ >]/g), layout).toHaveLength(1);
      const levels = [...html.matchAll(/<h([1-6])[ >]/g)].map((m) => Number(m[1]));
      levels.forEach((level, i) => {
        if (i > 0) expect(level - (levels[i - 1] ?? 0), layout).toBeLessThanOrEqual(1);
      });
    }
  });
});

describe('Aurora sidebar widgets', () => {
  const widgets = {
    sidebar: [
      { id: 'w1', type: 'text', title: 'About <us>', html: '<p>Trusted <b>html</b></p>' },
      { id: 'w2', type: 'recent-posts', html: '<ul><li><a href="/blog/a">A</a></li></ul>' },
    ],
  };

  it('draws the widgets in a labelled aside next to the main landmark', async () => {
    const html = await render(Single({ ...base, content: post('Hello'), widgets }));
    expect(html).toContain('<aside class="np-aurora-sidebar" aria-label="Sidebar">');
    expect(html.match(/<main /g)).toHaveLength(1);
    expect(html).toContain('<h2 class="np-aurora-widget-title">About &lt;us&gt;</h2>');
    expect(html).toContain('<p>Trusted <b>html</b></p>');
    expect(html).toContain('np-aurora-widget-recent-posts');
    // A widget without a title has no empty heading.
    expect(html.match(/np-aurora-widget-title/g)).toHaveLength(1);
  });

  it('keeps the plain layout when the sidebar has no widgets', async () => {
    for (const w of [undefined, {}, { sidebar: [] }]) {
      const html = await render(
        Single({ ...base, content: post('Hello'), ...(w ? { widgets: w } : {}) }),
      );
      expect(html).not.toContain('<aside');
      expect(html).toContain('<main id="main" class="np-aurora-wrap np-aurora-main"');
    }
  });
});

describe('Aurora customizer settings', () => {
  it('adds no CSS for the defaults', () => {
    expect(customCss(undefined)).toBe('');
    expect(customCss({ accent: '#0b5cad', font: 'system' })).toBe('');
  });

  it('turns a hex accent and a known font into CSS, keeping dark mode links readable', () => {
    const css = customCss({ accent: '#aa0000', font: 'serif' });
    expect(css).toContain(':root{--link:#aa0000;--focus:#aa0000}');
    expect(css).toContain('prefers-color-scheme: dark');
    expect(css).toContain('body.np-aurora{font-family:Georgia');
  });

  it('has a style template that returns the same CSS', () => {
    expect(style({ settings: { accent: '#aa0000', font: 'serif' } })).toBe(
      customCss({ accent: '#aa0000', font: 'serif' }),
    );
    expect(style({})).toBe('');
  });

  it('never lets anything but a hex colour or a known font into the stylesheet', () => {
    expect(customCss({ accent: 'red;}</style><script>', font: 'x;}body{' })).toBe('');
    expect(customCss({ accent: 5, font: 5 })).toBe('');
  });

  it('links the stylesheet the server made, and puts the logo in the page', async () => {
    const html = await render(
      Single({
        ...base,
        content: post('Hello'),
        settingsCssUrl: '/np/theme.css?v=abc123',
        settings: { accent: '#aa0000', font: 'mono', logo: '/media/logo.png' },
      }),
    );
    expect(html).toContain('<link rel="stylesheet" href="/np/theme.css?v=abc123"');
    // Inline styles are blocked by the default Content-Security-Policy.
    expect(html).not.toContain('<style');
    expect(html).not.toContain('style=');
    expect(html).toContain('<img class="np-aurora-logo" src="/media/logo.png" alt=""');
    const plain = await render(Single({ ...base, content: post('Hello'), settings: { logo: '' } }));
    expect(plain).not.toContain('/np/theme.css');
    expect(plain).not.toContain('np-aurora-logo');
  });
});

describe('Aurora SEO tags', () => {
  const meta: NonNullable<TemplateProps['meta']> = {
    description: 'About "this" <post>',
    canonical: 'https://example.com/blog/hi?a=1&b=2',
    feedUrl: 'https://example.com/feed.xml',
    og: {
      title: 'Hi <b>',
      description: 'About "this" <post>',
      type: 'article',
      url: 'https://example.com/blog/hi?a=1&b=2',
      siteName: 'My <Site>',
      image: 'https://example.com/uploads/a.png',
    },
  };

  it('draws the description, canonical link, feed link and Open Graph tags, escaped', async () => {
    const html = await render(Single({ ...base, content: post('Hi'), meta }));
    expect(html).toContain('name="description" content="About &quot;this&quot; &lt;post&gt;"');
    expect(html).toContain('<link rel="canonical" href="https://example.com/blog/hi?a=1&amp;b=2"');
    expect(html).toContain('rel="alternate" type="application/rss+xml"');
    expect(html).toContain('href="https://example.com/feed.xml"');
    expect(html).toContain('property="og:title" content="Hi &lt;b&gt;"');
    expect(html).toContain('property="og:type" content="article"');
    expect(html).toContain('property="og:url" content="https://example.com/blog/hi?a=1&amp;b=2"');
    expect(html).toContain('property="og:site_name" content="My &lt;Site&gt;"');
    expect(html).toContain('property="og:image" content="https://example.com/uploads/a.png"');
    expect(html).not.toContain('<b>');
  });

  it('leaves out the canonical link, og:url, og:image and feed link when they are not set', async () => {
    const { canonical, feedUrl, ...rest } = meta;
    void canonical;
    void feedUrl;
    const { url, image, ...og } = rest.og;
    void url;
    void image;
    const html = await render(NotFound({ ...base, status: 404, meta: { ...rest, og } }));
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toContain('og:url');
    expect(html).not.toContain('og:image');
    expect(html).not.toContain('application/rss+xml');
    expect(html).toContain('property="og:title"');
  });

  it('draws no Open Graph tags without meta, and the description falls back to the tagline', async () => {
    const html = await render(Single({ ...base, content: post('Hi'), tagline: 'Tag' }));
    expect(html).not.toContain('og:title');
    expect(html).toContain('name="description" content="Tag"');
  });
});

describe('Aurora SEO plugin output', () => {
  const meta: NonNullable<TemplateProps['meta']> = {
    title: 'Better <title> | My Site',
    robots: 'noindex, follow',
    jsonLd: [{ '@type': 'Article', headline: '</script><script>alert(1)</script>' }],
    description: 'd',
    og: { title: 't', description: 'd', type: 'article', siteName: 'My Site' },
  };

  it('uses the title and robots from meta, and draws JSON-LD that cannot close the tag', async () => {
    const html = await render(Single({ ...base, content: post('Hi'), meta }));
    expect(html).toContain('<title>Better &lt;title&gt; | My Site</title>');
    expect(html).not.toContain('<title>Hi |');
    expect(html).toContain('name="robots" content="noindex, follow"');
    const scripts = html.match(/<script type="application\/ld\+json">.*?<\/script>/g) ?? [];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('\\u003c/script\\u003e');
    expect(html.match(/<script/g)).toHaveLength(1);
  });

  it('draws no robots tag or JSON-LD by default', async () => {
    const html = await render(Single({ ...base, content: post('Hi') }));
    expect(html).not.toContain('name="robots"');
    expect(html).not.toContain('ld+json');
  });

  it('jsonLdScript escapes characters that could break out of a script', () => {
    const out = jsonLdScript({ a: '<>&\u2028' });
    expect(out).not.toMatch(/[<>&\u2028]/);
    expect(JSON.parse(out)).toEqual({ a: '<>&\u2028' });
  });
});

describe('Aurora in German', () => {
  const de: TemplateProps = { ...base, locale: 'de', dir: 'ltr', tagline: 'Notizen' };

  it('sets lang and dir and translates the fixed texts of the frame', async () => {
    const html = await render(
      Single({
        ...de,
        content: post('Hallo'),
        widgets: { sidebar: [{ id: '1', type: 'text', html: '<p>x</p>' }] },
        menus: { footer: [{ label: 'Kontakt', url: '/kontakt', children: [] }] },
      }),
    );
    expect(html).toContain('<html lang="de" dir="ltr">');
    expect(html).toContain('Zum Inhalt springen');
    expect(html).toContain('<nav aria-label="Hauptmenü">');
    expect(html).toContain('<nav aria-label="Fußbereich">');
    expect(html).toContain('aria-label="Seitenleiste"');
    expect(html).toContain('Startseite');
    expect(html).toContain('© My &lt;Site&gt;. Betrieben mit <a');
    expect(html).not.toContain('Skip to content');
  });

  it('translates the 404 page and escapes the path', async () => {
    const html = await render(Index({ ...de, status: 404, path: '/x<y' }));
    expect(html).toContain('Seite nicht gefunden');
    expect(html).toContain('Unter dieser Adresse gibt es nichts: <code>/x&lt;y</code>');
    expect(html).toContain('Zurück zur Startseite');
  });

  it('translates the front page headings and the empty list', async () => {
    const html = await render(Front({ ...de, posts: [] }));
    expect(html).toContain('Neueste Beiträge');
    expect(html).toContain('Noch keine Beiträge.');
    const business = await render(Front({ ...de, posts: [], settings: { layout: 'business' } }));
    expect(business).toContain('Neueste Neuigkeiten');
  });

  it('uses the direction the server gives and falls back to English for unknown locales', async () => {
    const rtl = await render(Single({ ...base, locale: 'ar', dir: 'rtl', content: post('x') }));
    expect(rtl).toContain('<html lang="ar" dir="rtl">');
    const html = await render(Single({ ...base, locale: 'xx', content: post('x') }));
    expect(html).toContain('<html lang="xx" dir="ltr">');
    expect(html).toContain('Skip to content');
  });
});

describe('Aurora search', () => {
  const found = (query: string, extra: Partial<NonNullable<TemplateProps['search']>> = {}) => ({
    query,
    total: 2,
    page: 1,
    pages: 1,
    results: [
      { content: post('First <hit>'), url: '/blog/first', snippet: 'the <b>snippet</b>' },
      { content: post('Second'), url: '/blog/second', snippet: '' },
    ],
    ...extra,
  });

  it('has an accessible search form in the header that works without script', async () => {
    const html = await render(Single({ ...base, content: post('Hello') }));
    expect(html).toContain(
      '<form class="np-aurora-search" role="search" action="/search" method="get">',
    );
    expect(html).toContain('<label class="np-aurora-visually-hidden" for="np-aurora-search-q">');
    expect(html).toContain('id="np-aurora-search-q" type="search" name="q"');
    expect(html).toContain('<button type="submit">Search</button>');
    expect(html.match(/role="search"/g)).toHaveLength(1);
    expect(html).not.toContain('<script');
  });

  it('keeps the typed query in the form, escaped', async () => {
    const html = await render(Search({ ...base, path: '/search', search: found('a "q" <x>') }));
    expect(html).toContain('value="a &quot;q&quot; &lt;x&gt;"');
  });

  it('lists results with links and snippets, escaping their text', async () => {
    const html = await render(Search({ ...base, path: '/search', search: found('hit') }));
    expect(html).toContain('<h1 id="np-aurora-search-title">Search results for “hit”</h1>');
    expect(html).toContain('2 results');
    expect(html).toContain('<ol class="np-aurora-results">');
    expect(html).toContain('<a href="/blog/first">First &lt;hit&gt;</a>');
    expect(html).toContain('<p>the &lt;b&gt;snippet&lt;/b&gt;</p>');
    expect(html).toContain('<a href="/blog/second">Second</a>');
    expect(html).not.toContain('No results');
    expect(html).not.toContain('np-aurora-pager');
  });

  it('shows a no-results message', async () => {
    const html = await render(
      Search({
        ...base,
        path: '/search',
        search: found('nothing', { total: 0, pages: 0, results: [] }),
      }),
    );
    expect(html).toContain('No results found for “nothing”.');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('np-aurora-results');
  });

  it('asks for a search term when there is no query', async () => {
    const html = await render(
      Search({ ...base, path: '/search', search: found('', { total: 0, pages: 0, results: [] }) }),
    );
    expect(html).toContain('<h1 id="np-aurora-search-title">Search</h1>');
    expect(html).toContain('Type a word or phrase');
    expect(html).not.toContain('No results');
  });

  it('pages with previous and next links', async () => {
    const html = await render(
      Search({
        ...base,
        path: '/search',
        search: found('hit', {
          page: 2,
          pages: 3,
          prevUrl: '/search?q=hit',
          nextUrl: '/search?q=hit&page=3',
        }),
      }),
    );
    expect(html).toContain('(page 2 of 3)');
    expect(html).toContain('<nav class="np-aurora-pager" aria-label="Search results pages">');
    expect(html).toContain('rel="prev" href="/search?q=hit"');
    expect(html).toContain('rel="next" href="/search?q=hit&amp;page=3"');
  });

  it('is what the index template draws when the page has search results', async () => {
    const html = await render(Index({ ...base, path: '/search', search: found('hit') }));
    expect(html).toContain('Search results for “hit”');
  });

  it('draws the noindex tag the server sets in the meta', async () => {
    const meta = {
      description: 'd',
      robots: 'noindex, follow',
      og: { title: 't', description: 'd', type: 'website' as const, siteName: 'S' },
    };
    const html = await render(Search({ ...base, path: '/search', meta, search: found('hit') }));
    expect(html).toContain('name="robots" content="noindex, follow"');
  });
});

describe('Aurora featured image', () => {
  const featuredImage = {
    src: '/uploads/a.jpg',
    srcset: '/uploads/a-medium.jpg 300w, /uploads/a.webp 2000w',
    width: 2000,
    height: 1000,
    alt: 'A "cat"',
  };

  it.each([
    ['post', Single],
    ['page', Page],
  ])('draws it on a %s, eagerly, with srcset, sizes and dimensions', async (_, Template) => {
    const html = await render(Template({ ...base, content: post('Hi'), featuredImage }));
    expect(html).toContain(
      '<img class="np-aurora-featured" src="/uploads/a.jpg"' +
        ' srcset="/uploads/a-medium.jpg 300w, /uploads/a.webp 2000w"' +
        ' sizes="(max-width: 46rem) 100vw, 46rem" width="2000" height="1000" alt="A &quot;cat&quot;"/>',
    );
    expect(html).not.toContain('loading="lazy"');
  });

  it('draws a single size without srcset, and nothing when there is no image', async () => {
    const single = { src: featuredImage.src, width: 2000, height: 1000, alt: featuredImage.alt };
    const html = await render(Single({ ...base, content: post('Hi'), featuredImage: single }));
    expect(html).toContain('class="np-aurora-featured" src="/uploads/a.jpg" width="2000"');
    expect(html).not.toContain('srcset');
    const none = await render(Single({ ...base, content: post('Hi') }));
    expect(none).not.toContain('np-aurora-featured');
  });
});
