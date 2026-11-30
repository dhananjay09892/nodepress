import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  cleanValues,
  validateFields,
  type DialogField,
  type DialogValues,
} from './dialog-fields.js';

export interface DialogSpec {
  title: string;
  submitLabel: string;
  fields: DialogField[];
  /** Called with the trimmed values after the dialog has closed. */
  onSubmit: (values: DialogValues) => void;
}

const inputClass = 'w-full rounded border border-slate-400 bg-white px-3 py-1.5 text-slate-900';
const buttonClass =
  'rounded border border-slate-400 bg-white px-3 py-1.5 text-sm text-slate-900 hover:bg-slate-50';

/**
 * A small modal dialog with labelled fields, built on the native `<dialog>` element: the browser
 * moves focus into it, keeps focus inside, closes it on Escape, makes the page behind it inert and
 * gives focus back to the button that opened it. Replaces `window.prompt`, which has no labels,
 * no error messages and cannot be styled or tested.
 */
export function FieldsDialog({ spec, onClose }: { spec: DialogSpec; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [values, setValues] = useState<DialogValues>(() =>
    Object.fromEntries(spec.fields.map((f) => [f.name, f.initial ?? ''])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const found = validateFields(spec.fields, values);
    setErrors(found);
    const firstBad = spec.fields.find((f) => found[f.name]);
    if (firstBad) {
      ref.current?.querySelector<HTMLInputElement>(`[name="${firstBad.name}"]`)?.focus();
      return;
    }
    // Close first so focus returns to the toolbar button; the editor then takes it for the change.
    ref.current?.close();
    spec.onSubmit(cleanValues(spec.fields, values));
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-full max-w-md rounded bg-white p-0 shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={submit} noValidate className="space-y-3 p-5">
        <h2 id={titleId} className="text-lg font-semibold text-slate-900">
          {spec.title}
        </h2>
        {spec.fields.map((field) => {
          const id = `${titleId}-${field.name}`;
          const describedBy = [
            field.hint ? `${id}-hint` : '',
            errors[field.name] ? `${id}-error` : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <div key={field.name}>
              <label htmlFor={id} className="block text-sm font-medium text-slate-800">
                {field.label}
              </label>
              <input
                id={id}
                name={field.name}
                type="text"
                value={values[field.name] ?? ''}
                onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
                aria-required={field.required ? 'true' : undefined}
                aria-invalid={errors[field.name] ? 'true' : undefined}
                aria-describedby={describedBy || undefined}
                className={inputClass}
              />
              {field.hint && (
                <p id={`${id}-hint`} className="mt-1 text-sm text-slate-700">
                  {field.hint}
                </p>
              )}
              {errors[field.name] && (
                <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-800">
                  {errors[field.name]}
                </p>
              )}
            </div>
          );
        })}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={buttonClass} onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button
            type="submit"
            className={`${buttonClass} bg-slate-900 text-white hover:bg-slate-800`}
          >
            {spec.submitLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
