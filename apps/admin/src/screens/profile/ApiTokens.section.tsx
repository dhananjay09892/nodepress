import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { formatTokenDate, validateTokenName } from '../../profile-form.js';
import {
  createToken,
  describeProfileError,
  fetchTokens,
  revokeToken,
  type ApiTokenItem,
} from '../../profile.js';
import { defineProfileSection } from '../../profile-sections.js';
import { sessionQuery } from '../../session.js';

const buttonClass =
  'rounded border border-slate-400 bg-white px-3 py-1.5 text-sm text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';
const fieldClass = 'w-full rounded border border-slate-400 px-3 py-1.5 text-slate-900';

function csrf(queryClient: ReturnType<typeof useQueryClient>): string {
  const session = queryClient.getQueryData(sessionQuery.queryKey);
  if (!session) throw new Error('signed out');
  return session.csrfToken;
}

/** The new secret, shown once. It lives in component state only and is gone once dismissed. */
function NewToken({ name, secret, onDone }: { name: string; secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  };
  return (
    <div role="status" className="space-y-2 rounded border border-amber-400 bg-amber-50 p-3">
      <p className="text-sm text-slate-900">
        Token &ldquo;{name}&rdquo; created. Copy it now: it is shown only once and cannot be shown
        again.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          readOnly
          aria-label="New token"
          value={secret}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 rounded border border-slate-400 bg-white px-3 py-1.5 font-mono text-sm text-slate-900"
        />
        <button type="button" className={buttonClass} onClick={() => void copy()}>
          Copy
        </button>
        <button type="button" className={buttonClass} onClick={onDone}>
          I have copied it
        </button>
      </div>
      {copied === 'yes' && <p className="text-sm text-green-800">Copied to the clipboard.</p>}
      {copied === 'no' && (
        <p className="text-sm text-red-800">
          Could not copy automatically. Select the text above and copy it.
        </p>
      )}
    </div>
  );
}

function TokenRow({ token }: { token: ApiTokenItem }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => revokeToken(token.id, csrf(queryClient)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['api-tokens'] }),
  });
  return (
    <tr className="border-t border-slate-200">
      <td className="px-3 py-2 text-sm">{token.name}</td>
      <td className="px-3 py-2 text-sm">{formatTokenDate(token.createdAt)}</td>
      <td className="px-3 py-2 text-sm">{formatTokenDate(token.lastUsedAt)}</td>
      <td className="px-3 py-2 text-right">
        <button
          type="button"
          className={buttonClass}
          aria-label={`Revoke token ${token.name}`}
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          Revoke
        </button>
        {remove.isError && (
          <p role="alert" className="text-sm text-red-800">
            {describeProfileError(remove.error)}
          </p>
        )}
      </td>
    </tr>
  );
}

function ApiTokens() {
  const queryClient = useQueryClient();
  const tokens = useQuery({ queryKey: ['api-tokens'], queryFn: fetchTokens });
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);

  const add = useMutation({
    mutationFn: () => createToken(name.trim(), csrf(queryClient)),
    onSuccess: async (result) => {
      setCreated({ name: result.record.name, secret: result.token });
      setName('');
      await queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const problem = validateTokenName(name);
    setNameError(problem);
    if (problem === null) {
      setCreated(null);
      add.mutate();
    }
  };

  if (tokens.data === null) {
    return <p className="text-sm text-slate-700">API tokens are not turned on for this site.</p>;
  }

  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-sm text-slate-700">
        A personal token lets a script or tool call the API as you, with your permissions. Send it
        as <code>Authorization: Bearer &lt;token&gt;</code>. Revoke a token as soon as you no longer
        need it.
      </p>
      <form
        aria-label="Create token"
        onSubmit={submit}
        noValidate
        className="flex max-w-xl flex-wrap items-start gap-3"
      >
        <div className="min-w-0 flex-1">
          <label htmlFor="token-name" className="block text-sm font-medium text-slate-700">
            Token name
          </label>
          <input
            id="token-name"
            type="text"
            value={name}
            autoComplete="off"
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? 'token-name-error' : undefined}
            onChange={(e) => setName(e.target.value)}
            className={fieldClass}
          />
          {nameError && (
            <p id="token-name-error" role="alert" className="mt-1 text-sm text-red-800">
              {nameError}
            </p>
          )}
        </div>
        <div className="pt-6">
          <button type="submit" className={buttonClass} disabled={add.isPending}>
            Create token
          </button>
        </div>
        {add.isError && (
          <p role="alert" className="w-full text-sm text-red-800">
            {describeProfileError(add.error)}
          </p>
        )}
      </form>
      {created && (
        <NewToken name={created.name} secret={created.secret} onDone={() => setCreated(null)} />
      )}
      {tokens.isPending && <p>Loading…</p>}
      {tokens.isError && <p role="alert">Could not load tokens.</p>}
      {tokens.data &&
        (tokens.data.length === 0 ? (
          <p className="text-sm text-slate-700">No tokens yet.</p>
        ) : (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full text-left">
              <caption className="sr-only">Your API tokens</caption>
              <thead className="text-xs uppercase text-slate-700">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    Name
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Created
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Last used
                  </th>
                  <th scope="col" className="px-3 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {tokens.data.map((token) => (
                  <TokenRow key={token.id} token={token} />
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </div>
  );
}

export default defineProfileSection({
  id: 'tokens',
  title: 'API tokens',
  order: 30,
  component: ApiTokens,
});
