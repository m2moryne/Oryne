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

import { appView, hostOfWebsite, isPublicAddress, isVerified, publicAppView, redirectOnWebsite, verifyDomain, type AppRow } from './apps.ts'

const row = (patch: Partial<AppRow> = {}): AppRow => ({
  id: 'app_1',
  owner: 'G',
  name: 'My app',
  description: '',
  website: 'https://example.com',
  redirect_uris: '["https://example.com/cb"]',
  created_at: 1,
  verify_token: 'oryne-verify-abc',
  verified_host: null,
  verified_at: null,
  ...patch,
})

test('private and internal addresses are not public', () => {
  for (const bad of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', 'nonsense']) {
    assert.equal(isPublicAddress(bad), false, bad)
  }
  for (const good of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicAddress(good), true, good)
})

test('verification passes with the file or the DNS record, and fails otherwise', async () => {
  const app = row()
  assert.equal(await verifyDomain(app, { fetchText: async () => 'hello\noryne-verify-abc\n', txt: async () => [] }), 'example.com')
  assert.equal(
    await verifyDomain(app, { fetchText: async () => { throw new Error('404') }, txt: async () => [['oryne-verify=oryne-verify-abc']] }),
    'example.com',
  )
  await assert.rejects(verifyDomain(app, { fetchText: async () => 'something else', txt: async () => [['oryne-verify=wrong']] }), /Couldn't verify/)
  await assert.rejects(verifyDomain(row({ website: '' }), {}), /website/)
  await assert.rejects(verifyDomain(row({ website: 'http://localhost:3000' }), {}), /https/)
  await assert.rejects(verifyDomain(row({ website: 'https://127.0.0.1' }), {}), /domain name/)
})

test('an app is verified only while its website is the verified host', () => {
  assert.equal(isVerified(row({ verified_host: 'example.com' })), true)
  assert.equal(isVerified(row({ verified_host: 'example.com', website: 'https://other.com' })), false)
  assert.equal(isVerified(row()), false)
  assert.equal(appView(row({ verified_host: 'example.com' })).verified, true)
  assert.equal(hostOfWebsite('https://shop.example.com/x'), 'shop.example.com')
})

test('the consent screen learns whether the user returns to the app’s own site', () => {
  assert.equal(redirectOnWebsite('https://example.com', 'https://example.com/cb'), true)
  assert.equal(redirectOnWebsite('https://example.com', 'https://app.example.com/cb'), true)
  assert.equal(redirectOnWebsite('https://example.com', 'https://evilexample.com/cb'), false)
  assert.equal(redirectOnWebsite('https://example.com', 'myapp://oryne'), null)
  assert.equal(redirectOnWebsite('', 'https://example.com/cb'), false)
  assert.equal(publicAppView(row(), 'https://example.com/cb').redirectOnWebsite, true)
})
