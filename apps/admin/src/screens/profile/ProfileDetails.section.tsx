import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import {
  diffProfile,
  validateProfile,
  type FieldErrors,
  type ProfileField,
} from '../../profile-form.js';
import { describeProfileError, ProfileApiError, updateProfile } from '../../profile.js';
import { defineProfileSection } from '../../profile-sections.js';
import { sessionQuery } from '../../session.js';

const buttonClass =
  'rounded border border-slate-400 bg-white px-3 py-1.5 text-sm text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';
const fieldClass = 'w-full rounded border border-slate-400 px-3 py-1.5 text-slate-900';

function Details() {
  const queryClient = useQueryClient();
  const session = queryClient.getQueryData(sessionQuery.queryKey);
  const [displayName, setDisplayName] = useState(session?.user.displayName ?? '');
  const [email, setEmail] = useState(session?.user.email ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors<ProfileField>>({});
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const current = queryClient.getQueryData(sessionQuery.queryKey);
      if (!current) throw new Error('signed out');
      const patch = diffProfile(current.user, { displayName, email });
      return updateProfile(
        { ...patch, ...(patch.email !== undefined ? { currentPassword } : {}) },
        current.csrfToken,
      );
    },
    onMutate: () => setSaved(false),
    onSuccess: (result) => {
      queryClient.setQueryData(sessionQuery.queryKey, (old) =>
        old ? { user: { ...old.user, ...result.user }, csrfToken: result.csrfToken } : old,
      );
      setDisplayName(result.user.displayName);
      setEmail(result.user.email);
      setCurrentPassword('');
      setSaved(true);
    },
  });

  if (!session) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSaved(false);
    const found = validateProfile(session.user, { displayName, email, currentPassword });
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    if (Object.keys(diffProfile(session.user, { displayName, email })).length === 0) return;
    save.mutate();
  };

  const serverError = save.error instanceof ProfileApiError ? save.error : undefined;
  const shown: FieldErrors<ProfileField> = {
    ...errors,
    ...(serverError?.field === 'displayName' ||
    serverError?.field === 'email' ||
    serverError?.field === 'currentPassword'
      ? { [serverError.field]: describeProfileError(serverError) }
      : {}),
  };
  const generalError =
    save.isError && !(serverError?.field && serverError.field in shown)
      ? describeProfileError(save.error)
      : null;

  const field = (
    id: ProfileField,
    label: string,
    value: string,
    set: (v: string) => void,
    props: { type?: string; autoComplete: string; hint?: string },
  ) => (
    <div>
      <label htmlFor={`profile-${id}`} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      <input
        id={`profile-${id}`}
        type={props.type ?? 'text'}
        value={value}
        autoComplete={props.autoComplete}
        aria-invalid={shown[id] ? true : undefined}
        aria-describedby={shown[id] ? `profile-${id}-error` : undefined}
        onChange={(e) => set(e.target.value)}
        className={fieldClass}
      />
      {props.hint && <p className="mt-1 text-xs text-slate-700">{props.hint}</p>}
      {shown[id] && (
        <p id={`profile-${id}-error`} role="alert" className="mt-1 text-sm text-red-800">
          {shown[id]}
        </p>
      )}
    </div>
  );

  return (
    <form aria-label="Profile details" onSubmit={submit} noValidate className="max-w-md space-y-3">
      {field('displayName', 'Display name', displayName, setDisplayName, {
        autoComplete: 'name',
      })}
      {field('email', 'Email', email, setEmail, { type: 'email', autoComplete: 'email' })}
      {field('currentPassword', 'Current password', currentPassword, setCurrentPassword, {
        type: 'password',
        autoComplete: 'current-password',
        hint: 'Only needed when you change your email address.',
      })}
      <button type="submit" className={buttonClass} disabled={save.isPending}>
        Save profile
      </button>
      {generalError && (
        <p role="alert" className="text-sm text-red-800">
          {generalError}
        </p>
      )}
      <p role="status" className="text-sm text-green-800">
        {saved ? 'Profile saved.' : ''}
      </p>
    </form>
  );
}

export default defineProfileSection({
  id: 'details',
  title: 'Your details',
  order: 10,
  component: Details,
});
