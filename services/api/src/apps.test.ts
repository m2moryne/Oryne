import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRedirectUri, checkRedirectUris, redirectAllowed } from './apps.ts'

test('https, localhost http and custom schemes are accepted', () => {
  assert.equal(checkRedirectUri('https://example.com/oryne/callback'), 'https://example.com/oryne/callback')
  assert.equal(checkRedirectUri('http://localhost:3000/cb'), 'http://localhost:3000/cb')
  assert.equal(checkRedirectUri('myapp://oryne/callback'), 'myapp://oryne/callback')
})

test('unsafe redirect URIs are refused', () => {
  for (const bad of [
    'http://example.com/cb',
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'https://example.com/cb#x',
    'https://user:pass@example.com/cb',
    'ab://x',
    'not a url',
    42,
  ]) {
    assert.throws(() => checkRedirectUri(bad), `${String(bad)} should be refused`)
  }
})

test('a list needs at least one URI and drops duplicates', () => {
  assert.throws(() => checkRedirectUris([]))
  assert.deepEqual(checkRedirectUris(['https://a.example/cb', 'https://a.example/cb']), ['https://a.example/cb'])
})

test('redirects match registered URIs exactly', () => {
  const row = { redirect_uris: JSON.stringify(['https://a.example/cb']) }
  assert.equal(redirectAllowed(row, 'https://a.example/cb'), true)
  assert.equal(redirectAllowed(row, 'https://a.example/cb/more'), false)
  assert.equal(redirectAllowed(row, 'https://a.example/cb?x=1'), false)
  assert.equal(redirectAllowed(row, 'https://evil.example/cb'), false)
  assert.equal(redirectAllowed(row, 'nonsense'), false)
})
