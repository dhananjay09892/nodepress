import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { defineProfileSection } from '../../profile-sections.js';
import { encodeQr, qrPath } from '../../qr.js';
import { sessionQuery } from '../../session.js';
import { groupSecret, recoveryCodesText, validateCode } from '../../two-factor-form.js';
import {
  beginSetup,
  confirmSetup,
  describeTwoFactorError,
  disableTwoFactor,
  fetchTwoFactorStatus,
} from '../../two-factor.js';

const buttonClass =
  'rounded border border-slate-400 bg-white px-3 py-1.5 text-sm text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';
const fieldClass = 'w-full rounded border border-slate-400 px-3 py-1.5 text-slate-900';
const QUIET = 4;

/** Reads the session when it is needed (a request), not while drawing. */
function useSession() {
  const queryClient = useQueryClient();
  return () => {
    const session = queryClient.getQueryData(sessionQuery.queryKey);
    if (!session) throw new Error('signed out');
    return session;
  };
}

function Field(props: {
  id: string;
  label: string;
  type?: 'password' | 'text';
  autoComplete: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label htmlFor={props.id} className="block text-sm font-medium text-slate-700">
        {props.label}
      </label>
      <input
        id={props.id}
        type={props.type ?? 'text'}
        autoComplete={props.autoComplete}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        className={fieldClass}
      />
    </div>
  );
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="text-sm text-red-800">
      {text}
    </p>
  ) : null;
}

/** Drawn here from the URI, so the secret never leaves the browser. */
function QrCode({ text }: { text: string }) {
  const modules = useMemo(() => {
    try {
      return encodeQr(text);
    } catch {
      return null; // Too long to draw; the text key still works.
    }
  }, [text]);
  if (!modules) return null;
  const size = modules.length + QUIET * 2;
  return (
    <svg
      role="img"
      aria-label="QR code for your authenticator app"
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="h-56 w-56"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={qrPath(modules, QUIET)} fill="#000" />
    </svg>
  );
}

/** The recovery codes, shown once; they live in component state only. */
function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const account = useQueryClient().getQueryData(sessionQuery.queryKey)?.user.email ?? '';
  const [copied, setCopied] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopied('Copied to the clipboard.');
    } catch {
      setCopied('Could not copy automatically. Select the codes and copy them.');
    }
  };
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([recoveryCodesText(codes, account)], { type: 'text/plain' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'nodepress-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-3 rounded border border-amber-400 bg-amber-50 p-3">
      <p className="text-sm text-slate-900">
        Two-factor authentication is on. Save these recovery codes now: each one signs you in once
        if you lose your phone, and they cannot be shown again.
      </p>
      <ul aria-label="Recovery codes" className="grid max-w-xs grid-cols-2 gap-1 font-mono text-sm">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass} onClick={() => void copy()}>
          Copy codes
        </button>
        <button type="button" className={buttonClass} onClick={download}>
          Download codes
        </button>
        <button type="button" className={buttonClass} onClick={onDone}>
          I have saved them
        </button>
      </div>
      <p role="status" className="text-sm text-slate-900">
        {copied}
      </p>
    </div>
  );
}

function SetUp({ onEnabled }: { onEnabled: (codes: string[]) => void }) {
  const session = useSession();
  const [password, setPassword] = useState('');
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const start = useMutation({
    mutationFn: () => beginSetup(password, session().csrfToken),
    onSuccess: (result) => {
      setSetup(result);
      setPassword('');
    },
    onError: (error) => setProblem(describeTwoFactorError(error)),
  });
  const confirm = useMutation({
    mutationFn: () => confirmSetup(code.trim(), session().csrfToken),
    onSuccess: onEnabled,
    onError: (error) => setProblem(describeTwoFactorError(error)),
  });

  if (!setup) {
    return (
      <form
        aria-label="Set up two-factor authentication"
        noValidate
        className="max-w-sm space-y-3"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          const missing = password === '' ? 'Enter your current password.' : null;
          setProblem(missing);
          if (!missing) start.mutate();
        }}
      >
        <Field
          id="tf-password"
          label="Current password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
        />
        <Problem text={problem} />
        <button type="submit" className={buttonClass} disabled={start.isPending}>
          Set up
        </button>
      </form>
    );
  }

  return (
    <form
      aria-label="Confirm two-factor authentication"
      noValidate
      className="max-w-sm space-y-3"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const invalid = validateCode('totp', code);
        setProblem(invalid);
        if (!invalid) confirm.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        Scan the QR code with your authenticator app, or type the key into it. Then enter the code
        the app shows.
      </p>
      <QrCode text={setup.otpauthUri} />
      <p className="text-sm text-slate-900">
        Key:{' '}
        <code data-testid="tf-secret" className="font-mono">
          {groupSecret(setup.secret)}
        </code>
      </p>
      <Field
        id="tf-code"
        label="Code from your app"
        autoComplete="one-time-code"
        value={code}
        onChange={setCode}
      />
      <Problem text={problem} />
      <div className="flex gap-2">
        <button type="submit" className={buttonClass} disabled={confirm.isPending}>
          Turn on
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            setSetup(null);
            setCode('');
            setProblem(null);
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function Disable({ onDisabled }: { onDisabled: () => void }) {
  const session = useSession();
  const [currentPassword, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const factor = recovery ? 'recovery' : 'totp';

  const disable = useMutation({
    mutationFn: () =>
      disableTwoFactor({ currentPassword, factor, code: code.trim() }, session().csrfToken),
    onSuccess: onDisabled,
    onError: (error) => setProblem(describeTwoFactorError(error)),
  });

  return (
    <form
      aria-label="Turn off two-factor authentication"
      noValidate
      className="max-w-sm space-y-3"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const invalid =
          currentPassword === '' ? 'Enter your current password.' : validateCode(factor, code);
        setProblem(invalid);
        if (!invalid) disable.mutate();
      }}
    >
      <Field
        id="tf-off-password"
        label="Current password"
        type="password"
        autoComplete="current-password"
        value={currentPassword}
        onChange={setPassword}
      />
      <Field
        id="tf-off-code"
        label={recovery ? 'Recovery code' : 'Code from your app'}
        autoComplete="one-time-code"
        value={code}
        onChange={setCode}
      />
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={recovery} onChange={(e) => setRecovery(e.target.checked)} />
        Use a recovery code
      </label>
      <Problem text={problem} />
      <button type="submit" className={buttonClass} disabled={disable.isPending}>
        Turn off
      </button>
    </form>
  );
}

function TwoFactor() {
  const queryClient = useQueryClient();
  const userId = queryClient.getQueryData(sessionQuery.queryKey)?.user.id;
  const status = useQuery({ queryKey: ['two-factor', userId], queryFn: fetchTwoFactorStatus });
  const [codes, setCodes] = useState<string[] | null>(null);

  // Everything is read again: an administrator held back by the requirement can now go on.
  const refresh = () => queryClient.invalidateQueries();
  // First, so a failed re-read can never take the one-time codes off the screen.
  if (codes) return <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />;
  if (status.isPending) return <p>Loading…</p>;
  if (status.isError) return <p role="alert">Could not load two-factor authentication.</p>;
  if (status.data === null) {
    return (
      <p className="text-sm text-slate-700">
        Two-factor authentication is not turned on for this site.
      </p>
    );
  }
  const { enabled, recoveryCodesRemaining, setupRequired } = status.data;
  return (
    <div className="space-y-3">
      {setupRequired && (
        <p role="alert" className="rounded bg-amber-50 px-3 py-2 text-sm text-slate-900">
          Administrators must use two-factor authentication on this site. Set it up to continue.
        </p>
      )}
      <p className="max-w-2xl text-sm text-slate-700">
        {enabled
          ? `Two-factor authentication is on. Recovery codes left: ${recoveryCodesRemaining}.`
          : 'Ask for a code from an authenticator app, as well as your password, when you sign in.'}
      </p>
      {enabled ? (
        <Disable onDisabled={refresh} />
      ) : (
        <SetUp
          onEnabled={(next) => {
            setCodes(next);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

export default defineProfileSection({
  id: 'two-factor',
  title: 'Two-factor authentication',
  order: 25,
  component: TwoFactor,
});
