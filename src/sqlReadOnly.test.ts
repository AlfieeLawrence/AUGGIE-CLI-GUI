import assert from 'node:assert/strict';
import test from 'node:test';
import { isReadOnlySql, stripSqlComments } from './sqlReadOnly';

test('allows SELECT / EXPLAIN / SHOW and strips comments', () => {
  assert.equal(isReadOnlySql('SELECT 1'), true);
  assert.equal(isReadOnlySql('EXPLAIN SELECT * FROM t'), true);
  assert.equal(isReadOnlySql('SHOW tables'), true);
  assert.equal(isReadOnlySql('-- comment\nSELECT id FROM users'), true);
  assert.ok(stripSqlComments('SELECT /* x */ 1').includes('SELECT'));
});

test('rejects writes, multi-statement, EXPLAIN ANALYZE, write CTE', () => {
  assert.equal(isReadOnlySql('INSERT INTO t VALUES (1)'), false);
  assert.equal(isReadOnlySql('ALTER TABLE t ADD COLUMN x int'), false);
  assert.equal(isReadOnlySql('SELECT 1; DELETE FROM t'), false);
  assert.equal(isReadOnlySql('EXPLAIN ANALYZE SELECT 1'), false);
  assert.equal(
    isReadOnlySql('WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x'),
    false,
  );
});
