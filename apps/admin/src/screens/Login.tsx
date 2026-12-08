import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import {
  ApiError,
  describeError,
  isChallenge,
  login,
  type Session,
  type TwoFactorChallenge,
} from '../api.js';
import { fetchResetAvailable } from '../password-reset.js';
import { LoginForm } from './LoginForm.js';
import { sessionQuery } from '../session.js';
import { submitSecondStep } from '../two-factor.js';
import { TwoFactorForm } from './TwoFactorForm.js';

export function LoginScreen() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // The link is offered only when the server can send the email.
  const resetAvailable = useQuery({
    queryKey: ['auth-features', 'password-reset'],
    queryFn: fetchResetAvailable,
    staleTime: Infinity,
  });

  // Set once the password was right and a code is still needed. Kept in memory only.
  const [pending, setPending] = useState<TwoFactorChallenge | null>(null);

  const enter = async (session: Session) => {
    queryClient.setQueryData(sessionQuery.queryKey, session);
    await navigate({ to: '/' });
  };

  const signIn = useMutation({
    mutationFn: () => login(email, password),
    onSuccess: async (result) => {
      if (isChallenge(result)) setPending(result);
      else await enter(result);
    },
  });

  const verify = useMutation({
    mutationFn: ({ factor, code }: { factor: string; code: string }) =>
      submitSecondStep(pending?.challenge ?? '', factor, code),
    onSuccess: enter,
    onError: (error) => {
      // The ticket ran out: back to the password.
      if (error instanceof ApiError && error.code === 'invalid_challenge') setPending(null);
    },
  });

  if (pending) {
    return (
      <TwoFactorForm
        factors={pending.factors}
        pending={verify.isPending}
        error={verify.isError ? describeError(verify.error) : null}
        onSubmit={(factor, code) => verify.mutate({ factor, code })}
        onCancel={() => {
          setPending(null);
          setPassword('');
          signIn.reset();
          verify.reset();
        }}
      />
    );
  }

  const failure = signIn.error ?? verify.error;

  return (
    <LoginForm
      email={email}
      password={password}
      pending={signIn.isPending}
      error={failure ? describeError(failure) : null}
      showForgotLink={resetAvailable.data === true}
      onEmail={setEmail}
      onPassword={setPassword}
      onSubmit={(event) => {
        event.preventDefault();
        verify.reset();
        signIn.mutate();
      }}
    />
  );
}
