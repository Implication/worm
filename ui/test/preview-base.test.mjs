import test from 'node:test';
import assert from 'node:assert/strict';
import { apiPath, storageKey } from '../src/preview-base.js';

test('only a complete numeric preview segment scopes URLs and state', () => {
  for (const pathname of ['/', '/rust', '/pr/160.bad/', '/pr/0/', '/pr/1a/']) {
    globalThis.location = { pathname };
    assert.equal(storageKey('mix'), 'mix');
    assert.equal(apiPath('/llm-status'), '/llm-status');
  }
  for (const n of [160, 161]) {
    globalThis.location = { pathname: `/pr/${n}/` };
    assert.equal(storageKey('mix'), `/pr/${n}:mix`);
    assert.equal(apiPath('/api/world/CYBER?seed=1'), `/pr/${n}/api/world/CYBER?seed=1`);
  }
  delete globalThis.location;
});
