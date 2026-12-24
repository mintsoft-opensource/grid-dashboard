import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSysStore } from '../src/renderer/sys-store.js';

test('저장소: 60초 지난 기록은 버림, 기록은 cpu·mem·net 만', () => {
  let t = 100000;
  const st = createSysStore(() => t);
  st.push({ metric: 'cpu', ok: true, at: 30000, value: { total: 1 } });
  st.push({ metric: 'cpu', ok: true, at: 50000, value: { total: 2 } });
  st.push({ metric: 'disk', ok: true, at: 99000, value: [] });
  assert.deepEqual(st.history('cpu').map((h) => h.value.total), [2]);
  t = 111000;
  st.push({ metric: 'cpu', ok: true, at: 111000, value: { total: 3 } });
  assert.deepEqual(st.history('cpu').map((h) => h.value.total), [3]);
  assert.deepEqual(st.history('disk'), []);
  assert.equal(st.latest('disk').at, 99000);
});

test('저장소: ok:false 표본은 latest 에는 남고 기록에는 안 들어감', () => {
  const st = createSysStore(() => 1000);
  st.push({ metric: 'mem', ok: true, at: 900, value: { pct: 10 } });
  st.push({ metric: 'mem', ok: false, at: 1000 });
  assert.equal(st.latest('mem').ok, false);
  assert.equal(st.history('mem').length, 1);
  assert.equal(st.latest('gpu'), null);
});

test('저장소: subscribe 해제 후엔 안 불림', () => {
  const st = createSysStore(() => 0);
  const got = [];
  const off = st.subscribe((s) => got.push(s.metric));
  st.push({ metric: 'cpu', ok: true, at: 0, value: {} });
  off();
  st.push({ metric: 'mem', ok: true, at: 0, value: {} });
  assert.deepEqual(got, ['cpu']);
});
