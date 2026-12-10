import { request, toError } from './api.js';

/** The custom field core already draws a panel for (the featured image picker). */
const CORE_FIELDS = new Set(['featured_image']);

/** A field of a content type, as `GET /api/v1/content-types` describes it. */
export interface TypeField {
  name: string;
  type: string;
  label?: string;
  description?: string;
  required?: boolean;
  /** Select fields only. */
  options?: string[];
  multiple?: boolean;
  multiline?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  maxLength?: number;
  default?: unknown;
  /** Group and repeater fields only. */
  fields?: TypeField[];
  /** Repeater fields only. */
  minItems?: number;
  maxItems?: number;
}

/** The most items a repeater holds when its field sets no lower limit (the server's limit). */
export const MAX_REPEATER_ITEMS = 50;

/**
 * What the form holds for one field: text for most, a checkbox state for booleans, an object for
 * a group and a list of items for a repeater.
 */
export type FieldDraft = string | boolean | GroupDraft | ItemDraft[];

export interface GroupDraft {
  values: Record<string, FieldDraft>;
  /** The stored object, so untouched values (and ones the panel cannot draw) are not changed. */
  source: Record<string, unknown>;
}

export interface ItemDraft extends GroupDraft {
  /** Identifies the item while it moves around the list. Never sent to the server. */
  key: string;
}

const EDITABLE_TYPES = new Set(['text', 'number', 'boolean', 'date', 'select']);

function isDrawable(f: TypeField): boolean {
  if (f.type === 'group' || f.type === 'repeater') return (f.fields ?? []).some(isDrawable);
  return EDITABLE_TYPES.has(f.type) && !(f.type === 'select' && f.multiple === true);
}

/**
 * The fields the "Custom fields" panel draws: text, number, boolean, date, single-choice select,
 * group and repeater fields that core has no panel for. Media, relation, rich text and
 * multi-select fields are skipped for now.
 */
export function panelFields(fields: readonly TypeField[]): TypeField[] {
  return fields.filter((f) => isDrawable(f) && !CORE_FIELDS.has(f.name));
}

/** The sub-fields of a group or repeater that the panel draws. */
export function subFields(field: TypeField): TypeField[] {
  return (field.fields ?? []).filter(isDrawable);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A group that has no stored object starts from the defaults of its sub-fields. */
function toGroupDraft(field: TypeField, value: unknown): GroupDraft {
  const stored = isRecord(value) ? value : undefined;
  const values = Object.fromEntries(
    subFields(field).map((sub) => [
      sub.name,
      toDraft(sub, stored ? stored[sub.name] : sub.default),
    ]),
  );
  return { values, source: stored ?? {} };
}

let itemCount = 0;

function toItemDraft(field: TypeField, value: unknown): ItemDraft {
  itemCount += 1;
  return { key: `item-${itemCount}`, ...toGroupDraft(field, value) };
}

/** An empty repeater item, filled with the defaults of its sub-fields. */
export function newItem(field: TypeField): ItemDraft {
  return toItemDraft(field, undefined);
}

/** The list with the item at `index` swapped with its neighbour; unchanged at either end. */
export function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const next = [...items];
  const target = index + delta;
  if (target < 0 || target >= next.length || index < 0 || index >= next.length) return next;
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

/** The form value for a stored value (`undefined` when the item has none). */
export function toDraft(field: TypeField, value: unknown): FieldDraft {
  switch (field.type) {
    case 'group':
      // A repeater's own default is a list, so a group never takes one from its parent.
      return toGroupDraft(field, value);
    case 'repeater':
      return Array.isArray(value) ? value.map((item) => toItemDraft(field, item)) : [];
    case 'boolean':
      return value === true;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
    case 'date':
      // The server stores a full timestamp; the date input shows the day.
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)
        ? value.slice(0, 10)
        : '';
    default:
      return typeof value === 'string' ? value : '';
  }
}

/** The drafts for every panel field of an item's `meta`. */
export function toDrafts(
  fields: readonly TypeField[],
  meta: Record<string, unknown> | undefined,
): Record<string, FieldDraft> {
  return Object.fromEntries(panelFields(fields).map((f) => [f.name, toDraft(f, meta?.[f.name])]));
}

/**
 * What a draft means, without item keys and stored objects, so two drafts can be compared. The
 * server fills in defaults and rewrites dates, so comparing the values to send would find a
 * change right after every save.
 */
function meaning(field: TypeField, draft: FieldDraft | undefined): unknown {
  const group = (value: GroupDraft | undefined) =>
    subFields(field).map((sub) => meaning(sub, value?.values[sub.name]));
  if (field.type === 'group') return group(draft as GroupDraft | undefined);
  if (field.type === 'repeater') return ((draft ?? []) as ItemDraft[]).map(group);
  return fromDraft(field, draft);
}

const sameDraft = (field: TypeField, a: FieldDraft | undefined, b: FieldDraft | undefined) =>
  JSON.stringify(meaning(field, a)) === JSON.stringify(meaning(field, b));

/** The object to send for a group or repeater item, or `undefined` if part of it is invalid. */
function fromGroup(field: TypeField, draft: GroupDraft): Record<string, unknown> | undefined {
  const drawn = subFields(field);
  const out: Record<string, unknown> = {};
  for (const sub of field.fields ?? []) {
    const kept = draft.source[sub.name];
    const value = draft.values[sub.name];
    if (!drawn.includes(sub) || (kept !== undefined && sameDraft(sub, value, toDraft(sub, kept)))) {
      if (kept !== undefined) out[sub.name] = kept;
      continue;
    }
    const next = fromDraft(sub, value);
    if (next === undefined) return undefined;
    if (sub.type === 'group' || sub.type === 'repeater') {
      if (next !== null) out[sub.name] = next;
    } else if (next === false) {
      // An unchecked box nobody ever set is left out.
      if (sub.required || sub.default !== undefined || kept !== undefined) out[sub.name] = false;
    } else if (next !== null) {
      out[sub.name] = next;
    } else if (sub.default !== undefined) {
      // Leaving it out would bring the default back.
      out[sub.name] = null;
    }
  }
  return out;
}

/**
 * The value to send for a draft: `null` clears the field, `undefined` means the draft is not a
 * valid value (an unfinished number), which is never sent.
 */
export function fromDraft(field: TypeField, draft: FieldDraft | undefined): unknown {
  if (field.type === 'group') {
    const value = fromGroup(field, (draft ?? toGroupDraft(field, undefined)) as GroupDraft);
    if (value === undefined) return undefined;
    return Object.keys(value).length === 0 && !field.required ? null : value;
  }
  if (field.type === 'repeater') {
    const items = ((draft ?? []) as ItemDraft[]).map((item) => fromGroup(field, item));
    if (items.includes(undefined)) return undefined;
    return items.length === 0 && !field.required ? null : items;
  }
  if (field.type === 'boolean') return draft === true;
  const text = typeof draft === 'string' ? draft : '';
  if (field.type === 'number') {
    if (text.trim() === '') return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : undefined;
  }
  return text === '' ? null : text;
}

/**
 * The custom field values that differ between `current` and `saved`, ready for `meta`. Values
 * are compared, not text, so "5.0" after a saved "5" is no change and cannot loop autosave. A
 * group or repeater is sent whole.
 */
export function diffCustom(
  fields: readonly TypeField[],
  current: Record<string, FieldDraft>,
  saved: Record<string, FieldDraft>,
): Record<string, unknown> {
  const changed: Record<string, unknown> = {};
  for (const field of panelFields(fields)) {
    if (sameDraft(field, current[field.name], saved[field.name])) continue;
    const next = fromDraft(field, current[field.name]);
    if (next !== undefined) changed[field.name] = next;
  }
  return changed;
}

/**
 * Which repeater items sit where. Server errors name items by position, so they are only shown
 * while this stays the same.
 */
export function repeaterShape(
  fields: readonly TypeField[],
  drafts: Record<string, FieldDraft>,
): string {
  const shape = (field: TypeField, draft: FieldDraft | undefined): string => {
    if (field.type === 'group') {
      const values = (draft as GroupDraft | undefined)?.values ?? {};
      return subFields(field)
        .map((sub) => shape(sub, values[sub.name]))
        .join('');
    }
    if (field.type !== 'repeater') return '';
    const items = (draft ?? []) as ItemDraft[];
    const inside = items.map(
      (item) =>
        item.key +
        subFields(field)
          .map((sub) => shape(sub, item.values[sub.name]))
          .join(''),
    );
    return `[${inside.join(',')}]`;
  };
  return panelFields(fields)
    .map((field) => shape(field, drafts[field.name]))
    .join(';');
}

/** The content types and their fields. */
export async function fetchTypeFields(type: string): Promise<TypeField[]> {
  const res = await request('/api/v1/content-types');
  if (!res.ok) throw await toError(res);
  const body = (await res.json()) as { types: { name: string; fields?: TypeField[] }[] };
  return body.types.find((t) => t.name === type)?.fields ?? [];
}
