---
title: Build a theme
description: Make a TSX theme with WordPress-style templates.
---

A theme is a folder with a `theme.json` and templates. Start from the Starter theme:

```bash
nodepress theme create my-theme
```

## theme.json

`name` must equal the folder name. `version` is required; `title`, `description`, `supports` and `settings` are optional. Settings declare a schema and defaults; overrides are checked against it.

## Templates

Templates are TSX components with a default export. They receive `siteName`, `path`, `status`, `content`, `html` and `theme.assetsUrl`, and return markup. The template tried first depends on what is shown:

- Pages: `page-{slug}`, then `page`, `single`, `index`.
- Other content: `single-{type}`, then `single`, `index`.
- Not found: `404`, then `index`.
- Front page: `front`, then `index`. It also receives `tagline`, `posts` and `settings`.

Plugins can change the list of names tried with the `template:resolve` filter.

## Assets

Files in the theme's `assets` folder are served at `/themes/<name>/assets/...` with caching headers.

## Child themes

A child theme changes parts of another theme without copying it, so updates to the parent still reach your site. Scaffold one next to its parent:

```bash
nodepress theme create my-aurora --child aurora
```

It adds `"parent": "aurora"` to `theme.json`. Parents can have parents of their own.

- **Templates.** Each name in the list above is looked up in the child, then in the parent, before the next name is tried. A parent's `single-post` therefore beats a child's `single`. If a child template fails to load, the parent's is used.
- **Assets.** A file under `/themes/my-aurora/assets/` comes from the child, else from the parent. An `assets/style.css` in the child replaces the parent's whole stylesheet, so copy it before you edit it.
- **Settings.** The child inherits the parent's settings, menu locations, widget areas and `supports`, and wins where both declare the same one. Settings merge one by one, so `"accent": { "default": "#aa0000" }` changes only the default. Saved customizer values are kept per theme.

If a parent is not installed, or parents form a loop, the child theme is refused, the log says why, and the site uses the default theme (Aurora).

## Activating

Set `THEME` to the folder name. Themes are read from `./themes` (`THEMES_DIR` overrides). If a theme is missing or a template throws, the built-in page is shown, so a theme can never take the site down.
