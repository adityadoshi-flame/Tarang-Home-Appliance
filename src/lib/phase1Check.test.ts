import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePublicSupabaseKey,
  validateSupabaseUrl,
  formatClause,
  classifyTestEmailsAudit,
  PHASE1_TABLES,
} from './phase1Check';

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

test('accepts valid anon JWT and publishable keys', () => {
  const anonJwt = makeFakeJwt({ role: 'anon', iss: 'supabase' });
  assert.deepEqual(validatePublicSupabaseKey(anonJwt), { valid: true, keyType: 'anon_jwt' });
  assert.deepEqual(validatePublicSupabaseKey('sb_publishable_abc123'), {
    valid: true,
    keyType: 'publishable',
  });
});

test('rejects service_role JWT and sb_secret_ keys', () => {
  const serviceJwt = makeFakeJwt({ role: 'service_role', iss: 'supabase' });
  const res1 = validatePublicSupabaseKey(serviceJwt);
  assert.equal(res1.valid, false);
  assert.equal(res1.keyType, 'forbidden_secret');

  const res2 = validatePublicSupabaseKey('sb_secret_xyz789');
  assert.equal(res2.valid, false);
  assert.equal(res2.keyType, 'forbidden_secret');
});

test('validates Supabase HTTPS URLs', () => {
  assert.equal(validateSupabaseUrl('https://abcdefgh.supabase.co'), true);
  assert.equal(validateSupabaseUrl('http://abcdefgh.supabase.co'), false);
  assert.equal(validateSupabaseUrl(''), false);
});

test('formats clause numbers cleanly and lists all 16 Phase 1 tables', () => {
  assert.equal(formatClause(3.1), '3.1');
  assert.equal(formatClause(10.2), '10.2');
  assert.equal(formatClause(null), '—');
  assert.equal(PHASE1_TABLES.length, 16);
});

test('classifies test_emails audit as guarded, ok, or error accurately', () => {
  const guarded = classifyTestEmailsAudit({
    stdError: null,
    stdCount: 0,
    evalError: null,
    evalCount: 30,
  });
  assert.equal(guarded.status, 'guarded');
  assert.equal(guarded.rowCount, 30);

  const openOk = classifyTestEmailsAudit({
    stdError: null,
    stdCount: 30,
    evalError: null,
    evalCount: 30,
  });
  assert.equal(openOk.status, 'ok');
  assert.equal(openOk.rowCount, 30);

  const err = classifyTestEmailsAudit({
    stdError: '404',
    stdCount: null,
    evalError: '404',
    evalCount: null,
  });
  assert.equal(err.status, 'error');
});
