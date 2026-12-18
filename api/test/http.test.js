// Specification for withErrorHandling (api/src/http.ts), run against the compiled output:
// an unexpected error becomes a generic JSON 500 and is logged via context.error; a normal
// response (including a handler's own 4xx) passes through untouched.
const test = require('node:test');
const assert = require('node:assert/strict');
const { withErrorHandling } = require('../dist/http');

function fakeContext(t) {
  return { invocationId: 'inv-123', error: t.mock.fn() };
}

test('an unexpected error returns a generic 500 and is logged', async (t) => {
  const context = fakeContext(t);
  const boom = new Error('secret detail at https://db.invalid/conn');
  const handler = withErrorHandling('recipesList', async () => {
    throw boom;
  });

  const res = await handler({}, context);

  assert.equal(res.status, 500);
  assert.equal(res.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(res.body), { error: 'Internal server error.' });
  assert.doesNotMatch(res.body, /secret|https?:|at /);

  assert.equal(context.error.mock.callCount(), 1);
  const [message, details] = context.error.mock.calls[0].arguments;
  assert.match(message, /recipesList/);
  assert.equal(details.invocationId, 'inv-123');
  assert.equal(details.error, boom, 'the original error object is logged, not a copy');
});

test('a synchronous throw is handled the same way', async (t) => {
  const context = fakeContext(t);
  const handler = withErrorHandling('authMe', () => {
    throw new TypeError('sync');
  });
  const res = await handler({}, context);
  assert.equal(res.status, 500);
  assert.equal(context.error.mock.callCount(), 1);
});

test('a handler response, including a 4xx, passes through unchanged', async (t) => {
  const context = fakeContext(t);
  const expected = { status: 400, body: JSON.stringify({ error: 'Invalid JSON body.' }) };
  const handler = withErrorHandling('recipesCreate', async () => expected);
  assert.equal(await handler({}, context), expected);
  assert.equal(context.error.mock.callCount(), 0);
});
