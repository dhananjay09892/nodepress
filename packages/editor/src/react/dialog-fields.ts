/** One input in the editor's small dialogs (link address, image URL and alt text, and so on). */
export interface DialogField {
  name: string;
  label: string;
  required?: boolean;
  /**
   * `link` accepts http(s), mailto, tel, site-relative paths (`/about`) and anchors (`#top`);
   * `web` accepts only http(s) addresses. Anything else (such as `javascript:`) is refused.
   */
  kind?: 'text' | 'link' | 'web';
  initial?: string;
  hint?: string;
}

export type DialogValues = Record<string, string>;

const LINK = /^(?:https?:\/\/\S+|mailto:\S+|tel:\S+|\/(?!\/)\S*|#\S*)$/i;
const WEB = /^https?:\/\/\S+$/i;

/** The message to show next to a field, or `undefined` when the value is fine. */
export function validateField(field: DialogField, raw: string): string | undefined {
  const value = raw.trim();
  if (value === '') return field.required ? `${field.label} is required.` : undefined;
  if (field.kind === 'link' && !LINK.test(value))
    return `${field.label} must start with https://, http://, mailto:, tel:, / or #.`;
  if (field.kind === 'web' && !WEB.test(value))
    return `${field.label} must start with https:// or http://.`;
  return undefined;
}

/** Errors by field name for every field that fails; an empty object means the values are valid. */
export function validateFields(
  fields: readonly DialogField[],
  values: DialogValues,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const message = validateField(field, values[field.name] ?? '');
    if (message) errors[field.name] = message;
  }
  return errors;
}

/** The trimmed values, with a key for every field. */
export function cleanValues(fields: readonly DialogField[], values: DialogValues): DialogValues {
  return Object.fromEntries(fields.map((f) => [f.name, (values[f.name] ?? '').trim()]));
}
