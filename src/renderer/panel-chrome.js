// 웹 칸과 시스템 상태 칸이 함께 쓰는 칸 장식: 편집 모드 덮개(제목·정보, ⚙·✕, 크기 조절 손잡이).
// 편집 레이어(edit-layer.js)가 .edit-cover·.resize-handle 의 data-id 로 끌기·크기 조절을 잡는다.
import { h } from './dom.js';
import { S } from './strings.js';

export function buildEditCover(model, hooks) {
  const id = model.id;
  const titleEl = h('strong');
  const infoEl = h('span', { class: 'cover-url' });
  const el = h('div', { class: 'edit-cover', dataset: { id } },
    h('div', { class: 'cover-info' }, titleEl, infoEl),
    h('div', { class: 'cover-actions' },
      h('button', { class: 'icon', title: S.settings, 'aria-label': S.settings, text: '⚙', onclick: () => hooks.onEdit(id) }),
      h('button', { class: 'icon danger', title: S.remove, 'aria-label': S.remove, text: '✕', onclick: () => hooks.onDelete(id) })),
    h('div', { class: 'resize-handle', title: S.resizeHandle, dataset: { id } }));
  return { el, titleEl, infoEl };
}
