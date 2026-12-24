import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sysLayout } from '../src/renderer/sys-layout.js';

const ALL = ['cpu', 'mem', 'net', 'disk', 'proc', 'gpu', 'temp'];
const BASIC = ['cpu', 'mem', 'net', 'disk'];
const INFO = { cores: 16, rows: { disk: 2, gpu: 2 } };

/** 나무를 '[v cpu [h mem net] disk]' 같은 글자로(배치 모양만 비교). */
function shape(n) {
  if (n.kind === 'box') return n.metric;
  return `[${n.kind} ${n.kids.map(shape).join(' ')}]`;
}
function boxes(n, out = {}) {
  if (n.kind === 'box') out[n.metric] = n;
  else for (const k of n.kids) boxes(k, out);
  return out;
}

test('배치: 넓은 칸 · 7개 → 왼쪽 그래프 묶음 | 오른쪽 목록 묶음, 온도는 CPU 상자 모서리로', () => {
  const l = sysLayout(1180, 392, ALL, INFO);
  assert.equal(l.size, 'md');
  assert.equal(shape(l.root), '[h [v cpu [h mem net]] [v proc disk gpu]]');
  const b = boxes(l.root);
  assert.equal(b.cpu.temp, true);
  assert.equal(b.temp, undefined, '온도 상자를 따로 만들지 않음');
  assert.deepEqual([b.cpu.cores, b.cpu.coreCols, b.cpu.graph], ['side', 2, true]);
  assert.equal(b.disk.detail, true);
  assert.equal(b.proc.f > 0, true, '프로세스가 남는 높이를 채움');
  assert.equal(b.disk.f, 0, '디스크는 줄 수만큼');
  assert.ok(b.proc.rows >= 8 && b.proc.rows <= 10, `프로세스 줄 ${b.proc.rows}`);
});

test('배치: 한 칸 · 기본 4개 → 위에서 아래로 CPU, 메모리|네트워크, 디스크(코어 목록은 그래프 옆)', () => {
  const l = sysLayout(600, 440, BASIC, INFO);
  assert.equal(l.size, 'md');
  assert.equal(shape(l.root), '[v cpu [h mem net] disk]');
  const b = boxes(l.root);
  assert.deepEqual([b.cpu.cores, b.cpu.temp], ['side', false]);
  assert.equal(b.mem.graph && b.net.graph, true);
});

test('배치: 작은 칸 → 그래프 없이 숫자·막대(sm), 코어는 세로 막대 띠가 남는 높이를 채움', () => {
  const l = sysLayout(380, 230, BASIC, INFO);
  assert.equal(l.size, 'sm');
  assert.equal(shape(l.root), '[v cpu [h mem net] disk]');
  const b = boxes(l.root);
  assert.deepEqual([b.cpu.cores, b.cpu.graph, b.cpu.f > 0], ['strip', false, true]);
  assert.equal(b.mem.graph, false);
  assert.equal(b.net.stack, true, '좁으면 받기·보내기를 위아래로');
  assert.equal(b.disk.detail, false, '좁으면 용량 글자를 뺌');
});

test('배치: 아주 낮거나 좁은 칸 → 숫자 조각(chips)', () => {
  assert.equal(sysLayout(380, 58, BASIC, INFO).size, 'chips');
  assert.equal(sysLayout(64, 400, BASIC, INFO).size, 'chips');
  assert.equal(sysLayout(0, 0, ['cpu'], INFO).size, 'chips');
});

test('배치: 세로로 긴 칸 · 7개 → 한 줄로 쌓고, 폭이 모자라면 코어는 띠 + 그래프', () => {
  const l = sysLayout(380, 640, ALL, INFO);
  assert.equal(l.size, 'md');
  assert.equal(shape(l.root), '[v cpu [h mem net] disk gpu proc]');
  const b = boxes(l.root);
  assert.deepEqual([b.cpu.cores, b.cpu.graph], ['strip', true]);
  assert.equal(b.net.stack, true);
});

test('배치: 넓고 낮은 칸 → 상자를 옆으로 나란히', () => {
  const l = sysLayout(1200, 150, BASIC, INFO);
  assert.equal(l.size, 'md');
  assert.equal(shape(l.root), '[h cpu mem net disk]');
});

test('배치: 코어가 적으면 한 열 목록, 많아서 높이가 모자라면 띠', () => {
  assert.deepEqual(pick(boxes(sysLayout(600, 440, BASIC, { cores: 4 }).root).cpu), ['side', 1]);
  assert.equal(boxes(sysLayout(600, 440, BASIC, { cores: 64 }).root).cpu.cores, 'strip');
  function pick(c) {
    return [c.cores, c.coreCols];
  }
});

test('배치: 그래프 항목이 없으면 목록 상자들이 높이를 나눠 채움(빈 자리 없이)', () => {
  const l = sysLayout(600, 440, ['disk', 'gpu'], INFO);
  assert.equal(shape(l.root), '[v disk gpu]');
  const b = boxes(l.root);
  assert.equal(b.disk.fill && b.gpu.fill, true);
});

test('배치: CPU 없이 온도를 고르면 온도 상자를 따로', () => {
  const l = sysLayout(600, 440, ['mem', 'temp'], INFO);
  assert.equal(shape(l.root), '[v mem temp]');
});

test('배치: 프로세스 줄 수는 상자 높이에 맞춰, 너무 크면 상한(20)', () => {
  const small = boxes(sysLayout(380, 640, ALL, INFO).root).proc.rows;
  const big = boxes(sysLayout(1600, 2000, ['proc'], INFO).root).proc.rows;
  assert.ok(small >= 3 && small < 10, `작은 칸 ${small}`);
  assert.equal(big, 20);
});

test('배치: 결과는 크기·항목이 같으면 같음(다시 그릴지 비교용)', () => {
  assert.deepEqual(sysLayout(700, 500, ALL, INFO), sysLayout(700, 500, ALL, INFO));
});
