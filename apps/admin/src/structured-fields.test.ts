import { describe, expect, it } from 'vitest';
import {
  diffCustom,
  fromDraft,
  moveItem,
  newItem,
  panelFields,
  repeaterShape,
  toDraft,
  toDrafts,
  type GroupDraft,
  type ItemDraft,
  type TypeField,
} from './custom-fields.js';

const links: TypeField = {
  name: 'links',
  type: 'repeater',
  fields: [
    { name: 'label', type: 'text' },
    { name: 'url', type: 'text', required: true },
  ],
};
const credit: TypeField = {
  name: 'credit',
  type: 'group',
  fields: [
    { name: 'who', type: 'text' },
    { name: 'year', type: 'number' },
    { name: 'day', type: 'date' },
    { name: 'photo', type: 'media' },
    { name: 'show', type: 'boolean', default: true },
  ],
};
const plain: TypeField = {
  name: 'plain',
  type: 'group',
  fields: [
    { name: 'a', type: 'text' },
    { name: 'on', type: 'boolean' },
  ],
};
const fields = [links, credit, plain];

const items = (draft: unknown) => draft as ItemDraft[];
const group = (draft: unknown) => draft as GroupDraft;
const withValue = (draft: GroupDraft, name: string, value: string | boolean): GroupDraft => ({
  ...draft,
  values: { ...draft.values, [name]: value },
});

describe('panelFields with groups and repeaters', () => {
  it('keeps them when they hold something the panel can draw', () => {
    const hidden: TypeField = {
      name: 'pics',
      type: 'group',
      fields: [{ name: 'one', type: 'media' }],
    };
    const nested: TypeField = { name: 'outer', type: 'repeater', fields: [credit] };
    expect(panelFields([links, hidden, nested]).map((f) => f.name)).toEqual(['links', 'outer']);
  });
});

describe('drafts of groups and repeaters', () => {
  it('turns stored values into form values and back unchanged', () => {
    const stored = {
      who: 'Ada',
      year: 1843,
      day: '2027-02-03T10:30:00.000Z',
      photo: 7,
      show: false,
    };
    const draft = group(toDraft(credit, stored));
    expect(draft.values).toEqual({ who: 'Ada', year: '1843', day: '2027-02-03', show: false });
    // Untouched values, including ones the panel cannot draw, come back exactly as stored.
    expect(fromDraft(credit, draft)).toEqual(stored);
    expect(fromDraft(credit, withValue(draft, 'who', 'Grace'))).toEqual({
      ...stored,
      who: 'Grace',
    });
  });

  it('gives each repeater item its own key', () => {
    const draft = items(toDraft(links, [{ url: 'a' }, { url: 'b' }]));
    expect(draft.map((i) => i.values['url'])).toEqual(['a', 'b']);
    expect(new Set(draft.map((i) => i.key)).size).toBe(2);
    expect(toDraft(links, undefined)).toEqual([]);
  });

  it('fills defaults into a new item and an absent group', () => {
    expect(newItem(credit).values['show']).toBe(true);
    expect(group(toDraft(credit, undefined)).values['show']).toBe(true);
    // A stored group without the value keeps it unset.
    expect(group(toDraft(credit, { who: 'x' })).values['show']).toBe(false);
  });

  it('keeps an unchecked box that has a default of true', () => {
    const draft = withValue(group(toDraft(credit, undefined)), 'show', false);
    expect(fromDraft(credit, draft)).toEqual({ show: false });
  });

  it('leaves out empty values, and clears an empty group or repeater with null', () => {
    const filled = group(toDraft(plain, { a: 'x' }));
    expect(fromDraft(plain, filled)).toEqual({ a: 'x' });
    expect(fromDraft(plain, withValue(filled, 'a', ''))).toBeNull();
    expect(fromDraft(links, [])).toBeNull();
    expect(fromDraft({ ...links, required: true }, [])).toEqual([]);
    expect(fromDraft(links, [newItem(links)])).toEqual([{}]);
  });

  it('is not a value while a number inside is unfinished', () => {
    const draft = withValue(group(toDraft(credit, {})), 'year', '-');
    expect(fromDraft(credit, draft)).toBeUndefined();
  });
});

describe('diffCustom with groups and repeaters', () => {
  const saved = toDrafts(fields, { links: [{ url: 'a' }, { url: 'b' }] });

  it('sends nothing when nothing changed, even though item keys differ after a reload', () => {
    expect(diffCustom(fields, { ...saved }, saved)).toEqual({});
    const reloaded = toDrafts(fields, { links: [{ url: 'a' }, { url: 'b' }] });
    expect(diffCustom(fields, saved, reloaded)).toEqual({});
  });

  it('sends the whole list when it is reordered, and only that field', () => {
    const moved = moveItem(items(saved['links']), 1, -1);
    expect(diffCustom(fields, { ...saved, links: moved }, saved)).toEqual({
      links: [{ url: 'b' }, { url: 'a' }],
    });
  });

  it('sends null when the last item is removed', () => {
    expect(diffCustom(fields, { ...saved, links: [] }, saved)).toEqual({ links: null });
  });

  it('sees no change once the server has filled in and reformatted what was sent', () => {
    const typed = withValue(group(toDraft(credit, undefined)), 'day', '2027-02-03');
    const server = toDraft(credit, { day: '2027-02-03T00:00:00.000Z', show: true });
    expect(diffCustom([credit], { credit: typed }, { credit: server })).toEqual({});
  });
});

describe('moveItem and repeaterShape', () => {
  it('stays put at either end', () => {
    const list = items(toDraft(links, [{ url: 'a' }, { url: 'b' }]));
    expect(moveItem(list, 0, -1)).toEqual(list);
    expect(moveItem(list, 1, 1)).toEqual(list);
  });

  it('changes when items move, not when text is typed', () => {
    const drafts = toDrafts([links], { links: [{ url: 'a' }, { url: 'b' }] });
    const list = items(drafts['links']);
    const typed = [{ ...list[0]!, values: { url: 'z' } }, list[1]!];
    expect(repeaterShape([links], { links: typed })).toBe(repeaterShape([links], drafts));
    expect(repeaterShape([links], { links: moveItem(list, 0, 1) })).not.toBe(
      repeaterShape([links], drafts),
    );
  });
});
