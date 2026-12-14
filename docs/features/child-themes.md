# Child themes

Add `"parent": "<theme>"` to `theme.json` to build a theme on another one, or scaffold it with `nodepress theme create <name> --child <parent>`.

- Templates: every name of the template hierarchy is tried in the child and then its parents before the next name.
- Assets: `/themes/<child>/assets/…` serves the child's file, else the parent's.
- Settings, menus, widget areas and `supports` merge; the child wins. Saved customizer values are per theme.
- A missing parent or a loop refuses the theme. If it was the chosen `THEME`, Aurora is used instead.

The theme guide in the docs site has the details.
