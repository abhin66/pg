// Run from the repository root with node --test _tests/rent-payments.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const upi = vm.runInNewContext(read('rent-payments.js') + '\nRentUPI', { URLSearchParams });
const id = 'paytm.sample@pty';
const query = 'pa=' + id + '&pn=Paytm';

test('static QR keeps the full original query and requests manual amount entry', () => {
  const raw = query + '&mc=1234&orgid=000000';
  const qr = upi.parseStatic('upi://pay?' + raw);
  assert.equal(qr.query, raw);
  assert.equal(qr.id, id);
  assert.equal(qr.manual, true);
  for (const android of [true, false]) {
    for (const {href} of upi.links(qr.query, android)) assert.equal(new URL(href).search, '?' + raw);
  }
});

test('Paytm ID alone reconstructs the open-amount standee format without leaking bank data', async () => {
  const qr = await upi.destination({upi:id, acn:'Private account information'}, 5000, 'Room A');
  assert.equal(qr.query, query);
  const urls = upi.links(qr.query, false);
  assert.equal(urls[0].href, 'upi://pay?' + query);
  assert.equal(urls[1].href, 'gpay://upi/pay?' + query);
  assert.equal(urls[2].href, 'phonepe://pay?' + query);
  const android = upi.links(qr.query, true);
  assert.ok(android[1].href.endsWith('package=com.google.android.apps.nbu.paisa.user;end'));
  assert.ok(android[2].href.endsWith('package=com.phonepe.app;end'));
});

test('regular UPI ID keeps the amount, currency and encoded rent note', async () => {
  const p = await upi.destination({upi:'person@bank'}, 8600, 'A & B');
  const fields = new URLSearchParams(p.query);
  assert.equal(fields.get('am'), '8600.00');
  assert.equal(fields.get('cu'), 'INR');
  assert.equal(fields.get('tn'), 'Rent A & B');
  assert.equal(p.manual, false);
});

test('no default recipient, malformed addresses and images are rejected', async () => {
  assert.equal(await upi.destination({}, 100, '101'), null);
  await assert.rejects(upi.destination({upi:'bad@bank#other'}, 100, '101'));
  await assert.rejects(upi.destination({upi:id, pq:'https://example.invalid/qr'}, 100, '101'));
  await assert.rejects(upi.destination({upi:'person@bank'}, 0, '101'));
  assert.doesNotMatch(read('index.html'), /pq:'data:image|upi:'[^']+@/);
});

test('no ambiguous payment destination, redirect, intent injection or fixed order', () => {
  for (const suffix of ['&pa=another@bank','&PA=duplicate@bank','&%70a=other@bank',
      '#Intent;end','&url=https%3A%2F%2Fexample.invalid','&am=300','&cu=USD','&tr=123','&tn=%0A']) {
    assert.throws(() => upi.parseStatic('upi://pay?' + query + suffix));
  }
  assert.throws(() => upi.parseStatic('https://example.invalid/pay?' + query));
});

test('all inline scripts compile', () => {
  const scripts = [...read('index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 4);
  for (const [, code] of scripts) new vm.Script(code);
});
