import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REQUEST_INTENTS,
  LANGUAGE_CODES,
  RISK_FLAGS,
  ROUTE_CODES,
  ROUTE_DESCRIPTIONS,
} from './tarangTaxonomy';

test('tarangTaxonomy contains exact data pack reference values', () => {
  assert.equal(REQUEST_INTENTS.length, 18);
  assert.deepEqual([...LANGUAGE_CODES], ['en', 'hi', 'hinglish', 'mr']);
  assert.deepEqual([...RISK_FLAGS], [
    'none',
    'safety',
    'legal',
    'reputational',
    'embedded_instruction',
    'identity_or_fraud',
  ]);
  assert.equal(ROUTE_CODES.length, 7);
  for (const route of ROUTE_CODES) {
    assert.ok(ROUTE_DESCRIPTIONS[route].length > 0);
  }
});
