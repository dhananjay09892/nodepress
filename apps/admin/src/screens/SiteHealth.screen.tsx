import { useQuery } from '@tanstack/react-query';
import { fetchHealth, statusWord, summarizeHealth, type HealthStatus } from '../health.js';
import { defineScreen } from '../screen-types.js';

const buttonClass =
  'rounded border border-slate-400 bg-white px-3 py-1.5 text-sm text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';

// Colour supports the word, it never replaces it; both pairs meet 4.5:1 contrast.
const badgeClass: Record<HealthStatus, string> = {
  ok: 'border-green-800 bg-green-50 text-green-900',
  warning: 'border-amber-800 bg-amber-50 text-amber-900',
  failing: 'border-red-800 bg-red-50 text-red-900',
};

function SiteHealth() {
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth });

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-slate-900">Site health</h1>
        <button
          type="button"
          className={buttonClass}
          disabled={health.isFetching}
          onClick={() => void health.refetch()}
        >
          {health.isFetching ? 'Checking…' : 'Run checks again'}
        </button>
      </div>
      {health.isPending && <p role="status">Running the checks…</p>}
      {health.isError && <p role="alert">The site health checks could not be loaded.</p>}
      {health.data === null && <p role="alert">You do not have permission to see site health.</p>}
      {health.data && (
        <>
          <p role="status" className="text-sm text-slate-900">
            <span className="font-semibold">Overall: {statusWord(health.data.status)}.</span>{' '}
            {summarizeHealth(health.data.checks)}
          </p>
          <ul aria-label="Checks" className="space-y-3">
            {health.data.checks.map((check) => (
              <li
                key={check.id}
                data-check={check.id}
                className="space-y-1 rounded bg-white p-4 shadow"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="text-base font-semibold text-slate-900">{check.label}</h2>
                  <span
                    className={`rounded border px-2 py-0.5 text-xs font-semibold ${badgeClass[check.status] ?? badgeClass.failing}`}
                  >
                    {statusWord(check.status)}
                  </span>
                </div>
                <p className="text-sm text-slate-900">{check.message}</p>
                {check.hint && check.status !== 'ok' && (
                  <p className="text-sm text-slate-700">
                    <span className="font-medium">How to fix:</span> {check.hint}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-700">
            Checked at {new Date(health.data.checkedAt).toLocaleString()}.
          </p>
        </>
      )}
    </div>
  );
}

export default defineScreen({
  id: 'site-health',
  path: '/site-health',
  label: 'Site health',
  order: 70,
  component: SiteHealth,
  available: fetchHealth,
});
