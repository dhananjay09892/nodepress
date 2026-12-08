import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { sessionQuery } from '../session.js';
import {
  describeTwoFactorError,
  fetchTwoFactorFeature,
  resetUserTwoFactor,
} from '../two-factor.js';
import type { UserItem } from '../users.js';

const buttonClass =
  'rounded border border-slate-400 bg-white px-3 py-1.5 text-sm text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';

/** For an administrator: switch off the two-factor of someone who lost their phone and codes. */
export function TwoFactorReset({ user }: { user: UserItem }) {
  const queryClient = useQueryClient();
  const session = queryClient.getQueryData(sessionQuery.queryKey);
  const feature = useQuery({ queryKey: ['two-factor-feature'], queryFn: fetchTwoFactorFeature });
  const [asking, setAsking] = useState(false);
  const reset = useMutation({
    mutationFn: () => {
      if (!session) throw new Error('signed out');
      return resetUserTwoFactor(user.id, session.csrfToken);
    },
    onSuccess: () => setAsking(false),
  });

  const clear = reset.reset;
  useEffect(() => {
    setAsking(false);
    clear();
  }, [user.id, clear]);

  // The server checks `edit_users` as well.
  if (feature.data !== true || session?.user.role !== 'administrator') return null;
  return (
    <div className="space-y-2 border-t border-slate-300 pt-3">
      <h3 className="text-base font-semibold text-slate-900">Two-factor authentication</h3>
      {asking ? (
        <div className="space-y-2">
          <p className="text-sm text-slate-800">
            Reset it for {user.displayName}? They can then sign in with their password alone.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className={buttonClass}
              disabled={reset.isPending}
              onClick={() => reset.mutate()}
            >
              Confirm reset
            </button>
            <button type="button" className={buttonClass} onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={buttonClass} onClick={() => setAsking(true)}>
          Reset two-factor
        </button>
      )}
      {reset.isSuccess && (
        <p role="status" className="text-sm text-slate-800">
          {reset.data
            ? `Two-factor reset for ${user.displayName}.`
            : `${user.displayName} did not have two-factor on.`}
        </p>
      )}
      {reset.isError && (
        <p role="alert" className="text-sm text-red-800">
          {describeTwoFactorError(reset.error)}
        </p>
      )}
    </div>
  );
}
