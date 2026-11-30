# Admin accessibility

The admin is checked with [axe-core](https://github.com/dequelabs/axe-core) in the Playwright job (`apps/admin/e2e/a11y.spec.ts`, helper in `e2e/a11y.ts`), using the WCAG 2.1 A and AA rule tags. A serious or critical violation fails the job and the failure message lists every violation with its rule and the first elements, so one run shows them all. Moderate and minor findings are printed to the test output (none appeared in the first run).

## What the run covers

- The login screen, empty and with an error message.
- Signed in: dashboard, posts, pages, media library, users, the three settings tabs, menus, widgets, customize, plugins, redirects, messages, import, backup, the new post screen (with the block editor) and the editor preview.
- Redirects with a form error and with a filled table.

## What was fixed

| Finding (rule)                                                                                                                             | Fix                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Heading buttons in the editor toolbar showed "H1" to "H4" but were named "Heading 1" and so on (`label-content-name-mismatch`, WCAG 2.5.3) | The accessible name now starts with the visible text: "H1 (Heading 1)" and so on (a first attempt, "Heading 1 (H1)", still failed axe). The keyboard test for the toolbar expects the new name. |

Everything else the run checked passed: names and labels of form fields, color contrast, landmarks (`main`, the `Main` navigation) and heading structure as far as axe tests them.

## Added in N78 (skip link, focus, more states)

- The admin shell has a "Skip to main content" link (the first tab stop, visible when focused) and a focusable `main`, so keyboard users can skip the sidebar.
- A visible `:focus-visible` outline on every control (white inside the dark sidebar).
- More axe states: the web installer, the posts list with content, the edit screen of a saved post, the new post form with a validation error and the editor with text selected.
- Keyboard tests for the skip link and for the focus indicator.

## Added in N79 (dialogs, media library, menu tree)

- The editor no longer uses `window.prompt`. Links, images (address and alt text), embeds and buttons use one labelled dialog built on the native `<dialog>` element: focus moves into it, Escape closes it, focus returns to the toolbar button, and an invalid or missing value is explained next to the field (`role="alert"`, `aria-invalid`). Link addresses must be http(s), mailto, tel, a path or an anchor, so `javascript:` is refused; embeds take http(s) only (`packages/editor/src/react/dialog-fields.ts`, unit tested).
- Media library: the delete confirmation takes focus, Cancel gives it back, and after a delete focus moves to the page heading instead of being lost.
- Menu tree: after moving, indenting or outdenting a link, focus stays on that link's controls even when the pressed button becomes disabled.
- The "Move up" and "Move down" buttons of the menu tree and the widget lists were named "Move X up", which does not contain their visible text (`label-content-name-mismatch`, found by axe in the first CI run of this task). They are now "Move up X" and "Move down X".
- Keyboard-only tests (`e2e/a11y-keyboard.spec.ts`): both editor dialogs (with axe on the open dialog), the media library from selecting a file to deleting it, and the menu tree.

## What is not covered yet

- Reading order and announcements with a real screen reader (the status messages use `role="status"` and `role="alert"`, which axe and the tests check for, but nobody has listened to them).
- Focus order after saving a post and after navigating between screens.
- Moderate and minor findings from newer axe rules (`best-practice` tag) are not part of the run.

## Aurora (the default theme)

`apps/admin/e2e/aurora-a11y.spec.ts` runs against the public site in the same Playwright job:

- axe (WCAG 2.1 A and AA, serious and critical fail) on the front page in the blog layout and in the business layout (previewed with `np_preview`), a post, a page, the 404 page and a page with the contact form block, each in light and dark mode, and again at 320 px width.
- No sideways scrolling at 320 px, nor in a 640 px window (what 200 % zoom looks like on a 1280 px screen).
- The skip link is the first tab stop and moves focus to `main`.
- Every page has one `h1` and no skipped heading levels.
- With reduced motion requested, no element has a transition or animation.

The first complete run found nothing to fix: all of these passed, and the Lighthouse job (accessibility 100 on all four audits) stays above 95. The Lighthouse performance score is a separate gate that varies on shared runners (see the fix in the warm-up of that job).

Not covered by automation: reading order with a screen reader, and the contact form's error messages after a failed submit (axe sees the form only in its empty state).
