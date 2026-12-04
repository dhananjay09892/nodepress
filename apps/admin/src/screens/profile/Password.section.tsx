import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import {
  validatePasswordChange,
  type FieldErrors,
  type PasswordField,
} from '../../profile-form.js';
import { describeProfileError, ProfileApiError, updateProfile } from '../../profile.js';
import { defineProfileSection } from '../../profile-sections.js';
import { sessionQuery } from '../../session.js';

const buttonClass =
  'rounded border border-slate-400 bg-white px-3 py-1.5 text-sm text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';
const fieldClass = 'w-full rounded border border-slate-400 px-3 py-1.5 text-slate-900';

const FIELDS: Array<{ id: PasswordField; label: string; autoComplete: string }> = [
  { id: 'currentPassword', label: 'Current password', autoComplete: 'current-password' },
  { id: 'newPassword', label: 'New password', autoComplete: 'new-password' },
  { id: 'confirmPassword', label: 'Confirm new password', autoComplete: 'new-password' },
];

const EMPTY = { currentPassword: '', newPassword: '', confirmPassword: '' };

function Password() {
  const queryClient = useQueryClient();
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState<FieldErrors<PasswordField>>({});
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const session = queryClient.getQueryData(sessionQuery.queryKey);
      if (!session) throw new Error('signed out');
      return updateProfile(
        { currentPassword: values.currentPassword, newPassword: values.newPassword },
        session.csrfToken,
      );
    },
    onMutate: () => setSaved(false),
    onSuccess: (result) => {
      // The server started a fresh session for this browser; keep its new CSRF token.
      queryClient.setQueryData(sessionQuery.queryKey, (old) =>
        old ? { user: { ...old.user, ...result.user }, csrfToken: result.csrfToken } : old,
      );
      setValues(EMPTY);
      setSaved(true);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSaved(false);
    const found = validatePasswordChange(values);
    setErrors(found);
    if (Object.keys(found).length === 0) save.mutate();
  };

  const serverError = save.error instanceof ProfileApiError ? save.error : undefined;
  const shown: FieldErrors<PasswordField> = {
    ...errors,
    ...(serverError?.field === 'currentPassword' || serverError?.field === 'newPassword'
      ? { [serverError.field]: describeProfileError(serverError) }
      : {}),
  };
  const generalError =
    save.isError && !(serverError?.field && serverError.field in shown)
      ? describeProfileError(save.error)
      : null;

  return (
    <form aria-label="Change password" onSubmit={submit} noValidate className="max-w-md space-y-3">
      <p className="text-sm text-slate-700">
        Changing your password signs you out everywhere else. This browser stays signed in.
      </p>
      {FIELDS.map(({ id, label, autoComplete }) => (
        <div key={id}>
          <label htmlFor={`password-${id}`} className="block text-sm font-medium text-slate-700">
            {label}
          </label>
          <input
            id={`password-${id}`}
            type="password"
            value={values[id]}
            autoComplete={autoComplete}
            aria-invalid={shown[id] ? true : undefined}
            aria-describedby={shown[id] ? `password-${id}-error` : undefined}
            onChange={(e) => setValues({ ...values, [id]: e.target.value })}
            className={fieldClass}
          />
          {shown[id] && (
            <p id={`password-${id}-error`} role="alert" className="mt-1 text-sm text-red-800">
              {shown[id]}
            </p>
          )}
        </div>
      ))}
      <button type="submit" className={buttonClass} disabled={save.isPending}>
        Change password
      </button>
      {generalError && (
        <p role="alert" className="text-sm text-red-800">
          {generalError}
        </p>
      )}
      <p role="status" className="text-sm text-green-800">
        {saved ? 'Password changed. Other sessions were ended.' : ''}
      </p>
    </form>
  );
}

export default defineProfileSection({
  id: 'password',
  title: 'Password',
  order: 20,
  component: Password,
});
