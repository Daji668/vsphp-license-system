'use strict';

// Independent per-application advanced page. The normal author-device flow approves automatically.
(() => {
  const state = { csrf: '', current: null, apps: [], request: 0, saving: false, loading: false, conflict: false, visible: false, pollTimer: 0 };
  const baselinePopupCoordinator = window.RootIntegrityBaselineCoordinator;
  let overview, overviewList, panel, detailTitle, form, appSelect, modeSelect, status, tableBody, reloadButton, saveButton, version;
  let captureSelect, captureStatus, captureStart, captureCancel, captureEnforce, updateButton, closeButton, clearButton, unifiedCaptureButton, unifiedCaptureStatus;
  const make = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = String(text);
    if (className) element.className = className;
    return element;
  };
  function routeAppID() {
    const hash = decodeURIComponent(location.hash.slice(1));
    const match = /^guard-integrity(?:\/([^/]+))?$/.exec(hash);
    return match ? (match[1] || '') : '';
  }
  function renderOverview() {
    if (!overviewList) return;
    overviewList.replaceChildren(...state.apps.map(app => {
      const button = make('button', undefined, 'integrity-overview-app'); button.type = 'button'; button.dataset.view = 'guard-integrity'; button.dataset.arg = String(app.id);
      button.append(make('strong', app.name), make('span', String(app.id), 'mono'), make('span', '独立管理此软件的守卫指纹校验'), make('span', '查看详情 →', 'field-hint'));
      return button;
    }));
    if (!state.apps.length) overviewList.append(make('p', '暂无应用，请先创建应用。', 'field-hint'));
  }
  async function api(action, body, params = {}) {
    const url = new URL('api.php', document.baseURI);
    url.searchParams.set('action', action);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));
    const headers = { Accept: 'application/json' };
    const accessKey = new URLSearchParams(location.search).get('k');
    if (accessKey) headers['X-Access-Key'] = accessKey;
    const options = { credentials: 'same-origin', cache: 'no-store', headers };
    if (body !== undefined) {
      options.method = 'POST'; headers['Content-Type'] = 'application/json';
      headers['X-CSRF-Token'] = state.csrf; options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options);
    const result = await response.json();
    if (!response.ok || result.ok !== true) {
      const error = new Error(result.error && result.error.message || '请求未完成，请刷新后重试。');
      error.code = result.error && result.error.code; throw error;
    }
    return result.data || {};
  }
  function notice(text, error = false) {
    status.textContent = text;
    status.classList.toggle('error', error);
  }
  function busy() {
    const locked = state.saving || state.loading;
    appSelect.disabled = locked; modeSelect.disabled = locked || !state.current;
    reloadButton.disabled = locked;
    saveButton.disabled = locked || !state.current || state.conflict;
    if (updateButton) updateButton.disabled = locked || !state.current;
    if (closeButton) closeButton.disabled = locked || !state.current || state.current.mode === 'off';
    if (clearButton) clearButton.disabled = locked || !state.current || !state.current.releases.some(item => !item.approved);
    if (captureSelect) captureSelect.disabled = locked || !!state.current?.capture?.active;
    if (captureStart) captureStart.disabled = locked || !state.current || !!state.current.capture?.active || !captureSelect.value;
    if (captureCancel) captureCancel.disabled = locked || !state.current?.capture?.active;
    if (captureEnforce) captureEnforce.disabled = locked || !state.current?.ready_for_enforce || !!state.current?.fully_enforced;
    tableBody.querySelectorAll('input').forEach(input => { input.disabled = locked; });
    tableBody.querySelectorAll('button[data-guard-delete]').forEach(button => {
      button.disabled = locked || button.dataset.deletable !== '1';
    });
    form.setAttribute('aria-busy', String(locked));
  }
  const formatTime = value => value ? new Date(Number(value) * 1000).toLocaleString('zh-CN', { hour12: false }) : '—';
  const tail = value => { const text = String(value || ''); return text.length <= 10 ? text : `…${text.slice(-8)}`; };
  const captureIdentity = item => JSON.stringify([item.device_id, item.key_id]);
  function renderCapture(data) {
    const devices = Array.isArray(data.capture_devices) ? data.capture_devices : [];
    const previous = captureSelect.value;
    captureSelect.replaceChildren(new Option(devices.length ? '请选择作者设备' : '暂无已验证设备', ''), ...devices.map((item, index) => new Option(`${index === 0 ? '最近使用 · ' : ''}设备尾号 ${tail(item.device_id)} · ${formatTime(item.last_seen_at)}`, captureIdentity(item))));
    if (devices.some(item => captureIdentity(item) === previous)) captureSelect.value = previous;
    else if (devices.length === 1) captureSelect.value = captureIdentity(devices[0]);
    const capture = data.capture; const active = !!(capture && capture.active && capture.expires_at > Math.floor(Date.now() / 1000));
    const completed = !!(capture && capture.completed_at && capture.release_id);
    const combinedFlow = baselinePopupCoordinator.binaryActive(data.app_id, data.revision);
    if (unifiedCaptureButton) unifiedCaptureButton.dataset.arg = String(data.app_id);
    if (unifiedCaptureStatus) unifiedCaptureStatus.textContent = completed ? '当前守卫基线已经完成；需要查看采集结果或重新采集时，仍请使用“安全基线采集”统一入口。' : active || combinedFlow ? '安全基线采集正在进行；请留在统一入口等待结果，不要在本页重复操作。' : '本页只查看和维护守卫指纹。需要采集时，请进入“安全基线采集”，系统会自动判断是否同时采集文件哈希。';
    captureEnforce.hidden = !(data.ready_for_enforce && !data.fully_enforced && !combinedFlow);
    captureStatus.textContent = active ? `正在等待作者设备尾号 ${tail(capture.device_id)}；窗口到 ${formatTime(capture.expires_at)}。在该设备运行准备发布的最终包并成功验证，服务器会自动批准守卫并立即停止采集。` : completed && data.fully_enforced ? `守卫官方基线已完成（记录 ${capture.release_id}）并启用拦截。` : completed && data.ready_for_enforce && combinedFlow ? '文件哈希双基线流程正在统一处理“文件哈希 + 守卫指纹”确认，本页不会重复弹窗或单独启用守卫；请回到文件哈希页面确认。' : completed && data.ready_for_enforce ? `守卫官方基线已自动批准（记录 ${capture.release_id}），采集已停止，目前保持观察。可现在或稍后启用拦截。` : !devices.length ? '还没识别到作者设备：先用测试卡在你的设备成功授权一次，再刷新。' : devices.length === 1 ? `已自动识别唯一作者设备（尾号 ${tail(devices[0].device_id)}），可直接开始。` : '已按最近使用时间排序；刚成功授权的作者设备会排在最前。';
    clearTimeout(state.pollTimer); state.pollTimer = 0;
    if (active) state.pollTimer = window.setTimeout(() => { if (state.visible && routeAppID() === String(data.app_id)) void refresh(false); }, 3000);
    busy();
    if (completed && data.ready_for_enforce && !data.fully_enforced) queueMicrotask(() => maybePromptEnforce(data));
  }
  function render(data) {
    state.current = data; state.conflict = false;
    modeSelect.value = data.mode;
    version.textContent = '后台最新版本：' + data.app_version + ' · 策略修订：' + data.revision +
      ' · 记录 ' + data.releases.length + '/' + data.candidate_limit;
    const rows = data.releases.map(item => {
      const tr = make('tr');
      const approve = make('input'); approve.type = 'radio'; approve.name = 'guard-active-release';
      approve.checked = item.approved === true; approve.value = String(item.id);
      approve.setAttribute('aria-label', '批准版本 ' + item.app_version + '，接入包 ' + item.build_id + '，架构 ' + item.arch + '，指纹 ' + item.sha256);
      const remove = make('button', '删除', 'button secondary small'); remove.type = 'button';
      remove.dataset.guardDelete = '1'; remove.dataset.deletable = item.deletable ? '1' : '0';
      remove.disabled = state.saving || state.loading || !item.deletable;
      remove.title = item.approved ? '删除这条已批准的正式守卫指纹' : '删除这条未批准候选';
      remove.addEventListener('click', () => void deleteRelease(item));
      const values = [approve, item.app_version, item.build_id, item.arch, item.sha256, String(item.report_count), item.approved ? '已批准' : '待高级核对', remove];
      const labels = ['批准', '软件版本', '接入包', '架构', '完整 SHA-256', '观察次数', '状态', '操作'];
      values.forEach((value, index) => {
        const td = make('td'); td.dataset.label = labels[index];
        if (index === 0 || index === 7) td.append(value);
        else if (index === 4) {
          const code = make('code', value); code.style.wordBreak = 'break-all';
          code.style.display = 'block'; code.style.minWidth = '24ch'; code.style.maxWidth = '40ch'; td.append(code);
        } else td.textContent = value;
        tr.append(td);
      });
      return tr;
    });
    if (!rows.length) {
      const tr = make('tr'); const td = make('td', '暂无守卫测量。请使用本页上方的作者设备自动采集；普通用户无需手工填写。', 'empty-cell');
      td.colSpan = 8; tr.append(td); rows.push(tr);
    }
    tableBody.replaceChildren(...rows);
    renderCapture(data);
  }

  function promptKey(data) { return data.capture?.release_id ? `${data.capture.release_id}:${data.revision}` : ''; }
  function maybePromptEnforce(data) {
    const key = promptKey(data); if (!key || baselinePopupCoordinator.binaryActive(data.app_id, data.revision)) return;
    const claim = baselinePopupCoordinator.claim(data.app_id, key, 'guard', data.revision); if (!claim) return;
    if (window.confirm('守卫指纹官方基线已经自动采集并批准，采集窗口已停止。\n\n是否现在启用守卫指纹拦截？\n\n确定：立即启用。\n取消：保持观察，可稍后点击“启用守卫拦截”。')) void confirmCapturedBaseline(true, claim);
    else baselinePopupCoordinator.release(claim);
  }

  async function submitCapture(operation) {
    if (state.saving || state.loading || !state.current) return;
    const payload = { app_id: String(state.current.app_id), expected_revision: state.current.revision, operation };
    if (operation === 'start') {
      const item = (state.current.capture_devices || []).find(entry => captureIdentity(entry) === captureSelect.value);
      if (!item) { captureStatus.textContent = '请选择已验证的作者设备；没有设备时先用测试卡成功授权一次并刷新。'; return; }
      payload.device_id = item.device_id; payload.key_id = item.key_id;
    }
    state.saving = true; captureStatus.textContent = operation === 'start' ? '正在开启守卫自动基线…' : '正在取消采集…'; busy();
    try {
      await session(); const data = await api('guard_integrity_capture', payload);
      if (operation === 'start') baselinePopupCoordinator.clearBinary(data.app_id);
      render(data);
    }
    catch (error) { captureStatus.textContent = '采集操作失败：' + (error.message || '请刷新后重试。'); }
    finally { state.saving = false; busy(); }
  }

  async function confirmCapturedBaseline(enableEnforce, popupClaim = '') {
    if (state.saving || state.loading || !state.current || !state.current.ready_for_enforce) { baselinePopupCoordinator.release(popupClaim); return; }
    const payload = { app_id: String(state.current.app_id), expected_revision: state.current.revision, enable_enforce: enableEnforce === true };
    state.saving = true; captureStatus.textContent = '正在确认守卫拦截策略…'; busy();
    try { await session(); const data = await api('guard_integrity_confirm', payload); render(data); }
    catch (error) { captureStatus.textContent = '确认失败：' + (error.message || '请刷新后重试。'); }
    finally { baselinePopupCoordinator.release(popupClaim); state.saving = false; busy(); }
  }
  async function session() {
    const data = await api('session');
    if (!data.authenticated || typeof data.csrf !== 'string') throw new Error('请先登录管理员账号，再刷新守卫指纹。');
    state.csrf = data.csrf;
  }
  async function loadPolicy(id, serial) {
    const data = await api('guard_integrity', undefined, { app_id: id });
    if (serial !== state.request || appSelect.value !== id) return;
    if (String(data.app_id) !== id || !Array.isArray(data.releases) || data.releases.some(item => !item || !Number.isSafeInteger(item.id) || typeof item.approved !== 'boolean' || typeof item.deletable !== 'boolean') || !Number.isSafeInteger(data.revision) || !['off', 'observe', 'enforce'].includes(data.mode) || !Array.isArray(data.capture_devices) || data.capture_devices.some(item => !item || typeof item.device_id !== 'string' || !item.device_id.length || !/^[a-f0-9]{64}$/.test(item.key_id || '') || !Number.isSafeInteger(item.last_seen_at)) || typeof data.ready_for_enforce !== 'boolean' || typeof data.fully_enforced !== 'boolean') throw new Error('服务器返回的守卫策略格式不正确。');
    if (data.capture && (typeof data.capture.active !== 'boolean' || typeof data.capture.device_id !== 'string' || !/^[a-f0-9]{64}$/.test(data.capture.key_id) || !Number.isSafeInteger(data.capture.expires_at) || (data.capture.completed_at !== null && !Number.isSafeInteger(data.capture.completed_at)) || (data.capture.release_id !== null && !Number.isSafeInteger(data.capture.release_id)))) throw new Error('守卫采集窗口格式不正确。');
    render(data);
    notice('普通用户无需在这里操作：开发者只需使用上方作者设备自动采集一次，服务器会自动批准并停止采集。高级列表仅用于版本维护。');
  }
  async function refresh(reloadApps = false) {
    if (state.saving) return;
    const serial = ++state.request;
    const routeID = routeAppID(); const preserveCurrent = !!(state.current && String(state.current.app_id) === routeID);
    state.loading = true; if (!preserveCurrent) state.current = null; state.conflict = false;
    if (!preserveCurrent) notice('正在读取守卫指纹校验…'); busy();
    try {
      await session();
      if (reloadApps || !state.apps.length) {
        const data = await api('apps');
        if (serial !== state.request) return;
        state.apps = (data.apps || []).filter(app => !app.deleted);
        appSelect.replaceChildren(...state.apps.map(app => new Option(app.name + ' · ' + app.id, String(app.id))));
        renderOverview();
      }
      const id = routeAppID();
      const app = state.apps.find(item => String(item.id) === id);
      overview.hidden = !!app; panel.hidden = !app;
      if (!app) { version.textContent = ''; tableBody.replaceChildren(); state.current = null; return; }
      appSelect.value = id; detailTitle.textContent = `${app.name} · 守卫指纹校验`;
      await loadPolicy(id, serial);
    } catch (error) {
      if (serial === state.request) notice((preserveCurrent ? '后台刷新失败，仍显示上一次有效状态：' : '') + (error.message || '读取失败，请重试。'), true);
    } finally {
      if (serial === state.request) { state.loading = false; busy(); }
    }
  }
  async function save(event) {
    event.preventDefault();
    if (state.saving || state.loading || state.conflict || !state.current) return;
    const current = state.current;
    const approved = [...tableBody.querySelectorAll('input[name="guard-active-release"]:checked')].map(input => Number(input.value));
    const mode = modeSelect.value;
    if (mode === 'enforce' && !approved.length) { notice('启用拦截前，请先核对并勾选至少一个官方指纹。', true); return; }
    const payload = { app_id: String(current.app_id), expected_revision: current.revision, mode, approved_ids: approved };
    state.saving = true; notice('正在保存守卫策略…'); busy();
    try {
      await session();
      const data = await api('guard_integrity_save', payload);
      render(data);
      notice('守卫策略已保存。' + (mode === 'enforce' ? '仅当前选中的一条活动指纹可通过；切换时会自动取消旧指纹批准。' : '观察不会自动封禁，关闭不会删除已有记录。'));
    } catch (error) {
      state.conflict = error.code === 'GUARD_INTEGRITY_CHANGED';
      notice((state.conflict ? '其他管理员已修改策略，请点击刷新，重新核对后保存。' : error.message) || '保存失败，请重试。', true);
    } finally { state.saving = false; busy(); }
  }
  async function deleteRelease(item) {
    if (state.saving || state.loading || !state.current || !item.deletable) return;
    const warning = item.approved
      ? `确认删除正式守卫指纹？\n\n版本：${item.app_version}\n接入包：${item.build_id}\n指纹：${item.sha256}\n\n已经发布此包的客户将不再匹配。若这是最后一条正式指纹且当前正在拦截，系统会自动退回“仅观察”，避免全部客户被误拦截。`
      : `确认删除这条未批准守卫候选？\n\n版本：${item.app_version}\n接入包：${item.build_id}`;
    if (!window.confirm(warning)) return;
    const payload = { app_id: String(state.current.app_id), expected_revision: state.current.revision, operation: 'one', release_id: item.id, allow_approved: item.approved === true };
    state.saving = true; notice('正在删除守卫指纹…'); busy();
    try {
      await session(); const data = await api('guard_integrity_release_remove', payload); render(data);
      const result = data.delete_result || {}; notice(result.was_approved ? `正式守卫指纹已删除；剩余批准 ${result.remaining_approved} 条${result.mode_changed ? '，已自动退回仅观察。' : '。'}` : '未批准守卫候选已删除。');
    } catch (error) { notice('删除失败：' + (error.message || '请刷新后重试。'), true); }
    finally { state.saving = false; busy(); }
  }
  async function clearUnapproved() {
    if (state.saving || state.loading || !state.current) return;
    const count = state.current.releases.filter(item => !item.approved).length;
    if (!count || !window.confirm(`确认清理当前软件的 ${count} 条未批准守卫候选？\n\n正式指纹、其他软件和拦截方式不会改变。`)) return;
    const payload = { app_id: String(state.current.app_id), expected_revision: state.current.revision, operation: 'clear_unapproved', allow_approved: false };
    state.saving = true; notice('正在清理未批准守卫候选…'); busy();
    try { await session(); const data = await api('guard_integrity_release_remove', payload); render(data); notice(`已清理 ${data.delete_result?.deleted || 0} 条未批准守卫候选。`); }
    catch (error) { notice('清理失败：' + (error.message || '请刷新后重试。'), true); }
    finally { state.saving = false; busy(); }
  }
  async function beginSoftwareUpdate() {
    if (state.saving || state.loading || !state.current || !window.confirm('确认开始软件更新？\n\n文件哈希（若已配置）和守卫指纹会一起退回“仅观察”，旧采集窗口立即停止；已批准的旧基线保留，现有客户不会突然被拦截。新最终包完成后再重新采集并确认一次。')) return;
    const payload = { app_id: String(state.current.app_id), expected_revision: state.current.revision };
    state.saving = true; notice('正在进入软件更新模式…'); busy();
    try { await session(); const data = await api('integrity_revision_begin', payload); render(data); notice('已进入软件更新模式：守卫指纹与已配置的文件哈希均为仅观察，旧正式基线已保留。'); }
    catch (error) { notice('开始软件更新失败：' + (error.message || '请刷新后重试。'), true); }
    finally { state.saving = false; busy(); }
  }
  async function closeGuard() {
    if (state.saving || state.loading || !state.current || !window.confirm('确认关闭当前软件的守卫指纹校验？\n\n已批准历史指纹会保留，当前采集会停止；文件哈希校验是独立功能，不会被关闭。')) return;
    const approved = state.current.releases.filter(item => item.approved).map(item => item.id);
    const payload = { app_id: String(state.current.app_id), expected_revision: state.current.revision, mode: 'off', approved_ids: approved };
    state.saving = true; notice('正在关闭守卫指纹校验…'); busy();
    try { await session(); const data = await api('guard_integrity_save', payload); render(data); notice('守卫指纹校验已关闭；历史正式指纹已保留，文件哈希设置未改变。'); }
    catch (error) { notice('关闭失败：' + (error.message || '请刷新后重试。'), true); }
    finally { state.saving = false; busy(); }
  }
  function mount() {
    const section = document.getElementById('view-guard-integrity');
    const host = document.getElementById('guard-policy-host');
    if (!section || !host) return;
    if (!panel) {
      overview = make('section', undefined, 'card integrity-overview'); overview.id = 'guard-policy-overview';
      const overviewHeading = make('div', undefined, 'panel-heading'); const overviewText = make('div'); overviewText.append(make('h2', '选择要管理的软件'), make('p', '进入后只显示这个软件的守卫指纹与策略，避免误操作其他应用。', 'field-hint'));
      const overviewReload = make('button', '刷新应用', 'button secondary small'); overviewReload.type = 'button'; overviewReload.addEventListener('click', () => refresh(true)); overviewHeading.append(overviewText, overviewReload);
      overviewList = make('div', undefined, 'integrity-overview-list'); overviewList.id = 'guard-policy-overview-list'; overview.append(overviewHeading, overviewList);
      panel = make('section', undefined, 'card integrity-page-card'); panel.id = 'guard-policy-panel';
      const heading = make('div', undefined, 'panel-heading'); const headingText = make('div'); detailTitle = make('h2', '守卫指纹校验'); detailTitle.id = 'guard-policy-title'; headingText.append(detailTitle, make('p', '本页只影响当前软件。', 'field-hint'));
      const back = make('button', '返回应用列表', 'button secondary small'); back.type = 'button'; back.dataset.view = 'guard-integrity'; heading.append(headingText, back); panel.append(heading);
      panel.setAttribute('aria-labelledby', detailTitle.id);
      panel.append(make('p', '完整 SDK 始终内置守卫，且与文件哈希独立；但采集入口只有一个。本页只查看和维护当前软件的守卫指纹，不再提供第二个采集按钮。无论接入包是否启用文件哈希，都请前往“安全基线采集”，系统会自动完成当前包需要的基线并且只弹一次拦截确认。', 'field-hint'),
        make('p', '重新导出或重新编译会产生新指纹；只保留仍在发布的官方版本。首次上报和观察次数都不代表可信，未知指纹不会自动封禁。', 'quiet-note'));
      const unified = make('div', undefined, 'integrity-capture'); unified.append(make('h3', '安全基线采集统一入口'));
      unifiedCaptureStatus = make('p', '正在读取当前软件的采集状态…', 'field-hint'); unifiedCaptureStatus.setAttribute('role', 'status');
      unifiedCaptureButton = make('button', '前往安全基线采集', 'button primary small'); unifiedCaptureButton.type = 'button'; unifiedCaptureButton.dataset.view = 'file-integrity'; unifiedCaptureButton.dataset.arg = routeAppID();
      unified.append(unifiedCaptureStatus, unifiedCaptureButton); panel.append(unified);
      const automatic = make('div', undefined, 'integrity-capture'); automatic.append(make('h3', '作者设备：自动建立一次守卫基线'), make('p', '每个软件只需做一次。仅选中的作者设备及其设备私钥可在 10 分钟内提交一次；成功授权后自动批准并立即停止采集，普通客户不参与。', 'field-hint'));
      automatic.hidden = true; automatic.setAttribute('aria-hidden', 'true');
      const captureLabel = make('label', '选择作者的测试设备'); captureSelect = make('select'); captureSelect.id = 'guard-capture-device'; captureLabel.append(captureSelect);
      captureStatus = make('p', '正在读取作者设备…', 'field-hint'); captureStatus.id = 'guard-capture-status'; captureStatus.setAttribute('role', 'status');
      const captureActions = make('div', undefined, 'integrate-tls-actions'); captureStart = make('button', '开启 10 分钟自动采集', 'button primary small'); captureStart.type = 'button'; captureCancel = make('button', '取消本次采集', 'button secondary small'); captureCancel.type = 'button'; captureEnforce = make('button', '启用守卫拦截', 'button primary small'); captureEnforce.type = 'button'; captureEnforce.hidden = true; captureActions.append(captureStart, captureCancel, captureEnforce); automatic.append(captureLabel, captureStatus, captureActions); panel.append(automatic);
      form = make('form'); form.id = 'guard-policy-form';
      const appLabel = make('label', '所属应用'); appSelect = make('select'); appSelect.id = 'guard-policy-app';
      appLabel.hidden = true; appLabel.htmlFor = appSelect.id; appLabel.append(appSelect);
      version = make('p', '', 'quiet-note'); version.id = 'guard-policy-version';
      const modeLabel = make('label', '高级运行方式'); modeSelect = make('select'); modeSelect.id = 'guard-policy-mode';
      modeSelect.append(new Option('仅观察（默认）：先核对官方指纹', 'observe'), new Option('启用拦截：仅允许已批准指纹', 'enforce'), new Option('关闭守卫指纹校验', 'off'));
      modeLabel.htmlFor = modeSelect.id; modeLabel.append(modeSelect);
      status = make('p', '请先选择所属应用。', 'field-hint'); status.id = 'guard-policy-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
      const wrap = make('div', undefined, 'table-wrap'); wrap.style.overflowX = 'auto';
      const table = make('table'); const head = make('thead'); const headerRow = make('tr');
      ['批准', '软件版本', '接入包', '架构', '完整 SHA-256', '观察次数', '状态', '操作'].forEach(label => headerRow.append(make('th', label)));
      head.append(headerRow); tableBody = make('tbody'); tableBody.id = 'guard-policy-rows'; table.append(head, tableBody); wrap.append(table);
      const actions = make('div', undefined, 'integrate-tls-actions');
      updateButton = make('button', '开始软件更新', 'button secondary small'); updateButton.type = 'button'; updateButton.id = 'guard-policy-update';
      closeButton = make('button', '关闭守卫校验', 'button secondary small'); closeButton.type = 'button'; closeButton.id = 'guard-policy-close';
      clearButton = make('button', '清理未批准记录', 'button secondary small'); clearButton.type = 'button'; clearButton.id = 'guard-policy-clear';
      reloadButton = make('button', '刷新当前软件指纹', 'button secondary small'); reloadButton.type = 'button'; reloadButton.id = 'guard-policy-reload';
      saveButton = make('button', '保存守卫策略', 'button primary small'); saveButton.type = 'submit'; saveButton.id = 'guard-policy-save';
      actions.append(updateButton, closeButton, clearButton, reloadButton, saveButton);
      form.append(appLabel, version, modeLabel, status, wrap, actions);
      const advanced = make('details', undefined, 'integrity-manual'); advanced.append(make('summary', '高级：手工维护守卫策略与历史指纹'), form, make('p', '缺失、陈旧或尚未批准的测量只会拒绝当前请求，不据此自动封号。自动封禁另由应用策略控制，并要求已绑定卡密与设备私钥同时匹配；重新激活会核对当前卡密，刷新请求会核对刷新令牌。文件哈希是独立防护，不是守卫自动封禁的前置条件。', 'quiet-note')); panel.append(advanced);
      host.append(overview, panel); panel.hidden = true;
      reloadButton.addEventListener('click', () => refresh(true));
      updateButton.addEventListener('click', beginSoftwareUpdate);
      closeButton.addEventListener('click', closeGuard);
      clearButton.addEventListener('click', clearUnapproved);
      captureSelect.addEventListener('change', busy);
      captureStart.addEventListener('click', () => submitCapture('start'));
      captureCancel.addEventListener('click', () => submitCapture('cancel'));
      captureEnforce.addEventListener('click', () => confirmCapturedBaseline(true));
      form.addEventListener('submit', save);
      busy();
    }
    const visible = !section.hidden;
    if (visible && !state.visible) { state.visible = true; void refresh(true); }
    else if (!visible) state.visible = false;
  }
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; mount(); });
  };
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  window.addEventListener('guard-integrity-route', () => { if (state.visible && !state.saving) void refresh(true); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule, { once: true });
  else schedule();
})();

