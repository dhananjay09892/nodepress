import { request, toError } from './api.js';

/** Asks the server for a signed link to the saved version of an item on the real site. */
export async function fetchPreviewLink(
  type: string,
  id: number,
  csrfToken: string,
): Promise<{ url: string; expiresAt: string }> {
  const res = await request(`/api/v1/content/${encodeURIComponent(type)}/${id}/preview-link`, {
    method: 'POST',
    headers: { 'x-csrf-token': csrfToken },
  });
  if (!res.ok) throw await toError(res);
  const body = (await res.json()) as { url?: unknown; expiresAt?: unknown };
  // Only a path on this site is ever opened.
  if (typeof body.url !== 'string' || !body.url.startsWith('/np/preview/')) {
    throw new Error('The server sent an unexpected preview link.');
  }
  return { url: body.url, expiresAt: String(body.expiresAt ?? '') };
}

/**
 * Opens the preview in a new tab. The tab is opened straight away (browsers block tabs opened
 * after a wait) and sent to the link once it is known; it keeps no link back to this page.
 */
export async function openPreview(
  type: string,
  id: number,
  csrfToken: string,
  open: (url: string, target: string) => Window | null = (url, target) => window.open(url, target),
): Promise<void> {
  const tab = open('about:blank', '_blank');
  try {
    const { url } = await fetchPreviewLink(type, id, csrfToken);
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else {
      open(url, '_blank');
    }
  } catch (error) {
    tab?.close();
    throw error;
  }
}
