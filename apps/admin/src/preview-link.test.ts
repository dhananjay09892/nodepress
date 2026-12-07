import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPreviewLink, openPreview } from './preview-link.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('fetchPreviewLink', () => {
  it('posts with the CSRF token and returns the link', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json({ url: '/np/preview/post/7?token=1.x', expiresAt: '2030-01-01' }));
    vi.stubGlobal('fetch', fetchMock);
    const link = await fetchPreviewLink('post', 7, 'csrf-1');
    expect(link.url).toBe('/np/preview/post/7?token=1.x');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/content/post/7/preview-link');
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('x-csrf-token')).toBe('csrf-1');
  });

  it('refuses a link that is not a preview path of this site', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ url: 'https://evil.example/' })));
    await expect(fetchPreviewLink('post', 7, 'c')).rejects.toThrow(/unexpected/);
  });

  it('reports a server error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'not_found' }, 404)));
    await expect(fetchPreviewLink('post', 7, 'c')).rejects.toBeDefined();
  });
});

describe('openPreview', () => {
  it('opens a tab and sends it to the link', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(json({ url: '/np/preview/post/7?token=1.x' })),
    );
    const tab = { opener: 'x', location: { href: '' }, close: vi.fn() };
    const open = vi.fn().mockReturnValue(tab);
    await openPreview('post', 7, 'c', open);
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe('/np/preview/post/7?token=1.x');
  });

  it('closes the tab when the link cannot be made', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'not_found' }, 404)));
    const tab = { opener: null, location: { href: '' }, close: vi.fn() };
    await expect(openPreview('post', 7, 'c', () => tab as unknown as Window)).rejects.toBeDefined();
    expect(tab.close).toHaveBeenCalled();
  });
});
