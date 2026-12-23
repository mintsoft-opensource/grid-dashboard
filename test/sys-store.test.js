import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSysStore } from '../src/renderer/sys-store.js';
import { sysLayout } from '../src/renderer/sys-layout.js';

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

test('배치: 좁고 높은 칸은 한 열, 넓은 칸은 두 열', () => {
  assert.deepEqual(pickCR(sysLayout(300, 400, 4)), [1, 4, 'md']);
  assert.deepEqual(pickCR(sysLayout(700, 500, 7)), [2, 4, 'md']);
  assert.deepEqual(pickCR(sysLayout(2000, 1200, 7)), [2, 4, 'md']);
});

test('배치: 넓고 낮은 칸은 열을 늘려(최대 4) 높이를 확보', () => {
  assert.deepEqual(pickCR(sysLayout(1200, 150, 7)), [4, 2, 'md']);
});

test('배치: 칸이 작아지면 그래프를 숨기고(sm), 아주 작으면 숫자만(chips)', () => {
  assert.equal(sysLayout(300, 120, 4).size, 'sm'); // 두 열 2줄, 한 칸 56px
  assert.equal(sysLayout(60, 30, 7).size, 'chips');
  assert.equal(sysLayout(0, 0, 1).size, 'chips');
});

test('배치: 목록 줄 수는 칸 높이에 맞춰(머리줄 빼고 16px 씩)', () => {
  const l = sysLayout(300, 400, 4); // 한 칸 (400-24)/4 = 94px
  assert.equal(l.listRows, Math.floor((94 - 24) / 16));
  assert.equal(sysLayout(300, 400, 0).cols, 1);
});

function pickCR(l) {
  return [l.cols, l.rows, l.size];
}
