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
- The post edit screen does not draw these fields yet (it skips types it has no input for); they are fully usable through the API. The admin UI is N94.
