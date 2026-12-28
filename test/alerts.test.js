import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAlerter } from '../src/lib/alerts.js';

describe('error alerts', () => {
  it('does nothing when no webhook is set', async () => {
    const sent = [];
    const a = createAlerter({ post: async (...x) => sent.push(x) });
    assert.equal(a.enabled, false);
    assert.equal(await a.alert('boom'), false);
    assert.equal(sent.length, 0);
  });
  it('sends the route and message, and the same problem only once per cooldown', async () => {
    const sent = []; let t = 1000;
    const a = createAlerter({ url: 'https://hooks.example/x', cooldownMs: 60000, now: () => t, post: async (u, b) => sent.push(b) });
    assert.equal(await a.alert('500 error', { route: 'POST /api/checkout', error: 'db down' }), true);
    assert.match(sent[0].text, /500 error[\s\S]*POST \/api\/checkout[\s\S]*db down/);
    assert.equal(sent[0].text, sent[0].content, 'works for Slack (text) and Discord (content)');
    assert.equal(await a.alert('500 error', { route: 'POST /api/checkout', error: 'db down' }), false, 'a repeat inside the cooldown is dropped');
    assert.equal(await a.alert('500 error', { route: 'GET /api/orders', error: 'db down' }), true, 'a different route still alerts');
    t += 61000;
    assert.equal(await a.alert('500 error', { route: 'POST /api/checkout', error: 'db down' }), true, 'and again once the cooldown has passed');
  });
  it('never throws when the webhook is down', async () => {
    const a = createAlerter({ url: 'https://hooks.example/x', post: async () => { throw new Error('network'); } });
    assert.equal(await a.alert('x'), false);
  });
});
