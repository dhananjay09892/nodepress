import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { describeError, login } from '../api.js';
import { fetchResetAvailable } from '../password-reset.js';
import { LoginForm } from './LoginForm.js';
import { sessionQuery } from '../session.js';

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

  const signIn = useMutation({
    mutationFn: () => login(email, password),
    onSuccess: async (session) => {
      queryClient.setQueryData(sessionQuery.queryKey, session);
      await navigate({ to: '/' });
    },
  });

  return (
    <LoginForm
      email={email}
      password={password}
      pending={signIn.isPending}
      error={signIn.isError ? describeError(signIn.error) : null}
      showForgotLink={resetAvailable.data === true}
      onEmail={setEmail}
      onPassword={setPassword}
      onSubmit={(event) => {
        event.preventDefault();
        signIn.mutate();
      }}
    />
  );
}
