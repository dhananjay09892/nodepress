import { useId, useLayoutEffect, useRef } from 'react';
import type { FieldIssue } from '../api.js';
import {
  MAX_REPEATER_ITEMS,
  moveItem,
  newItem,
  subFields,
  type FieldDraft,
  type GroupDraft,
  type ItemDraft,
  type TypeField,
} from '../custom-fields.js';

const buttonClass =
  'rounded border border-slate-400 bg-white px-2 py-1 text-sm text-slate-900 hover:bg-slate-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';
const inputClass = 'w-full rounded border border-slate-400 px-3 py-1.5 text-slate-900';
const fieldsetClass = 'min-w-0 space-y-3 rounded border border-slate-300 p-2';
const legendClass = 'px-1 text-sm font-medium text-slate-700';

interface FieldProps {
  field: TypeField;
  /** Where the value sits, written the way the server writes it: `links[2].url`. */
  path: string;
  /** The names of the repeater items around this field, for button names. */
  context: string;
  value: FieldDraft | undefined;
  issues: readonly FieldIssue[];
  onChange: (value: FieldDraft) => void;
}

/** What the server said about this path (`gallery.1` belongs to `gallery`). */
function errorsAt(issues: readonly FieldIssue[], path: string): FieldIssue[] {
  return issues.filter(
    (issue) =>
      issue.path === path ||
      (issue.path.startsWith(`${path}.`) && /^\d+$/.test(issue.path.slice(path.length + 1))),
  );
}

function Errors({ id, errors }: { id: string; errors: FieldIssue[] }) {
  if (errors.length === 0) return null;
  return (
    <p id={id} className="break-words text-sm text-red-800">
      {errors.map((e) => `${e.path}: ${e.message}`).join('; ')}
    </p>
  );
}

function Field(props: FieldProps) {
  if (props.field.type === 'group') return <GroupField {...props} />;
  if (props.field.type === 'repeater') return <RepeaterField {...props} />;
  return <InputField {...props} />;
}

/** The sub-fields of a group, or of one repeater item. */
function SubFields({
  field,
  path,
  context,
  draft,
  issues,
  onChange,
}: {
  field: TypeField;
  path: string;
  context: string;
  draft: GroupDraft;
  issues: readonly FieldIssue[];
  onChange: (values: GroupDraft['values']) => void;
}) {
  return subFields(field).map((sub) => (
    <Field
      key={sub.name}
      field={sub}
      path={`${path}.${sub.name}`}
      context={context}
      value={draft.values[sub.name]}
      issues={issues}
      onChange={(value) => onChange({ ...draft.values, [sub.name]: value })}
    />
  ));
}

function GroupField({ field, path, context, value, issues, onChange }: FieldProps) {
  const id = useId();
  const draft = (value ?? { values: {}, source: {} }) as GroupDraft;
  const errors = errorsAt(issues, path);
  const describedBy = [field.description && `${id}-help`, errors.length > 0 && `${id}-error`]
    .filter(Boolean)
    .join(' ');
  return (
    <fieldset className={fieldsetClass} aria-describedby={describedBy || undefined}>
      <legend className={legendClass}>{field.label ?? field.name}</legend>
      {field.description && (
        <p id={`${id}-help`} className="text-xs text-slate-600">
          {field.description}
        </p>
      )}
      <Errors id={`${id}-error`} errors={errors} />
      <SubFields
        field={field}
        path={path}
        context={context}
        draft={draft}
        issues={issues}
        onChange={(values) => onChange({ ...draft, values })}
      />
    </fieldset>
  );
}

/**
 * A list of items with Add, Remove, Move up and Move down. The buttons stay focusable when they
 * cannot act (`aria-disabled`), so a keyboard user does not lose their place.
 */
function RepeaterField({ field, path, context, value, issues, onChange }: FieldProps) {
  const id = useId();
  const label = field.label ?? field.name;
  const name = context ? `${context} ${label}` : label;
  const items = (value ?? []) as ItemDraft[];
  const full = items.length >= (field.maxItems ?? MAX_REPEATER_ITEMS);
  const errors = errorsAt(issues, path);
  const root = useRef<HTMLFieldSetElement>(null);
  // Where focus goes once the list has been redrawn.
  const focusNext = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (focusNext.current === null) return;
    root.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = null;
  });

  const action = (key: string, verb: string) => `[data-action="${key}:${verb}"]`;

  const add = () => {
    if (full) return;
    const item = newItem(field);
    focusNext.current = `[data-item="${item.key}"] :is(input, select, textarea)`;
    onChange([...items, item]);
  };
  const remove = (index: number) => {
    const rest = items.filter((_, i) => i !== index);
    const neighbour = rest[Math.min(index, rest.length - 1)];
    focusNext.current = neighbour ? action(neighbour.key, 'remove') : action(id, 'add');
    onChange(rest);
  };
  const move = (index: number, delta: -1 | 1) => {
    if (index + delta < 0 || index + delta >= items.length) return;
    focusNext.current = action(items[index]!.key, delta === -1 ? 'up' : 'down');
    onChange(moveItem(items, index, delta));
  };

  const describedBy = [field.description && `${id}-help`, errors.length > 0 && `${id}-error`]
    .filter(Boolean)
    .join(' ');

  return (
    <fieldset ref={root} className={fieldsetClass} aria-describedby={describedBy || undefined}>
      <legend className={legendClass}>{label}</legend>
      {field.description && (
        <p id={`${id}-help`} className="text-xs text-slate-600">
          {field.description}
        </p>
      )}
      <Errors id={`${id}-error`} errors={errors} />
      {items.length === 0 && <p className="text-sm text-slate-700">No items yet.</p>}
      {items.map((item, index) => {
        const itemName = `${name} item ${index + 1}`;
        const itemPath = `${path}[${index}]`;
        const itemErrors = errorsAt(issues, itemPath);
        const button = (verb: string, text: string, onClick: () => void, off = false) => (
          <button
            type="button"
            className={buttonClass}
            data-action={`${item.key}:${verb}`}
            aria-label={`${text} ${itemName}`}
            aria-disabled={off || undefined}
            onClick={onClick}
          >
            {text}
          </button>
        );
        return (
          <fieldset key={item.key} data-item={item.key} className={fieldsetClass}>
            <legend className={legendClass}>{itemName}</legend>
            <Errors id={`${id}-${item.key}-error`} errors={itemErrors} />
            <SubFields
              field={field}
              path={itemPath}
              context={itemName}
              draft={item}
              issues={issues}
              onChange={(values) =>
                onChange(items.map((other, i) => (i === index ? { ...item, values } : other)))
              }
            />
            <div className="flex flex-wrap gap-2">
              {button('up', 'Move up', () => move(index, -1), index === 0)}
              {button('down', 'Move down', () => move(index, 1), index === items.length - 1)}
              {button('remove', 'Remove', () => remove(index))}
            </div>
          </fieldset>
        );
      })}
      <button
        type="button"
        className={buttonClass}
        data-action={`${id}:add`}
        aria-label={`Add item to ${name}`}
        aria-disabled={full || undefined}
        onClick={add}
      >
        Add item
      </button>
    </fieldset>
  );
}

function InputField({ field, path, value, issues, onChange }: FieldProps) {
  const id = useId();
  const label = field.label ?? field.name;
  const errors = errorsAt(issues, path);
  const invalid = errors.length > 0 || undefined;
  const describedBy =
    [field.description && `${id}-help`, invalid && `${id}-error`].filter(Boolean).join(' ') ||
    undefined;
  const notes = (
    <>
      {field.description && (
        <p id={`${id}-help`} className="text-xs text-slate-600">
          {field.description}
        </p>
      )}
      <Errors id={`${id}-error`} errors={errors} />
    </>
  );
  if (field.type === 'boolean') {
    return (
      <div className="space-y-1">
        <label htmlFor={id} className="flex items-center gap-2 text-sm text-slate-800">
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            onChange={(e) => onChange(e.target.checked)}
          />
          {label}
        </label>
        {notes}
      </div>
    );
  }
  const text = typeof value === 'string' ? value : '';
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      {field.type === 'select' ? (
        <select
          id={id}
          value={text}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputClass} bg-white`}
        >
          <option value="">(none)</option>
          {(field.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : field.type === 'text' && field.multiline ? (
        <textarea
          id={id}
          rows={3}
          value={text}
          maxLength={field.maxLength}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
          className={inputClass}
        />
      ) : (
        <input
          id={id}
          type={field.type === 'date' ? 'date' : field.type === 'number' ? 'number' : 'text'}
          value={text}
          maxLength={field.type === 'text' ? field.maxLength : undefined}
          min={field.type === 'number' ? field.min : undefined}
          max={field.type === 'number' ? field.max : undefined}
          step={field.type === 'number' ? (field.integer ? 1 : 'any') : undefined}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
          className={inputClass}
        />
      )}
      {notes}
    </div>
  );
}

/** Fields added by plugins (and other custom fields core has no panel for). */
export function CustomFieldsPanel({
  fields,
  values,
  issues,
  onChange,
}: {
  fields: TypeField[];
  values: Record<string, FieldDraft>;
  /** The values the server rejected in the last save. */
  issues: readonly FieldIssue[];
  onChange: (name: string, value: FieldDraft) => void;
}) {
  if (fields.length === 0) return null;
  return (
    <div className="rounded bg-white p-4 shadow">
      <h2 className="text-base font-semibold text-slate-900">Custom fields</h2>
      <div className="mt-2 space-y-3">
        {fields.map((field) => (
          <Field
            key={field.name}
            field={field}
            path={field.name}
            context=""
            value={values[field.name]}
            issues={issues}
            onChange={(value) => onChange(field.name, value)}
          />
        ))}
      </div>
    </div>
  );
}
