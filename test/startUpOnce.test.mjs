// React's StrictMode runs the start-up check twice in development, which the browser tests use too.
// Whichever answer comes last, the session on screen must stay the one the API layer knows: the meal
// plan opened in it is otherwise never loaded.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useMealPlan } from '../src/hooks/useMealPlan.ts';
import { useSession } from '../src/hooks/useSession.ts';

const json = (body, headers) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', ...headers } });

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  sessionStorage.clear();
});

test('the meal plan loads when the first start-up check is answered after the second', async () => {
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Test' }));
  const healthAnswers = [];
  let planLoads = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/api/health')) {
      return new Promise((resolve) => healthAnswers.push(() => resolve(json({ storage: 'local-file' }))));
    }
    assert.match(String(url), /\/api\/meal-plan$/);
    planLoads += 1;
    return json({ entries: [] }, { ETag: '"none"' });
  };

  const { result, rerender } = renderHook(
    ({ planShown }) => {
      const auth = useSession({ notify: () => undefined });
      return { auth, plan: useMealPlan(auth, planShown) };
    },
    { initialProps: { planShown: false }, reactStrictMode: true }
  );
  await waitFor(() => assert.ok(healthAnswers.length > 0));
  for (const answer of healthAnswers.reverse()) await act(async () => answer());
  await waitFor(() => assert.equal(result.current.auth.session?.displayName, 'Test'));

  rerender({ planShown: true });
  await waitFor(() => assert.equal(result.current.plan.status, 'ready'));
  assert.ok(planLoads > 0);
});
