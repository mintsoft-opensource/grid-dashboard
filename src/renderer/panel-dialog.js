// 패널 설정 대화상자: 종류(웹페이지·시스템 상태), 제목, URL·자동 새로고침 또는 보여 줄 항목, 배율, 삭제.
import { h } from './dom.js';
import { S } from './strings.js';
import { LIMITS, normalizeUrl } from '../shared/config.js';
import { METRICS, DEFAULT_METRICS } from '../shared/sysmon.js';

const CUSTOM = -1;

/** @returns {Promise<{action:'save', panel} | {action:'delete'} | {action:'cancel'}>} */
export function openPanelDialog(model, { isNew }) {
  return new Promise((resolve) => {
    const presetSecs = S.refreshOptions.map(([v]) => v);
    const isPreset = presetSecs.includes(model.refreshSec);

    const title = h('input', { type: 'text', value: model.title, maxlength: String(LIMITS.maxTitleLength), placeholder: S.untitled });
    const url = h('input', { type: 'text', value: model.url, placeholder: S.urlPlaceholder, spellcheck: 'false' });
    const urlErr = h('p', { class: 'field-error', hidden: true, text: S.urlInvalid });
    const refresh = h('select', {}, S.refreshOptions.map(([v, label]) => h('option', { value: String(v), text: label })));
    refresh.value = String(isPreset ? model.refreshSec : CUSTOM);
    const custom = h('input', { type: 'number', min: String(LIMITS.minRefreshSec), max: String(LIMITS.maxRefreshSec), step: '1', value: String(model.refreshSec || 60) });
    const customWrap = h('span', { class: 'inline', hidden: refresh.value !== String(CUSTOM) }, custom, h('span', { text: S.fCustomSec }));
    const customErr = h('p', { class: 'field-error', hidden: true, text: S.customSecInvalid });
    refresh.addEventListener('change', () => {
      customWrap.hidden = refresh.value !== String(CUSTOM);
    });
    // 종류: 붙인 라디오 두 개. 기존 칸도 바꿀 수 있다.
    const kindRadio = (value, text) => {
      const input = h('input', { type: 'radio', name: 'kind', value });
      return { input, label: h('label', {}, input, h('span', { text })) };
    };
    const kindWeb = kindRadio('web', S.kindWeb);
    const kindSys = kindRadio('system', S.kindSystem);
    (model.kind === 'system' ? kindSys : kindWeb).input.checked = true;
    const isSystem = () => kindSys.input.checked;

    const chosen = model.kind === 'system' ? model.metrics : DEFAULT_METRICS;
    const metricBoxes = METRICS.map((m) => h('input', { type: 'checkbox', name: 'metric', value: m, checked: chosen.includes(m) }));
    const metricsErr = h('p', { class: 'field-error metrics-error', hidden: true, text: S.sysNoMetric });
    const metricGrid = h('div', { class: 'metric-grid' }, METRICS.flatMap((m, i) => [
      h('label', {}, metricBoxes[i], h('span', { text: S.sysLabel[m] })),
      m === 'gpu' ? h('p', { class: 'metric-hint', text: S.sysGpuHint }) : null,
    ]));
    const metricsField = h('fieldset', { class: 'metrics' }, h('legend', { text: S.fMetrics }), metricGrid);

    const zoom = h('select', {}, S.zoomOptions.map((z) => h('option', { value: String(z / 100), text: `${z}%` })));
    const zoomPct = Math.round(model.zoom * 100);
    if (!S.zoomOptions.includes(zoomPct)) zoom.append(h('option', { value: String(model.zoom), text: `${zoomPct}%` }));
    zoom.value = String(S.zoomOptions.includes(zoomPct) ? zoomPct / 100 : model.zoom);

    // 종류에 따라 보이는 입력을 바꾼다. 오류 문구는 숨김 상태를 따로 갖고 있어 감싸서 숨긴다.
    const webEls = [];
    const sysEls = [];
    const wrap = (list) => (el) => {
      const w = h('div', { class: 'kind-part' }, el);
      list.push(w);
      return w;
    };
    const webOnly = wrap(webEls);
    const sysOnly = wrap(sysEls);
    const applyKind = () => {
      for (const el of webEls) el.hidden = isSystem();
      for (const el of sysEls) el.hidden = !isSystem();
    };
    kindWeb.input.addEventListener('change', applyKind);
    kindSys.input.addEventListener('change', () => {
      applyKind();
      title.focus();
    });

    let result = { action: 'cancel' };
    const dlg = h('dialog', { class: 'dialog' },
      h('form', { method: 'dialog', onsubmit: (e) => {
        e.preventDefault();
        const { kind: _k, metrics: _m, ...base } = model;
        if (isSystem()) {
          const metrics = METRICS.filter((m, i) => metricBoxes[i].checked);
          metricsErr.hidden = metrics.length > 0;
          if (!metrics.length) return;
          // 주소·새로고침은 쓰지 않는다(웹으로 되돌리면 새로 넣는다).
          result = { action: 'save', panel: { ...base, title: title.value.trim(), url: '', zoom: Number(zoom.value), kind: 'system', metrics } };
          dlg.close();
          return;
        }
        // 주소 칸이 비어 있으면 자리만 잡고(주소 없는 패널) 나중에 ⚙ 로 넣는다. 잘못 적은 주소만 막는다.
        const raw = url.value.trim();
        const u = raw ? normalizeUrl(raw) : '';
        urlErr.hidden = !raw || Boolean(u);
        let refreshSec = Number(refresh.value);
        if (refreshSec === CUSTOM) {
          refreshSec = Math.round(Number(custom.value));
          const ok = Number.isFinite(refreshSec) && refreshSec >= LIMITS.minRefreshSec && refreshSec <= LIMITS.maxRefreshSec;
          customErr.hidden = ok;
          if (!ok) return;
        }
        if (raw && !u) return url.focus();
        // 웹 칸은 예전 모양 그대로(kind·metrics 없음).
        result = { action: 'save', panel: { ...base, title: title.value.trim(), url: u, refreshSec, zoom: Number(zoom.value) } };
        dlg.close();
      } },
      h('h2', { text: isNew ? S.dlgNewPanel : S.dlgEditPanel }),
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': S.fKind }, kindWeb.label, kindSys.label),
      h('label', {}, h('span', { text: S.fTitle }), title),
      webOnly(h('label', {}, h('span', { text: S.fUrl }), url)),
      webOnly(urlErr),
      sysOnly(metricsField),
      sysOnly(metricsErr),
      h('div', { class: 'two' },
        webOnly(h('label', {}, h('span', { text: S.fRefresh }), h('span', { class: 'inline' }, refresh, customWrap))),
        h('label', {}, h('span', { text: S.fZoom }), zoom)),
      webOnly(customErr),
      h('div', { class: 'row dialog-actions' },
        isNew ? null : h('button', { type: 'button', class: 'btn danger', text: S.remove, onclick: () => {
          result = { action: 'delete' };
          dlg.close();
        } }),
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn', text: S.cancel, onclick: () => dlg.close() }),
        h('button', { type: 'submit', class: 'btn primary', text: S.save })),
      ));
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(result);
    });
    applyKind();
    document.body.append(dlg);
    dlg.showModal();
    (isSystem() || model.url ? title : url).focus();
  });
}
