import { Link } from '@tanstack/react-router';
import type { FormEvent } from 'react';
import { useI18n } from '../i18n.js';

export interface LoginFormProps {
  email: string;
  password: string;
  pending: boolean;
  /** Already translated message, or `null`. */
  error: string | null;
  /** Offer the "Forgot password?" link (only when the server can send the email). */
  showForgotLink?: boolean;
  onEmail: (value: string) => void;
  onPassword: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
}

/** The sign-in form itself, separate from the data fetching so it can be drawn on its own. */
export function LoginForm(props: LoginFormProps) {
  const { t } = useI18n();
  const { email, password, pending, error, showForgotLink, onEmail, onPassword, onSubmit } = props;
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-5 rounded-lg bg-white p-8 shadow"
        aria-labelledby="login-title"
      >
        <h1 id="login-title" className="text-2xl font-semibold text-slate-900">
          {t('login.title')}
        </h1>

        {error && (
          <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        )}

        <div className="space-y-1">
          <label htmlFor="email" className="block text-sm font-medium text-slate-700">
            {t('login.email')}
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => onEmail(e.target.value)}
            className="w-full rounded border border-slate-400 px-3 py-2 text-slate-900"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="password" className="block text-sm font-medium text-slate-700">
            {t('login.password')}
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => onPassword(e.target.value)}
            className="w-full rounded border border-slate-400 px-3 py-2 text-slate-900"
          />
        </div>

        <button
          type="submit"
          disabled={pending}
          className="w-full rounded bg-indigo-700 px-4 py-2 font-medium text-white hover:bg-indigo-800 disabled:opacity-60"
        >
          {pending ? t('login.submitting') : t('login.submit')}
        </button>

        {showForgotLink === true && (
          <p className="text-sm">
            <Link to="/forgot-password" className="text-indigo-800 underline">
              {t('login.forgot')}
            </Link>
          </p>
        )}
      </form>
    </main>
  );
}
