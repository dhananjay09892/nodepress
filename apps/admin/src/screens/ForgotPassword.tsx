import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { describeResetError, requestPasswordReset } from '../password-reset.js';

export function ForgotPasswordScreen() {
  const [email, setEmail] = useState('');
  const send = useMutation({ mutationFn: () => requestPasswordReset(email.trim()) });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate();
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-5 rounded-lg bg-white p-8 shadow"
        aria-labelledby="forgot-title"
      >
        <h1 id="forgot-title" className="text-2xl font-semibold text-slate-900">
          Reset your password
        </h1>

        {send.isSuccess ? (
          <p role="status" className="rounded bg-green-50 px-3 py-2 text-sm text-green-900">
            If that address belongs to an account, an email with a reset link is on its way. The
            link works once and for one hour.
          </p>
        ) : (
          <>
            <p className="text-sm text-slate-700">
              Enter the email address of your account and we will send you a link to choose a new
              password.
            </p>
            {send.isError && (
              <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
                {describeResetError(send.error)}
              </p>
            )}
            <div className="space-y-1">
              <label htmlFor="reset-email" className="block text-sm font-medium text-slate-700">
                Email
              </label>
              <input
                id="reset-email"
                name="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded border border-slate-400 px-3 py-2 text-slate-900"
              />
            </div>
            <button
              type="submit"
              disabled={send.isPending}
              className="w-full rounded bg-indigo-700 px-4 py-2 font-medium text-white hover:bg-indigo-800 disabled:opacity-60"
            >
              {send.isPending ? 'Sending…' : 'Send reset link'}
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
