# Repeater and group fields

Two field types hold structured values inside one custom field. Values are stored as JSON in `content_meta`, returned in `meta` by the content API and described in `/api/v1/openapi.json`.

```ts
registerContentType({
  name: 'profile',
  fields: [
    {
      name: 'links',
      type: 'repeater', // a list of items that share the same sub-fields
      minItems: 1,
      maxItems: 10, // at most 50 (the default)
      fields: [
        { name: 'label', type: 'text' },
        { name: 'url', type: 'text', required: true, pattern: '^https://' },
      ],
    },
    {
      name: 'seo',
      type: 'group', // one object with fixed sub-fields
      fields: [{ name: 'title', type: 'text', maxLength: 60 }],
    },
  ],
});
```

- Sub-fields use the same definitions as top-level fields (`required`, `default`, limits, `select` options and so on). Names must be unique inside the group or repeater and follow the `snake_case` rule.
- Groups and repeaters can nest up to 2 levels (a repeater of sections that each hold a repeater of buttons). A third level is rejected when the field is registered.
- A group or repeater has 1 to 50 sub-fields and a repeater holds at most 50 items. `minItems` and `maxItems` are checked on every write.
- A value is validated as a whole: on update, send the full new list or object. `null` clears an optional field. Defaults inside a group or item are filled in; unknown keys are rejected.
- Errors name the path of the value: `links[2].url`, `seo.title`, `sections[0].buttons[1].v`. Fields that hold several values (`multiple`) keep their dotted path, such as `gallery.1`.
- Plugins add them with `context.admin.addPostField({ field })` like any other field. An invalid definition throws `AdminExtensionError` from `addPostField`.

## In the post edit screen

The "Custom fields" panel draws a group as a fieldset and a repeater as a list of items. `plugins/hello-nodepress` has one of each ("Photo credit" and "Further reading").

- Each item has Move up, Move down and Remove buttons, and each list has Add item. All work from the keyboard: focus follows a moved item, goes into a new one, and moves to a neighbour after a removal.
- Text, number, boolean, date and single-choice select sub-fields are drawn, in nested groups and repeaters too. Media, relation, rich text and multi-select sub-fields are not drawn, and their stored values are kept. A **required** sub-field of those types cannot be filled in here, so new items for it must be added through the API.
- Only the fields that changed are saved, and a group or repeater is sent whole. Removing every item, or emptying every box of a group, clears the field.
- A value the server rejects is shown next to its field with its path (`further_reading[1].address`). A draft does not autosave the same rejected values again; it tries again after the next change.
