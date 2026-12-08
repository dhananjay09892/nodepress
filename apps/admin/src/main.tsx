import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initialLocale, setLocale } from './i18n.js';
import { createAppRouter } from './router.js';
import { isSetupRequired } from './two-factor.js';
import './styles.css';

// The server writes the site's language into <html lang>; apply it (and `dir`) before drawing.
setLocale(initialLocale());

// An administrator who must set up two-factor may learn it from any request; the shell then
// reads the status again and sends them to their profile.
const onError = (error: unknown) => {
  if (isSetupRequired(error)) void queryClient.invalidateQueries({ queryKey: ['two-factor'] });
};
const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
const router = createAppRouter(queryClient);

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
