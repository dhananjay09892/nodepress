import { definePlugin } from '@nodepress/sdk';

/** The line added to the end of every post until someone changes it in the admin. */
export const DEFAULT_CLOSING_LINE = 'Thanks for reading!';

/**
 * The smallest useful NodePress plugin. Copy this folder to start your own.
 *
 * - Logs a greeting when the site is ready (an action).
 * - Adds a friendly line to the end of every post (a filter).
 * - Adds a "Subtitle" field, a "Photo credit" group and a "Further reading" repeater to the post
 *   edit screen (an admin extension point).
 * - Adds a "Hello" page to the admin where that line can be changed (an admin extension point:
 *   a page made of a settings panel, plus a sidebar menu item that opens it).
 * - Answers `GET /api/v1/plugins/hello-nodepress/greeting` (an HTTP route; `capability: 'public'`
 *   means anyone may call it, use a capability name such as `manage_options` to restrict it).
 */
export default definePlugin({
  name: 'hello-nodepress',
  version: '0.0.0',
  description: 'Example plugin showing actions, filters and an admin settings page',
  setup({ hooks, logger, admin, routes }) {
    hooks.addAction('core:ready', () => {
      logger.info('Hello from hello-nodepress 👋');
    });

    // A page with one settings panel. The admin draws the form from this description and saves
    // the values for you; only administrators (`manage_options`) can open it unless you set
    // `capability`.
    admin.addPage({
      id: 'settings',
      title: 'Hello settings',
      description: 'Choose what the Hello plugin adds to your posts.',
      panels: [
        {
          id: 'closing',
          title: 'Closing',
          fields: [
            {
              name: 'closing_line',
              type: 'text',
              label: 'Closing line',
              description: 'Shown at the end of every post. Leave empty to use the default.',
              maxLength: 200,
              default: DEFAULT_CLOSING_LINE,
            },
            {
              name: 'show_closing_line',
              type: 'boolean',
              label: 'Show the closing line',
              default: true,
            },
          ],
        },
      ],
    });
    // A custom field in the post edit sidebar ("Custom fields" panel). Its value is stored with
    // the post and returned in the content API's `meta`.
    admin.addPostField({
      field: {
        name: 'subtitle',
        type: 'text',
        label: 'Subtitle',
        description: 'A short line shown under the title.',
        maxLength: 200,
      },
      contentTypes: ['post'],
    });
    // Structured fields: a `group` holds a fixed set of sub-fields, a `repeater` a list of them.
    admin.addPostField({
      field: {
        name: 'photo_credit',
        type: 'group',
        label: 'Photo credit',
        fields: [
          { name: 'photographer', type: 'text', label: 'Photographer', maxLength: 100 },
          { name: 'licence', type: 'select', label: 'Licence', options: ['CC BY', 'CC0'] },
        ],
      },
      contentTypes: ['post'],
    });
    admin.addPostField({
      field: {
        name: 'further_reading',
        type: 'repeater',
        label: 'Further reading',
        maxItems: 10,
        fields: [
          { name: 'text', type: 'text', label: 'Link text', maxLength: 100 },
          {
            name: 'address',
            type: 'text',
            label: 'Web address',
            required: true,
            pattern: '^https://',
          },
        ],
      },
      contentTypes: ['post'],
    });
    admin.addMenuItem({ id: 'hello', label: 'Hello', page: 'settings', order: 90 });

    // A route under /api/v1/plugins/hello-nodepress/. The server checks the capability (and, for
    // writes, the CSRF token) before the handler runs, and a handler that throws answers 500.
    routes.add({
      method: 'GET',
      path: '/greeting',
      capability: 'public',
      handler: async () => {
        let line = DEFAULT_CLOSING_LINE;
        try {
          const settings = await admin.getSettings('settings', 'closing');
          if (typeof settings['closing_line'] === 'string') line = settings['closing_line'];
        } catch {
          // Settings are optional: without them the default line is used.
        }
        return { json: { message: line } };
      },
    });

    hooks.addFilter(
      'post:content',
      async (html) => {
        let settings: Record<string, unknown> = {};
        try {
          settings = await admin.getSettings('settings', 'closing');
        } catch {
          // Settings are optional: without them the default line is used.
        }
        if (settings['show_closing_line'] === false) return html;
        const line = String(settings['closing_line'] ?? DEFAULT_CLOSING_LINE);
        return `${String(html)}\n<p>${escapeHtml(line)}</p>`;
      },
      { priority: 99 },
    );
  },
});

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}
