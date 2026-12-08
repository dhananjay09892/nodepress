import { useState, type FormEvent } from 'react';
import { useI18n } from '../i18n.js';
import { factorChoices, validateCode } from '../two-factor-form.js';

export interface TwoFactorFormProps {
  factors: string[];
  pending: boolean;
  /** Already translated message, or `null`. */
  error: string | null;
  onSubmit: (factor: string, code: string) => void;
  onCancel: () => void;
}

const linkClass = 'text-sm text-indigo-800 underline';

/** The second sign-in step: a code field for whichever factor the user picks. */
export function TwoFactorForm({ factors, pending, error, onSubmit, onCancel }: TwoFactorFormProps) {
  const { t } = useI18n();
  const choices = factorChoices(factors);
  const [factor, setFactor] = useState(choices.initial);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const switchTo = (next: string) => {
    setFactor(next);
    setCode('');
    setProblem(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = validateCode(factor, code);
    setProblem(found);
    if (found === null) onSubmit(factor, code.trim());
  };
  const label =
    factor === 'totp'
      ? t('login.code')
      : factor === 'recovery'
        ? t('login.recoveryCode')
        : t('login.factorCode', { factor });
  const message = problem ?? error;
  const alternatives = [
    ...(factor === choices.initial ? [] : [choices.initial]),
    ...choices.others.filter((id) => id !== factor),
    ...(choices.recovery && factor !== 'recovery' && choices.initial !== 'recovery'
      ? ['recovery']
      : []),
  ];

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <form
        onSubmit={submit}
        noValidate
        className="w-full max-w-sm space-y-5 rounded-lg bg-white p-8 shadow"
        aria-labelledby="login-title"
      >
        <h1 id="login-title" className="text-2xl font-semibold text-slate-900">
          {t('login.title')}
        </h1>

        {message && (
          <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
            {message}
          </p>
        )}

        <div className="space-y-1">
          <label htmlFor="login-code" className="block text-sm font-medium text-slate-700">
            {label}
          </label>
          <input
            // A new field (and focus) for each factor.
            key={factor}
            id="login-code"
            type="text"
            inputMode={factor === 'totp' ? 'numeric' : 'text'}
            autoComplete="one-time-code"
            autoFocus
            maxLength={64}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="w-full rounded border border-slate-400 px-3 py-2 font-mono text-slate-900"
          />
        </div>

        <button
          type="submit"
          disabled={pending}
          className="w-full rounded bg-indigo-700 px-4 py-2 font-medium text-white hover:bg-indigo-800 disabled:opacity-60"
        >
          {t('login.verify')}
        </button>

        <div className="flex flex-col items-start gap-2">
          {alternatives.map((id) => (
            <button key={id} type="button" className={linkClass} onClick={() => switchTo(id)}>
              {id === 'totp'
                ? t('login.useApp')
                : id === 'recovery'
                  ? t('login.useRecovery')
                  : t('login.useFactor', { factor: id })}
            </button>
          ))}
          <button type="button" className={linkClass} onClick={onCancel}>
            {t('login.startOver')}
          </button>
        </div>
      </form>
    </main>
  );
}
