/**
 * The Studio's query client. Failures are made visible in one place instead of per screen:
 *  · any failed mutation becomes a notice (label from `meta.label`), so no action can fail silently;
 *  · any 401 raises the authentication banner, and the next successful authorized request clears it.
 */
import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { isUnauthorized, reportFailure, setAuthFailed } from './errors';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (err) => { if (isUnauthorized(err)) setAuthFailed(true); },
      // the liveness answer (/api/health without a valid token: no `journal`) is not proof the token works, so it does not clear the banner
      onSuccess: (data, query) => { if (query.queryKey[0] === 'health' && !(data as { journal?: unknown } | undefined)?.journal) return; setAuthFailed(false); },
    }),
    mutationCache: new MutationCache({
      onError: (err, _vars, _ctx, mutation) => reportFailure(String(mutation.meta?.label ?? 'Action'), err),
      onSuccess: () => setAuthFailed(false),
    }),
    // a 401 will not heal by retrying; anything else gets one retry
    defaultOptions: { queries: { refetchOnWindowFocus: false, retry: (n, err) => !isUnauthorized(err) && n < 1 } },
  });
}
