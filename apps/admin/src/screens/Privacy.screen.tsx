import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  describeAction,
  describeCounts,
  describePrivacyError,
  erasePersonalData,
  exportPersonalData,
  fetchAudit,
  fetchRetention,
  parseDaysInput,
  PrivacyApiError,
  saveRetention,
} from '../privacy.js';
import { defineScreen } from '../screen-types.js';
import { sessionQuery } from '../session.js';

const buttonClass =
  'rounded border border-slate-400 bg-white px-3 py-1.5 text-sm text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';
const dangerClass =
  'rounded border border-red-800 bg-red-800 px-3 py-1.5 text-sm text-white hover:bg-red-900 disabled:cursor-not-allowed disabled:opacity-50';
const fieldClass = 'w-full rounded border border-slate-400 px-3 py-1.5 text-slate-900';
const panelClass = 'space-y-3 rounded bg-white p-4 shadow';

function csrf(queryClient: ReturnType<typeof useQueryClient>): string {
  const session = queryClient.getQueryData(sessionQuery.queryKey);
  if (!session) throw new Error('signed out');
  return session.csrfToken;
}

function fieldError(error: unknown, field: string): string | undefined {
  return error instanceof PrivacyApiError && error.status === 400 && error.field === field
    ? describePrivacyError(error)
    : undefined;
}

function ExportPanel({ email, setEmail }: { email: string; setEmail: (v: string) => void }) {
  const queryClient = useQueryClient();
  const run = useMutation({
    mutationFn: () => exportPersonalData(email),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['privacy-audit'] }),
  });
  const file = useMemo(
    () => (run.data ? URL.createObjectURL(new Blob([run.data.text], { type: 'application/json' })) : null),
    [run.data],
  );
  useEffect(() => () => (file ? URL.revokeObjectURL(file) : undefined), [file]);
  const emailError = fieldError(run.error, 'email');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run.mutate();
  };
  const found = run.data?.data;

  return (
    <section aria-labelledby="export-heading" className={panelClass}>
      <h2 id="export-heading" className="text-lg font-semibold text-slate-900">
        Export personal data
      </h2>
      <p className="text-sm text-slate-700">
        Everything stored about an email address: the account (never the password), content they
        wrote, contact messages and the names of API tokens.
      </p>
      <form aria-label="Export personal data" onSubmit={submit} className="space-y-3">
        <div>
          <label htmlFor="privacy-email" className="block text-sm font-medium text-slate-700">
            Email address to export
          </label>
          <input
            id="privacy-email"
            type="email"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? 'privacy-email-error' : undefined}
            className={fieldClass}
          />
          {emailError && (
            <p id="privacy-email-error" role="alert" className="mt-1 text-xs text-red-800">
              {emailError}
            </p>
          )}
        </div>
        <button type="submit" className={buttonClass} disabled={run.isPending}>
          Export data
        </button>
      </form>
      {run.isError && !emailError && (
        <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
          {describePrivacyError(run.error)}
        </p>
      )}
      {found && (
        <div role="status" className="space-y-2 rounded bg-slate-50 px-3 py-2 text-sm text-slate-900">
          <p>
            Found for {found.email}: {describeCounts(found.counts)}.
          </p>
          {file && (
            <a href={file} download="personal-data-export.json" className="underline">
              Download the JSON file
            </a>
          )}
        </div>
      )}
    </section>
  );
}

function ErasePanel({ email, setEmail }: { email: string; setEmail: (v: string) => void }) {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState('');
  const erase = useMutation({
    mutationFn: () => erasePersonalData(email, confirm, csrf(queryClient)),
    onSuccess: async () => {
      setConfirm('');
      await queryClient.invalidateQueries({ queryKey: ['privacy-audit'] });
      await queryClient.invalidateQueries({ queryKey: ['contact-messages'] });
    },
  });
  const matches = email.trim() !== '' && confirm.trim().toLowerCase() === email.trim().toLowerCase();
  const confirmError = fieldError(erase.error, 'confirm') ?? fieldError(erase.error, 'email');
  const result = erase.data;

  return (
    <section aria-labelledby="erase-heading" className={panelClass}>
      <h2 id="erase-heading" className="text-lg font-semibold text-slate-900">
        Erase personal data
      </h2>
      <p className="text-sm text-slate-700">
        Deletes the contact messages from this address, anonymises the account (the content it
        wrote stays, with no author) and ends its sessions and API tokens. This cannot be undone.
      </p>
      <form
        aria-label="Erase personal data"
        onSubmit={(event) => {
          event.preventDefault();
          erase.mutate();
        }}
        className="space-y-3"
      >
        <div>
          <label htmlFor="erase-email" className="block text-sm font-medium text-slate-700">
            Email address to erase
          </label>
          <input
            id="erase-email"
            type="email"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={fieldClass}
          />
        </div>
        <div>
          <label htmlFor="erase-confirm" className="block text-sm font-medium text-slate-700">
            Type the email address again to confirm
          </label>
          <input
            id="erase-confirm"
            autoComplete="off"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={confirmError ? true : undefined}
            aria-describedby={confirmError ? 'erase-confirm-error' : undefined}
            className={fieldClass}
          />
          {confirmError && (
            <p id="erase-confirm-error" role="alert" className="mt-1 text-xs text-red-800">
              {confirmError}
            </p>
          )}
        </div>
        <button type="submit" className={dangerClass} disabled={!matches || erase.isPending}>
          Erase data
        </button>
      </form>
      {erase.isError && !confirmError && (
        <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
          {describePrivacyError(erase.error)}
        </p>
      )}
      {result && (
        <p role="status" className="rounded bg-slate-50 px-3 py-2 text-sm text-slate-900">
          Erased {result.email}:{' '}
          {describeCounts({
            user: result.userAnonymised ? 1 : 0,
            contentKept: result.contentKept,
            contactDeleted: result.contactDeleted,
            apiTokens: result.tokensRevoked,
            sessions: result.sessionsEnded,
          })}
          .
        </p>
      )}
    </section>
  );
}

function RetentionPanel({ initial }: { initial: number }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(initial === 0 ? '' : String(initial));
  const days = parseDaysInput(text);
  const save = useMutation({
    mutationFn: () => saveRetention(days ?? 0, csrf(queryClient)),
    onSuccess: (saved) => queryClient.setQueryData(['privacy-retention'], saved),
  });
  return (
    <section aria-labelledby="retention-heading" className={panelClass}>
      <h2 id="retention-heading" className="text-lg font-semibold text-slate-900">
        Contact message retention
      </h2>
      <form
        aria-label="Contact message retention"
        onSubmit={(event) => {
          event.preventDefault();
          if (days !== null) save.mutate();
        }}
        className="space-y-3"
      >
        <div>
          <label htmlFor="retention-days" className="block text-sm font-medium text-slate-700">
            Delete contact messages after this many days
          </label>
          <input
            id="retention-days"
            inputMode="numeric"
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-describedby="retention-help"
            aria-invalid={days === null ? true : undefined}
            className={`${fieldClass} sm:w-40`}
          />
          <p id="retention-help" className="mt-1 text-xs text-slate-700">
            Leave empty to keep messages. A daily job deletes older ones (1 to 3650 days).
          </p>
          {days === null && (
            <p role="alert" className="mt-1 text-xs text-red-800">
              Use a whole number of days from 1 to 3650, or leave it empty.
            </p>
          )}
        </div>
        <button type="submit" className={buttonClass} disabled={days === null || save.isPending}>
          Save retention
        </button>
      </form>
      {save.isError && (
        <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
          {describePrivacyError(save.error)}
        </p>
      )}
      {save.isSuccess && (
        <p role="status" className="text-sm text-slate-900">
          Saved. {save.data === 0 ? 'Messages are kept.' : `Messages older than ${save.data} days are deleted daily.`}
        </p>
      )}
    </section>
  );
}

function AuditPanel() {
  const audit = useQuery({ queryKey: ['privacy-audit'], queryFn: () => fetchAudit(1) });
  return (
    <section aria-labelledby="audit-heading" className={panelClass}>
      <h2 id="audit-heading" className="text-lg font-semibold text-slate-900">
        Audit log
      </h2>
      <p className="text-sm text-slate-700">
        Who did what and when, with counts only. The data itself and the address are never kept.
      </p>
      {audit.isPending && <p className="text-sm text-slate-700">Loading…</p>}
      {audit.isError && (
        <p role="alert" className="rounded bg-red-50 px-3 py-2 text-sm text-red-800">
          {describePrivacyError(audit.error)}
        </p>
      )}
      {audit.data && audit.data.entries.length === 0 && (
        <p className="text-sm text-slate-700">Nothing has been exported or erased yet.</p>
      )}
      {audit.data && audit.data.entries.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-900">
            <caption className="sr-only">Privacy audit log, newest first</caption>
            <thead className="bg-slate-100 text-xs uppercase text-slate-700">
              <tr>
                <th scope="col" className="px-3 py-2">
                  When
                </th>
                <th scope="col" className="px-3 py-2">
                  Action
                </th>
                <th scope="col" className="px-3 py-2">
                  By
                </th>
                <th scope="col" className="px-3 py-2">
                  Records
                </th>
              </tr>
            </thead>
            <tbody>
              {audit.data.entries.map((entry) => (
                <tr key={entry.id} className="border-t border-slate-200">
                  <td className="px-3 py-2">{new Date(entry.createdAt).toLocaleString()}</td>
                  <td className="px-3 py-2">{describeAction(entry.action)}</td>
                  <td className="px-3 py-2">
                    {entry.actorId === null ? 'Scheduled job' : `User ${entry.actorId}`}
                  </td>
                  <td className="px-3 py-2">{describeCounts(entry.counts)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Privacy() {
  const [email, setEmail] = useState('');
  const retention = useQuery({ queryKey: ['privacy-retention'], queryFn: fetchRetention });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold text-slate-900">Privacy</h1>
      <p className="text-sm text-slate-700">
        Answer requests for personal data: export what is stored about an email address, erase it,
        and decide how long contact messages are kept.
      </p>
      <ExportPanel email={email} setEmail={setEmail} />
      <ErasePanel email={email} setEmail={setEmail} />
      {retention.data !== undefined && retention.data !== null && (
        <RetentionPanel initial={retention.data} />
      )}
      <AuditPanel />
    </div>
  );
}

export default defineScreen({
  id: 'privacy',
  path: '/privacy',
  label: 'Privacy',
  order: 45,
  component: Privacy,
  available: async () => (await fetchRetention()) !== null,
});
