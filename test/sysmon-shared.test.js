import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  METRICS, DEFAULT_METRICS, INTERVAL_MS, HISTORY_MS,
  normalizeMetrics, wantedMetrics, levelOf, formatBytes, formatRate, formatBytesPair,
} from '../src/shared/sysmon.js';

test('항목 목록·기본 항목·주기·기록 길이', () => {
  assert.deepEqual(METRICS, ['cpu', 'mem', 'net', 'disk', 'proc', 'gpu', 'temp']);
  assert.deepEqual(DEFAULT_METRICS, ['cpu', 'mem', 'net', 'disk']);
  // 네트워크·프로세스·온도는 Windows 부하 기준(2%p)에 맞춰 설계 7.4.1 이 허용한 2배까지 늘림
  assert.deepEqual(INTERVAL_MS, { cpu: 1000, mem: 1000, net: 4000, proc: 10000, gpu: 10000, temp: 20000, disk: 30000 });
  assert.equal(HISTORY_MS, 60000);
});

test('levelOf: 60 미만 ok, 60~85 미만 warn, 85 이상 err', () => {
  assert.deepEqual([0, 59, 59.9, 60, 84, 84.9, 85, 100].map(levelOf), ['ok', 'ok', 'ok', 'warn', 'warn', 'warn', 'err', 'err']);
});

test('formatBytes: 1024 단위, B 는 정수, 나머지 소수 한 자리', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(26.3 * 2 ** 30), '26.3 GB');
  assert.equal(formatBytes(1.6 * 2 ** 40), '1.6 TB');
  assert.equal(formatBytes(3 * 2 ** 50), '3072.0 TB');
});

test('formatRate: 바이트 포맷 + /s', () => {
  assert.equal(formatRate(2.4 * 2 ** 20), '2.4 MB/s');
  assert.equal(formatRate(0), '0 B/s');
});

test('normalizeMetrics: 허용 목록·고정 순서·중복 제거, 비면 기본 4개', () => {
  assert.deepEqual(normalizeMetrics(['temp', 'cpu', 'x', 'cpu']), ['cpu', 'temp']);
  assert.deepEqual(normalizeMetrics([]), ['cpu', 'mem', 'net', 'disk']);
  assert.deepEqual(normalizeMetrics('cpu'), ['cpu', 'mem', 'net', 'disk']);
  assert.deepEqual(normalizeMetrics(undefined), ['cpu', 'mem', 'net', 'disk']);
  // 기본값은 복사본이라 고쳐도 원본이 바뀌지 않는다
  normalizeMetrics([]).push('gpu');
  assert.deepEqual(DEFAULT_METRICS, ['cpu', 'mem', 'net', 'disk']);
});

test('wantedMetrics: 시스템 칸들의 합집합, 숨김이면 빈 목록', () => {
  const ps = [{ kind: 'system', metrics: ['net', 'cpu'] }, { url: 'http://a/' }, { kind: 'system', metrics: ['cpu', 'gpu'] }];
  assert.deepEqual(wantedMetrics(ps, false), ['cpu', 'net', 'gpu']);
  assert.deepEqual(wantedMetrics(ps, true), []);
  assert.deepEqual(wantedMetrics([{ url: '' }], false), []);
});

test('formatBytesPair: 단위가 같으면 한 번만("270.4 / 465.1 GB"), 다르면 둘 다', () => {
  const GB = 2 ** 30;
  assert.equal(formatBytesPair(270.4 * GB, 465.1 * GB), '270.4 / 465.1 GB');
  assert.equal(formatBytesPair(650.2 * GB, 1.9 * 1024 * GB), '650.2 GB / 1.9 TB');
  assert.equal(formatBytesPair(0, 512), '0 / 512 B');
});
