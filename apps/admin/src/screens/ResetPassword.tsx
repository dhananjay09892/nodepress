import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import {
  confirmPasswordReset,
  describeResetError,
  tokenFromSearch,
  validateNewPassword,
} from '../password-reset.js';

export function ResetPasswordScreen() {
  const [token] = useState(() => tokenFromSearch(window.location.search));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({ mutationFn: () => confirmPasswordReset(token, password) });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const invalid = validateNewPassword(password, confirm);
    setProblem(invalid);
    if (!invalid) save.mutate();
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-5 rounded-lg bg-white p-8 shadow"
        aria-labelledby="reset-title"
      >
        <h1 id="reset-title" className="text-2xl font-semibold text-slate-900">
          Choose a new password
        </h1>

        {token === '' ? (
          <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
            This reset link is incomplete. Ask for a new one.
          </p>
        ) : save.isSuccess ? (
          <p role="status" className="rounded bg-green-50 px-3 py-2 text-sm text-green-900">
            Your password has been changed and you were signed out everywhere. You can sign in with
            the new password now.
          </p>
        ) : (
          <>
            {(problem || save.isError) && (
              <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
                {problem ?? describeResetError(save.error)}
              </p>
            )}
            <div className="space-y-1">
              <label htmlFor="new-password" className="block text-sm font-medium text-slate-700">
                New password
              </label>
              <input
                id="new-password"
                name="password"
                type="password"
                autoComplete="new-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded border border-slate-400 px-3 py-2 text-slate-900"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="confirm-password"
                className="block text-sm font-medium text-slate-700"
              >
                Repeat the new password
              </label>
              <input
                id="confirm-password"
                name="confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="w-full rounded border border-slate-400 px-3 py-2 text-slate-900"
              />
            </div>
            <button
              type="submit"
              disabled={save.isPending}
              className="w-full rounded bg-indigo-700 px-4 py-2 font-medium text-white hover:bg-indigo-800 disabled:opacity-60"
            >
              {save.isPending ? 'Saving…' : 'Change password'}
            </button>
          </>
        )}

        <p className="text-sm">
          <Link to="/login" className="text-indigo-800 underline">
            Back to sign in
          </Link>
        </p>
      </form>
    </main>
  );
}
