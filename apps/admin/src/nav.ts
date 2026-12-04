/** Sections that appear in the sidebar; later tasks replace the placeholders with real screens. */
export const NAV_ITEMS = [
  { to: '/posts', label: 'Posts', labelKey: 'nav.posts' },
  { to: '/pages', label: 'Pages', labelKey: 'nav.pages' },
  { to: '/media', label: 'Media', labelKey: 'nav.media' },
  { to: '/users', label: 'Users', labelKey: 'nav.users' },
  { to: '/settings', label: 'Settings', labelKey: 'nav.settings' },
] as const;
