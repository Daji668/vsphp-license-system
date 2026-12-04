'use strict';

window.RootIntegrityBaselineCoordinator = window.RootIntegrityBaselineCoordinator || (() => {
  const shown = new Set(); const binaryFlows = new Map(); let inFlight = '';
  const storageKey = appId => `vspnp:integrity-binary-flow:${appId}`;
  const removeBinary = appId => {
    const id = String(appId); binaryFlows.delete(id);
    try { localStorage.removeItem(storageKey(id)); } catch (_) { /* 无需额外处理。 */ }
  };
  const normalizeBinary = value => {
    if (!value || typeof value !== 'object' || !['active', 'completed'].includes(value.phase)) return null;
    const revision = Number(value.guard_revision); const expiresAt = Number(value.expires_at || 0);
    if (!Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(expiresAt) || expiresAt < 0) return null;
    return { phase: value.phase, guard_revision: revision, release_id: String(value.release_id || ''), expires_at: expiresAt };
  };
  const readBinary = appId => {
    const id = String(appId); let marker = normalizeBinary(binaryFlows.get(id));
    if (!marker) {
      try { marker = normalizeBinary(JSON.parse(localStorage.getItem(storageKey(id)) || 'null')); } catch (_) { marker = null; }
      if (marker) binaryFlows.set(id, marker);
    }
    if (marker && marker.phase === 'active' && marker.expires_at <= Date.now()) { removeBinary(id); return null; }
    return marker;
  };
  const binaryMatches = (marker, guardRevision) => !!marker && (marker.phase === 'active' || guardRevision === undefined || guardRevision === null || guardRevision === '' || marker.guard_revision === Number(guardRevision));
  return Object.freeze({
    markBinary(appId, options = {}) {
      const id = String(appId); const active = options.active === true;
      const marker = normalizeBinary({ phase: active ? 'active' : 'completed', guard_revision: options.guard_revision, release_id: options.release_id, expires_at: active ? Math.max(Number(options.expires_at) || 0, Date.now() + 1000) : 0 });
      if (!marker) return;
      binaryFlows.set(id, marker);
      try { localStorage.setItem(storageKey(id), JSON.stringify(marker)); } catch (_) { /* 浏览器禁用存储时只保留内存状态。 */ }
    },
    clearBinary(appId) { removeBinary(appId); },
    binaryActive(appId, guardRevision) { return binaryMatches(readBinary(appId), guardRevision); },
    claim(appId, baselineKey, source, guardRevision) {
      const id = String(appId); const revisionKey = guardRevision === undefined || guardRevision === null || guardRevision === '' ? String(baselineKey) : `guard-revision:${Number(guardRevision)}`;
      const key = `vspnp:integrity-popup:${id}:${revisionKey}`;
      if (source === 'guard' && binaryMatches(readBinary(id), guardRevision)) return '';
      if (inFlight || shown.has(key)) return '';
      try { if (localStorage.getItem(key) === 'shown') return ''; localStorage.setItem(key, 'shown'); } catch (_) { /* 内存去重继续生效。 */ }
      shown.add(key); inFlight = key; return key;
    },
    release(claimKey) { if (claimKey && inFlight === claimKey) inFlight = ''; }
  });
})();

(() => {
  const $ = (id) => document.getElementById(id);
  const state = { csrf: '', entitlement: null, apps: [], allApps: [], appsRequest: 0, appLifecycle: null, view: 'overview', viewArg: null, tabs: [{ key: 'overview', view: 'overview', arg: null, title: '数据总览' }], activeTab: 'overview', cardsPage: 1, cards: [], selectedCards: new Map(), cardSearch: null, batchAction: null, maintenanceAction: null, logsPage: 1, blacklistPage: 1, devicesPage: 1, editingApp: null, batchApp: '', codes: [], generated: null, configApp: null, configHeader: '', configTrustHeader: '', configTransportHeader: '', configSealHeader: '', configRequest: 0, requests: { cards: 0, logs: 0, overview: 0, blacklist: 0, devices: 0 } };
  // 尚未接入后端的模块：只展示页面框架和规划，不显示任何假数据。
  const soonViews = {
    users: { title: '用户账号', desc: '账号模式：用户用账号密码登录，用充值卡为账号增加时长或点数。', columns: ['账号', '所属应用', '剩余时长 / 点数', '绑定设备', '注册时间', '状态'], features: ['应用可选择卡密模式或账号模式', '注册时可填写邀请人', '账号绑定设备数量上限与解绑次数', '冻结、解冻和修改到期时间'] },
    recharge: { title: '充值卡', desc: '账号模式下用于充值的卡，可按天、月或点数计价。', columns: ['充值卡', '面值', '所属应用', '使用账号', '状态', '生成时间'], features: ['按时长或点数生成充值卡', '充值卡与代理商价格联动', '充值记录可追溯'] },
    points: { title: '点数流水', desc: '按次扣点的应用，每次扣点和充值都会留下记录。', columns: ['账号', '变动', '余额', '原因', '时间'], features: ['按功能调用扣除点数', '充值、扣点、退还分类统计', '异常扣点告警'] },
    agents: { title: '代理列表', desc: '代理商用自己的后台账号制卡和发卡，按额度或余额结算。', columns: ['代理账号', '可用应用', '余额 / 额度', '已制卡', '状态', '创建时间'], features: ['创建代理账号并分配可用应用', '预充余额，按代理价扣款制卡', '代理独立后台：制卡、查卡、解绑', '多级代理与分成比例'] },
    'agent-pricing': { title: '代理价格', desc: '为每个应用、每种时长设置代理拿卡价。', columns: ['应用', '授权时长', '代理价', '建议零售价', '更新时间'], features: ['按应用和时长定价', '不同等级代理不同价格', '调价记录'] },
    'agent-records': { title: '制卡与充值记录', desc: '代理每一次制卡和充值的明细。', columns: ['代理', '类型', '应用', '数量 / 金额', '余额变化', '时间'], features: ['代理制卡明细与导出', '代理充值与扣款对账', '按代理、时间筛选'] },
    settings: { title: '系统设置', desc: '后台账号、安全和全局参数。', columns: ['设置项', '当前值', '说明'], features: ['修改管理员密码', '后台登录 IP 白名单', '默认授权接口地址', '数据备份提示'] }
  };
  const titles = { overview: '数据总览', generate: '生成卡密', cards: '卡密列表', apps: '应用列表', logs: '操作日志', 'app-edit': '创建应用', 'app-config': '导出 iOS 配置', notices: '应用公告', versions: '版本更新', blacklist: '设备黑名单', online: '在线设备', variables: '云端参数' };
  Object.assign(state, { variablesPage: 1, variables: [], variableExpandedApps: new Set(), variableExpansionScope: '', editingVariable: null, variableAction: null, variableBatchAction: null });
  state.requests.variables = 0;
  delete soonViews.settings;
  delete soonViews.agents;
  delete soonViews['agent-pricing'];
  delete soonViews['agent-records'];
  delete soonViews.users;
  delete soonViews.recharge;
  delete soonViews.points;
  const agentShortcut = document.querySelector('.shortcut[data-view="agents"]');
  if (agentShortcut) {
    agentShortcut.classList.remove('soon');
    const tag = agentShortcut.querySelector('.nav-tag');
    if (tag) tag.remove();
  }
  Object.entries(soonViews).forEach(([key, item]) => { titles[key] = item.title; });
  // 子页面在侧边栏中高亮其所属的菜单项。
  const navParent = { 'app-config': 'apps', 'function-edit': 'functions' };
  Object.assign(titles, { agents: '代理商管理', 'agent-pricing': '代理价格', 'agent-records': '制卡与充值记录', functions: '云函数', 'function-edit': '云函数', integrate: '一键接入', obfuscate: '混淆加固', 'file-integrity': '安全基线采集', 'guard-integrity': '守卫指纹校验', 'card-import': '导入卡密', settings: '系统设置' });
  const viewFeatures = { integrate: 'one_click', obfuscate: 'obfuscation', functions: 'cloud_functions', 'function-edit': 'cloud_functions', 'file-integrity': 'binary_integrity', 'guard-integrity': 'binary_integrity' };
  const featureLabels = { one_click: '一键接入', obfuscation: '混淆加固', password_change: '修改管理员密码', cloud_functions: '云函数', binary_integrity: '文件哈希校验' };
  Object.assign(titles, { users: '代理账户', recharge: '余额充值卡', points: '余额流水' });
  titles.dylib = '生成验证 dylib';
  let dylibBuilder = null;
  const statuses = { unused: '待激活', active: '生效中', expired: '已到期', disabled: '已停用', unbound: '已解绑', deleted: '已删除', frozen: '已冻结' };
  const actions = { login: '管理员登录', logout: '管理员退出', app_create: '创建应用', app_update: '更新应用', app_save: '保存应用', generate: '生成卡密', license_generate: '生成卡密', license_disable: '停用卡密', license_enable: '启用卡密', license_unbind: '解除绑定', license_delete: '删除卡密', license_restore: '恢复卡密', license_batch_disable: '批量停用', license_batch_delete: '批量删除', license_batch_restore: '批量恢复', license_freeze: '冻结卡密', license_unfreeze: '解冻卡密', license_batch_freeze: '批量冻结', license_batch_unfreeze: '批量解冻', app_maintenance_start: '开始应用维护', app_maintenance_end: '结束应用维护', activate: '激活授权', license_activate: '激活授权' };
  const sampleChars = 'K7Q2M9XR4T8WZ3H6NB5PJCD2FG7LV9YA';
  let toastTimer;
  let entitlementTimer;

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = String(text);
    if (className) element.className = className;
    return element;
  }

  function message(id, text) {
    const target = $(id);
    target.textContent = text || '';
    target.hidden = !text;
  }

  function scheduleToastHide(delay) {
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, delay);
  }

  function toast(text, error = false) {
    const target = $('toast');
    const value = String(text ?? '');
    const delay = Math.min(15000, Math.max(4500, 2500 + Array.from(value).length * 100));
    target.textContent = value;
    target.classList.toggle('error', error);
    target.hidden = false;
    target.scrollTop = 0;
    target.dataset.hideDelay = String(delay);
    target.onmouseenter = () => clearTimeout(toastTimer);
    target.onmouseleave = () => { if (document.activeElement !== target) scheduleToastHide(Number(target.dataset.hideDelay) || 4500); };
    target.onfocus = () => clearTimeout(toastTimer);
    target.onblur = () => scheduleToastHide(Number(target.dataset.hideDelay) || 4500);
    target.onpointerdown = () => clearTimeout(toastTimer);
    target.onpointerup = () => scheduleToastHide(Math.max(5000, Number(target.dataset.hideDelay) || 4500));
    scheduleToastHide(delay);
  }

  function featureAllowed(feature) {
    return !!(state.entitlement && state.entitlement.features && state.entitlement.features[feature] === true);
  }

  function applyPasswordEntitlement() {
    const panel = $('settings-password-panel'); if (!panel) return;
    const allowed = featureAllowed('password_change');
    ['settings-cur-pw', 'settings-new-pw', 'settings-new-pw2', 'settings-pw-save'].forEach((id) => { if ($(id)) $(id).disabled = !allowed; });
    const lock = $('settings-password-lock');
    if (lock) { lock.hidden = allowed; lock.textContent = allowed ? '' : `${state.entitlement ? state.entitlement.plan_name : '当前套餐'}未开放修改管理员密码，请升级正式授权后使用。`; }
    panel.dataset.locked = allowed ? '0' : '1';
  }

  let settingsSecurityWritable = false;
  let settingsSecurityReadOnlyReason = '';
  function applySecuritySettingsEntitlement() {
    const plan = state.entitlement && state.entitlement.plan_code;
    const allowed = !!plan && plan !== 'demo' && settingsSecurityWritable;
    ['settings-ip-list', 'settings-ip-addme', 'settings-ip-save', 'settings-second-pw', 'settings-second-save', 'settings-second-clear', 'settings-access-key', 'settings-access-save', 'settings-access-clear'].forEach((id) => {
      const control = $(id);
      if (control) control.disabled = !allowed;
    });
    const notice = $('settings-security-lock');
    if (notice) {
      notice.hidden = allowed;
      notice.textContent = plan === 'demo' ? '演示版不允许修改登录 IP 白名单、二级密码或后台访问密钥，以免影响其他访客登录。' : settingsSecurityReadOnlyReason || '正在核对后台安全设置权限，核对完成后可操作。';
    }
  }

  function entitlementLockControls(container, locked) {
    if (!container) return;
    container.querySelectorAll('input,select,textarea,button').forEach((control) => {
      if (locked) {
        if (!Object.prototype.hasOwnProperty.call(control.dataset, 'entitlementDisabled')) control.dataset.entitlementDisabled = control.disabled ? '1' : '0';
        control.disabled = true;
      } else if (Object.prototype.hasOwnProperty.call(control.dataset, 'entitlementDisabled')) {
        control.disabled = control.dataset.entitlementDisabled === '1';
        delete control.dataset.entitlementDisabled;
      }
    });
  }

  function applyIntegrationFeatureEntitlements() {
    if (!state.entitlement) return;
    const obfuscationAllowed = featureAllowed('obfuscation');
    const obfuscationOption = $('integrate-obfuscate-enabled');
    let restrictedSelectionChanged = false;
    if (obfuscationOption && !obfuscationAllowed && obfuscationOption.checked) { obfuscationOption.checked = false; restrictedSelectionChanged = true; }
    entitlementLockControls(obfuscationOption?.closest('label'), !obfuscationAllowed);
    if ($('integrate-obfuscate-option-hint')) $('integrate-obfuscate-option-hint').textContent = obfuscationAllowed
      ? '勾选后使用本次独立的随机名称、三组 AES 密钥及辅助分支，同步处理私有类、方法和属性，自动识别可安全 C 直调的入口。下载完整接入包时一起处理，包内文件可以配套替换。'
      : '当前版本未开放混淆加固，升级正式授权后才可勾选。';

    const cloudAllowed = featureAllowed('cloud_functions');
    for (const id of ['integrate-auto-function-enabled', 'integrate-function-enabled']) {
      const control = $(id);
      if (control && !cloudAllowed && control.checked) { control.checked = false; restrictedSelectionChanged = true; }
    }
    entitlementLockControls($('integrate-function-panel'), !cloudAllowed);
    if (!cloudAllowed) {
      if ($('integrate-auto-function-status')) $('integrate-auto-function-status').textContent = '当前版本未开放云函数，请升级正式授权后使用。';
      if ($('integrate-function-status')) $('integrate-function-status').textContent = '当前版本未开放云函数，请升级正式授权后使用。';
    }

    const integrityAllowed = featureAllowed('binary_integrity');
    const guardNavigation = document.querySelector('.nav-item[data-view="guard-integrity"]');
    if (guardNavigation) guardNavigation.hidden = !integrityAllowed;
    const integrityOption = $('integrate-integrity-enabled');
    if (integrityOption && !integrityAllowed && integrityOption.checked) { integrityOption.checked = false; restrictedSelectionChanged = true; }
    entitlementLockControls(integrityOption?.closest('.integrate-cloud-panel'), !integrityAllowed);
    entitlementLockControls($('view-file-integrity'), !integrityAllowed);
    if ($('integrate-integrity-option-hint')) $('integrate-integrity-option-hint').textContent = integrityAllowed
      ? '未勾选时，接入包不包含文件哈希模块。勾选后只需为每个软件用作者设备自动建立一次官方基线；普通客户无需采集、核对或批准。'
      : '当前版本未开放文件哈希校验，升级正式授权后才可勾选和管理。';
    if (!integrityAllowed && $('integrate-integrity-status')) $('integrate-integrity-status').textContent = '当前版本未开放文件哈希校验，请升级正式授权后使用。';
    if (restrictedSelectionChanged) invalidateIntegration();
  }

  function assertIntegrationFeatureSelections() {
    if (!featureAllowed('obfuscation') && $('integrate-obfuscate-enabled')?.checked) {
      throw new Error('当前版本未开放混淆加固，请取消相关选项或升级正式授权后使用。');
    }
    if (!featureAllowed('cloud_functions') && ($('integrate-auto-function-enabled')?.checked || $('integrate-function-enabled')?.checked)) {
      throw new Error('当前版本未开放云函数，请取消相关选项或升级正式授权后使用。');
    }
    if (!featureAllowed('binary_integrity') && $('integrate-integrity-enabled')?.checked) {
      throw new Error('当前版本未开放文件哈希校验，请取消相关选项或升级正式授权后使用。');
    }
  }

  let expectedPlanStatus = '';
  let expectedPlanTitle = '';
  let planStatusObserver = null;

  function renderPlanStatus(entitlement) {
    const paid = ['commercial', 'plus', 'pro', 'pro_max'].includes(entitlement.plan_code);
    const term = paid
      ? (typeof entitlement.remaining_label === 'string' && entitlement.remaining_label
          ? entitlement.remaining_label : '长期授权')
      : '';
    expectedPlanStatus = [entitlement.plan_name, term].filter(Boolean).join(' · ');
    expectedPlanTitle = `中央在线验签 · 最近验证 ${entitlement.verified_at_text || '—'}`
      + (entitlement.expires_at_text ? ` · 有效至 ${entitlement.expires_at_text}（北京时间）` : '');
    const target = $('plan-status');
    if (!target) return;
    if (target.textContent !== expectedPlanStatus) target.textContent = expectedPlanStatus;
    if (target.title !== expectedPlanTitle) target.title = expectedPlanTitle;
    target.dataset.centralVerified = 'true';
    // Revert casual DevTools text edits immediately. The authority still comes
    // from the signed server lease; this is only a presentation anti-spoof layer.
    if (!planStatusObserver) {
      planStatusObserver = new MutationObserver(() => {
        const current = $('plan-status');
        if (!current || !expectedPlanStatus) return;
        if (current.textContent !== expectedPlanStatus) current.textContent = expectedPlanStatus;
        if (current.title !== expectedPlanTitle) current.title = expectedPlanTitle;
        if (current.dataset.centralVerified !== 'true') current.dataset.centralVerified = 'true';
      });
      planStatusObserver.observe(target, { childList: true, characterData: true, subtree: true, attributes: true });
    }
  }

  function applyEntitlement(entitlement) {
    if (!entitlement || typeof entitlement !== 'object' || !entitlement.features) return;
    const previous = state.entitlement;
    const featureShapeChanged = previous && Object.keys(featureLabels).some((feature) => featureAllowed(feature) !== (entitlement.features[feature] === true));
    state.entitlement = Object.freeze({ ...entitlement, features: Object.freeze({ ...entitlement.features }) });
    applySecuritySettingsEntitlement();
    // Demo/non-demo transitions change which protected browser modules the server
    // is allowed to emit. Reload once on that heartbeat so upgrades load them and
    // downgrades remove them from the document immediately.
    if (featureShapeChanged) { location.reload(); return; }
    renderPlanStatus(state.entitlement);
    if ($('free-plan-upgrade')) $('free-plan-upgrade').hidden = entitlement.plan_code !== 'developer_free';
    document.querySelectorAll('[data-feature]').forEach((button) => {
      const allowed = featureAllowed(button.dataset.feature);
      button.setAttribute('aria-disabled', String(!allowed));
      button.classList.toggle('feature-locked', !allowed);
      button.title = allowed ? '' : `${entitlement.plan_name}未开放${featureLabels[button.dataset.feature] || '此功能'}`;
      let tag = button.querySelector('.entitlement-lock');
      if (!allowed && !tag) { tag = node('span', '锁定', 'nav-tag entitlement-lock'); button.append(tag); }
      if (allowed && tag) tag.remove();
    });
    applyPasswordEntitlement();
    applyIntegrationFeatureEntitlements();
  }

  async function refreshEntitlement() {
    const entitlement = await api('entitlement');
    applyEntitlement(entitlement);
    if (viewFeatures[state.view] && !featureAllowed(viewFeatures[state.view])) await switchView('overview', true);
    return entitlement;
  }

  async function authorizeFeature(feature) {
    const action = feature === 'one_click' ? 'feature_one_click' : feature === 'obfuscation' ? 'feature_obfuscation' : feature === 'binary_integrity' ? 'feature_binary_integrity' : null;
    if (!action) throw new Error('功能授权检查配置不正确。');
    const result = await api(action);
    if (result.entitlement) applyEntitlement(result.entitlement);
    if (result.allowed !== true || !featureAllowed(feature)) throw new Error(`${state.entitlement ? state.entitlement.plan_name : '当前套餐'}未开放${featureLabels[feature]}。`);
    return true;
  }
  window.RootEntitlementAuthorize = authorizeFeature;

  function formatTime(value) {
    if (!value) return '—';
    const date = new Date(Number(value) * 1000);
    if (!Number.isFinite(date.getTime())) return '—';
    return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(/\//g, '-');
  }

  function duration(seconds) {
    const amount = Number(seconds);
    if (!Number.isFinite(amount) || amount < 0) return '自定义时长';
    if (amount === 0) return '永久授权';
    if (amount >= 86400 && amount % 86400 === 0) return `${amount / 86400} 天`;
    if (amount >= 3600 && amount % 3600 === 0) return `${amount / 3600} 小时`;
    if (amount % 60 === 0) return `${amount / 60} 分钟`;
    return `${amount} 秒`;
  }

  const durationUnits = { seconds: 1, minutes: 60, hours: 3600, days: 86400, weeks: 604800, months: 2592000, years: 31536000 };
  function customSeconds(value, unit) {
    const amount = Number(value); const factor = durationUnits[unit];
    const seconds = amount * factor;
    return Number.isInteger(amount) && amount > 0 && Number.isSafeInteger(seconds) && seconds <= 315360000 ? seconds : NaN;
  }
  function apiOrigin(value) {
    const text = String(value || '').trim();
    if (!text) throw new Error('请填写 HTTPS 接口域名或 IP 地址。');
    if (/^https?:/i.test(text) && !/^https:\/\//i.test(text)) throw new Error('接口地址只接受 HTTPS，不支持 HTTP 明文连接（包括 IP 地址）。');
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !/^https:\/\//i.test(text)) throw new Error('接口地址只接受 HTTPS。');
    if (/[\u0000-\u0020\u007f\\]/.test(text)) throw new Error('请填写有效的 HTTPS 域名或 IP 地址。');
    let url;
    try { url = new URL(/^https:\/\//i.test(text) ? text : `https://${text}`); } catch (_) { throw new Error('请填写有效的 HTTPS 域名或 IP 地址。'); }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error('接口地址只接受 HTTPS 域名或 IP，不包含账号密码。');
    return url.origin;
  }
  function configureAPIEndpointField() {
    const field = $('app-api-url'); if (!field) return;
    field.placeholder = location.origin; field.inputMode = 'url';
    let help = $('app-api-url-help');
    if (!help) {
      help = field.nextElementSibling?.classList.contains('field-hint') ? field.nextElementSibling : null;
      if (!help) { help = node('p', undefined, 'field-hint'); field.after(help); }
      help.id = 'app-api-url-help';
    }
    help.textContent = '只接受 HTTPS 域名或 IP，可含端口；不写协议时自动使用 HTTPS。服务器必须提供可信且与域名或 IP 匹配的证书，验证路径由系统自动补全。';
    field.setAttribute('aria-describedby', 'app-api-url-help');
  }
  function localDateTime(timestamp) {
    if (!timestamp) return '';
    const date = new Date(Number(timestamp) * 1000);
    if (!Number.isFinite(date.getTime())) return '';
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }
  function modeName(mode) { return { paid: '卡密收费', free: '永久免费', limited_free: '限时免费' }[mode] || '卡密收费'; }

  function enabled(value) { return value === true || value === 1 || value === '1'; }
  function findApp(id) { return state.apps.find((app) => String(app.id) === String(id)) || null; }
  function isFrozen(card) { return !!card.frozen_at || card.status === 'frozen'; }
  function isMaintaining(app) { return !!app && !!app.maintenance && enabled(app.maintenance.enabled); }
  function frozenRemaining(card) {
    if (!card.activated_at) return '未激活，解冻后首次激活计时';
    if (card.remaining_seconds === null || card.remaining_seconds === undefined) return '永久授权，当前已冻结';
    const remaining = Math.max(0, Number(card.remaining_seconds));
    return `冻结前剩余 ${remaining === 0 ? '0 秒' : duration(remaining)}`;
  }

  function responseRetryAfterMilliseconds(response) {
    const value = String(response.headers.get('Retry-After') || '').trim();
    if (!value) return null;
    if (/^\d+$/.test(value)) return Math.min(60000, Number(value) * 1000);
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? Math.min(60000, Math.max(0, timestamp - Date.now())) : null;
  }

  async function api(action, body, params = {}, request = {}) {
    const url = new URL('api.php', document.baseURI);
    url.searchParams.set('action', action);
    Object.entries(params).forEach(([key, value]) => { if (value !== '' && value !== null && value !== undefined) url.searchParams.set(key, String(value)); });
    const options = { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    try { const __ak = new URLSearchParams(location.search).get('k'); if (__ak) options.headers['X-Access-Key'] = __ak; } catch (_) {}
    if (request.signal) options.signal = request.signal;
    if (body !== undefined) {
      options.method = 'POST';
      options.headers['Content-Type'] = 'application/json';
      options.headers['X-CSRF-Token'] = state.csrf;
      options.body = JSON.stringify(body);
    }
    let response;
    try { response = await fetch(url, options); }
    catch (cause) {
      const error = new Error(cause && cause.name === 'AbortError' ? '请求处理超时，系统将自动重试。' : '连接失败，请检查网络后重试。');
      error.code = cause && cause.name === 'AbortError' ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR';
      error.status = 0;
      error.retryable = true;
      throw error;
    }
    let result;
    try { result = await response.json(); }
    catch (_) {
      const status = Number(response.status || 0);
      const requestID = String(response.headers.get('X-Request-ID') || '').trim();
      const suffix = /^[A-Za-z0-9._:-]{1,80}$/.test(requestID) ? ` 请求编号：${requestID}` : '';
      const message = status === 403
        ? `请求被安全网关拦截（HTTP 403）。请刷新页面后重试；无需重新部署客户端。${suffix}`
        : `服务网关响应异常（HTTP ${status || '未知'}）。请稍后重试；无需重新部署客户端。${suffix}`;
      const error = new Error(message);
      error.code = status === 403 ? 'SECURITY_GATEWAY_BLOCKED' : 'NON_JSON_RESPONSE';
      error.status = status;
      error.retryable = [408, 425, 429, 500, 502, 503, 504].includes(status);
      error.retryAfter = responseRetryAfterMilliseconds(response);
      throw error;
    }
    if (!response.ok || result.ok !== true) {
      if (response.status === 401 && action !== 'login') showLogin();
      const error = new Error(result.error && result.error.message ? String(result.error.message) : '操作未完成，请稍后重试。');
      error.code = result.error && result.error.code;
      error.status = Number(response.status || 0);
      error.retryable = [408, 425, 429, 500, 502, 503, 504].includes(error.status);
      error.retryAfter = responseRetryAfterMilliseconds(response);
      if (error.code === 'FEATURE_NOT_ALLOWED' || error.code === 'PLAN_QUOTA_EXCEEDED') setTimeout(() => { refreshEntitlement().catch(() => {}); }, 0);
      throw error;
    }
    const data = result.data || {};
    if (data.csrf) state.csrf = String(data.csrf);
    return data;
  }

  const CENTRAL_ENGINE_ACTIONS = Object.freeze({
    create: 'engine_job_create',
    uploadStart: 'engine_upload_start',
    uploadChunk: 'engine_upload_chunk',
    createUpload: 'engine_job_create_upload',
    status: 'engine_job_status',
    result: 'engine_job_result',
    cancel: 'engine_job_cancel',
  });
  const centralEngineInflight = new Map();
  const centralEngineStoragePrefix = 'license-central-engine:v1:';
  const centralEngineStorageMaxAge = 7 * 24 * 60 * 60 * 1000;
  const centralEngineStorageMaxEntries = 30;
  const centralEngineChunkBytes = 512 * 1024;
  const centralEngineDelay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  function centralEngineCanonical(value) {
    if (Array.isArray(value)) return '[' + value.map(centralEngineCanonical).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + centralEngineCanonical(value[key])).join(',') + '}';
    return JSON.stringify(value);
  }
  async function centralEngineFingerprint(engine, payload, options) {
    const bytes = new TextEncoder().encode(centralEngineCanonical({ engine, payload, options }));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  function centralEngineRemove(key) {
    try { localStorage.removeItem(key); } catch (_) { /* Private mode may deny storage. */ }
  }
  function centralEngineAttemptKey(fingerprint) {
    const random = new Uint8Array(16);
    crypto.getRandomValues(random);
    const nonce = Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `ui.${fingerprint}.${nonce}`;
  }
  function centralEnginePruneStorage() {
    try {
      const now = Date.now();
      const records = [];
      const keys = [];
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key && key.startsWith(centralEngineStoragePrefix)) keys.push(key);
      }
      for (const key of keys) {
        let value = null;
        try { value = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { /* Removed below. */ }
        const touchedAt = Number(value && (value.updated_at || value.created_at));
        if (!value || value.v !== 1 || !Number.isFinite(touchedAt) || touchedAt < now - centralEngineStorageMaxAge) {
          centralEngineRemove(key);
          continue;
        }
        records.push({ key, touchedAt });
      }
      records.sort((left, right) => right.touchedAt - left.touchedAt);
      records.slice(centralEngineStorageMaxEntries).forEach((record) => centralEngineRemove(record.key));
    } catch (_) { /* Storage cleanup is best effort. */ }
  }
  function centralEngineRead(key, engine, fingerprint) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      if (!value || value.v !== 1 || typeof value.idempotency_key !== 'string') return null;
      if (value.engine !== engine || value.fingerprint !== fingerprint) { centralEngineRemove(key); return null; }
      const touchedAt = Number(value.updated_at || value.created_at);
      if (!Number.isFinite(touchedAt) || touchedAt < Date.now() - centralEngineStorageMaxAge) { centralEngineRemove(key); return null; }
      if (value.job_id !== null && !/^[a-f0-9]{32}$/.test(String(value.job_id || ''))) return null;
      return value;
    } catch (_) { return null; }
  }
  function centralEngineWrite(key, value) {
    value.updated_at = Date.now();
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* Private mode still has server idempotency. */ }
  }
  function centralEngineJob(value, engine) {
    const job = value && value.job;
    if (!job || !/^[a-f0-9]{32}$/.test(String(job.id || '')) || job.engine !== engine || !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(job.status)) throw new Error('中央引擎任务状态无效，请稍后重试。');
    return job;
  }
  async function centralEnginePost(action, body, timeout = 45000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try { return await api(action, body, {}, { signal: controller.signal }); }
    finally { clearTimeout(timer); }
  }
  function centralEngineBase64(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
    }
    return btoa(binary);
  }
  async function centralEngineCreateUpload(engine, payload, options, idempotencyKey) {
    const body = { engine, payload, options, idempotency_key: idempotencyKey };
    const encoded = new TextEncoder().encode(JSON.stringify(body));
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const totalChunks = Math.ceil(encoded.byteLength / centralEngineChunkBytes);
    const started = await centralEnginePost(CENTRAL_ENGINE_ACTIONS.uploadStart, {
      total_bytes: encoded.byteLength,
      total_chunks: totalChunks,
      sha256,
    }, 90000);
    const uploadId = String(started && started.upload_id || '');
    if (!/^[a-f0-9]{32}$/.test(uploadId)) throw new Error('中央引擎分片上传凭据无效，请重试。');
    for (let index = 0; index < totalChunks; index += 1) {
      const start = index * centralEngineChunkBytes;
      await centralEnginePost(CENTRAL_ENGINE_ACTIONS.uploadChunk, {
        upload_id: uploadId,
        index,
        chunk: centralEngineBase64(encoded.subarray(start, Math.min(start + centralEngineChunkBytes, encoded.byteLength))),
      }, 90000);
    }
    return centralEnginePost(CENTRAL_ENGINE_ACTIONS.createUpload, { upload_id: uploadId }, 90000);
  }
  async function centralEngineCreate(engine, payload, options, idempotencyKey) {
    let latestError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        // Always base64 chunk source before it reaches the web gateway. Besides
        // avoiding body limits, this prevents C/ObjC/assembly text from being
        // mistaken for a browser XSS payload by semantic WAF rules.
        return await centralEngineCreateUpload(engine, payload, options, idempotencyKey);
      } catch (error) {
        latestError = error;
        if (!error || error.retryable !== true || attempt === 2) throw error;
        const delay = Number.isFinite(error.retryAfter) ? Math.max(250, error.retryAfter) : 500 * (attempt + 1);
        await centralEngineDelay(delay);
      }
    }
    throw latestError || new Error('中央引擎任务未完成，请重试。');
  }
  const CENTRAL_ENGINE_FAILURE_MESSAGES = Object.freeze({
    ENGINE_TIMEOUT: '中央引擎处理超时，请减少单次文件数量或稍后重试。',
    ENGINE_INPUT_TOO_LARGE: '本次源码超过 15 MiB 上限，请减少文件后重试。',
    PAYLOAD_TOO_LARGE: '本次源码超过 15 MiB 上限，请减少文件后重试。',
    FILE_TOO_LARGE: '存在超过 15 MiB 的单个文件，请拆分文件后重试。',
    INVALID_JOB_PAYLOAD: '源码任务内容无效，请检查文件后重新生成。',
    INVALID_JOB_OPTIONS: '引擎选项无效，请重新选择功能后生成。',
    INVALID_FILES: '源码文件列表无效，请重新选择文件。',
    INVALID_JSON: '源码任务格式无效，请重新生成。',
    INVALID_OPTIONS: '引擎选项无效，请重新选择功能后生成。',
    INVALID_REQUEST: '引擎请求无效，请刷新页面后重新生成。',
    NO_ENTRY_SELECTED: '没有选择需要接入的函数，请至少选择一个入口。',
    ENGINE_OUTPUT_INVALID: '中央引擎生成结果校验失败，请重新生成。',
    ENGINE_OUTPUT_TOO_LARGE: '生成结果超过安全上限，请拆分文件后重试。',
    OUTPUT_TOO_LARGE: '生成结果超过安全上限，请拆分文件后重试。',
    ENGINE_MANIFEST_INVALID: '中央引擎版本校验失败，请联系管理员更新引擎。',
    WORKER_LEASE_EXPIRED: '处理节点已恢复任务，请再次点击继续读取结果。',
    ENGINE_LEASE_LOST: '处理节点已切换，请再次点击继续读取任务。',
    ENGINE_RUNTIME_EXIT: '中央引擎进程异常退出，请稍后重试。',
    ENGINE_RUNTIME_IO: '中央引擎暂时无法读取任务，请稍后重试。',
    ENGINE_RUNTIME_UNAVAILABLE: '中央引擎运行环境暂时不可用，请稍后重试。',
    ENGINE_RUNTIME_FAILURE: '中央引擎运行失败，请稍后重试；若持续出现请联系管理员。',
    ENGINE_REJECTED: '中央引擎拒绝了本次任务，请检查源码和选项。',
  });
  function centralEngineFailure(code) {
    const normalized = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'ENGINE_FAILED';
    const error = new Error(CENTRAL_ENGINE_FAILURE_MESSAGES[normalized] || '中央引擎处理失败，请检查源码和选项后重试。');
    error.code = normalized;
    return error;
  }
  async function runCentralEngine(engine, payload, options, onProgress) {
    if (!['one_click', 'obfuscation', 'combined'].includes(engine)) throw new Error('中央引擎类型无效。');
    const fingerprint = await centralEngineFingerprint(engine, payload, options);
    const storageKey = centralEngineStoragePrefix + engine + ':' + fingerprint;
    if (centralEngineInflight.has(storageKey)) return centralEngineInflight.get(storageKey);
    const task = (async () => {
      centralEnginePruneStorage();
      let saved = centralEngineRead(storageKey, engine, fingerprint);
      if (!saved) {
        saved = { v: 1, engine, fingerprint, idempotency_key: centralEngineAttemptKey(fingerprint), job_id: null, created_at: Date.now() };
        centralEngineWrite(storageKey, saved);
      }
      let job;
      if (saved.job_id) {
        try { job = centralEngineJob(await centralEnginePost(CENTRAL_ENGINE_ACTIONS.status, { job_id: saved.job_id, engine }), engine); }
        catch (error) {
          if (!['ENGINE_JOB_NOT_FOUND', 'ENGINE_JOB_EXPIRED'].includes(error.code)) throw error;
          saved.job_id = null;
          saved.idempotency_key = centralEngineAttemptKey(fingerprint);
          saved.created_at = Date.now();
          centralEngineWrite(storageKey, saved);
        }
      }
      if (!job) {
        const created = await centralEngineCreate(engine, payload, options, saved.idempotency_key);
        job = centralEngineJob(created, engine);
        saved.job_id = job.id; centralEngineWrite(storageKey, saved);
      }
      const deadline = Date.now() + 10 * 60 * 1000;
      let delay = 500;
      while (job.status === 'queued' || job.status === 'running') {
        if (typeof onProgress === 'function') onProgress(job.status, job);
        if (Date.now() >= deadline) throw new Error('中央引擎仍在处理，任务编号已保存；再次点击会继续读取，不会重复提交。');
        const jitteredDelay = Math.max(250, Math.min(3500, Math.round(delay * (0.8 + Math.random() * 0.4))));
        await centralEngineDelay(jitteredDelay);
        job = centralEngineJob(await centralEnginePost(CENTRAL_ENGINE_ACTIONS.status, { job_id: job.id, engine }), engine);
        delay = Math.min(3000, Math.round(delay * 1.45));
      }
      if (job.status === 'failed') {
        centralEngineRemove(storageKey);
        throw centralEngineFailure(job.error_code);
      }
      if (job.status === 'cancelled') {
        centralEngineRemove(storageKey);
        const error = new Error('中央引擎任务已取消，再次点击会创建新任务。'); error.code = 'ENGINE_CANCELLED'; throw error;
      }
      const completed = await centralEnginePost(CENTRAL_ENGINE_ACTIONS.result, { job_id: job.id, engine }, 90000);
      const output = completed && completed.result;
      if (!output || output.ok !== true || output.request_id !== job.id || output.operation !== engine || !output.result || !Array.isArray(output.result.files) || !output.result.report) throw new Error('中央引擎结果格式无效，请稍后重试。');
      centralEngineRemove(storageKey);
      return output.result;
    })();
    centralEngineInflight.set(storageKey, task);
    try { return await task; }
    catch (error) {
      if (error && error.message === '连接失败，请检查网络后重试。') error.message = '中央引擎连接中断；任务编号已安全保存，再次点击会继续读取，不会重复提交。';
      throw error;
    } finally { centralEngineInflight.delete(storageKey); }
  }
  centralEnginePruneStorage();
  window.RootCentralEngine = Object.freeze({ run: runCentralEngine, actions: CENTRAL_ENGINE_ACTIONS });

  function setFormBusy(form, busy) {
    form.querySelectorAll('button[type="submit"]').forEach((button) => { button.disabled = busy; });
    form.setAttribute('aria-busy', String(busy));
  }

  function tableNotice(id, colspan, text) {
    const row = node('tr');
    const cell = node('td', text, 'empty-cell');
    cell.colSpan = colspan;
    row.append(cell);
    $(id).replaceChildren(row);
  }

  function badge(status, customText) {
    return node('span', customText || statuses[status] || '未知状态', `badge ${Object.prototype.hasOwnProperty.call(statuses, status) ? status : 'expired'}`);
  }

  function cell(row, text, className) { const td = node('td', text, className); row.append(td); return td; }

  // 窄屏下卡片式表格用表头文字作为每个字段的标签。
  function fillRows(id, rows) {
    const labels = Array.from($(id).closest('table').querySelectorAll('thead th'), (th) => th.textContent);
    rows.forEach((row) => Array.from(row.children).forEach((td, index) => { td.dataset.label = labels[index] || ''; }));
    $(id).replaceChildren(...rows);
  }

  const copyIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
  function copyButton(value, target, label) {
    const button = node('button', undefined, 'copy-btn'); button.type = 'button';
    button.title = `复制${label}`; button.setAttribute('aria-label', `复制${label}`);
    button.innerHTML = copyIcon;
    button.addEventListener('click', () => copyText(value, target, label));
    return button;
  }

  function codeCell(row, card) {
    const rawCode = typeof card.code === 'string' ? card.code : '';
    const td = cell(row); const main = node('div', undefined, 'cell-main');
    const text = node('span', rawCode || card.code_hint, 'license-code'); main.append(text);
    if (rawCode) main.append(copyButton(rawCode, text, '完整卡密'));
    td.append(main); return td;
  }

  async function copyText(value, target, label) {
    if (!value) return;
    const text = String(value);
    const previousFocus = document.activeElement;
    let temporary = null;
    let copied = false;
    // 在原始点击手势中先同步复制，不等待异步 API 或切换窗口。
    try {
      temporary = document.createElement('textarea');
      temporary.value = text;
      temporary.readOnly = true;
      temporary.tabIndex = -1;
      temporary.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none;';
      document.body.append(temporary);
      temporary.focus({ preventScroll: true });
      temporary.select();
      temporary.setSelectionRange(0, text.length);
      copied = typeof document.execCommand === 'function' && document.execCommand('copy') === true;
    } catch (_) {
      copied = false;
    } finally {
      if (temporary) temporary.remove();
      if (previousFocus && typeof previousFocus.focus === 'function') {
        try { previousFocus.focus({ preventScroll: true }); } catch (_) {}
      }
    }
    if (copied) { toast(`${label}已复制。`); return; }
    try {
      if (!navigator.clipboard || !window.isSecureContext) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      toast(`${label}已复制。`);
      return;
    } catch (_) {}
    // 两种写入都失败时，展开可见原文供手动复制，不提示“已复制”。
    let selected = false;
    try {
      if (target instanceof HTMLTextAreaElement) {
        if (target.classList.contains('sr-only')) {
          target.classList.remove('sr-only');
          target.style.width = '100%';
          target.style.minHeight = '96px';
          target.style.marginTop = '12px';
        }
        target.hidden = false;
        target.tabIndex = 0;
        target.value = text;
        target.focus({ preventScroll: true });
        target.select();
        target.setSelectionRange(0, text.length);
        selected = target.selectionStart === 0 && target.selectionEnd === text.length;
      } else if (target) {
        target.style.userSelect = 'text';
        target.style.whiteSpace = 'pre-wrap';
        target.style.overflow = 'visible';
        target.style.textOverflow = 'clip';
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(target);
          selection.removeAllRanges();
          selection.addRange(range);
          selected = true;
        }
      }
    } catch (_) {}
    toast(selected ? `未能自动复制${label}，原文已选中。请按 Command+C（或 Ctrl+C）复制后粘贴。` : `未能自动复制${label}，请手动选中原文复制后粘贴。`, true);
    $('toast').dataset.hideDelay = '8000';
    scheduleToastHide(8000);
  }

  function download(name, parts, type) {
    const blob = new Blob(parts, { type });
    const url = URL.createObjectURL(blob); const link = node('a'); link.href = url; link.download = name;
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function closeSidebar() {
    $('sidebar').classList.remove('open');
    $('sidebar-backdrop').hidden = true;
    $('menu-toggle').setAttribute('aria-expanded', 'false');
  }

  function showLogin() {
    clearInterval(entitlementTimer); entitlementTimer = undefined;
    if (dylibBuilder) dylibBuilder.reset();
    clearWalletSecrets();
    ['remote-value-dialog', 'remote-value-action-dialog'].forEach((id) => { if ($(id).open) $(id).close(); });
    if ($('remote-value-batch-dialog')?.open) $('remote-value-batch-dialog').close();
    $('boot-screen').hidden = true;
    $('admin-shell').hidden = true;
    $('login-screen').hidden = false;
    closeSidebar();
  }

  function parseHash() {
    const [view, arg] = decodeURIComponent(location.hash.slice(1)).split('/');
    return Object.prototype.hasOwnProperty.call(titles, view) ? [view, arg || null] : ['overview', null];
  }

  async function showShell(session) {
    $('boot-screen').hidden = true;
    $('login-screen').hidden = true;
    $('admin-shell').hidden = false;
    $('admin-name').textContent = session.user && session.user.username ? session.user.username : '管理员';
    if (session.entitlement) applyEntitlement(session.entitlement);
    clearInterval(entitlementTimer);
    entitlementTimer = setInterval(() => { if (!$('admin-shell').hidden) refreshEntitlement().catch(() => {}); }, 30000);
    message('page-error', '');
    try { await loadApps(); } catch (error) { message('page-error', error.message); }
    const [view, arg] = parseHash();
    await switchView(view, false, arg);
  }

  async function switchView(view, updateHash = true, arg = null) {
    if (!Object.prototype.hasOwnProperty.call(titles, view)) return;
    const requiredFeature = viewFeatures[view];
    if (requiredFeature && !featureAllowed(requiredFeature)) {
      try { await refreshEntitlement(); } catch (_) { /* Keep the last verified lease during transient renewal failures. */ }
      if (!featureAllowed(requiredFeature)) {
        toast(`${state.entitlement ? state.entitlement.plan_name : '当前套餐'}未开放${featureLabels[requiredFeature]}，请升级正式授权后使用。`, true);
        view = 'overview'; arg = null;
      }
    }
    // 刷新或后退到子页面时，找不到对应应用就回到应用列表。
    if (view === 'app-config' && !findApp(arg)) { view = 'apps'; arg = null; }
    if (view === 'app-edit' && arg && !findApp(arg)) { view = 'apps'; arg = null; }
    if (view === 'function-edit' && !/^[a-z][a-z0-9_]{0,63}$/.test(arg || '')) { view = 'functions'; arg = null; }
    if (view === 'file-integrity' && arg && !findApp(arg)) { arg = null; }
    if (view === 'guard-integrity' && arg && !findApp(arg)) { arg = null; }
    if (view === 'blacklist' && arg && !findApp(arg)) { arg = null; }
    state.view = view; state.viewArg = arg;
    const section = soonViews[view] ? 'soon' : ['notices', 'versions'].includes(view) ? 'app-updates' : view;
    document.querySelectorAll('.view-section').forEach((element) => { element.hidden = element.id !== `view-${section}`; });
    const active = view === 'app-edit' && arg ? 'apps' : (navParent[view] || view);
    let activeGroup = null;
    document.querySelectorAll('.nav-item').forEach((button) => {
      const on = button.dataset.view === active; button.classList.toggle('active', on); button.setAttribute('aria-current', on ? 'page' : 'false');
      if (on) activeGroup = button.closest('.nav-group');
    });
    if (activeGroup) setGroupOpen(activeGroup, true);
    const title = view === 'app-edit' ? (arg ? `编辑 · ${findApp(arg).name}` : '创建应用') : view === 'app-config' ? `iOS 配置 · ${findApp(arg).name}` : view === 'function-edit' ? `云函数 · ${arg}` : view === 'file-integrity' && arg ? `安全基线 · ${findApp(arg).name}` : view === 'guard-integrity' && arg ? `守卫指纹校验 · ${findApp(arg).name}` : view === 'blacklist' && arg ? `设备黑名单 · ${findApp(arg).name}` : titles[view];
    $('breadcrumb-current').textContent = title;
    document.title = `${title} · vsphp`;
    const hash = `#${view}${arg ? `/${arg}` : ''}`;
    if (updateHash && location.hash !== hash) history.pushState(null, '', hash);
    openTab(view, arg, title);
    message('page-error', '');
    closeSidebar();
    window.scrollTo(0, 0);
    if (soonViews[view]) renderSoon(soonViews[view]);
    if (view === 'app-edit') fillAppForm(findApp(arg));
    if (view === 'app-config') loadConfig(findApp(arg));
    if (view === 'function-edit') prepareFunctionEdit(arg);
    if (view === 'file-integrity') { fillIntegrityApps(arg || ''); renderIntegrityNavigation(arg || ''); }
    if (view === 'guard-integrity') window.dispatchEvent(new CustomEvent('guard-integrity-route', { detail: { appId: arg || '' } }));
    if (view === 'blacklist') renderBlacklistNavigation(arg || '');
    await refreshCurrent();
  }

  /* 已打开页面的标签栏；数据总览固定在第一个，不能关闭。 */
  function openTab(view, arg, title) {
    const key = `${view}${arg ? `/${arg}` : ''}`;
    // 同一个应用编辑/配置页只保留一个标签。
    const existing = state.tabs.find((tab) => tab.key === key) || state.tabs.find((tab) => tab.view === view && ['app-edit', 'app-config', 'function-edit', 'file-integrity', 'guard-integrity', 'blacklist'].includes(view));
    if (existing) Object.assign(existing, { key, arg, title });
    else state.tabs.push({ key, view, arg, title });
    state.activeTab = key;
    renderTabs();
  }

  function closeTab(key) {
    const index = state.tabs.findIndex((tab) => tab.key === key);
    if (index <= 0) return;
    state.tabs.splice(index, 1);
    if (state.activeTab === key) { const next = state.tabs[Math.min(index, state.tabs.length - 1)]; switchView(next.view, true, next.arg); }
    else renderTabs();
  }

  function renderTabs() {
    $('tabbar').replaceChildren(...state.tabs.map((tab, index) => {
      const item = node('div', undefined, `tab${tab.key === state.activeTab ? ' active' : ''}`);
      const open = node('button', tab.title, 'tab-label'); open.type = 'button'; open.setAttribute('role', 'tab'); open.setAttribute('aria-selected', String(tab.key === state.activeTab));
      open.addEventListener('click', () => { if (tab.key !== state.activeTab) switchView(tab.view, true, tab.arg); });
      item.append(open);
      if (index > 0) { const close = node('button', '×', 'tab-close'); close.type = 'button'; close.setAttribute('aria-label', `关闭${tab.title}`); close.addEventListener('click', () => closeTab(tab.key)); item.append(close); }
      return item;
    }));
    const current = $('tabbar').querySelector('.tab.active');
    if (current) current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderSoon(item) {
    $('soon-title').textContent = item.title;
    $('soon-desc').textContent = item.desc;
    $('soon-columns').replaceChildren(...item.columns.map((column) => node('th', column)));
    tableNotice('soon-body', item.columns.length, '这个模块正在开发中，接口完成后会显示真实数据。');
    $('soon-features').replaceChildren(...item.features.map((feature) => node('li', feature)));
  }

  /* 侧边栏分组：展开状态记在本机浏览器里。 */
  function readGroups() { try { return JSON.parse(localStorage.getItem('license-nav-groups') || '{}'); } catch (_) { return {}; } }
  function setGroupOpen(group, open, remember = false) {
    group.classList.toggle('open', open);
    group.querySelector('.nav-group-head').setAttribute('aria-expanded', String(open));
    if (!remember) return;
    const saved = readGroups(); saved[group.dataset.group] = open;
    try { localStorage.setItem('license-nav-groups', JSON.stringify(saved)); } catch (_) { /* 无痕模式等情况下不记忆 */ }
  }

  async function refreshCurrent() {
    $('refresh-button').disabled = true;
    try {
      if (state.view === 'overview') await loadOverview();
      if (state.view === 'overview') await renderOverviewExtra();
    if (state.view === 'agents') await loadAgents();
    if (state.view === 'agent-pricing') await loadAgentPricing();
    if (state.view === 'agent-records') await loadAgentRecords();
      if (state.view === 'users') await loadWalletAccounts();
      if (state.view === 'points') await loadWalletLedger();
      if (state.view === 'recharge') await loadRechargeCards();
      if (state.view === 'dylib') {
        if (!window.RootDylibBuilder?.create) throw new Error('验证库生成页面尚未加载，请刷新重试。');
        dylibBuilder ||= window.RootDylibBuilder.create({ api, getApps: () => state.apps, isActive: () => state.view === 'dylib' && !$('admin-shell').hidden, onUnauthorized: showLogin });
        await dylibBuilder.open();
      }
      if (['apps', 'generate', 'notices', 'versions'].includes(state.view)) await loadApps();
      if (state.view === 'notices' || state.view === 'versions') await renderForcePanel();
      if (state.view === 'cards') await loadCards();
      if (state.view === 'cards') wireCardsPurge();
      if (state.view === 'logs') await loadLogs();
      if (state.view === 'blacklist' && state.viewArg) await Promise.all([loadBlacklist(), renderAutoBanPanel(), renderWhitelistPanel()]);
      if (state.view === 'online') await loadDevices();
      if (state.view === 'variables') await loadVariables();
      if (state.view === 'file-integrity') await (state.viewArg ? loadIntegrationIntegrity() : loadIntegrityOverview());
      if (state.view === 'functions' || state.view === 'function-edit') await loadFunctions();
      if (state.view === 'integrate') await Promise.allSettled([loadAutomaticIntegrationStatus(), loadIntegrationFunctions(), loadIntegrationTLS()]);
      if (state.view === 'card-import') await loadCardImport();
      if (state.view === 'settings') await loadSettings();
    } catch (error) { message('page-error', error.message); }
    finally { $('refresh-button').disabled = false; }
  }

  async function loadApps() {
    const request = ++state.appsRequest; const data = await api('apps', undefined, { include_deleted: 1 });
    if (request !== state.appsRequest) return;
    if (!Array.isArray(data.apps)) throw new Error('应用列表格式无效，请刷新重试。');
    state.allApps = data.apps; state.apps = data.apps.filter(app => !app.deleted && app.deleted_at == null);
    renderApps();
    fillAppFilter();
    ['blacklist-app-filter', 'devices-app-filter', 'blacklist-app', 'variables-app-filter', 'remote-value-app'].forEach((id) => fillDeviceAppSelect(id));
    renderAppPicker();
    fillIntegrationApps();
    if (['notices', 'versions'].includes(state.view)) renderAppUpdates();
  }

  function fillAppFilter() {
    const select = $('cards-app-filter');
    const previous = select.value;
    select.replaceChildren(new Option('全部应用', ''));
    state.apps.forEach((app) => { select.append(new Option(app.name, String(app.id))); });
    if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
  }

  function renderApps() {
    const deletedView = $('apps-lifecycle-filter')?.value === 'deleted';
    const shown = deletedView ? state.allApps.filter(app => app.deleted || app.deleted_at != null) : state.apps;
    $('apps-count').textContent = `共 ${shown.length} 个${deletedView ? '已删除' : '正常'}应用`;
    if (!shown.length) { tableNotice('apps-body', 6, deletedView ? '暂无已删除应用。' : '还没有授权应用，先创建你的第一个应用。'); return; }
    const rows = shown.map((app) => {
      const row = node('tr');
      const titleCell = cell(row);
      const group = node('div', undefined, 'app-name-cell');
      group.append(node('span', String(app.name || '应').slice(0, 1), `app-avatar${enabled(app.enabled) ? '' : ' off'}`));
      const title = node('div'); title.append(node('strong', app.name || '未命名应用'));
      title.append(node('span', `${modeName(app.license_mode)}${app.license_mode === 'limited_free' ? ` · 至 ${formatTime(app.free_until)}` : ''}`, 'cell-subtitle'));
      if (app.notice) title.append(node('span', app.notice, 'cell-subtitle'));
      group.append(title); titleCell.append(group);
      cell(row, app.code, 'mono');
      cell(row, `v${app.app_version || '—'} · ${app.card_length || '—'} 位`);
      const stateCell = cell(row); stateCell.append(badge(deletedView ? 'deleted' : enabled(app.enabled) ? 'active' : 'disabled', deletedView ? '已删除（可恢复）' : enabled(app.enabled) ? '已启用' : '已停用'));
      if (isMaintaining(app)) stateCell.append(node('span', '维护中 · 暂停计时', 'cell-subtitle maintenance-label'));
      cell(row, Number(app.license_count || 0).toLocaleString('zh-CN'));
      const controls = node('div', undefined, 'row-actions');
      const edit = node('button', '编辑', 'row-action'); edit.type = 'button'; edit.addEventListener('click', () => switchView('app-edit', true, String(app.id)));
      const config = node('button', '导出 iOS 配置', 'row-action'); config.type = 'button'; config.addEventListener('click', () => switchView('app-config', true, String(app.id)));
      const maintenance = node('button', isMaintaining(app) ? '结束维护' : '开始维护', 'row-action'); maintenance.type = 'button'; maintenance.addEventListener('click', () => openMaintenance(app));
      const lifecycle = node('button', deletedView ? '恢复应用' : '删除应用', `row-action${deletedView ? '' : ' danger'}`); lifecycle.type = 'button'; lifecycle.addEventListener('click', () => openAppLifecycle(app, deletedView ? 'restore' : 'delete'));
      if (!deletedView) controls.append(edit, config, maintenance); controls.append(lifecycle); cell(row, undefined, 'align-right').append(controls);
      return row;
    });
    fillRows('apps-body', rows);
  }

  function setupAppLifecycle() {
    const heading = document.querySelector('#view-apps .panel-heading'); if (!heading) return;
    const filter = node('select'); filter.id = 'apps-lifecycle-filter'; filter.setAttribute('aria-label', '应用列表状态'); filter.append(new Option('正常应用', 'active'), new Option('已删除（可恢复）', 'deleted')); filter.addEventListener('change', renderApps); heading.append(filter);
    const dialog = node('dialog', undefined, 'modal app-lifecycle-dialog'); dialog.id = 'app-lifecycle-dialog'; dialog.setAttribute('aria-labelledby', 'app-lifecycle-title');
    const form = node('form', undefined, 'modal-content'); form.id = 'app-lifecycle-form';
    const title = node('h2'); title.id = 'app-lifecycle-title'; const description = node('p'); description.id = 'app-lifecycle-description'; const error = node('p', undefined, 'inline-message error'); error.id = 'app-lifecycle-error'; error.hidden = true;
    const actions = node('div', undefined, 'modal-actions'); const cancel = node('button', '取消', 'button secondary'); cancel.type = 'button'; cancel.id = 'app-lifecycle-cancel'; const confirm = node('button', '确认', 'button primary'); confirm.type = 'submit'; confirm.id = 'app-lifecycle-confirm'; actions.append(cancel, confirm); form.append(title, description, error, actions); dialog.append(form); document.body.append(dialog);
    cancel.addEventListener('click', () => { if (!state.appLifecycle?.submitting) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (state.appLifecycle?.submitting) event.preventDefault(); });
    dialog.addEventListener('close', () => { if (!dialog.open) state.appLifecycle = null; });
    form.addEventListener('submit', async event => {
      event.preventDefault(); const action = state.appLifecycle; if (!action || action.submitting || !dialog.open) return;
      action.submitting = true; confirm.disabled = true; cancel.disabled = true; message('app-lifecycle-error', '');
      try {
        const result = await api('app_lifecycle', { app_id: action.app_id, operation: action.operation });
        if (String(result.app_id) !== action.app_id || result.deleted !== (action.operation === 'delete') || result.enabled !== false) throw new Error('服务器返回状态不匹配，请刷新应用列表核对。');
        if (state.appLifecycle !== action) return;
        dialog.close(); invalidateIntegration(); toast(action.operation === 'delete' ? '应用已删除并停止授权，可在“已删除”列表恢复。' : '应用已恢复，当前仍为停用；确认配置后可在编辑页启用。');
        await loadApps();
      } catch (error) { if (state.appLifecycle === action && dialog.open) message('app-lifecycle-error', error.message); else message('page-error', error.message); }
      finally { if (state.appLifecycle === action) action.submitting = false; confirm.disabled = false; cancel.disabled = false; }
    });
  }

  function openAppLifecycle(app, operation) {
    const dialog = $('app-lifecycle-dialog'); if (!dialog || dialog.open || !['delete', 'restore'].includes(operation)) return;
    const appID = String(app.id); state.appLifecycle = { app_id: appID, operation, submitting: false };
    $('app-lifecycle-title').textContent = `${operation === 'delete' ? '删除' : '恢复'}应用 · ${app.name}`;
    $('app-lifecycle-description').textContent = operation === 'delete' ? `应用 ${appID} 将停止授权并撤销现有会话。卡密与配置保留，可在“已删除”列表恢复；这不是冻结卡密，卡密有效期不会暂停。` : `恢复应用 ${appID} 及其保留的数据。恢复后仍为停用，不会恢复旧会话；确认配置后请在编辑页手动启用。`;
    $('app-lifecycle-confirm').textContent = operation === 'delete' ? '确认删除应用' : '确认恢复应用'; $('app-lifecycle-confirm').classList.toggle('danger-button', operation === 'delete'); message('app-lifecycle-error', ''); dialog.showModal(); $('app-lifecycle-cancel').focus();
  }

  function renderAppUpdates() {
    const notices = state.view === 'notices';
    $('app-updates-title').textContent = notices ? '应用公告' : '版本更新';
    $('app-updates-desc').textContent = notices ? '公告随服务器响应下发，可按应用启停和编辑。' : '修改软件版本后，客户端提示有新版本，不强制更新。';
    $('app-updates-value-label').textContent = notices ? '公告内容' : '当前发布版本';
    if (!state.apps.length) { tableNotice('app-updates-body', 4, '还没有应用，请先创建应用。'); return; }
    fillRows('app-updates-body', state.apps.map((app) => {
      const row = node('tr'); const title = cell(row, app.name); title.append(node('span', app.code, 'cell-subtitle mono'));
      const announcement = app.announcement || {};
      const detail = cell(row, notices ? (announcement.title || '未填写标题') : `v${app.app_version || '—'}`);
      if (notices && announcement.content) detail.append(node('span', announcement.content, 'announcement-excerpt'));
      cell(row).append(badge(notices && !enabled(announcement.enabled) ? 'disabled' : 'active', notices ? (enabled(announcement.enabled) ? '公告已启用' : '公告已关闭') : '非强制更新'));
      const edit = node('button', notices ? '编辑公告' : '编辑版本', 'row-action'); edit.type = 'button';
      edit.addEventListener('click', async () => { await switchView('app-edit', true, String(app.id)); const input = $(notices ? 'app-announcement-title' : 'app-version'); input.focus({ preventScroll: true }); input.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
      cell(row, undefined, 'align-right').append(edit); return row;
    }));
  }

  async function loadOverview() {
    const request = ++state.requests.overview;
    const [summary, recent] = await Promise.all([api('summary'), api('licenses', undefined, { page: 1 })]);
    if (request !== state.requests.overview) return;
    const stats = summary.stats || {};
    ['total', 'unused', 'active', 'expired', 'disabled'].forEach((key) => { $(`stat-${key}`).textContent = Number(stats[key] || 0).toLocaleString('zh-CN'); });
    $('stat-apps').textContent = state.apps.length.toLocaleString('zh-CN');
    const cards = Array.isArray(recent.items) ? recent.items.slice(0, 5) : [];
    if (!cards.length) tableNotice('recent-cards-body', 5, '还没有卡密，生成一批卡密开始使用。');
    else fillRows('recent-cards-body', cards.map((card) => {
      const row = node('tr');
      codeCell(row, card); cell(row, card.app_name); deviceCell(row, card);
      cell(row).append(badge(card.status)); cell(row, formatTime(card.created_at), 'muted'); return row;
    }));
    renderLogs('recent-logs-body', Array.isArray(summary.recent_logs) ? summary.recent_logs.slice(0, 5) : []);
  }

  async function loadCards() {
    const request = ++state.requests.cards;
    tableNotice('cards-body', 7, '正在加载卡密…');
    $('cards-prev').disabled = true; $('cards-next').disabled = true;
    $('cards-select-all').disabled = true;
    try {
      if(!state.__agFilterInit){state.__agFilterInit=1;(function(){var af=$('cards-app-filter');if(af&&!$('cards-agent-filter')){var s=document.createElement('select');s.id='cards-agent-filter';s.title='按所属代理筛选';s.className=af.className;s.innerHTML='<option value="">全部代理</option><option value="0">平台直营</option>';af.insertAdjacentElement('afterend',s);s.addEventListener('change',function(){state.cardsPage=1;clearCardSelection();refreshCurrent();});api('agent_list').then(function(d){((d&&d.agents)||[]).forEach(function(a){var o=document.createElement('option');o.value=String(a.id);o.textContent=a.username+'（'+a.level+'级）';s.appendChild(o);});}).catch(function(){});}})();}
      const params = { page: state.cardsPage, app_id: $('cards-app-filter').value, status: $('cards-status-filter').value, agent_id: ($('cards-agent-filter') ? $('cards-agent-filter').value : '') };
      const data = state.cardSearch
        ? await api('license_search', { ...params, search_field: state.cardSearch.field, search_values: state.cardSearch.values })
        : await api('licenses', undefined, { ...params, q: $('cards-search').value.trim() });
      if (request !== state.requests.cards) return;
      state.cardsPage = Number(data.page) || 1;
      state.cards = Array.isArray(data.items) ? data.items : [];
      state.cards.forEach((card) => { if (state.selectedCards.has(Number(card.id))) state.selectedCards.set(Number(card.id), card); });
      if (!state.cards.length) tableNotice('cards-body', 7, '没有符合条件的卡密。');
      else fillRows('cards-body', state.cards.map(renderCard));
      const total = Number(data.total || 0); const size = Number(data.page_size) || 20;
      $('cards-total').textContent = `共 ${total.toLocaleString('zh-CN')} 张卡密${state.cardSearch ? ' · 批量精确搜索' : ''}`;
      $('cards-page-label').textContent = `${state.cardsPage} / ${Math.max(1, Math.ceil(total / size))}`;
      $('cards-prev').disabled = state.cardsPage <= 1;
      $('cards-next').disabled = state.cardsPage * size >= total;
      $('cards-select-all').disabled = !state.cards.length;
      updateCardSelection();
    } catch (error) { if (request === state.requests.cards) { state.cards = []; tableNotice('cards-body', 7, '卡密加载失败，请刷新后重试。'); updateCardSelection(); } throw error; }
  }

  function deviceCell(row, card) {
    const deviceId = typeof card.device_id === 'string' ? card.device_id : '';
    const td = cell(row);
    if (deviceId) {
      const main = node('div', undefined, 'cell-main'); const text = node('span', deviceId, 'device-code');
      main.append(text, copyButton(deviceId, text, '完整设备码')); td.append(main);
    } else td.append(node('span', '未绑定', 'unbound-text'));
    return td;
  }

  function renderCard(card) {
    const row = node('tr');
    const selectCell = cell(row, undefined, 'selection-cell');
    const checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.checked = state.selectedCards.has(Number(card.id));
    checkbox.dataset.cardId = String(card.id); checkbox.setAttribute('aria-label', `选择卡密 ID ${card.id}`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked && !state.selectedCards.has(Number(card.id)) && state.selectedCards.size >= 200) { checkbox.checked = false; toast('一次最多选择 200 张卡密。', true); return; }
      if (checkbox.checked) state.selectedCards.set(Number(card.id), card); else state.selectedCards.delete(Number(card.id));
      updateCardSelection();
    });
    selectCell.append(checkbox);
    const title = codeCell(row, card);
    title.append(node('span', `ID ${card.id}${card.note ? ` · ${card.note}` : ''}`, 'cell-subtitle'));
    const appCell = cell(row, card.app_name); appCell.append(node('span', duration(card.duration_seconds), 'cell-subtitle'));
    if (card.agent_name) appCell.append(node('span', '代理：' + card.agent_name, 'cell-subtitle'));
    if (isFrozen(card)) appCell.append(node('span', frozenRemaining(card), 'cell-subtitle frozen-remaining'));
    cell(row).append(badge(card.status));
    deviceCell(row, card);
    cell(row, isFrozen(card) ? '已暂停计时' : card.activated_at ? (card.expires_at === null ? '永久有效' : formatTime(card.expires_at)) : '首次激活后计时', card.activated_at ? '' : 'muted');
    const controls = node('div', undefined, 'row-actions');
    if (card.status === 'deleted') {
      const restore = node('button', '恢复', 'row-action'); restore.type = 'button';
      restore.addEventListener('click', () => openBatchAction('restore', [Number(card.id)])); controls.append(restore);
    } else {
      const operation = enabled(card.enabled) ? 'disable' : 'enable';
      const toggle = node('button', operation === 'disable' ? '停用' : '启用', `row-action${operation === 'disable' ? ' danger' : ''}`); toggle.type = 'button';
      toggle.addEventListener('click', () => updateLicense(card, operation, toggle)); controls.append(toggle);
      const unbind = node('button', '解绑', 'row-action'); unbind.type = 'button'; unbind.disabled = !card.device_id || isFrozen(card);
      unbind.title = isFrozen(card) ? '请先解冻卡密后解绑' : card.device_id ? '解除当前设备绑定，保留原到期时间' : '当前没有设备绑定';
      unbind.addEventListener('click', () => updateLicense(card, 'unbind', unbind)); controls.append(unbind);
      const freeze = node('button', isFrozen(card) ? '解冻' : '冻结', 'row-action'); freeze.type = 'button';
      freeze.disabled = card.status === 'expired' || (isFrozen(card) && isMaintaining(findApp(card.app_id)));
      freeze.title = isFrozen(card) ? (freeze.disabled ? '请先结束应用维护' : '恢复冻结前剩余时长，保留启停状态') : '暂停授权与到期计时；已过期卡密不能恢复';
      freeze.addEventListener('click', () => openBatchAction(isFrozen(card) ? 'unfreeze' : 'freeze', [Number(card.id)])); controls.append(freeze);
      const remove = node('button', '删除', 'row-action danger'); remove.type = 'button';
      remove.addEventListener('click', () => openBatchAction('delete', [Number(card.id)])); controls.append(remove);
    }
    cell(row, undefined, 'align-right').append(controls); return row;
  }

  function clearCardSelection() { state.selectedCards.clear(); updateCardSelection(); }
  function updateCardSelection() {
    const count = state.selectedCards.size;
    $('cards-selected-count').textContent = `已选择 ${count} 张（最多 200 张，可跨页选择）`;
    const selectedOnPage = state.cards.filter((card) => state.selectedCards.has(Number(card.id))).length;
    $('cards-select-all').checked = !!state.cards.length && selectedOnPage === state.cards.length;
    $('cards-select-all').indeterminate = selectedOnPage > 0 && selectedOnPage < state.cards.length;
    $('cards-body').querySelectorAll('input[data-card-id]').forEach((input) => { input.checked = state.selectedCards.has(Number(input.dataset.cardId)); });
    const cards = Array.from(state.selectedCards.values());
    $('cards-batch-disable').disabled = !count || cards.some((card) => card.status === 'deleted');
    $('cards-batch-delete').disabled = !count || cards.some((card) => card.status === 'deleted');
    $('cards-batch-restore').disabled = !count || cards.some((card) => card.status !== 'deleted');
    $('cards-batch-freeze').disabled = !count || cards.some((card) => card.status === 'deleted' || card.status === 'expired' || isFrozen(card));
    $('cards-batch-unfreeze').disabled = !count || cards.some((card) => card.status === 'deleted' || !isFrozen(card) || isMaintaining(findApp(card.app_id)));
    $('cards-batch-unfreeze').title = '恢复冻结前剩余时长，保留启停状态；应用维护期间请先结束维护';
    $('cards-clear-selection').disabled = !count;
  }

  function openBatchAction(operation, ids = Array.from(state.selectedCards.keys())) {
    if (!ids.length || ids.length > 200) return;
    state.batchAction = { operation, ids: ids.slice() };
    const names = { disable: '停用', delete: '删除', restore: '恢复', freeze: '冻结', unfreeze: '解冻' };
    $('license-action-title').textContent = `确认${names[operation]} ${ids.length} 张卡密？`;
    $('license-action-description').textContent = operation === 'delete'
      ? '删除后卡密不能继续授权，相关会话失效。数据会保留，可在“已删除”列表恢复；恢复不会延长原有效期。'
      : operation === 'restore' ? '恢复后仍保留原有效期及删除前的启停状态；已到期的卡密不会续期。'
      : operation === 'freeze' ? '冻结后暂停授权和到期计时。解冻时仍保留冻结前剩余时长，例如剩余 1 天冻结 7 天，解冻后仍剩 1 天；已过期的卡密不会复活。'
      : operation === 'unfreeze' ? '恢复冻结前剩余时长，并保留原启停状态，不等于启用卡密。应用维护期间须先结束维护；已到期的卡密不会复活。'
      : '停用后这些卡密和已激活设备将无法通过授权验证，原有效期保持不变。';
    $('license-action-confirm').textContent = `确认${names[operation]} ${ids.length} 张`;
    $('license-action-confirm').classList.toggle('danger-button', !['restore', 'unfreeze'].includes(operation));
    message('license-action-error', ''); $('license-action-dialog').showModal();
  }


  // 两步确认：第一次点击变为「确认…」，3 秒内再次点击才执行，不使用系统弹窗。
  async function updateLicense(card, operation, button) {
    const labels = { disable: '确认停用', enable: '确认启用', unbind: '确认解绑' };
    if (!button.dataset.armed) {
      const original = button.textContent;
      button.dataset.armed = '1'; button.textContent = labels[operation]; button.classList.add('armed');
      button.title = { disable: '停用后该卡密将无法通过验证', enable: '已到期的卡密不会因此延长有效期', unbind: '解绑保留原到期时间，重新激活不会重新计时' }[operation];
      setTimeout(() => { if (button.isConnected && button.dataset.armed) { delete button.dataset.armed; button.textContent = original; button.classList.remove('armed'); } }, 3000);
      return;
    }
    delete button.dataset.armed;
    button.disabled = true;
    try { await api('license_change', { id: Number(card.id), operation }); toast(operation === 'unbind' ? '已解除绑定，原有效期保持不变。' : operation === 'disable' ? '卡密已停用。' : '卡密已启用。'); await loadCards(); }
    catch (error) { toast(error.message, true); button.disabled = false; }
  }

  function renderLogs(id, items) {
    if (!items.length) { tableNotice(id, 4, '暂无操作记录。'); return; }
    $(id).replaceChildren(...items.map((item) => {
      const row = node('tr'); cell(row, actions[item.action] || item.action || '管理操作', 'log-action');
      const detail = typeof item.detail === 'object' && item.detail !== null ? JSON.stringify(item.detail) : (item.detail || '—');
      const detailCell = cell(row); const text = node('span', detail, 'log-detail'); text.title = String(detail); detailCell.append(text);
      cell(row, item.username || item.actor || '系统'); cell(row, formatTime(item.created_at), 'muted'); return row;
    }));
  }

  async function loadLogs() {
    const request = ++state.requests.logs;
    tableNotice('logs-body', 4, '正在加载操作日志…');
    $('logs-prev').disabled = true; $('logs-next').disabled = true;
    try {
      const data = await api('logs', undefined, { page: state.logsPage });
      if (request !== state.requests.logs) return;
      state.logsPage = Number(data.page) || 1;
      renderLogs('logs-body', Array.isArray(data.items) ? data.items : []);
      const total = Number(data.total || 0); const size = Number(data.page_size) || 20;
      $('logs-total').textContent = `共 ${total.toLocaleString('zh-CN')} 条操作记录`;
      $('logs-page-label').textContent = `${state.logsPage} / ${Math.max(1, Math.ceil(total / size))}`;
      $('logs-prev').disabled = state.logsPage <= 1; $('logs-next').disabled = state.logsPage * size >= total;
    } catch (error) { if (request === state.requests.logs) tableNotice('logs-body', 4, '日志加载失败，请刷新后重试。'); throw error; }
  }

  function fillDeviceAppSelect(id) {
    const select = $(id); const previous = select.value; const editing = ['blacklist-app', 'remote-value-app'].includes(id);
    select.replaceChildren(new Option(editing ? '请选择应用' : '全部应用', ''));
    state.apps.forEach((app) => select.append(new Option(app.name, String(app.id))));
    if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
  }

  function renderBlacklistNavigation(appID = '') {
    const overview = $('blacklist-overview'); const detail = $('blacklist-detail'); const list = $('blacklist-app-list');
    if (!overview || !detail || !list) return;
    const app = appID ? findApp(appID) : null;
    overview.hidden = !!app; detail.hidden = !app;
    if (!app) {
      list.replaceChildren(...state.apps.map((item) => {
        const button = node('button', undefined, 'integrity-overview-app'); button.type = 'button';
        button.append(node('strong', item.name), node('span', `${item.id} · v${item.app_version || '—'}`, 'mono'), node('span', '自动封禁、注入白名单和设备黑名单独立设置'), node('span', '进入设置 →', 'field-hint'));
        button.addEventListener('click', () => switchView('blacklist', true, String(item.id)));
        return button;
      }));
      if (!state.apps.length) list.replaceChildren(node('p', '还没有应用，请先在应用管理中创建。', 'field-hint'));
      return;
    }
    $('blacklist-detail-title').textContent = `${app.name} · 设备安全`;
    $('blacklist-detail-subtitle').textContent = `应用 ${app.id}；本页操作只影响这个软件。`;
    fillDeviceAppSelect('blacklist-app-filter'); $('blacklist-app-filter').value = String(app.id);
    state.blacklistPage = 1;
  }

  function deviceValueCell(row, value) {
    const td = cell(row); const main = node('div', undefined, 'cell-main'); const text = node('span', value || '—', 'device-code');
    main.append(text); if (value) main.append(copyButton(value, text, '完整设备码')); td.append(main); return td;
  }

  function listPagination(prefix, data, current) {
    const total = Number(data.total || 0); const size = Number(data.page_size) || 20;
    $(`${prefix}-total`).textContent = `共 ${total.toLocaleString('zh-CN')} 条`;
    $(`${prefix}-page-label`).textContent = `${current} / ${Math.max(1, Math.ceil(total / size))}`;
    $(`${prefix}-prev`).disabled = current <= 1; $(`${prefix}-next`).disabled = current * size >= total;
  }

  async function loadBlacklist() {
    const request = ++state.requests.blacklist;
    tableNotice('blacklist-body', 5, '正在加载黑名单…'); $('blacklist-prev').disabled = true; $('blacklist-next').disabled = true;
    try {
      const data = await api('device_blacklist', undefined, { page: state.blacklistPage, app_id: $('blacklist-app-filter').value, q: $('blacklist-search').value.trim() });
      if (request !== state.requests.blacklist) return;
      state.blacklistPage = Number(data.page) || 1;
      const items = Array.isArray(data.items) ? data.items : [];
      if (!items.length) tableNotice('blacklist-body', 5, '没有符合条件的设备黑名单。');
      else fillRows('blacklist-body', items.map((item) => {
        const row = node('tr'); cell(row, item.app_name || item.app_id); deviceValueCell(row, item.device_id);
        cell(row, item.note || '—', 'wrap-text'); cell(row, formatTime(item.created_at), 'muted');
        const remove = node('button', '解除拉黑', 'row-action'); remove.type = 'button';
        remove.addEventListener('click', async () => {
          if (!remove.dataset.armed) { remove.dataset.armed = '1'; remove.textContent = '确认解除'; remove.title = '解除不会恢复已撤销的授权会话，客户端需重新获取授权'; setTimeout(() => { if (remove.isConnected && remove.dataset.armed) { delete remove.dataset.armed; remove.textContent = '解除拉黑'; } }, 3000); return; }
          remove.disabled = true;
          try { await api('blacklist_remove', { id: Number(item.id) }); toast('已解除此条黑名单，已撤销的会话不会自动恢复。'); await loadBlacklist(); }
          catch (error) { toast(error.message, true); remove.disabled = false; }
        });
        cell(row, undefined, 'align-right').append(remove); return row;
      }));
      listPagination('blacklist', data, state.blacklistPage);
    } catch (error) { if (request === state.requests.blacklist) tableNotice('blacklist-body', 5, '黑名单加载失败，请刷新重试。'); throw error; }
  }

  async function loadDevices() {
    const request = ++state.requests.devices;
    tableNotice('devices-body', 7, '正在加载近 3 分钟在线设备…'); $('devices-prev').disabled = true; $('devices-next').disabled = true;
    try {
      const data = await api('devices', undefined, { page: state.devicesPage, app_id: $('devices-app-filter').value, q: $('devices-search').value.trim() });
      if (request !== state.requests.devices) return;
      state.devicesPage = Number(data.page) || 1;
      const items = Array.isArray(data.items) ? data.items : [];
      if (!items.length) tableNotice('devices-body', 7, '近 3 分钟暂无有效授权设备的成功心跳。');
      else fillRows('devices-body', items.map((item) => {
        const row = node('tr'); cell(row, item.app_name || item.app_id); deviceValueCell(row, item.device_id);
        cell(row, item.ip || '—', 'mono wrap-text'); cell(row, formatTime(item.last_seen_at), 'muted');
        cell(row, { paid: '卡密授权', license: '卡密授权', card: '卡密授权', free: '免费授权', limited_free: '限免授权' }[item.auth_source] || item.auth_source || '—');
        cell(row, item.lease_expires_at ? formatTime(item.lease_expires_at) : '—', 'muted');
        const block = node('button', '拉黑设备', 'row-action danger'); block.type = 'button'; block.addEventListener('click', () => openBlacklistForm(item));
        cell(row, undefined, 'align-right').append(block); return row;
      }));
      listPagination('devices', data, state.devicesPage);
    } catch (error) { if (request === state.requests.devices) tableNotice('devices-body', 7, '在线设备加载失败，请刷新重试。'); throw error; }
  }

  function openBlacklistForm(device = null) {
    $('blacklist-form').reset(); fillDeviceAppSelect('blacklist-app');
    const scopedApp = state.view === 'blacklist' && state.viewArg ? String(state.viewArg) : '';
    $('blacklist-app').value = device ? String(device.app_id) : scopedApp || $('blacklist-app-filter').value;
    $('blacklist-app').disabled = !!scopedApp;
    $('blacklist-device').value = device ? device.device_id || '' : '';
    message('blacklist-error', ''); $('blacklist-dialog').showModal();
  }

  /* 云端参数：始终作为文本或 JSON 数据处理。 */
  function variableValueInput() {
    const type = $('remote-value-type').value;
    if (type === 'by_version') {
      const versions = Array.from($('remote-value-version-rows').querySelectorAll('.version-row')).map((row) => ({ version: row.querySelector('.version-name').value.trim(), value: row.querySelector('.version-value').value }))
        .filter((row) => row.version || row.value);
      const fallback = $('remote-value-fallback').value;
      const value = { versions, fallback: fallback === '' ? null : fallback };
      return { value, size: new TextEncoder().encode(JSON.stringify(value)).length, type };
    }
    const raw = $('remote-value-content').value;
    let value = raw;
    if (type === 'json') {
      try { value = JSON.parse(raw, (_, item) => { if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('non-finite'); return item; }); }
      catch (_) { throw new Error('JSON 格式不正确，请检查引号、逗号和括号。'); }
    }
    const size = new TextEncoder().encode(type === 'json' ? JSON.stringify(value) : raw).length;
    return { value, size, type };
  }

  function updateVariableSize() {
    try {
      const { size } = variableValueInput();
      $('remote-value-size').textContent = `${size.toLocaleString('zh-CN')} / 65,536 字节${size > 65536 ? ' · 已超出单值限制' : ''}`;
      $('remote-value-size').classList.toggle('value-too-large', size > 65536);
    } catch (_) {
      $('remote-value-size').textContent = 'JSON 格式待修正 · 单值最多 65,536 字节';
      $('remote-value-size').classList.remove('value-too-large');
    }
  }

  // 按版本区分：每行一个版本号和值，不需要写 JSON。
  function addVersionRow(version = '', text = '') {
    const row = node('div', undefined, 'version-row');
    const name = node('input', undefined, 'version-name'); name.placeholder = '版本，例如 1.2.0'; name.maxLength = 32; name.value = version; name.spellcheck = false; name.setAttribute('aria-label', '版本号');
    const value = node('input', undefined, 'version-value'); value.placeholder = '这个版本对应的值'; value.maxLength = 4096; value.value = text; value.spellcheck = false; value.setAttribute('aria-label', '参数值');
    const remove = node('button', '删除', 'row-action danger'); remove.type = 'button';
    remove.addEventListener('click', () => { row.remove(); if (!$('remote-value-version-rows').children.length) addVersionRow(); });
    row.append(name, value, remove); $('remote-value-version-rows').append(row);
    return row;
  }

  function syncVariableType() {
    const byVersion = $('remote-value-type').value === 'by_version';
    $('remote-value-versions').hidden = !byVersion; $('remote-value-plain').hidden = byVersion;
    if (byVersion && !$('remote-value-version-rows').children.length) addVersionRow();
  }

  function openVariableForm(item = null) {
    if (!state.apps.length) { toast('请先创建应用，再新增云端参数。', true); return; }
    state.editingVariable = item;
    $('remote-value-form').reset(); fillDeviceAppSelect('remote-value-app');
    $('remote-value-app').value = item ? String(item.app_id) : ($('variables-app-filter').value || String(state.apps[0].id));
    $('remote-value-app').disabled = !!item;
    $('remote-value-key').value = item ? item.key : '';
    $('remote-value-type').value = item ? item.value_type : 'text';
    $('remote-value-version-rows').replaceChildren(); $('remote-value-fallback').value = '';
    if (item && item.value_type === 'by_version') { item.value.versions.forEach((entry) => addVersionRow(entry.version, entry.value)); $('remote-value-fallback').value = item.value.fallback ?? ''; }
    $('remote-value-enabled').checked = item ? enabled(item.enabled) : true;
    $('remote-value-content').value = item ? (item.value_type === 'json' ? JSON.stringify(item.value, null, 2) : item.value_type === 'by_version' ? '' : String(item.value)) : '';
    syncVariableType();
    $('remote-value-title').textContent = item ? '编辑云端参数' : '新增云端参数';
    $('remote-value-revision').textContent = item ? `当前修订 ${item.revision} · 更新于 ${formatTime(item.updated_at)}` : '所有变量均需授权后读取；没有公开免验模式。';
    message('remote-value-error', ''); updateVariableSize(); $('remote-value-dialog').showModal();
    $('remote-value-key').focus();
  }

  function openVariableAction(item, operation) {
    const labels = { enable: '启用', disable: '停用', delete: '删除', restore: '恢复' };
    state.variableAction = { id: Number(item.id), operation };
    $('remote-value-action-title').textContent = `${labels[operation]}变量 · ${item.key}`;
    const detail = { enable: '启用后，通过授权的客户端可再次读取。', disable: '停用后，后续读取将返回变量不可用，客户端已取得的数据不会被远程收回。', delete: '此操作为软删除，可在“已删除”列表恢复；变量名与存储配额仍会保留。', restore: `恢复后保留原${enabled(item.enabled) ? '启用' : '停用'}状态，修订号会增加。` };
    $('remote-value-action-description').textContent = detail[operation];
    $('remote-value-action-confirm').textContent = `确认${labels[operation]}`;
    $('remote-value-action-confirm').classList.toggle('danger-button', ['disable', 'delete'].includes(operation));
    message('remote-value-action-error', ''); $('remote-value-action-dialog').showModal();
  }

  function variableRow(item) {
    const row = node('tr'); cell(row, item.app_name || item.app_id);
    const keyCell = cell(row); keyCell.append(node('code', item.key, 'variable-key'), node('small', `${{ json: 'JSON', text: '固定值', by_version: '按版本区分' }[item.value_type] || item.value_type} · 需授权`, 'variable-meta'));
    const full = item.value_type === 'by_version' ? [...item.value.versions.map((entry) => `${entry.version} → ${entry.value}`), `其他版本 → ${item.value.fallback ?? '拒绝'}`].join('\n') : item.value_type === 'json' ? JSON.stringify(item.value) : String(item.value);
    const chars = Array.from(full); const excerpt = chars.slice(0, 180).join('') + (chars.length > 180 ? '…' : '');
    const valueCell = cell(row); valueCell.append(node('pre', excerpt || '（空文本）', 'variable-preview'), node('small', `${Number(item.byte_size || 0).toLocaleString('zh-CN')} 字节${chars.length > 180 ? ' · 编辑查看完整值' : ''}`, 'variable-meta'));
    const deleted = item.deleted_at !== null && item.deleted_at !== undefined;
    cell(row).append(badge(deleted ? 'deleted' : enabled(item.enabled) ? 'active' : 'disabled', deleted ? '已删除' : enabled(item.enabled) ? '已启用' : '已停用'));
    const revisionCell = cell(row); revisionCell.append(node('span', `修订 ${item.revision}`), node('small', formatTime(item.updated_at), 'variable-meta'));
    const controls = node('div', undefined, 'row-actions');
    if (!deleted) {
      const edit = node('button', '编辑', 'row-action'); edit.type = 'button'; edit.addEventListener('click', () => openVariableForm(item)); controls.append(edit);
    }
    (deleted ? ['restore'] : [enabled(item.enabled) ? 'disable' : 'enable', 'delete']).forEach((operation) => {
      const button = node('button', { enable: '启用', disable: '停用', delete: '删除', restore: '恢复' }[operation], `row-action${['disable', 'delete'].includes(operation) ? ' danger' : ''}`);
      button.type = 'button'; button.addEventListener('click', () => openVariableAction(item, operation)); controls.append(button);
    });
    cell(row, undefined, 'align-right').append(controls); return row;
  }

  // 整个应用的操作先向服务器核对完整数量；不以当前页的 20 条记录作为操作范围。
  function setupVariableBatchDialog() {
    if ($('remote-value-batch-dialog')) return;
    const dialog = node('dialog', undefined, 'modal variable-batch-dialog'); dialog.id = 'remote-value-batch-dialog';
    dialog.setAttribute('aria-labelledby', 'remote-value-batch-title');
    const form = node('form'); form.id = 'remote-value-batch-form';
    const heading = node('div', undefined, 'modal-heading');
    const title = node('h2'); title.id = 'remote-value-batch-title'; heading.append(title);
    const scope = node('p', undefined, 'variable-batch-scope'); scope.id = 'remote-value-batch-scope';
    const count = node('p', undefined, 'variable-batch-count'); count.id = 'remote-value-batch-count'; count.setAttribute('aria-live', 'polite');
    const description = node('p', undefined, 'modal-description'); description.id = 'remote-value-batch-description';
    const confirmation = node('label', undefined, 'variable-batch-confirmation'); confirmation.id = 'remote-value-batch-confirmation';
    const hint = node('span'); hint.id = 'remote-value-batch-confirmation-hint';
    const input = node('input'); input.id = 'remote-value-batch-app-confirm'; input.type = 'text'; input.inputMode = 'numeric'; input.autocomplete = 'off'; input.maxLength = 18;
    input.setAttribute('aria-describedby', 'remote-value-batch-confirmation-hint'); confirmation.append(hint, input);
    const error = node('div', undefined, 'inline-message error'); error.id = 'remote-value-batch-error'; error.setAttribute('role', 'alert'); error.hidden = true;
    const retry = node('button', '重新核对数量', 'button small secondary'); retry.id = 'remote-value-batch-retry'; retry.type = 'button'; retry.hidden = true;
    const actions = node('div', undefined, 'modal-actions');
    const cancel = node('button', '取消', 'button secondary'); cancel.id = 'remote-value-batch-cancel'; cancel.type = 'button';
    const confirm = node('button', '确认', 'button primary'); confirm.id = 'remote-value-batch-confirm'; confirm.type = 'submit'; confirm.disabled = true;
    actions.append(cancel, confirm); form.append(heading, scope, count, description, confirmation, error, retry, actions); dialog.append(form); document.body.append(dialog);
    input.addEventListener('input', syncVariableBatchConfirm);
    cancel.addEventListener('click', () => { if (!state.variableBatchAction?.submitting) dialog.close(); });
    dialog.addEventListener('close', () => { if (!dialog.open) state.variableBatchAction = null; });
    dialog.addEventListener('cancel', (event) => { if (state.variableBatchAction?.submitting) event.preventDefault(); });
    retry.addEventListener('click', () => { const action = state.variableBatchAction; if (action && !action.loading && !action.submitting) loadVariableBatchPreview(action); });
    form.addEventListener('submit', submitVariableBatch);
  }

  function syncVariableBatchConfirm() {
    const action = state.variableBatchAction;
    $('remote-value-batch-confirm').disabled = !action || action.loading || action.submitting || !action.preview || action.preview.count < 1 ||
      (action.operation === 'purge' && $('remote-value-batch-app-confirm').value !== action.app_id);
  }

  async function loadVariableBatchPreview(action, notice = '') {
    if (action !== state.variableBatchAction) return;
    action.loading = true; action.preview = null;
    $('remote-value-batch-app-confirm').value = '';
    $('remote-value-batch-count').textContent = '正在核对该应用全部页的参数数量…';
    $('remote-value-batch-retry').hidden = true; message('remote-value-batch-error', notice); syncVariableBatchConfirm();
    try {
      const preview = await api('remote_value_batch_preview', undefined, { app_id: action.app_id, operation: action.operation });
      if (action !== state.variableBatchAction || !$('remote-value-batch-dialog').open) return;
      if (String(preview.app_id) !== action.app_id || preview.operation !== action.operation || !Number.isInteger(preview.count) || preview.count < 0 || preview.count > 200 || !/^[a-f0-9]{64}$/.test(preview.selection_token || '')) throw new Error('操作范围核对失败，请重新核对后再操作。');
      action.preview = preview;
      $('remote-value-batch-scope').textContent = `${String(preview.app_name || action.app_id)} · 应用 ${action.app_id}`;
      $('remote-value-batch-count').textContent = preview.count ? `本次将${{ enable: '启用', disable: '停用', delete: '删除', restore: '恢复', purge: '永久清空' }[action.operation]} ${preview.count} 个参数（该应用全部页）` : '该应用没有可执行此操作的参数。';
    } catch (error) {
      if (action !== state.variableBatchAction || !$('remote-value-batch-dialog').open) return;
      $('remote-value-batch-count').textContent = '尚未取得完整数量，未执行任何操作。';
      message('remote-value-batch-error', error.message); $('remote-value-batch-retry').hidden = false;
    } finally {
      if (action === state.variableBatchAction) { action.loading = false; syncVariableBatchConfirm(); }
    }
  }

  async function openVariableBatch(appID, appName, operation) {
    if (!['enable', 'disable', 'delete', 'restore', 'purge'].includes(operation) || !/^[1-9][0-9]{1,17}$/.test(String(appID))) return;
    setupVariableBatchDialog();
    if (state.variableBatchAction?.submitting) return;
    const dialog = $('remote-value-batch-dialog');
    if (dialog.open) return;
    const action = { app_id: String(appID), operation, loading: false, submitting: false, preview: null }; state.variableBatchAction = action;
    $('remote-value-batch-title').textContent = { enable: '启用整个应用的参数', disable: '停用整个应用的参数', delete: '删除整个应用的参数', restore: '恢复整个应用的参数', purge: '清空该应用已删除参数' }[operation];
    $('remote-value-batch-scope').textContent = `${appName || appID} · 应用 ${appID}`;
    $('remote-value-batch-description').textContent = {
      enable: '启用该应用全部未删除且已停用的参数，不受当前搜索、状态筛选或页码限制。已经启用的参数保持不变，已删除参数不会恢复；启用后，通过授权的客户端可再次读取。',
      disable: '停用该应用全部未删除且已启用的参数，不受当前搜索、状态筛选或页码限制。已经停用和已删除的参数保持不变；客户端后续将无法读取这些参数。',
      delete: '删除该应用全部未删除参数，包含启用和停用项，不受当前搜索、状态筛选或页码限制。删除后可在“已删除”列表恢复；客户端后续将无法读取这些参数。',
      restore: '恢复该应用全部已删除参数，不受当前搜索或页码限制。保留删除前的启用/停用状态，已启用参数恢复后可再次被授权客户端读取。',
      purge: '永久清空该应用全部已删除参数，不受当前搜索或页码限制。未删除参数不受影响；操作后不能恢复，参数名称和存储配额将被释放。'
    }[operation];
    $('remote-value-batch-confirmation').hidden = operation !== 'purge';
    $('remote-value-batch-confirmation-hint').textContent = `此操作不能恢复。请输入应用代号 ${appID} 确认：`;
    $('remote-value-batch-app-confirm').value = '';
    $('remote-value-batch-app-confirm').disabled = false;
    $('remote-value-batch-form').setAttribute('aria-busy', 'false');
    $('remote-value-batch-confirm').textContent = { enable: '确认全部启用', disable: '确认全部停用', delete: '确认全部删除', restore: '确认全部恢复', purge: '永久清空，无法恢复' }[operation];
    $('remote-value-batch-confirm').classList.toggle('danger-button', ['disable', 'delete', 'purge'].includes(operation));
    $('remote-value-batch-cancel').disabled = false;
    dialog.showModal(); $('remote-value-batch-cancel').focus();
    await loadVariableBatchPreview(action);
  }

  async function submitVariableBatch(event) {
    event.preventDefault();
    const action = state.variableBatchAction;
    if (!action || action.loading || action.submitting || !action.preview || action.preview.count < 1) return;
    if (action.operation === 'purge' && $('remote-value-batch-app-confirm').value !== action.app_id) { syncVariableBatchConfirm(); return; }
    action.submitting = true; $('remote-value-batch-cancel').disabled = true; $('remote-value-batch-app-confirm').disabled = true;
    $('remote-value-batch-form').setAttribute('aria-busy', 'true'); message('remote-value-batch-error', ''); syncVariableBatchConfirm();
    try {
      const result = await api('remote_value_batch', { app_id: action.app_id, operation: action.operation, selection_token: action.preview.selection_token, confirm_app_id: action.app_id });
      if (action !== state.variableBatchAction) return;
      $('remote-value-batch-dialog').close();
      toast(`已${{ enable: '启用', disable: '停用', delete: '删除', restore: '恢复', purge: '永久清空' }[action.operation]} ${Number(result.affected) || 0} 个参数。`);
      await loadVariables();
    } catch (error) {
      if (action === state.variableBatchAction && $('remote-value-batch-dialog').open) {
        action.preview = null;
        if (error.code === 'REMOTE_VALUE_BATCH_CHANGED') await loadVariableBatchPreview(action, '参数列表已经变化，已重新核对数量；请检查后再次确认。');
        else { $('remote-value-batch-count').textContent = '操作结果尚未确认，请重新核对数量。'; message('remote-value-batch-error', `${error.message} 请重新核对数量后再操作。`); $('remote-value-batch-retry').hidden = false; }
      } else if (state.view === 'variables') message('page-error', error.message);
    } finally {
      action.submitting = false;
      if (!state.variableBatchAction || action === state.variableBatchAction) {
        $('remote-value-batch-form').setAttribute('aria-busy', 'false'); $('remote-value-batch-cancel').disabled = false; $('remote-value-batch-app-confirm').disabled = false;
        syncVariableBatchConfirm();
      }
    }
  }

  // 仅折叠当前页的记录；“本页”数量不冒充整个软件的参数总数。
  function renderVariableGroups(items, scope) {
    if (state.variableExpansionScope !== scope) {
      state.variableExpansionScope = scope; state.variableExpandedApps.clear();
    }
    const groups = new Map();
    items.forEach((item) => {
      const appID = String(item.app_id);
      if (!groups.has(appID)) groups.set(appID, { name: item.app_name || appID, items: [] });
      groups.get(appID).items.push(item);
    });
    const table = $('variables-body').closest('table');
    const rows = []; const toggles = [];
    groups.forEach((group, appID) => {
      const index = toggles.length;
      const header = node('tr', undefined, 'variable-group-heading');
      const content = cell(header); content.colSpan = 6;
      const toggle = node('button', undefined, 'variable-group-toggle'); toggle.type = 'button';
      const chevron = node('span', '', 'variable-group-chevron'); chevron.setAttribute('aria-hidden', 'true');
      const name = node('strong', group.name, 'variable-group-name');
      const count = node('span', `本页 ${group.items.length} 个参数`, 'variable-group-count');
      const action = node('span', '', 'variable-group-action');
      toggle.append(chevron, name, count, action);
      const groupBar = node('div', undefined, 'variable-group-bar');
      const batchControls = node('div', undefined, 'variable-group-batch');
      const deletedGroup = group.items.every((item) => item.deleted_at !== null && item.deleted_at !== undefined);
      (deletedGroup ? ['restore', 'purge'] : ['enable', 'disable', 'delete']).forEach((operation) => {
        const label = { enable: '全部启用', disable: '全部停用', delete: '全部删除', restore: '全部恢复', purge: '清空已删除' }[operation];
        const button = node('button', label, `row-action${['disable', 'delete', 'purge'].includes(operation) ? ' danger' : ''}`); button.type = 'button';
        button.setAttribute('aria-label', `${label} · ${group.name}（全部页）`);
        button.addEventListener('click', () => openVariableBatch(appID, group.name, operation)); batchControls.append(button);
      });
      groupBar.append(toggle, batchControls); content.append(groupBar);
      const details = group.items.map((item, rowIndex) => {
        const row = variableRow(item); row.id = `variable-group-${index}-row-${rowIndex}`; return row;
      });
      toggle.setAttribute('aria-controls', details.map((row) => row.id).join(' '));
      const update = () => {
        const expanded = state.variableExpandedApps.has(appID);
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', `${expanded ? '收起' : '展开'} ${group.name} 的本页 ${group.items.length} 个参数`);
        action.textContent = expanded ? '收起' : '展开';
        details.forEach((row) => { row.hidden = !expanded; });
      };
      toggle.addEventListener('click', () => {
        if (state.variableExpandedApps.has(appID)) state.variableExpandedApps.delete(appID);
        else state.variableExpandedApps.add(appID);
        update(); table.classList.toggle('variables-collapsed', !toggles.some((entry) => state.variableExpandedApps.has(entry)));
      });
      toggles.push(appID); update(); rows.push(header, ...details);
    });
    fillRows('variables-body', rows);
    table.classList.toggle('variables-collapsed', !toggles.some((appID) => state.variableExpandedApps.has(appID)));
  }

  async function loadVariables() {
    const request = ++state.requests.variables;
    const filters = { page: state.variablesPage, app_id: $('variables-app-filter').value, q: $('variables-search').value.trim(), status: $('variables-status-filter').value };
    tableNotice('variables-body', 6, '正在加载云端参数…'); $('variables-prev').disabled = true; $('variables-next').disabled = true;
    try {
      const data = await api('remote_values', undefined, filters);
      if (request !== state.requests.variables) return;
      state.variablesPage = Number(data.page) || 1;
      state.variables = Array.isArray(data.items) ? data.items : [];
      if (!state.variables.length) tableNotice('variables-body', 6, '没有符合条件的云端参数。可新增参数，或调整应用与状态筛选。');
      else renderVariableGroups(state.variables, JSON.stringify({ ...filters, page: state.variablesPage }));
      listPagination('variables', data, state.variablesPage);
    } catch (error) {
      if (request !== state.requests.variables) return;
      tableNotice('variables-body', 6, '云端参数加载失败，请刷新重试。'); throw error;
    }
  }

  /* 应用设置页 */
  function fillAppForm(app) {
    state.editingApp = app;
    configureAPIEndpointField();
    $('app-form').reset();
    $('app-page-title').textContent = app ? '编辑应用' : '创建授权应用';
    $('app-page-desc').textContent = app ? `应用代号 ${app.code} · 公告、授权模式和新版本提示由服务器下发` : '每个应用拥有独立的卡密与授权记录';
    $('app-save').textContent = app ? '保存修改' : '创建应用';
    $('app-name').value = app ? app.name : '';
    $('app-code').value = app ? app.code : '';
    $('app-code').disabled = !!app;
    $('app-code-hint').textContent = app ? '应用代号创建后不能修改。' : '2 至 18 位数字，首位为 1–9。创建后不能修改。';
    try { $('app-api-url').value = apiOrigin(app && app.api_url ? app.api_url : location.origin); } catch (_) { $('app-api-url').value = app?.api_url || ''; }
    $('app-version').value = app && app.app_version ? app.app_version : '1.0';
    $('app-card-length').value = app && app.card_length ? String(app.card_length) : '15';
    $('app-card-length').disabled = !!app && Number(app.license_count || 0) > 0;
    $('app-card-length-hint').textContent = $('app-card-length').disabled ? '此应用已生成卡密，卡密长度不可修改。' : '支持 12 至 64 位，默认 15 位；生成卡密后不可修改。';
    $('app-notice').value = app ? app.notice || '' : '';
    $('app-enabled').checked = app ? enabled(app.enabled) : true;
    $('app-license-mode').value = app && ['paid', 'free', 'limited_free'].includes(app.license_mode) ? app.license_mode : 'paid';
    $('app-free-kind').value = app && app.free_until ? 'until' : 'duration';
    $('app-free-until').value = app && app.free_until ? localDateTime(app.free_until) : '';
    $('app-free-duration').value = '1'; $('app-free-unit').value = 'days';
    const announcement = app && app.announcement ? app.announcement : {};
    $('app-announcement-enabled').checked = enabled(announcement.enabled);
    $('app-announcement-title').value = announcement.title || '';
    $('app-announcement-content').value = announcement.content || '';
    updateAppOptions(); renderMaintenanceState(app);
    message('app-error', '');
    updateAppPreview();
  }

  function renderMaintenanceState(app) {
    const on = isMaintaining(app);
    $('app-maintenance-status').textContent = on ? `维护中 · ${formatTime(app.maintenance.started_at || app.maintenance_started_at)} 起暂停计时` : '正常服务';
    $('app-maintenance-button').textContent = on ? '结束维护' : '开始维护';
    $('app-maintenance-button').disabled = !app;
    $('app-maintenance-hint').textContent = !app ? '创建并保存应用后，可在此管理维护状态。' : on ? '结束维护仅解冻本次维护冻结的卡，手动冻结的卡仍保持冻结，原启停状态不变。' : '开始维护会冻结尚未到期卡密，保留冻结前剩余时长；已过期卡密不会复活。';
  }

  function openMaintenance(app) {
    state.maintenanceAction = { app_id: String(app.id), enabled: !isMaintaining(app) };
    $('maintenance-title').textContent = `${isMaintaining(app) ? '结束' : '开始'}「${app.name}」维护？`;
    $('maintenance-description').textContent = isMaintaining(app)
      ? '仅恢复本次维护冻结的卡密及其剩余时长。手动冻结的卡仍保持冻结，卡密原启停状态不变；已过期卡密不会复活。'
      : '暂停此应用的授权验证，并冻结尚未到期卡密的剩余时长。结束维护后按剩余时长继续计时，例如剩余 1 天，维护 7 天后仍剩 1 天。';
    $('maintenance-confirm').textContent = isMaintaining(app) ? '确认结束维护' : '确认开始维护';
    message('maintenance-error', ''); $('maintenance-dialog').showModal();
  }

  function updateAppOptions() {
    const limited = $('app-license-mode').value === 'limited_free';
    const until = $('app-free-kind').value === 'until';
    $('app-free-settings').hidden = !limited;
    $('app-free-until-wrap').hidden = !until;
    $('app-free-duration-wrap').hidden = until;
    $('app-announcement-fields').hidden = !$('app-announcement-enabled').checked;
    $('preview-mode').textContent = modeName($('app-license-mode').value);
  }

  function updateAppPreview() {
    const name = $('app-name').value.trim();
    const on = $('app-enabled').checked;
    $('preview-avatar').textContent = (name || '应').slice(0, 1);
    $('preview-avatar').classList.toggle('off', !on);
    $('preview-name').textContent = name || '未命名应用';
    $('preview-code').textContent = $('app-code').value.trim() || '—';
    $('preview-length').textContent = `${$('app-card-length').value || '—'} 位`;
    $('preview-version').textContent = $('app-version').value.trim() || '—';
    $('preview-status').textContent = on ? '已启用' : '已停用';
  }

  async function verifiedTrustHeader(config, appID) {
    if (String(config.app_id) !== String(appID) || config.client_protocol !== 2) throw new Error('配置所属应用或协议不匹配，请刷新后重新导出。');
    const publicKey = config.signing_public_key; const keyID = config.signing_key_id;
    if (typeof publicKey !== 'string' || !/^[A-Za-z0-9+/]{87}=$/.test(publicKey) || typeof keyID !== 'string' || !/^[a-f0-9]{64}$/.test(keyID)) throw new Error('服务器签名公钥不完整，无法导出配置。');
    let bytes; try { bytes = Uint8Array.from(atob(publicKey), c => c.charCodeAt(0)); } catch (_) { throw new Error('服务器签名公钥格式错误。'); }
    if (bytes.length !== 65 || bytes[0] !== 4 || btoa(String.fromCharCode(...bytes)) !== publicKey || !crypto.subtle) throw new Error('服务器签名公钥格式错误，请通过 HTTPS 打开后台。');
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
    if (hash !== keyID) throw new Error('服务器签名公钥指纹不匹配，已停止导出。');
    try { await crypto.subtle.importKey('raw', bytes, {name: 'ECDSA', namedCurve: 'P-256'}, false, ['verify']); } catch (_) { throw new Error('服务器签名公钥不是有效 P-256 公钥。'); }
    return ['// 当前服务器的签名公钥；只用于验签，签名私钥始终保留在服务器。', '// 与同一配置包的 RootLicenseConfig.h 一起使用。', '#ifndef ROOT_LICENSE_TRUST_H', '#define ROOT_LICENSE_TRUST_H', '#define ROOT_LICENSE_SIGNING_PUBLIC_KEY ' + JSON.stringify(publicKey), '#endif', ''].join('\n');
  }

  function verifiedTransportTrustHeader(config, appID) {
    const policy = config.trust_policy;
    if (String(config.app_id) !== String(appID) || config.client_protocol !== 2 || !policy || String(policy.app_id) !== String(appID) || policy.enabled !== true || policy.ready !== true || !Number.isInteger(policy.revision) || !Array.isArray(policy.backup_pins) || policy.backup_pins.length > 1) throw new Error('请先在「一键接入 → 服务器证书」检测并批准当前公钥，再导出配置。');
    let endpoint; try { endpoint = new URL(config.api_url); } catch (_) { throw new Error('应用接口地址不完整。'); }
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash || endpoint.origin !== policy.origin) throw new Error('接口地址已改变，请为当前接口重新检测并批准证书公钥。');
    const readPin = pin => {
      if (typeof pin !== 'string' || !/^sha256\/[A-Za-z0-9+/]{43}=$/.test(pin)) throw new Error('服务器证书公钥指纹格式错误，无法导出。');
      const encoded = pin.slice(7); let raw; try { raw = atob(encoded); } catch (_) { throw new Error('服务器证书公钥指纹格式错误。'); }
      if (raw.length !== 32 || btoa(raw) !== encoded) throw new Error('服务器证书公钥指纹不是有效的 SHA-256。');
      return encoded;
    };
    const current = readPin(policy.current_pin); const backup = policy.backup_pins.length ? readPin(policy.backup_pins[0]) : '';
    if (current === backup) throw new Error('当前和备用公钥重复，请重新保存证书配置。');
    const host = endpoint.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return ['// 当前服务器已批准的证书公钥指纹；检测和保存后重新导出，不自动信任新证书。', '#ifndef ROOT_LICENSE_TRANSPORT_TRUST_H', '#define ROOT_LICENSE_TRANSPORT_TRUST_H', '#define ROOT_LICENSE_TLS_HOST ' + JSON.stringify(host), '#define ROOT_LICENSE_TLS_SPKI_SHA256_CURRENT ' + JSON.stringify(current), '#define ROOT_LICENSE_TLS_SPKI_SHA256_BACKUP ' + JSON.stringify(backup), '#endif', ''].join('\n');
  }

  function verifiedWirePublicKey(config, appID) {
    if (String(config.app_id) !== String(appID) || config.client_protocol !== 2) throw new Error('配置所属应用或协议不匹配，请刷新后重新导出。');
    const value = config.wire_public_key;
    if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{87}=$/.test(value)) throw new Error('服务器加密公钥缺失或格式不正确，请刷新配置后重新导出。');
    let raw; try { raw = atob(value); } catch (_) { throw new Error('服务器加密公钥格式错误。'); }
    if (raw.length !== 65 || raw.charCodeAt(0) !== 4 || btoa(raw) !== value) throw new Error('服务器加密公钥不是有效的 P-256 公钥。');
    return value;
  }

  async function verifiedTrustSealHeader(config, appID) {
    // 复用完整验证，封印只绑定公开信任根，不把客户端可见材料当作秘密。
    await verifiedTrustHeader(config, appID);
    verifiedTransportTrustHeader(config, appID);
    const wire = verifiedWirePublicKey(config, appID);
    const endpoint = new URL(config.api_url);
    const policy = config.trust_policy;
    const host = endpoint.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const current = policy.current_pin.slice(7);
    const backup = policy.backup_pins.length ? policy.backup_pins[0].slice(7) : '';
    const materials = [
      ['SIGNING', 'signing', config.signing_public_key],
      ['WIRE', 'wire', wire],
      ['HOST', 'host', host],
      ['PIN_CURRENT', 'pin-current', current],
      ['PIN_BACKUP', 'pin-backup', backup]
    ];
    const encoder = new TextEncoder();
    const lines = ['// 公开信任根的域分离摘要；改动任一公钥、域名或 TLS pin 后必须整包更新。', '#ifndef ROOT_LICENSE_TRUST_SEAL_H', '#define ROOT_LICENSE_TRUST_SEAL_H', '#define ROOT_LICENSE_TRUST_SEAL_VERSION 1'];
    for (const [macro, label, value] of materials) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('RootLicenseTrustSeal/v1|' + label + '|' + value)));
      const bytes = Array.from(digest, byte => 'UINT8_C(0x' + byte.toString(16).padStart(2, '0') + ')').join(',');
      lines.push('#define ROOT_LICENSE_TRUST_SEAL_' + macro + '_BYTES {' + bytes + '}');
    }
    lines.push('#endif', '');
    return lines.join('\n');
  }

  /* 导出配置页 */
  async function loadConfig(app) {
    state.configApp = app;
    state.configHeader = '';
    state.configTrustHeader = '';
    state.configTransportHeader = '';
    state.configSealHeader = '';
    $('download-config').textContent = '下载完整配置包';
    $('copy-config').title = '仅复制应用配置：更换服务器或证书公钥时请下载完整配置包，一起更新四个头文件';
    const request = ++state.configRequest;
    $('config-summary').textContent = `${app.name} · 应用代号 ${app.code}`;
    $('config-header').textContent = '';
    $('config-header').hidden = true;
    $('config-loading').hidden = false;
    $('config-error-wrap').hidden = true;
    $('download-config').disabled = true;
    $('copy-config').disabled = true;
    try {
      const data = await api('app_config', undefined, { app_id: String(app.id) });
      if (request !== state.configRequest || state.view !== 'app-config') return;
      const config = data.config || data.app || data;
      const configToken = typeof config.config_token === 'string' ? config.config_token : config.ios_config && config.ios_config.ROOT_CONFIG_TOKEN;
      if (typeof configToken !== 'string' || !configToken.startsWith('cfg1.') || configToken.length <= 5 || /\s/.test(configToken)) throw new Error('应用配置 Token 不完整或格式不正确，请保存应用设置后重试。');
      const trustHeader = await verifiedTrustHeader(config, String(app.id));
      const transportHeader = verifiedTransportTrustHeader(config, String(app.id));
      const wirePublic = verifiedWirePublicKey(config, String(app.id));
      const sealHeader = await verifiedTrustSealHeader(config, String(app.id));
      if (request !== state.configRequest || state.view !== 'app-config') return;
      const header = ['// 应用配置；激活后的授权令牌由服务端单独颁发。', '// 替换此配置后重新编译客户端。', '#ifndef ROOT_LICENSE_CONFIG_H', '#define ROOT_LICENSE_CONFIG_H', '', `#define ROOT_CONFIG_TOKEN ${JSON.stringify(configToken)}`, `#define ROOT_WIRE_PUBLIC_KEY_BASE64 ${JSON.stringify(wirePublic)}`, '', '#endif', ''].join('\n');
      state.configHeader = header;
      state.configTrustHeader = trustHeader;
      state.configTransportHeader = transportHeader;
      state.configSealHeader = sealHeader;
      $('config-header').textContent = header;
      $('config-header').hidden = false;
      $('download-config').disabled = false;
      $('copy-config').disabled = false;
    } catch (error) {
      if (request === state.configRequest && state.view === 'app-config') { message('config-error', error.message); $('config-error-wrap').hidden = false; }
    } finally { if (request === state.configRequest) $('config-loading').hidden = true; }
  }

  /* 生成卡密页 */
  function renderAppPicker() {
    const picker = $('batch-app-picker');
    const apps = state.apps.filter((app) => enabled(app.enabled));
    if (!apps.some((app) => String(app.id) === state.batchApp)) state.batchApp = apps.length ? String(apps[0].id) : '';
    if (!apps.length) {
      const empty = node('div', undefined, 'picker-empty');
      empty.append(node('span', '还没有可用的应用，先创建并启用一个应用。'));
      const create = node('button', '创建应用', 'button small secondary'); create.type = 'button'; create.dataset.view = 'app-edit';
      empty.append(create); picker.replaceChildren(empty); updateGenerateSummary(); return;
    }
    picker.replaceChildren(...apps.map((app) => {
      const option = node('label', undefined, 'app-option');
      const input = node('input'); input.type = 'radio'; input.name = 'app_id'; input.value = String(app.id); input.checked = String(app.id) === state.batchApp;
      input.addEventListener('change', () => { state.batchApp = input.value; updateGenerateSummary(); });
      const body = node('span', undefined, 'app-option-body');
      body.append(node('span', String(app.name || '应').slice(0, 1), 'app-avatar'));
      const text = node('span'); text.append(node('strong', app.name || '未命名应用'), node('small', `代号 ${app.code} · ${app.card_length} 位卡密`));
      body.append(text, node('span', undefined, 'app-option-check'));
      option.append(input, body); return option;
    }));
    updateGenerateSummary();
  }

  function generateInput() {
    const checked = document.querySelector('input[name="duration_seconds"]:checked');
    const custom = !!checked && checked.value === 'custom';
    $('batch-custom-duration').hidden = !custom;
    return { app: findApp(state.batchApp), seconds: custom ? customSeconds($('batch-duration-value').value, $('batch-duration-unit').value) : Number(checked ? checked.value : 86400), count: Number($('batch-count').value), note: $('batch-note').value.trim() };
  }

  function updateGenerateSummary() {
    const { app, seconds, count, note } = generateInput();
    const validCount = Number.isInteger(count) && count >= 1 && count <= 500;
    const length = Number(app && app.card_length);
    $('summary-count').textContent = validCount ? count.toLocaleString('zh-CN') : '—';
    $('summary-app').textContent = app ? app.name : '未选择';
    $('summary-length').textContent = length ? `${length} 位` : '—';
    $('summary-duration').textContent = duration(seconds);
    $('summary-note').textContent = note || '—';
    $('summary-sample').textContent = length ? sampleChars.repeat(2).slice(0, length) : '—';
    $('batch-card-length-hint').textContent = app ? `将生成 ${length} 位卡密，只能在「${app.name}」中激活。` : '';
    $('batch-submit').textContent = validCount ? `生成 ${count} 张卡密` : '生成卡密';
    document.querySelectorAll('.count-presets button').forEach((button) => { button.classList.toggle('active', Number(button.dataset.count) === count); });
  }

  function showGenerateResult(show) {
    $('batch-form').hidden = show;
    $('generate-result').hidden = !show;
    window.scrollTo(0, 0);
  }

  function csv(value) {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault(); message('login-error', ''); setFormBusy(event.currentTarget, true);
    try {
      if (!state.csrf) { const initial = await api('session'); state.csrf = initial.csrf || ''; }
      await api('login', { username: $('login-username').value.trim(), password: $('login-password').value, second_password: ($('login-second') ? $('login-second').value : '') });
      $('login-password').value = '';
      const session = await api('session');
      if (session.authenticated !== true) throw new Error('登录状态未建立，请重试。');
      await showShell(session);
    } catch (error) { message('login-error', error.message); }
    finally { setFormBusy($('login-form'), false); }
  });

  $('logout-button').addEventListener('click', async () => {
    $('logout-button').disabled = true;
    try { await api('logout', {}); const session = await api('session'); state.csrf = session.csrf || ''; showLogin(); }
    catch (error) { toast(error.message, true); }
    finally { $('logout-button').disabled = false; }
  });

  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-view]');
    if (!target) return;
    event.preventDefault();
    switchView(target.dataset.view, true, target.dataset.arg || null);
  });
  window.addEventListener('popstate', () => { if (!$('admin-shell').hidden) { const [view, arg] = parseHash(); switchView(view, false, arg); } });

  ['app-name', 'app-code', 'app-version', 'app-card-length'].forEach((id) => $(id).addEventListener('input', updateAppPreview));
  $('app-enabled').addEventListener('change', updateAppPreview);
  $('app-maintenance-button').addEventListener('click', () => { const app = state.editingApp && findApp(state.editingApp.id); if (app) openMaintenance(app); });
  $('maintenance-cancel').addEventListener('click', () => $('maintenance-dialog').close());
  $('maintenance-dialog').addEventListener('close', () => { state.maintenanceAction = null; });
  $('maintenance-form').addEventListener('submit', async (event) => {
    event.preventDefault(); if (!state.maintenanceAction) return;
    const action = { ...state.maintenanceAction }; setFormBusy(event.currentTarget, true); $('maintenance-cancel').disabled = true; message('maintenance-error', '');
    try {
      const result = await api('app_maintenance', action); $('maintenance-dialog').close();
      toast(`${action.enabled ? '已开始维护，冻结' : '已结束维护，恢复'} ${Number(result.affected || 0)} 张卡密；原启停状态保持不变。`);
      await loadApps();
      if (state.editingApp && String(state.editingApp.id) === action.app_id) { state.editingApp = findApp(action.app_id); renderMaintenanceState(state.editingApp); }
    } catch (error) { if ($('maintenance-dialog').open) message('maintenance-error', error.message); else message('page-error', error.message); }
    finally { setFormBusy($('maintenance-form'), false); $('maintenance-cancel').disabled = false; }
  });
  ['app-license-mode', 'app-free-kind', 'app-announcement-enabled'].forEach((id) => $(id).addEventListener('change', updateAppOptions));
  $('app-form').addEventListener('submit', async (event) => {
    event.preventDefault(); message('app-error', ''); setFormBusy(event.currentTarget, true);
    const code = $('app-code').value.trim();
    const payload = { name: $('app-name').value.trim(), code, notice: $('app-notice').value.trim(), enabled: $('app-enabled').checked, api_url: $('app-api-url').value.trim(), app_version: $('app-version').value.trim(), card_length: Number($('app-card-length').value), license_mode: $('app-license-mode').value, announcement_enabled: $('app-announcement-enabled').checked, announcement_title: $('app-announcement-title').value.trim(), announcement_content: $('app-announcement-content').value.trim() };
    if (state.editingApp) payload.id = String(state.editingApp.id);
    try {
      if (!payload.name) throw new Error('请填写应用名称。');
      if (!/^[1-9][0-9]{1,17}$/.test(code)) throw new Error('应用代号须为 2 至 18 位数字，首位为 1–9。');
      payload.api_url = apiOrigin(payload.api_url);
      $('app-api-url').value = payload.api_url;
      if (!['paid', 'free', 'limited_free'].includes(payload.license_mode)) throw new Error('请选择有效的授权模式。');
      if (payload.license_mode === 'limited_free') {
        if ($('app-free-kind').value === 'until') {
          const timestamp = Math.floor(new Date($('app-free-until').value).getTime() / 1000);
          if (!Number.isSafeInteger(timestamp) || timestamp <= 0) throw new Error('请选择有效的限免截止时间。');
          payload.free_until = timestamp;
        } else {
          if (!Number.isFinite(customSeconds($('app-free-duration').value, $('app-free-unit').value))) throw new Error('限免时长须为正整数，最长 10 年。');
          payload.free_duration_value = Number($('app-free-duration').value); payload.free_duration_unit = $('app-free-unit').value;
        }
      }
      if (payload.announcement_enabled && !payload.announcement_content) throw new Error('启用公告时请填写公告内容。');

      if (!payload.app_version) throw new Error('请填写软件版本号。');
      if (!Number.isInteger(payload.card_length) || payload.card_length < 12 || payload.card_length > 64) throw new Error('卡密长度须为 12 至 64 之间的整数。');
      await api('app_save', payload);
      toast(state.editingApp ? '应用设置已保存。公告、授权模式和新版本提示将在客户端下次验证时生效。' : '授权应用已创建，请导出配置并编译客户端。');
      await loadApps(); await switchView('apps');
    }
    catch (error) { message('app-error', error.message); }
    finally { setFormBusy($('app-form'), false); }
  });

  $('config-retry').addEventListener('click', () => { if (state.configApp) loadConfig(state.configApp); });
  $('copy-config').addEventListener('click', () => { if (state.configHeader) copyText(state.configHeader, $('config-header'), '客户端配置（仅同服务器更新；首次接入请下载完整配置包）'); });
  $('download-config').addEventListener('click', () => {
    if (!state.configHeader || !state.configTrustHeader || !state.configTransportHeader || !state.configSealHeader) return;
    const notes = '请一起替换 RootLicenseConfig.h、RootLicenseTrust.h、RootLicenseTransportTrust.h、RootLicenseTrustSeal.h，然后重新编译。首次接入请先下载完整授权 SDK。\n换证书前先加入新公钥为备用，并让客户端更新后再换服务器证书。导出不会自动批准新证书。\n配置包只有公钥、公钥指纹及其公开摘要，不包含服务器私钥。';
    download('授权配置包.zip', [integrationZip([['RootLicenseConfig.h', state.configHeader], ['RootLicenseTrust.h', state.configTrustHeader], ['RootLicenseTransportTrust.h', state.configTransportHeader], ['RootLicenseTrustSeal.h', state.configSealHeader], ['使用说明.txt', notes]])], 'application/zip');
    toast('完整配置包已下载，请一起替换四个头文件后重新编译。');
  });

  document.querySelectorAll('input[name="duration_seconds"]').forEach((input) => input.addEventListener('change', updateGenerateSummary));
  $('batch-count').addEventListener('input', updateGenerateSummary);
  $('batch-duration-value').addEventListener('input', updateGenerateSummary);
  $('batch-duration-unit').addEventListener('change', updateGenerateSummary);
  $('batch-note').addEventListener('input', updateGenerateSummary);
  document.querySelectorAll('.count-presets button').forEach((button) => button.addEventListener('click', () => { $('batch-count').value = button.dataset.count; updateGenerateSummary(); }));
  $('batch-form').addEventListener('submit', async (event) => {
    event.preventDefault(); message('batch-error', ''); setFormBusy(event.currentTarget, true);
    const { app, seconds, count, note } = generateInput();
    try {
      if (!app) throw new Error('请先选择一个应用。');
      if (!Number.isInteger(count) || count < 1 || count > 500) throw new Error('生成数量须为 1 至 500 之间的整数。');
      if (!Number.isInteger(seconds) || seconds < 0 || seconds > 315360000) throw new Error('授权时长须为 1 秒至 10 年，或选择永久授权。');
      const result = await api('generate', { app_id: String(app.id), duration_seconds: seconds, count, note });
      if (!Array.isArray(result.codes) || !result.codes.length) throw new Error('卡密生成结果为空，请查看卡密列表后再重试。');
      state.codes = result.codes.map(String); state.generated = { batch: result.batch_id, app, seconds };
      $('generated-keys').value = state.codes.join('\n');
      $('result-summary').textContent = `${state.codes.length} 张 · ${app.name} · ${duration(seconds)}${note ? ` · ${note}` : ''}`;
      $('generated-list').replaceChildren(...state.codes.map((code, index) => {
        const chip = node('div', undefined, 'code-chip'); chip.append(node('span', String(index + 1).padStart(2, '0'), 'code-index'));
        const text = node('span', code, 'license-code'); chip.append(text, copyButton(code, text, '卡密')); return chip;
      }));
      showGenerateResult(true);
      await loadApps();
    } catch (error) { message('batch-error', error.message); }
    finally { setFormBusy($('batch-form'), false); }
  });
  $('generate-again').addEventListener('click', () => {
    state.codes = []; state.generated = null; $('generated-keys').value = ''; $('generated-list').replaceChildren(); $('batch-note').value = '';
    updateGenerateSummary(); showGenerateResult(false);
  });
  $('copy-keys').addEventListener('click', () => { if (state.codes.length) copyText(state.codes.join('\n'), $('generated-keys'), '全部卡密'); });
  $('download-keys').addEventListener('click', () => {
    if (!state.codes.length || !state.generated) return;
    const rows = [['卡密', '所属应用', '授权时长', '批次'], ...state.codes.map((code) => [code, state.generated.app ? state.generated.app.name : '', duration(state.generated.seconds), state.generated.batch || ''])];
    download(`卡密-${String(state.generated.batch || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80)}.csv`, ['﻿', rows.map((row) => row.map(csv).join(',')).join('\r\n')], 'text/csv;charset=utf-8');
    toast('下载已开始，请确认保存文件。');
  });

  $('variables-add').addEventListener('click', () => openVariableForm());
  $('variables-filter').addEventListener('submit', (event) => { event.preventDefault(); state.variablesPage = 1; refreshCurrent(); });
  $('variables-prev').addEventListener('click', () => { state.variablesPage = Math.max(1, state.variablesPage - 1); refreshCurrent(); });
  $('variables-next').addEventListener('click', () => { state.variablesPage += 1; refreshCurrent(); });
  $('remote-value-content').addEventListener('input', updateVariableSize);
  $('remote-value-type').addEventListener('change', () => { syncVariableType(); updateVariableSize(); });
  $('remote-value-add-version').addEventListener('click', () => { addVersionRow().querySelector('input').focus(); updateVariableSize(); });
  $('remote-value-versions').addEventListener('input', updateVariableSize);
  $('remote-value-cancel').addEventListener('click', () => $('remote-value-dialog').close());
  $('remote-value-form').addEventListener('submit', async (event) => {
    event.preventDefault(); setFormBusy(event.currentTarget, true); $('remote-value-cancel').disabled = true; message('remote-value-error', '');
    try {
      const app_id = $('remote-value-app').value; const key = $('remote-value-key').value;
      if (!app_id) throw new Error('请选择所属应用。');
      if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key)) throw new Error('参数名称须以英文字母开头，最多 64 位，仅支持字母、数字、下划线、点和连字符。');
      const { value, size, type } = variableValueInput();
      if (type === 'by_version' && !value.versions.length) throw new Error('请至少填写一个版本和对应的值。');
      if (size > 65536) throw new Error('单值最多 64 KiB，请缩短内容。');
      const input = { app_id: String(app_id), key, value_type: type, value, enabled: $('remote-value-enabled').checked, requires_auth: true };
      if (state.editingVariable) input.id = Number(state.editingVariable.id);
      await api('remote_value_save', input);
      $('remote-value-dialog').close(); toast('云端参数已保存。'); await loadVariables();
    } catch (error) { if ($('remote-value-dialog').open) message('remote-value-error', error.message); else message('page-error', error.message); }
    finally { setFormBusy($('remote-value-form'), false); $('remote-value-cancel').disabled = false; }
  });
  $('remote-value-action-cancel').addEventListener('click', () => $('remote-value-action-dialog').close());
  $('remote-value-action-dialog').addEventListener('close', () => { state.variableAction = null; });
  $('remote-value-action-form').addEventListener('submit', async (event) => {
    event.preventDefault(); if (!state.variableAction) return;
    const input = { ...state.variableAction };
    setFormBusy(event.currentTarget, true); $('remote-value-action-cancel').disabled = true; message('remote-value-action-error', '');
    try {
      await api('remote_value_change', input); $('remote-value-action-dialog').close();
      toast(`变量已${{ enable: '启用', disable: '停用', delete: '删除', restore: '恢复' }[input.operation]}。`); await loadVariables();
    } catch (error) { if ($('remote-value-action-dialog').open) message('remote-value-action-error', error.message); else message('page-error', error.message); }
    finally { setFormBusy($('remote-value-action-form'), false); $('remote-value-action-cancel').disabled = false; }
  });
  ['remote-value', 'remote-value-action'].forEach((prefix) => $(`${prefix}-dialog`).addEventListener('cancel', (event) => { if ($(`${prefix}-form`).getAttribute('aria-busy') === 'true') event.preventDefault(); }));

  $('blacklist-add').addEventListener('click', () => openBlacklistForm());
  $('blacklist-back').addEventListener('click', () => switchView('blacklist', true, null));
  $('blacklist-cancel').addEventListener('click', () => $('blacklist-dialog').close());
  $('blacklist-form').addEventListener('submit', async (event) => {
    event.preventDefault(); setFormBusy(event.currentTarget, true); message('blacklist-error', '');
    try {
      const app_id = $('blacklist-app').value; const device_id = $('blacklist-device').value.trim();
      if (!app_id) throw new Error('请选择应用。');
      if (!device_id || device_id.length > 128) throw new Error('请填写完整设备码，最多 128 个字符。');
      await api('blacklist_save', { app_id: String(app_id), device_id, note: $('blacklist-note').value.trim() });
      $('blacklist-dialog').close(); toast('设备已拉黑，对应授权会话已撤销。');
      if (state.view === 'online') await loadDevices(); else await loadBlacklist();
    } catch (error) { if ($('blacklist-dialog').open) message('blacklist-error', error.message); else message('page-error', error.message); }
    finally { setFormBusy($('blacklist-form'), false); }
  });
  [['blacklist', 'blacklistPage'], ['devices', 'devicesPage']].forEach(([prefix, key]) => {
    $(`${prefix}-filter`).addEventListener('submit', (event) => { event.preventDefault(); state[key] = 1; refreshCurrent(); });
    $(`${prefix}-prev`).addEventListener('click', () => { state[key] = Math.max(1, state[key] - 1); refreshCurrent(); });
    $(`${prefix}-next`).addEventListener('click', () => { state[key] += 1; refreshCurrent(); });
  });

  $('cards-filter').addEventListener('submit', (event) => { event.preventDefault(); state.cardsPage = 1; clearCardSelection(); refreshCurrent(); });
  $('cards-bulk-search-form').addEventListener('submit', (event) => {
    event.preventDefault(); message('cards-bulk-error', '');
    const values = Array.from(new Set($('cards-bulk-values').value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)));
    const field = $('cards-bulk-field').value;
    if (!values.length || values.length > 200) { message('cards-bulk-error', '请每行填写一条，最多 200 条不重复的卡密、设备码或 ID。'); return; }
    if (field === 'id' && values.some((value) => !/^[1-9][0-9]*$/.test(value))) { message('cards-bulk-error', '卡密 ID 必须为正整数，每行一条。'); return; }
    state.cardSearch = { field, values }; state.cardsPage = 1; clearCardSelection();
    $('cards-search').value = ''; $('cards-search').disabled = true; $('cards-bulk-reset').hidden = false;
    $('cards-bulk-search-state').textContent = `正在按 ${values.length} 条${{code:'完整卡密',device:'完整设备码',id:'卡密 ID'}[field]}精确搜索；应用与状态筛选仍有效。`;
    refreshCurrent();
  });
  $('cards-bulk-reset').addEventListener('click', () => {
    state.cardSearch = null; state.cardsPage = 1; clearCardSelection(); $('cards-search').disabled = false;
    $('cards-bulk-reset').hidden = true; $('cards-bulk-search-state').textContent = ''; message('cards-bulk-error', ''); refreshCurrent();
  });
  $('cards-select-all').addEventListener('change', (event) => {
    if (event.currentTarget.checked) {
      const additions = state.cards.filter((card) => !state.selectedCards.has(Number(card.id)));
      if (state.selectedCards.size + additions.length > 200) { toast('一次最多选择 200 张卡密，请先清除部分选择。', true); updateCardSelection(); return; }
      state.cards.forEach((card) => state.selectedCards.set(Number(card.id), card));
    } else state.cards.forEach((card) => state.selectedCards.delete(Number(card.id)));
    updateCardSelection();
  });
  $('cards-clear-selection').addEventListener('click', clearCardSelection);
  ['disable', 'delete', 'restore', 'freeze', 'unfreeze'].forEach((operation) => $(`cards-batch-${operation}`).addEventListener('click', () => openBatchAction(operation)));
  $('license-action-cancel').addEventListener('click', () => $('license-action-dialog').close());
  $('license-action-dialog').addEventListener('close', () => { state.batchAction = null; message('license-action-error', ''); });
  $('license-action-form').addEventListener('submit', async (event) => {
    event.preventDefault(); if (!state.batchAction) return;
    const action = { operation: state.batchAction.operation, ids: state.batchAction.ids.slice() };
    setFormBusy(event.currentTarget, true); $('license-action-cancel').disabled = true; message('license-action-error', '');
    try {
      const result = await api('license_batch', action);
      $('license-action-dialog').close(); clearCardSelection();
      toast(`已${{disable:'停用',delete:'删除',restore:'恢复',freeze:'冻结',unfreeze:'解冻'}[action.operation]} ${Number(result.affected ?? action.ids.length)} 张卡密。`);
      await loadCards(); await loadApps();
    } catch (error) { if ($('license-action-dialog').open) message('license-action-error', error.message); else message('page-error', error.message); }
    finally { setFormBusy($('license-action-form'), false); $('license-action-cancel').disabled = false; }
  });
  $('cards-prev').addEventListener('click', () => { state.cardsPage = Math.max(1, state.cardsPage - 1); refreshCurrent(); });
  $('cards-next').addEventListener('click', () => { state.cardsPage += 1; refreshCurrent(); });
  $('logs-prev').addEventListener('click', () => { state.logsPage = Math.max(1, state.logsPage - 1); refreshCurrent(); });
  $('logs-next').addEventListener('click', () => { state.logsPage += 1; refreshCurrent(); });
  $('refresh-button').addEventListener('click', async () => {
    message('page-error', '');
    try { await refreshEntitlement(); } catch (error) { message('page-error', error.message); }
    if (state.view === 'app-config' && state.configApp) loadConfig(state.configApp); else refreshCurrent();
  });
  // 手机上打开抽屉式侧边栏；电脑上收起成只显示图标。
  $('menu-toggle').addEventListener('click', () => {
    if (window.matchMedia('(max-width: 760px)').matches) { const open = !$('sidebar').classList.contains('open'); $('sidebar').classList.toggle('open', open); $('sidebar-backdrop').hidden = !open; $('menu-toggle').setAttribute('aria-expanded', String(open)); return; }
    const collapsed = $('admin-shell').classList.toggle('collapsed');
    try { localStorage.setItem('license-nav-collapsed', collapsed ? '1' : ''); } catch (_) { /* 不记忆 */ }
  });
  const savedGroups = readGroups();
  document.querySelectorAll('.nav-group').forEach((group) => {
    const head = group.querySelector('.nav-group-head');
    if (Object.prototype.hasOwnProperty.call(savedGroups, group.dataset.group)) setGroupOpen(group, savedGroups[group.dataset.group]);
    else setGroupOpen(group, head.getAttribute('aria-expanded') === 'true');
    head.addEventListener('click', () => {
      if ($('admin-shell').classList.contains('collapsed')) { $('admin-shell').classList.remove('collapsed'); try { localStorage.setItem('license-nav-collapsed', ''); } catch (_) { /* 不记忆 */ } setGroupOpen(group, true, true); return; }
      setGroupOpen(group, !group.classList.contains('open'), true);
    });
  });
  try { if (localStorage.getItem('license-nav-collapsed') === '1') $('admin-shell').classList.add('collapsed'); } catch (_) { /* 默认展开 */ }
  $('sidebar-backdrop').addEventListener('click', closeSidebar);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeSidebar(); });
  $('today-label').textContent = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });

  /* 云函数：后台模板创建、编辑、测试、恢复；旧 PHP 函数兼容只读。 */
  state.functions = []; state.requests.functions = 0;
  let managedFunctionEditing = null, managedFunctionRequest = 0;
  function managedCloudUI() {
    if ($('managed-cloud-create')) return;
    const section = $('view-functions');
    const note = section.querySelector('.quiet-note');
    if (note) note.textContent = '一键接入会自动创建应用专属授权云函数，由 SDK 自动调用；额外的业务计算可在这里新增。每次调用仍检查设备和当前授权。';
    const create = node('button', '新增业务云函数', 'button primary'); create.id = 'managed-cloud-create'; create.type = 'button'; create.addEventListener('click', () => openManagedFunction()); section.querySelector('.page-heading').append(create);
    const filter = node('select'); filter.id = 'managed-cloud-filter'; filter.setAttribute('aria-label', '云函数状态'); filter.append(new Option('正常函数', 'active'), new Option('已删除（可恢复）', 'deleted')); filter.addEventListener('change', () => renderFunctions());
    section.querySelector('.panel-heading').append(filter);
    section.querySelector('thead th:nth-child(4)').textContent = '更新时间';
    const edit = node('button', '编辑云函数', 'button secondary'); edit.id = 'managed-cloud-edit'; edit.type = 'button'; edit.hidden = true; edit.addEventListener('click', () => openManagedFunction(state.functions.find(item => item.name === state.viewArg))); $('view-function-edit').querySelector('.page-heading').append(edit);
    const guide = $('view-function-edit').querySelector('.guide-steps'); if (guide) guide.replaceChildren(node('li', '在后台选择模板并保存，测试通过后点击“为此函数生成接入代码”。'), node('li', '由原按钮或业务事件异步调用。服务器重新核对设备和授权后返回计算结果。'), node('li', '固定偏移或固定返回值在合法设备上仍可被读取；需要持续保护的核心计算应留在云函数。'));
    const dialog = node('dialog', undefined, 'modal managed-cloud-dialog'); dialog.id = 'managed-cloud-dialog';
    const form = node('form', undefined, 'managed-cloud-form'); form.id = 'managed-cloud-form';
    const title = node('h2', '新增业务云函数'); title.id = 'managed-cloud-heading'; form.append(title, node('p', '授权防护由一键接入自动生成，无需在这里填写公式。这里仅配置你自己的业务计算。', 'field-hint'));
    const field = (label, id, tag = 'input') => { const wrap = node('label', label); const control = node(tag); control.id = id; if (tag === 'input') control.type = 'text'; wrap.append(control); form.append(wrap); return control; };
    field('所属应用', 'managed-cloud-app', 'select'); const titleInput = field('功能名称', 'managed-cloud-title'); titleInput.required = true; titleInput.maxLength = 64; titleInput.placeholder = '例如：订单金额计算';
    const desc = field('说明（可选）', 'managed-cloud-desc'); desc.maxLength = 200;
    const type = field('功能模板', 'managed-cloud-type', 'select'); type.append(new Option('自定义业务计算', 'calculate'), new Option('返回 JSON 数据', 'json'), new Option('动态数据规则（高级）', 'rules'));
    const expression = field('计算公式', 'managed-cloud-expression'); expression.value = 'price * quantity'; expression.placeholder = 'price * quantity';
    const key = field('返回结果字段名', 'managed-cloud-key'); key.value = 'total'; key.maxLength = 64;
    const formulaHelp = node('p', '例如：price * quantity。测试参数填 {"price":12.5,"quantity":2}，返回 {"total":25}。支持 + - * / %、括号、min/max/abs/round。', 'field-hint'); formulaHelp.id = 'managed-cloud-formula-help'; form.append(formulaHelp);
    const value = field('返回内容（JSON）', 'managed-cloud-value', 'textarea'); value.rows = 7; value.spellcheck = false; value.className = 'mono'; value.value = '{\n  "message": "欢迎使用"\n}';
    const ruleHelp = node('p', '动态字段示例：{"device":{"$context":"device_id"},"value":{"$arg":"value"}}。$context 来自服务器核对后的授权身份；不要写 PHP 或 Objective-C。', 'field-hint'); ruleHelp.id = 'managed-cloud-rule-help'; form.append(ruleHelp);
    const defaults = field('默认调用参数（接入时自动带入）', 'managed-cloud-default-args', 'textarea'); defaults.rows = 3; defaults.spellcheck = false; defaults.className = 'mono'; defaults.value = '{\"price\":12.5,\"quantity\":2}'; form.append(node('p', '这里只保存你确定的实际输入。公式示例中的价格和数量请按业务修改；每次变化的输入需由原业务事件提供，不能用固定示例代替。无参数时填写 {}。', 'field-hint'));
    for (const [id, text, checked] of [['managed-cloud-enabled', '保存后允许当前应用调用', true], ['managed-cloud-free', '免费授权设备也可调用（仍须有效授权）', false]]) { const label = node('label', undefined, 'managed-cloud-check'); const input = node('input'); input.type = 'checkbox'; input.id = id; input.checked = checked; label.append(input, node('span', text)); form.append(label); }
    const error = node('p', undefined, 'inline-message error'); error.id = 'managed-cloud-error'; error.hidden = true; error.setAttribute('role', 'alert'); form.append(error);
    const actions = node('div', undefined, 'managed-cloud-actions'); const cancel = node('button', '取消', 'button secondary'); cancel.type = 'button'; cancel.addEventListener('click', () => dialog.close()); const save = node('button', '保存并去测试', 'button primary'); save.type = 'submit'; actions.append(cancel, save); form.append(actions); dialog.append(form); document.body.append(dialog);
    type.addEventListener('change', updateManagedTemplate);
    dialog.addEventListener('cancel', event => { if (form.getAttribute('aria-busy') === 'true') event.preventDefault(); });
    form.addEventListener('submit', saveManagedFunction);
    updateManagedTemplate();
  }
  function updateManagedTemplate() {
    const type = $('managed-cloud-type').value, formula = type === 'calculate';
    for (const id of ['managed-cloud-expression', 'managed-cloud-key']) $(id).parentNode.hidden = !formula;
    $('managed-cloud-formula-help').hidden = !formula; $('managed-cloud-value').parentNode.hidden = formula; $('managed-cloud-rule-help').hidden = type !== 'rules';
    $('managed-cloud-expression').required = formula; $('managed-cloud-key').required = formula;
  }
  async function openManagedFunction(item = null) {
    managedCloudUI(); if (item && item.auto_authorization) { toast('专属授权云函数由系统自动维护，无需填写代码。可在状态页启用或停用。'); return; } const request = ++managedFunctionRequest; managedFunctionEditing = null;
    const app = $('managed-cloud-app'); app.replaceChildren(...state.apps.map(a => new Option(`${a.name} · ${a.code}`, String(a.id))));
    if (!state.apps.length) { toast('请先创建应用。', true); return; }
    $('managed-cloud-heading').textContent = item ? '编辑业务云函数' : '新增业务云函数'; $('managed-cloud-title').value = ''; $('managed-cloud-desc').value = ''; app.disabled = !!item;
    $('managed-cloud-type').value = 'calculate'; $('managed-cloud-expression').value = 'price * quantity'; $('managed-cloud-key').value = 'total'; $('managed-cloud-value').value = '{\n  "message": "欢迎使用"\n}'; $('managed-cloud-default-args').value = '{\"price\":12.5,\"quantity\":2}'; $('managed-cloud-enabled').checked = true; $('managed-cloud-free').checked = false; message('managed-cloud-error', '');
    if (item) {
      try {
        const data = await api('cloud_function_definition', undefined, { app_id: item.app_id, function: item.name });
        if (request !== managedFunctionRequest) return;
        if (data.editable === false || data.auto_authorization) { toast('专属授权云函数由系统自动维护，无需手动编辑。'); return; }
        managedFunctionEditing = data; app.value = String(data.app_id); $('managed-cloud-title').value = data.title; $('managed-cloud-desc').value = data.description || '';
        const definition = data.definition; $('managed-cloud-default-args').value = JSON.stringify(definition.default_args ?? {}, null, 2); $('managed-cloud-type').value = definition.type;
        if (definition.type === 'calculate') { $('managed-cloud-expression').value = definition.expression; $('managed-cloud-key').value = definition.output_key; } else $('managed-cloud-value').value = JSON.stringify(definition.value, null, 2);
        $('managed-cloud-enabled').checked = data.enabled; $('managed-cloud-free').checked = data.allow_free;
      } catch (error) { if (request === managedFunctionRequest) toast(error.message, true); return; }
    }
    updateManagedTemplate(); $('managed-cloud-dialog').showModal(); $('managed-cloud-title').focus();
  }
  async function saveManagedFunction(event) {
    event.preventDefault(); const form = $('managed-cloud-form'); if (form.getAttribute('aria-busy') === 'true') return; message('managed-cloud-error', '');
    let definition; const type = $('managed-cloud-type').value;
    try { definition = type === 'calculate' ? { type, expression: $('managed-cloud-expression').value.trim(), output_key: $('managed-cloud-key').value.trim() } : { type, value: JSON.parse($('managed-cloud-value').value) }; } catch (_) { message('managed-cloud-error', '返回内容不是有效 JSON，请检查逗号和引号。'); return; }
    try { definition.default_args = JSON.parse($('managed-cloud-default-args').value || '{}'); if (definition.default_args === null || typeof definition.default_args !== 'object') throw new Error(); } catch (_) { message('managed-cloud-error', '默认调用参数须为 JSON 对象或数组。'); return; }
    const input = { app_id: $('managed-cloud-app').value, title: $('managed-cloud-title').value.trim(), description: $('managed-cloud-desc').value.trim(), definition, enabled: $('managed-cloud-enabled').checked, allow_free: $('managed-cloud-free').checked };
    if (managedFunctionEditing) Object.assign(input, { function: managedFunctionEditing.name || managedFunctionEditing.function, expected_revision: managedFunctionEditing.revision });
    setFormBusy(form, true);
    try {
      const data = await api('cloud_function_definition_save', input); $('managed-cloud-dialog').close();
      await loadFunctions(); switchView('function-edit', true, data.name || data.function); $('function-test-app').value = input.app_id;
      if (type === 'calculate' && definition.expression === 'price * quantity') $('function-test-args').value = '{"price":12.5,"quantity":2}';
      toast('云函数已保存，可直接测试或生成接入包。');
    } catch (error) { message('managed-cloud-error', error.message); }
    finally { setFormBusy(form, false); }
  }
  async function managedFunctionLifecycle(item, operation, button) {
    if (!button.dataset.armed) { button.dataset.armed = '1'; button.textContent = operation === 'delete' ? '确认删除' : '确认恢复'; setTimeout(() => { if (button.isConnected) { delete button.dataset.armed; button.textContent = operation === 'delete' ? '删除' : '恢复'; } }, 4000); return; }
    button.disabled = true;
    try { await api(operation === 'delete' ? 'cloud_function_definition_remove' : `cloud_function_definition_${operation}`, { app_id: item.app_id, function: item.name, expected_revision: item.revision }); toast(operation === 'delete' ? '已删除，可在已删除列表恢复。' : '已恢复，仍为停用，请进入状态页手动启用。'); await loadFunctions(); } catch (error) { toast(error.message, true); button.disabled = false; }
  }
  async function loadFunctions() {
    managedCloudUI(); const request = ++state.requests.functions;
    if (state.view === 'functions') tableNotice('functions-body', 5, '正在加载云函数…');
    const data = await api('cloud_functions'); if (request !== state.requests.functions) return;
    state.functions = Array.isArray(data.items) ? data.items : [];
    if (state.view === 'functions') renderFunctions(); if (state.view === 'function-edit') renderFunctionEdit();
  }
  function renderFunctions() {
    const deleted = $('managed-cloud-filter').value === 'deleted', items = state.functions.filter(item => !!item.deleted === deleted);
    $('functions-count').textContent = `共 ${items.length} 个${deleted ? '已删除' : ''}函数`;
    if (!items.length) { tableNotice('functions-body', 5, deleted ? '没有已删除的云函数。' : '没有业务云函数。授权防护请到一键接入自动生成；需要业务计算时再新增。'); return; }
    fillRows('functions-body', items.map(item => {
      const row = node('tr'); const title = cell(row); title.append(node('strong', item.title || item.name), node('span', item.name, 'cell-subtitle mono'), node('span', item.missing ? '旧函数文件已移除' : (item.description || (item.kind === 'managed' ? '后台管理 · 应用专属' : '已有服务函数')), 'cell-subtitle'));
      const bindings = Array.isArray(item.bindings) ? item.bindings : [], open = bindings.filter(binding => binding.enabled);
      title.append(badge(item.deleted ? 'deleted' : open.length ? 'active' : 'disabled', item.deleted ? '已删除（可恢复）' : open.length ? '已启用' : '已停用'));
      cell(row, open.length ? open.map(binding => binding.app_name || binding.app_id).join('、') : (item.app_name || '未开放'), open.length ? '' : 'muted');
      cell(row, `${bindings.reduce((sum, b) => sum + b.call_count, 0)} / ${bindings.reduce((sum, b) => sum + b.error_count, 0)}`); cell(row, item.updated_at ? formatTime(item.updated_at) : '—', 'muted');
      const controls = node('div', undefined, 'row-actions');
      if (!deleted) { const config = node('button', item.auto_authorization ? '状态与调用记录' : (item.kind === 'managed' ? '配置与测试' : '开放与测试'), 'row-action'); config.type = 'button'; config.addEventListener('click', () => switchView('function-edit', true, item.name)); controls.append(config); }
      if (item.kind === 'managed') { if (!deleted && !item.auto_authorization) { const edit = node('button', '编辑', 'row-action'); edit.type = 'button'; edit.addEventListener('click', () => openManagedFunction(item)); controls.append(edit); } const action = node('button', deleted ? '恢复' : '删除', 'row-action'); action.type = 'button'; action.addEventListener('click', () => managedFunctionLifecycle(item, deleted ? 'restore' : 'delete', action)); controls.append(action); }
      cell(row, undefined, 'align-right').append(controls); return row;
    }));
  }

  function prepareFunctionEdit(name) {
    managedCloudUI(); $('managed-cloud-edit').hidden = true; $('function-title').textContent = name;
    $('function-desc').textContent = '正在加载…';
    $('function-test-result').hidden = true; $('function-test-meta').textContent = ''; message('function-test-error', '');
    const select = $('function-test-app'); const previous = select.value;
    select.replaceChildren(...state.apps.map((app) => new Option(app.name, String(app.id))));
    if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
    const snippet = $('function-snippet');
    const heading = snippet.parentNode && snippet.parentNode.querySelector('.eyebrow');
    if (heading) heading.textContent = '手动 API 示例（可选）';
    let guide = $('function-snippet-guide');
    if (!guide) { guide = node('p', undefined, 'field-hint'); guide.id = 'function-snippet-guide'; snippet.before(guide); }
    guide.textContent = '推荐点击本页顶部“为此函数生成接入代码”，获取随机客户端入口、辅助判断和配套 SDK 的完整包。下面仅说明手动 API 用法，不是随机接入包。';
    snippet.textContent = [
      '#import "RootLicenseAPI.h"', '#include <stddef.h>', '',
      `static void on_${name}(const char *resultJSON, const char *errorMessage, void *context);`, '',
      '// 在按钮或业务事件中调用下面的函数；它返回请求编号，结果稍后从回调取得。',
      `static RootLicenseRequestID call_${name}(void) {`,
      `    return RootLicenseCallFunction("${name}", "{}", on_${name}, NULL);`, '}', '',
      `static void on_${name}(const char *resultJSON,`, '        const char *errorMessage, void *context) {',
      '    (void)context;',
      '    if (errorMessage) { /* 失败：未授权、函数拒绝或网络错误 */ return; }',
      '    /* resultJSON：函数返回值，已验证服务器签名；在此按业务使用结果。 */',
      '    (void)resultJSON;', '}'
    ].join('\n');
  }

  function renderFunctionEdit() {
    const item = state.functions.find((entry) => entry.name === state.viewArg);
    if (!item || item.deleted) { $('function-desc').textContent = '云函数不存在或已删除。'; tableNotice('function-bindings', 5, '函数不存在。'); return; }
    const automatic = item.auto_authorization === true;
    $('function-title').textContent = item.title || item.name; $('managed-cloud-edit').hidden = item.kind !== 'managed' || automatic;
    $('function-test-run').disabled = automatic; $('function-test-args').disabled = automatic; $('function-test-app').disabled = automatic;
    $('function-test-meta').textContent = automatic ? '由 SDK 在授权后自动调用并续期；这里查看调用状态，无需手动测试或填写代码。' : '';
    $('function-snippet').hidden = automatic;
    if (automatic) $('function-snippet-guide').textContent = '在一键接入保留自动授权选项，下载完整包后即可使用。此函数由系统维护，可启停或删除；停用后客户端将无法取得必需授权结果。';
    $('function-desc').textContent = automatic ? '系统自动生成的应用专属授权函数，由 SDK 自动调用，无需配置公式或 PHP。' : item.missing ? '旧函数文件已移除，请关闭所有应用的调用。' : (item.description || (item.kind === 'managed' ? '应用专属云函数，可在后台直接编辑。' : '已有服务函数，可开放给应用和测试。'));
    const testApps = state.apps.filter(app => item.kind !== 'managed' || String(app.id) === String(item.app_id));
    const previousTest = $('function-test-app').value; $('function-test-app').replaceChildren(...testApps.map(app => new Option(app.name, String(app.id))));
    if (testApps.some(app => String(app.id) === previousTest)) $('function-test-app').value = previousTest;
    if (!state.apps.length) { tableNotice('function-bindings', 5, '还没有应用，请先创建应用。'); return; }
    fillRows('function-bindings', testApps.map((app) => {
      const binding = item.bindings.find((entry) => entry.app_id === String(app.id)) || { enabled: false, allow_free: false, call_count: 0, error_count: 0, last_called_at: null };
      const row = node('tr');
      const name = cell(row); name.append(node('strong', app.name), node('span', `代号 ${app.code}`, 'cell-subtitle'));
      const inputs = {};
      ['enabled', 'allow_free'].forEach((field) => {
        const wrap = node('label', undefined, 'switch'); const input = node('input'); input.type = 'checkbox'; input.checked = !!binding[field];
        input.setAttribute('aria-label', `${app.name} ${field === 'enabled' ? '允许调用' : '免费模式也可调用'}`);
        input.disabled = item.missing && !binding[field];
        input.addEventListener('change', () => saveFunctionBinding(app, item.name, inputs));
        wrap.append(input, node('span', undefined, 'switch-track')); cell(row).append(wrap); inputs[field] = input;
      });
      cell(row, `${binding.call_count.toLocaleString('zh-CN')} / ${binding.error_count.toLocaleString('zh-CN')}`);
      cell(row, binding.last_called_at ? formatTime(binding.last_called_at) : '—', 'muted');
      return row;
    }));
  }

  async function saveFunctionBinding(app, name, inputs) {
    Object.values(inputs).forEach((input) => { input.disabled = true; });
    try {
      await api('cloud_function_save', { app_id: String(app.id), function: name, enabled: inputs.enabled.checked, allow_free: inputs.allow_free.checked });
      toast(`已更新「${app.name}」的调用设置。`);
    } catch (error) { toast(error.message, true); }
    await loadFunctions();
  }

  $('function-test-run').addEventListener('click', async () => {
    if (state.functions.find(item => item.name === state.viewArg)?.auto_authorization) { toast('此函数由已授权客户端自动调用，无需后台手动运行。'); return; }
    message('function-test-error', '');
    let args;
    try { args = JSON.parse($('function-test-args').value.trim() || '{}'); } catch (_) { message('function-test-error', '参数不是有效的 JSON。'); return; }
    if (args === null || typeof args !== 'object') { message('function-test-error', '参数须为 JSON 对象或数组。'); return; }
    if (!$('function-test-app').value) { message('function-test-error', '请先创建应用。'); return; }
    $('function-test-run').disabled = true; $('function-test-meta').textContent = '运行中…'; $('function-test-result').hidden = true;
    try {
      const data = await api('cloud_function_test', { app_id: $('function-test-app').value, function: state.viewArg, args });
      $('function-test-result').textContent = JSON.stringify(data.result, null, 2);
      $('function-test-result').hidden = false; $('function-test-meta').textContent = `运行成功 · 耗时 ${data.duration_ms} ms`;
    } catch (error) { message('function-test-error', error.message); $('function-test-meta').textContent = ''; }
    finally { $('function-test-run').disabled = false; }
  });

  /* 一键接入：浏览器只做候选分析和 UI；源码改写由中央私有引擎完成。 */
  const IDENT = '[A-Za-z_\\u4e00-\\u9fa5][\\w\\u4e00-\\u9fa5]*';
  const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'return', 'else', 'do', 'sizeof']);
  const integrateChoices = new Map();
  const integrateMappings = new Map();
  const integrateAutoParameters = new Map();
  const integrateManualAutoParameters = new Map();
  let integrateParameters = []; let integrateParametersApp = ''; let integrateLoadSerial = 0;
  let integrateRevision = 0;
  let integrityOverviewSerial = 0; let integrityOverviewNavigation = 0; let integrateFunctionNavigation = 0; let integrateFunctionSerial = 0; let integrateFunctionApp = ''; let integrateFunctions = []; const integrateFunctionManualApps = new Set(); const integrateAutoCloudByApp = new Map(); const integrateAutoCloudInflight = new Map();
  let integrateAutoStatusSerial = 0; let integrateAutoStatusApp = ''; let integrateAutoStatus = null; let integrateAutoStatusError = ''; let integrateAutoStatusLoading = false; let integrateAutoPackage = null; let integrateAutoPrepareState = null;
  let integrateTLSSerial = 0; let integrateTLSApp = ''; let integrateTLSPolicy = null; let integrateTLSCandidate = null; let integrateTLSBusy = false; let integrateTLSReadController = null;
  let integrateIntegritySerial = 0; let integrateIntegrityApp = ''; let integrateIntegrityPolicy = null; let integrateIntegrityBusy = false; let integrateIntegrityRefreshing = false; let integrityCapturePollTimer = 0; const integrateIntegrityApproved = new Set(); const baselinePopupCoordinator = window.RootIntegrityBaselineCoordinator;
  const sourceTools = window.RootIntegrationAnalyzer;
  const integrateFiles = new Map(); let integrateActiveFile = ''; let integratedFiles = []; let integratedSupportFiles = []; let integratedSDKFiles = []; let integratedBuildManifest = null; let integrateBatchIdentity = '';
  let integratedObfuscationEnabled = false; let integratedIntegrityEnabled = false; let integratedGuardFingerprintEnabled = false; let integratedCode = ''; let integratedAppID = ''; let integratedIntegrationID = ''; let pickerTimer;

  function invalidateIntegration() {
    integratedFiles = []; integratedSupportFiles = []; integratedSDKFiles = []; integratedBuildManifest = null; integrationObfuscationCache = null; integratedObfuscationEnabled = false; integrateBatchIdentity = ''; integrateRevision += 1; integratedIntegrityEnabled = false; integratedGuardFingerprintEnabled = false; integratedCode = ''; integratedAppID = ''; integratedIntegrationID = ''; $('integrate-result').hidden = true; renderIntegrationCloudEntry(''); integrateAutoPackage = null; integrateAutoPrepareState = null; renderAutomaticIntegrationStatus();
  }
  function guardReturn(type) {
    if (sourceTools) return sourceTools.cReturn(type, sourceTools.scan($('integrate-input').value).mask, /^(?:mm|cpp|cc|cxx)$/.test(sourceTools.extension(currentIntegrationFilename())));
    const t = type.replace(/\b(static|inline|extern|const|volatile)\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (t === 'void' || t === 'IBAction') return 'return;';
    if (/\*$/.test(t)) return 'return 0;';
    if (['id', 'instancetype', 'Class', 'SEL'].includes(t)) return 'return nil;';
    if (/^(BOOL|bool|_Bool|char|short|int|long|long long|unsigned|signed|float|double|CGFloat|NSInteger|NSUInteger|NSTimeInterval|size_t|ssize_t|uintptr_t|intptr_t|pid_t|kern_return_t|mach_vm_address_t|vm_address_t|u?int(8|16|32|64)_t|(unsigned|signed) (char|short|int|long|long long))$/.test(t)) return 'return 0;';
    return null;
  }

  // 保留所有字符位置：注释、字符串和预处理行用空白替代，再识别函数与括号。
  function scanIntegrationSource(code) {
    if (sourceTools) return sourceTools.scan(code);
    const chars = code.split(''); const literals = []; const attributes = []; const preprocessors = [];
    const blank = (start, end) => { for (let p = start; p < end; p += 1) if (chars[p] !== '\n' && chars[p] !== '\r') chars[p] = ' '; };
    let at = 0;
    while (at < code.length) {
      if (code.slice(at, at + 2) === '//') { const end = code.indexOf('\n', at); blank(at, end < 0 ? code.length : end); at = end < 0 ? code.length : end; continue; }
      if (code.slice(at, at + 2) === '/*') { const end = code.indexOf('*/', at + 2); if (end < 0) throw new Error('代码中有未闭合的注释，请先修正。'); blank(at, end + 2); at = end + 2; continue; }
      const objc = code[at] === '@' && code[at + 1] === '"';
      if (objc || code[at] === '"' || code[at] === "'") {
        const start = at; const quoteAt = at + (objc ? 1 : 0); const quote = code[quoteAt]; at = quoteAt + 1;
        while (at < code.length && code[at] !== quote) { if (code[at] === '\\') at += 2; else at += 1; }
        if (at >= code.length) throw new Error('代码中有未闭合的字符串，请先修正。');
        at += 1;
        if (quote === '"') literals.push({ start, end: at, kind: objc ? 'objc' : 'cstring', raw: code.slice(start, at) });
        blank(start, at); continue;
      }
      at += 1;
    }
    let mask = chars.join('');
    for (const m of mask.matchAll(/^[ \t]*#(?:[^\n]*\\\r?\n)*[^\n]*(?:\n|$)/gm)) { preprocessors.push({ start: m.index, end: m.index + m[0].length }); blank(m.index, m.index + m[0].length); }
    mask = chars.join('');
    for (const m of mask.matchAll(/__attribute__\s*\(/g)) {
      let depth = 0; let end = m.index + m[0].length - 1;
      for (; end < mask.length; end += 1) { if (mask[end] === '(') depth += 1; else if (mask[end] === ')' && --depth === 0) { end += 1; break; } }
      if (depth !== 0) throw new Error('代码中的 __attribute__ 括号未闭合。');
      const raw = mask.slice(m.index, end);
      attributes.push({ start: m.index, end, ctor: /\bconstructor\b/.test(raw) }); blank(m.index, end);
    }
    mask = chars.join('');
    const pairs = new Map(); const depthAt = new Uint32Array(mask.length + 1); const stack = [];
    for (let i = 0; i < mask.length; i += 1) {
      depthAt[i] = stack.length;
      if (mask[i] === '{') stack.push(i);
      else if (mask[i] === '}') { if (!stack.length) throw new Error('代码中有多余的右大括号。'); const open = stack.pop(); pairs.set(open, i); }
    }
    if (stack.length) throw new Error('代码中有未闭合的大括号，请先修正。');
    return { mask, literals, attributes, preprocessors, pairs, depthAt };
  }

  function findFunctions(code, scanned = null) {
    if (integrationIsContextHeader(currentIntegrationFilename())) return [];
    const lex = scanned || scanIntegrationSource(code); const items = []; const mask = lex.mask;
    if (sourceTools && currentIntegrationLanguage() !== 'objc') return sourceTools.functions(code, currentIntegrationLanguage(), lex);
    const cRe = new RegExp('^[ \\t]*((?:(?:static|inline|extern)\\s+)*)([A-Za-z_]\\w*(?:[ \\t]+[A-Za-z_]\\w*)*)([ \\t]+\\**[ \\t]*|[ \\t]*\\*+[ \\t]*)(' + IDENT + ')[ \\t]*\\(([^()]*)\\)\\s*\\{', 'gm');
    for (const m of mask.matchAll(cRe)) {
      const brace = m.index + m[0].length - 1; const name = m[4];
      const type = `${m[2]}${m[3].replace(/\s+/g, '')}`.trim();
      if (lex.depthAt[brace] !== 0 || KEYWORDS.has(name) || KEYWORDS.has(type.split(/\s+/)[0])) continue;
      const attrs = lex.attributes.filter((a) => a.ctor && a.start < brace && (a.start >= m.index || /^\s*$/.test(mask.slice(a.end, m.index))));
      const params = m[5].trim(); const ret = guardReturn(type); const ctor = attrs.length > 0;
      items.push({ key: `c:${name}:${brace}`, kind: 'function', name, label: `${name}()`, start: m.index, brace, end: lex.pairs.get(brace), ret, returnType:type, runnable: ret === 'return;' && (params === '' || params === 'void'), ctor, attrs });
    }
    const impls = [...mask.matchAll(/@implementation\s+([A-Za-z_]\w*)[^\n]*/g)].map((m) => ({ cls: m[1], start: m.index, end: mask.indexOf('@end', m.index + m[0].length) }));
    for (const m of mask.matchAll(/^[ \t]*([-+])[ \t]*\(([^)]*)\)[ \t]*([^{;]*?)\s*\{/gm)) {
      const brace = m.index + m[0].length - 1; if (lex.depthAt[brace] !== 0) continue;
      const owner = impls.find((impl) => impl.start < m.index && impl.end > brace); if (!owner) continue;
      const parts = m[3].match(/(\w+)\s*:/g); const selector = parts ? parts.map((part) => part.replace(/\s+/g, '')).join('') : m[3].trim().split(/\s+/)[0];
      if (!/^[A-Za-z_][\w:]*$/.test(selector)) continue;
      const ret = guardReturn(m[2]); const load = m[1] === '+' && selector === 'load';
      items.push({ key: `m:${m[1]}${owner.cls}:${selector}:${brace}`, kind: 'method', cls: owner.cls, selector, classMethod: m[1] === '+', label: `${m[1]}[${owner.cls} ${selector}]`, start: m.index, brace, end: lex.pairs.get(brace), ret, returnType:m[2], runnable: m[1] === '+' && !selector.includes(':') && ret === 'return;', load,
        selectorStart: m.index + m[0].indexOf(m[3]) + m[3].indexOf(selector) });
    }
    return items.sort((a, b) => a.brace - b.brace);
  }

  function integrationIsNumericLiteral(literal) { return literal?.kind === 'hex' || literal?.kind === 'decimal'; }
  function integrationStrongAddressName(name) {
    const text=String(name||''),words=text.replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2').replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return words.some(word=>/^(?:offsets?|addresses?|addr|rva|va|slide|base|ptr|pointer|imagebase|modulebase)$/.test(word))||/偏移|地址|基址|指针/.test(text);
  }
  function integrationLiterals(code, scanned, functions) {
    if (integrationIsContextHeader(currentIntegrationFilename())) return [];
    if (currentIntegrationLanguage() === 'swift') return sourceTools.numericCandidates(code,'swift',scanned || sourceTools.scan(code),functions);
    const result = []; const lex = scanned || scanIntegrationSource(code); const items = functions || findFunctions(code, lex);
    const append = (literal) => {
      if(literal.kind==='hex' && /[.pP]/.test(lex.mask[literal.end]||'')) return; // A hexadecimal float is one token, never a partial integer.
      if(literal.kind==='decimal' && (/[.eE]/.test(lex.mask[literal.end]||'')||lex.mask[literal.start-1]==='.')) return;
      if (lex.preprocessors.some((p) => p.start <= literal.start && p.end > literal.start)) return;
      const owner = items.find((f) => f.brace < literal.start && f.end > literal.end && f.ret); if (!owner) return;
      const cut = Math.max(lex.mask.lastIndexOf(';', literal.start), owner.brace);
      const prefix = lex.mask.slice(cut + 1, literal.start);
      if (/\b(static|constexpr|consteval|enum|case|typedef|_Static_assert|static_assert)\b/.test(prefix)) return;
      if (/\b(?:sizeof|alignof|_Alignof)\s*\([^)]*$/.test(prefix)) return;
      if (integrationIsNumericLiteral(literal) && (/:\s*$/.test(prefix) || /\b[A-Za-z_]\w*(?:::\w+)*\s*<[^;{}]*$/.test(prefix))) return;
      if (/\bconst\b/.test(prefix) && /^(?:mm|cpp|cc|cxx)$/.test(sourceTools?.extension(currentIntegrationFilename()) || '')) return;
      const localMacros = lex.preprocessors.map(line => /^\s*#\s*define\s+([A-Za-z_]\w*)\s*\(/.exec(code.slice(line.start,line.end))).filter(Boolean).map(match => match[1]);
      if (localMacros.some(name => new RegExp('\\b' + name + '\\s*\\([^;]*$').test(prefix))) return;
      // 格式字符串有编译期检查，且下发内容可能含 %；不把它改成动态格式串。
      if (literal.kind !== 'hex' && (/\b(NSLog|printf|fprintf|sprintf|snprintf|vprintf|vfprintf|vsprintf|vsnprintf|os_log|syslog)\s*\(/.test(prefix) || /\b(stringWithFormat|initWithFormat|appendFormat)\s*:/.test(prefix))) return;
      if (literal.kind === 'cstring' && (/\breturn\b/.test(prefix) || /\[[^\]]*\]\s*=\s*$/.test(prefix))) return;
      // 数组维度和位域要求常量，不能自动换成运行时参数。
      if (integrationIsNumericLiteral(literal) && (/\[[^\]]*$/.test(prefix) || /^\s*:/.test(lex.mask.slice(literal.end)))) return;
      if (currentIntegrationLanguage() !== 'objc' && !integrationIsNumericLiteral(literal)) return;
      if (/\b(?:constexpr|consteval)\b/.test(prefix) || /\b(?:alignas|_Alignas|__attribute__)\s*\([^)]*$/.test(prefix)) return;
      const record={ ...literal, id: `${literal.start}:${literal.end}:${literal.kind}`, owner, line: code.slice(0, literal.start).split('\n').length };
      if(integrationIsNumericLiteral(record)&&sourceTools?.cIntegerContext){try{const effective=sourceTools.cIntegerContext(code,record,currentIntegrationLanguage());record.effectiveType=effective.effectiveType;record.unaryNegative=effective.negative;record.integerBitPattern=effective.bitPattern;record.replaceStart=effective.replaceStart;}catch(_){}}
      result.push(record);
    };
    lex.literals.forEach((literal, i) => {
      const adjacent = [lex.literals[i - 1], lex.literals[i + 1]].some((other) => other && /^\s*$/.test(lex.mask.slice(Math.min(literal.end, other.end), Math.max(literal.start, other.start))));
      if (!adjacent) append(literal);
    });
    const numeric=/\b(?:0[xX][0-9a-fA-F](?:[0-9a-fA-F']*[0-9a-fA-F])?|(?:0|[1-9](?:[0-9']*[0-9])?))(?:[uU](?:[lL]{1,2})?|[lL]{1,2}[uU]?)?\b/g;
    for (const m of lex.mask.matchAll(numeric)) append({ start: m.index, end: m.index + m[0].length, kind: /^0[xX]/.test(m[0])?'hex':'decimal', raw: m[0] });
    return result.sort((a, b) => a.start - b.start);
  }

  function integrationUnsupportedOffsetCandidates(code, scanned, functions) {
    const lex=scanned||scanIntegrationSource(code),items=functions||findFunctions(code,lex),result=[],seen=new Set();
    const number='-?\\s*(?:0[xX][0-9a-fA-F](?:[0-9a-fA-F\'_]*[0-9a-fA-F])?|(?:0|[1-9](?:[0-9\'_]*[0-9])?))(?:[uU](?:[lL]{1,2})?|[lL]{1,2}[uU]?)?';
    const uses=(name,after=0)=>items.filter(item=>{
      const body=lex.mask.slice(Math.max(item.brace+1,after),item.end);return new RegExp('\\b'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b').test(body);
    });
    const add=(name,raw,start,reason,after=0)=>{
      if(!integrationStrongAddressName(name))return;const owners=uses(name,after);if(!owners.length)return;
      const key=start+':'+name;if(seen.has(key))return;seen.add(key);result.push({id:'unsupported:'+key,unsupported:true,reason,line:code.slice(0,start).split('\n').length,raw:String(raw).trim(),label:name,ownerKeys:owners.map(item=>item.key),owners});
    };
    for(const range of lex.preprocessors){const text=code.slice(range.start,range.end),match=new RegExp('^\\s*#\\s*define\\s+([A-Za-z_]\\w*)\\s+(?:\\(\\s*)?('+number+')(?:\\s*\\))?\\s*(?://.*)?$','m').exec(text);if(match)add(match[1],match[2],range.start+match.index,'宏常量不能安全改成运行时参数',range.end);}
    const assignment=new RegExp('\\b([A-Za-z_]\\w*)\\s*=\\s*(?:\\(\\s*)?('+number+')(?:\\s*\\))?\\s*;','g');
    for(const match of lex.mask.matchAll(assignment)){
      const name=match[1],start=match.index,owner=items.find(item=>item.brace<start&&item.end>start),statementStart=Math.max(lex.mask.lastIndexOf(';',start),lex.mask.lastIndexOf('{',start),0),prefix=lex.mask.slice(statementStart,start);
      const compileTime=/\\b(?:static|const|constexpr|consteval)\\b/.test(prefix);if(owner&&!compileTime)continue;
      add(name,match[2],start,owner?'函数内静态/常量偏移不能安全改成运行时参数':'全局地址/偏移不能静默忽略',match.index+match[0].length);
    }
    return result.sort((a,b)=>a.line-b.line);
  }

  function integrationParameterRecord(literal, label, value) {
    const hash = (text) => { let a = 2166136261; let b = 2246822507; for (const c of text) { const n = c.codePointAt(0); a = Math.imul(a ^ n, 16777619); b = Math.imul(b ^ n, 3266489909); } return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0'); };
    const domain = integrationIsNumericLiteral(literal) || /^(?:0x[0-9a-f]+|[0-9]+)$/i.test(value) ? /offset|偏移/i.test(label) ? 'offset' : 'address' : 'value';
    const key = `auto.${domain}.${hash(`${literal.owner.label}|${label}|${literal.kind}|${value}`)}`;
    return { ...literal, key, value, label: label || '参数', selected: true };
  }

  function integrationLiteralText(literal) {
    if (integrationIsNumericLiteral(literal)) {
      const token=sourceTools?.integerToken?sourceTools.integerToken(literal.raw):null;
      const value = token?token.number:BigInt(literal.raw.replace(/[uUlL]+$/, '').replace(/[_']/g,''));
      if (value > 0xffffffffffffffffn) throw new Error('该数值超过 64 位地址范围，不能自动创建。');
      return '0x' + value.toString(16);
    }
    const raw = literal.raw.replace(/^@/, '').slice(1, -1); const bytes = []; const encoder = new TextEncoder();
    const simple = { n: 10, r: 13, t: 9, b: 8, f: 12, v: 11, a: 7, '\\': 92, '"': 34, "'": 39, '?': 63 };
    for (let i = 0; i < raw.length;) {
      if (raw[i] !== '\\') { const point = String.fromCodePoint(raw.codePointAt(i)); bytes.push(...encoder.encode(point)); i += point.length; continue; }
      i += 1; const c = raw[i++]; if (c === '\n') continue; if (c === '\r' && raw[i] === '\n') { i += 1; continue; }
      if (Object.prototype.hasOwnProperty.call(simple, c)) { bytes.push(simple[c]); continue; }
      if (c === 'x') { const m = raw.slice(i).match(/^[0-9a-f]+/i); if (!m || Number.parseInt(m[0], 16) > 255) throw new Error('字符串十六进制转义暂不支持，请使用 UTF-8 文本。'); bytes.push(Number.parseInt(m[0], 16)); i += m[0].length; continue; }
      if (c === 'u' || c === 'U') { const size = c === 'u' ? 4 : 8; const hex = raw.slice(i, i + size); const point = Number.parseInt(hex, 16); if (!new RegExp(`^[0-9a-f]{${size}}$`, 'i').test(hex) || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) throw new Error('字符串 Unicode 转义无效。'); bytes.push(...encoder.encode(String.fromCodePoint(point))); i += size; continue; }
      if (/[0-7]/.test(c || '')) { const m = (c + raw.slice(i)).match(/^[0-7]{1,3}/)[0]; const byte = Number.parseInt(m, 8); if (byte > 255) throw new Error('字符串八进制转义超过字节范围。'); bytes.push(byte); i += m.length - 1; continue; }
      throw new Error('该字符串转义暂不支持，未自动创建参数。');
    }
    if (bytes.includes(0)) throw new Error('包含空字节的字符串不能自动创建云端文本参数。');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes)); }
    catch (_) { throw new Error('该字符串不是有效 UTF-8，不能自动创建云端文本参数。'); }
  }

  function automaticIntegrationParameters(code, candidates = null) {
    if (integrationIsContextHeader(currentIntegrationFilename())) return [];
    const lex = scanIntegrationSource(code); const literals = candidates || integrationLiterals(code, lex);
    const result = [];
    for (const literal of literals) {
      let value;
      if (integrationIsNumericLiteral(literal)) { try { value = sourceTools.integerToken(literal.raw).number.toString(); } catch (_) { continue; } }
      else { const m = literal.raw.match(/^@?"(0[xX][0-9a-fA-F]+)"$/); if (!m) continue; value = m[1]; }
      const cut = Math.max(lex.mask.lastIndexOf(';', literal.start), literal.owner.brace);
      const context = lex.mask.slice(cut + 1, literal.start);
      const assignment = context.match(/([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)\s*:\s*(?:Swift\.)?U?Int(?:8|16|32|64)?\s*=\s*[-+]?\s*$/) || context.match(/([A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)\s*=\s*(?:\([^)]*\)\s*)?[-+]?\s*$/);
      const call = context.match(/([A-Za-z_][\w]*)\s*\([^()]*$/);
      let label = assignment ? assignment[1] : call ? call[1] : '';
      const labelWords = label.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
      if (labelWords.some(word => /^(?:colors?|colours?|rgba?|masks?|flags?|bits?|bitmask)$/.test(word)) || /颜色|掩码|标志/.test(label)) continue;
      if (/(?:<<|>>|[&|^~])\s*$/.test(context)) continue;
      // Offset-table initialization is explicit context: a field name may describe
      // its structure member (proc__p_pid, task__map) without saying "offset".
      // Restrict this extra rule to one field = one hex literal, never flags/math.
      const fieldAssignment = context.match(/((?:[A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*\s*(?:\.|->)\s*)+[A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*)\s*=\s*$/);
      const wordParts = text => String(text||'').replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2').replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/);
      const ownerWords = wordParts(literal.owner.name || literal.owner.selector || '');
      const initializingLayout = ownerWords.some(word=>/^(?:init|initialize|initialise|setup|configure)$/.test(word)) && ownerWords.some(word=>/^(?:offsets?|address(?:es)?|layout)$/.test(word));
      if(fieldAssignment && wordParts(fieldAssignment[1]).some(word=>/^(?:colors?|colours?|rgb|rgba|argb|masks?|flags?|bits?|bitmask)$/.test(word))) continue;
      const layoutField = integrationIsNumericLiteral(literal) && initializingLayout && !!fieldAssignment && !/\b(?:constexpr|consteval)\b/.test(lex.mask.slice(literal.owner.start,literal.owner.brace)) && /^\s*;/.test(lex.mask.slice(literal.end));
      const addressName = integrationStrongAddressName(label);
      const pointerCast = /(?:\(\s*(?:const\s+)?(?:void|[A-Za-z_]\w*(?:::\w+)?)(?:\s+const)?\s*\*+\s*\)|(?:static_cast|reinterpret_cast)\s*<[^<>]+\*+\s*>\s*\()\s*[-+]?\s*$/.test(context);
      const pointerType = (/\b(uintptr_t|intptr_t|mach_vm_address_t|vm_address_t)\b/.test(context) && !!assignment) || pointerCast;
      const addressCall = /\b(?:read(?:pointer|ptr|address|addr|memory)\w*|get(?:pointer|ptr|base)\w*)\s*\([^,;{}]*$/i.test(context);
      const arithmeticOffset = /[+-]\s*$/.test(context) && (/\b(?:[A-Za-z_]\w*(?:base|addr|address|ptr|pointer|rva|slide)[A-Za-z_0-9]*|(?:base|addr|address|ptr|pointer|rva|slide)[A-Za-z_0-9]*)\b|基址|指针|地址/i.test(context) || /\b(?:read\w*|get(?:realoffset|address|addr|ptr|pointer|base)\w*)\s*(?:<[^>]*>)?\s*\(/i.test(context));
      let amount;try{amount=BigInt(value);}catch(_){continue;}
      const unnamedAddress = !!assignment && /\b(?:U?Int(?:32|64)|u?int(?:32|64)(?:_t)?|unsigned\s+long|long\s+long)\b/.test(context) && amount>=0x10000n;
      if (!addressName && !pointerType && !addressCall && !arithmeticOffset && !unnamedAddress && !layoutField) continue;
      if (arithmeticOffset && !label) label = 'pointer_offset';
      if((pointerType||addressCall)&&!label)label='pointer_address';
      if (amount > 0xffffffffffffffffn) continue; value = '0x' + amount.toString(16);
      const effective=sourceTools?.cIntegerContext&&currentIntegrationLanguage()!=='swift'?sourceTools.cIntegerContext(code,literal,currentIntegrationLanguage()):null;
      result.push({ ...integrationParameterRecord(literal, label, value), effectiveType:pointerCast||addressCall?'uintptr_t':effective?.effectiveType||literal.effectiveType, uncertain:!!literal.uncertain || unnamedAddress && !addressName && !pointerType && !addressCall && !arithmeticOffset && !layoutField });
    }
    return result;
  }

  function renderAutomaticParameters() {
    const list = $('integrate-auto-list'); if (!list) return;
    const code = $('integrate-input').value.replace(/\r\n/g, '\n'); let candidates = [], warnings=[];
    try { if (code.trim()) { candidates = automaticIntegrationParameters(code); warnings=integrationUnsupportedOffsetCandidates(code); } } catch (_) {}
    const ids = new Set(candidates.map((c) => c.id));
    for (const id of integrateAutoParameters.keys()) if (!ids.has(id)) integrateAutoParameters.delete(id);
    candidates.forEach((candidate) => { if (!integrateAutoParameters.has(candidate.id)) integrateAutoParameters.set(candidate.id, { ...candidate, selected: !candidate.uncertain && !integrationIsCleanup(candidate.owner) && !integrationIsLifecycle(candidate.owner) && !candidate.owner.ctor && !candidate.owner.load }); });
    const manuallySelected = integrateManualAutoParameters.size + integrateMappings.size;
    $('integrate-auto-status').textContent = candidates.length ? `已识别 ${candidates.length} 处地址或偏移，名称和值已经填好。${warnings.length?`另有 ${warnings.length} 处编译期偏移需先处理。`:''}` : warnings.length ? `发现 ${warnings.length} 处宏、全局或静态偏移；它们不能安全改成运行时参数，已明确列出且不会静默生成。` : manuallySelected ? `已手动勾选 ${manuallySelected} 处，生成时会自动保存或使用选中的已有参数，无需预先添加。` : '未识别到地址或偏移，本次不用云端参数。';
    $('integrate-cloud-actions').hidden = false; // 接入包也需要所属应用，没有云端参数时仍可选择。
    const rows=candidates.map((candidate) => {
      const saved = integrateAutoParameters.get(candidate.id); const row = node('label', undefined, 'integrate-auto-row');
      const check = node('input'); check.type = 'checkbox'; check.checked = saved.selected; check.setAttribute('aria-label', `云端保存第 ${candidate.line} 行 ${candidate.label}`);
      const detail = node('span'); detail.append(node('strong', `${candidate.label} · 第 ${candidate.line} 行`), node('code', candidate.raw), node('small', `${candidate.owner.label} · 自动参数名：${candidate.key}`), node('small', `参数值：${candidate.value}`));
      if (integrationIsCleanup(candidate.owner)) detail.append(node('small', '停止或清理函数：默认不勾选，保留本地值以便授权失效后清理。'));
      if (candidate.uncertain) detail.append(node('small', '按数值与类型识别出的候选，默认不勾选；请确认它确实是地址或偏移。'));
      check.addEventListener('change', () => { saved.selected = check.checked; invalidateIntegration(); }); row.append(check, detail); return row;
    });
    rows.push(...warnings.map(warning=>{const row=node('div',undefined,'integrate-auto-row'),detail=node('span');detail.append(node('strong',`${warning.label} · 第 ${warning.line} 行`),node('code',warning.raw),node('small',`${warning.reason}；请把它改为所选业务函数内的普通局部地址/偏移后再生成。`));row.append(detail);return row;}));
    list.replaceChildren(...rows);
  }

  async function readIntegrationParameters(appID, status = '') {
    const all = []; let page = 1; let pages = 1;
    do {
      const data = await api('remote_values', undefined, { app_id: appID, status, page });
      if (!Array.isArray(data.items)) throw new Error('参数列表格式无效，请刷新重试。');
      pages = Math.max(1, Math.ceil(Number(data.total || 0) / (Number(data.page_size) || 20)));
      if (pages > 100) throw new Error('参数列表超过读取上限，请减少参数后重试。');
      all.push(...data.items); page += 1;
    } while (page <= pages);
    return all.filter((item) => String(item.app_id) === String(appID));
  }

  async function saveAutomaticParameters(revision, selectedOverride = null) {
    const selected = selectedOverride || [...integrateAutoParameters.values(), ...integrateManualAutoParameters.values()].filter((item) => item.selected);
    if (!selected.length) return;
    const appID = $('integrate-cloud-app').value;
    if (!appID) throw new Error('已选择云端参数，请先选择它们所属的应用；也可以取消勾选，本次只加验证。');
    const ensureCurrent = () => { if (revision !== integrateRevision || appID !== $('integrate-cloud-app').value) throw new Error('接入设置已改变，本次未生成代码。请重新点击生成。'); };
    ensureCurrent(); const existing = await readIntegrationParameters(appID); ensureCurrent();
    const byKey = new Map(existing.map((item) => [item.key, item])); const unique = new Map(selected.map((item) => [item.key, item]));
    // 先检查全部冲突，再保存新项；任何已有不同值都不覆盖。
    for (const item of unique.values()) {
      const found = byKey.get(item.key); if (!found) continue;
      if (found.value_type !== 'text' || String(found.value) !== item.value) throw new Error(`自动参数名 ${item.key} 已有不同值，未覆盖。请先在云端参数中检查该名称。`);
      if (!enabled(found.enabled) || found.deleted_at) throw new Error(`参数 ${item.key} 已停用或删除，请先恢复启用后再生成。`);
    }
    let saved = 0;
    try {
      for (const item of unique.values()) {
        ensureCurrent(); if (byKey.has(item.key)) continue;
        await api('remote_value_save', { app_id: String(appID), key: item.key, value_type: 'text', value: item.value, enabled: true, requires_auth: true });
        saved += 1; ensureCurrent(); byKey.set(item.key, { app_id: appID, key: item.key, value_type: 'text', value: item.value, enabled: true, deleted_at: null });
      }
    } catch (error) { throw new Error(`${error.message}${saved ? ` 已保存 ${saved} 项，其余未完成；再次生成会复用同值参数，不会重复新建。` : ''}`); }
    integrateParameters = Array.from(byKey.values()).filter((item) => enabled(item.enabled) && !item.deleted_at); integrateParametersApp = appID;
  }

  // 按单词判断清理用途，避免把 Stopwatch / Desktop / Closet 当成 stop / close。
  function integrationIsCleanup(item) {
    const qualified = String(item.name || item.selector || item.label || '');
    const leaf = qualified.split(/::|\./).pop() || qualified;
    const name = item.kind === 'method' ? leaf.split(':')[0] : leaf;
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const verbs = new Set(['stop', 'cleanup', 'destroy', 'dealloc', 'deinit', 'teardown', 'shutdown', 'dispose', 'exit', 'close', 'cancel', 'revoke']);
    const phrase = index => (words[index] === 'clean' && words[index + 1] === 'up') || (words[index] === 'tear' && words[index + 1] === 'down') || (words[index] === 'shut' && words[index + 1] === 'down');
    const at = index => verbs.has(words[index]) || phrase(index);
    const prefix = ['on', 'handle', 'did', 'will'].includes(words[0]) ? 1 : 0;
    if (at(prefix) || /^(?:停止|清理|退出|关闭)/.test(name)) return true;
    // Explicit snake-case library prefixes are common (krw_deinit, foo_stop).
    // Reading a stop/close field remains a data operation, never a cleanup entry.
    if (!name.includes('_') || /^(?:read|get|fetch|lookup|query|is|has|can|should|check|parse|decode|encode|load|save|store|write|set|copy|find|resolve|calculate|compute)$/.test(words[0] || '')) return false;
    return verbs.has(words[words.length - 1]) || (words.length > 1 && phrase(words.length - 2));
  }

  function integrationHasPermanentLoop(item, lex) {
    const body = lex.mask.slice(item.brace + 1, item.end);
    for (const match of body.matchAll(/\b(?:while\s*\(\s*(?:true|YES|1)\s*\)|for\s*\(\s*;\s*;\s*\))/g)) {
      const at = item.brace + 1 + match.index;
      // 嵌套 block/lambda 的执行线程由业务决定，不能仅凭内容当作主线程死循环。
      const closure = [...lex.pairs].some(([open, close]) => open > item.brace && open < at && close > at && /(?:\^\s*(?:\([^{}]*\))?|\[[^\]\n]*\]\s*(?:\([^{}]*\))?\s*(?:mutable\s*)?(?:->[^{}]*)?)\s*$/.test(lex.mask.slice(Math.max(item.brace + 1, open - 300), open)));
      if (closure) continue;
      let start = at + match[0].length; while (/\s/.test(lex.mask[start] || '') && start < item.end) start++;
      const end = lex.mask[start] === '{' ? lex.pairs.get(start) : lex.mask.indexOf(';', start);
      const loopBody = lex.mask.slice(start, end === undefined || end < 0 ? item.end : end + 1);
      if (!/\b(?:break|return|goto)\b/.test(loopBody)) return true;
    }
    return false;
  }

  // UIKit / Foundation 会在固定时机调用这些入口；提前 return 会破坏初始化或生命周期。
  // 只保护开发者自己的业务方法，不自动给系统回调改名或插入返回值。
  function integrationIsLifecycle(item) {
    if (item.kind !== 'method' || item.load) return false;
    const selector = String(item.selector || '');
    return /^(?:init(?:With[A-Z][\w:]*)?|dealloc|loadView|viewDidLoad|viewWillAppear:|viewDidAppear:|viewWillDisappear:|viewDidDisappear:|viewDidLayoutSubviews|viewWillLayoutSubviews|didReceiveMemoryWarning|application:[\w:]+|scene:[\w:]+|URLSession:[\w:]+|observeValueForKeyPath:[\w:]+)$/.test(selector);
  }

  function integrationModeAdvice(item, choice) {
    const name = String(item.name || item.selector || item.label || '');
    const cleanup = integrationIsCleanup(item);
    const drawing = /(?:esp|draw|render|displayLink|onFrame|updateFrame|drawFrame|绘图|绘制|每帧)/i.test(name);
    if (integrationIsLifecycle(item)) return '这是系统初始化或生命周期回调，保持“不改”；请把需要授权的业务放进单独方法，再保护那个业务方法。';
    if (item.ctor || item.load) return choice === 'run' ? '已明确选择延后初始化。原 constructor / +load 不再在装载时执行，将在授权成功后启动一次。' : '自动初始化入口默认保持原时机；仅当整段初始化需要等待授权时，明确选择“验证成功后自动运行”。';
    if (cleanup) return choice ? '停止或清理函数不能加阻断：请选“不改”，并取消这个函数的全部云端参数勾选。' : '建议保持“不改”，且不要勾选此函数的云端参数；授权失效后仍须能停止和清理。';
    if (drawing) return choice === 'run' ? '这是绘图或每帧功能时，请选“加验证判断”；自动运行没有当前画面或绘图上下文。' : choice === 'guard' ? '由原来的按钮或绘图循环调用，每次调用先检查授权；这里不会额外启动一次。' : '这是界面绘制或每帧功能时，建议选“加验证判断”，保留原来的调用时机。';
    if (choice === 'run') return '授权通过后调用一次，适合打开主页、启动或初始化；恢复授权后可能再次调用。';
    if (choice === 'guard-value-init') return '授权失效时使用 C++ 值初始化返回；输出包自动安装时须用实际工程编译确认该类型允许默认构造。';
    if (choice === 'guard') return '每次被调用时先检查授权；仍由原来的按钮或其他代码调用。';
    return '打开主页、一次性初始化：选“自动运行”。按钮触发的实际功能：选“加验证判断”。';
  }

  function renderFunctionPicker() {
    invalidateIntegration();
    const code = $('integrate-input').value.replace(/\r\n/g, '\n'); let items = [];
    if(integrationIsContextHeader(currentIntegrationFilename())){integrateChoices.clear();integrateMappings.clear();integrateAutoParameters.clear();integrateManualAutoParameters.clear();$('integrate-functions').replaceChildren(node('p','声明依赖：仅用于识别声明、公开接口和 objc_direct；原文保留，不对头文件添加验证。请同时加入业务实现文件并选择有效函数。','picker-empty'));renderAutomaticParameters();renderIntegrationLiterals();return;}
    try { if (code.trim()) items = findFunctions(code); }
    catch (error) { $('integrate-functions').replaceChildren(node('p', error.message, 'picker-empty')); renderAutomaticParameters(); renderIntegrationLiterals(); return; }
    if (!items.length) $('integrate-functions').replaceChildren(node('p', code.trim() ? '没有找到支持的函数定义。支持 Objective-C 方法、普通 C / C++ 函数和 Swift func；请保留完整定义。复杂模板、闭包、特殊返回类型会保留原文并提示。' : '先在上面粘贴代码。', 'picker-empty'));
    else $('integrate-functions').replaceChildren(...items.map((item) => {
      const row = node('div', undefined, 'function-row'); const title = node('div', undefined, 'function-name');
      title.append(node('code', item.label), node('small', `第 ${code.slice(0, item.start).split('\n').length} 行 · ${item.kind === 'function' ? '函数' : item.classMethod ? '类方法' : '实例方法'}`)); row.append(title);
      const select = node('select'); select.setAttribute('aria-label', `${item.label} 的处理方式`); select.append(new Option('不改', ''));
      const automatic = item.ctor || item.load; const lifecycle = integrationIsLifecycle(item);
      if (!automatic) { const guard = new Option(lifecycle ? '系统回调保持不改' : item.ret ? '加验证判断' : '无法安全返回：' + (item.returnType || '未知类型'), 'guard'); guard.disabled = lifecycle || !item.ret; select.append(guard); if(item.valueInitPolicy&&!lifecycle)select.append(new Option('加验证：拒绝时返回默认构造值（须支持默认构造）','guard-value-init')); }
      if (item.runnable && !lifecycle) select.append(new Option('验证成功后自动运行', 'run'));
      select.value = integrateChoices.get(item.key) || '';
      if (!select.selectedOptions.length || select.selectedOptions[0].disabled) select.value = '';
      const choiceBox = node('div', undefined, 'function-choice');
      const hint = node('p', integrationModeAdvice(item, select.value), 'function-choice-hint'); hint.setAttribute('aria-live', 'polite');
      select.addEventListener('change', () => { if (select.value) integrateChoices.set(item.key, select.value); else integrateChoices.delete(item.key); hint.textContent = integrationModeAdvice(item, select.value); autoSelectIntegrationFunction(); invalidateIntegration(); }); choiceBox.append(select, hint); row.append(choiceBox); return row;
    }));
    renderAutomaticParameters(); renderIntegrationLiterals(); autoSelectIntegrationFunction();
  }

  function fillIntegrationApps() {
    const select = $('integrate-cloud-app'); if (!select) return; const previous = select.value;
    select.replaceChildren(new Option('请选择所属应用', ''));
    state.apps.forEach((app) => select.append(new Option(`${app.name} · ${app.id}`, String(app.id))));
    if (state.apps.some((app) => String(app.id) === previous)) select.value = previous;
  }

  function renderIntegrationLiterals() {
    const list = $('integrate-cloud-literals'); if (!list) return;
    let candidates = []; const code = $('integrate-input').value.replace(/\r\n/g, '\n');
    try { if (code.trim()) { const auto = new Set(automaticIntegrationParameters(code).map((item) => item.id)); candidates = integrationLiterals(code).filter((item) => !auto.has(item.id) && item.kind !== 'decimal'); } } catch (_) {}
    const candidateIDs = new Set(candidates.map((item) => item.id));
    for (const id of integrateManualAutoParameters.keys()) if (!candidateIDs.has(id)) integrateManualAutoParameters.delete(id);
    for (const id of integrateMappings.keys()) if (!candidateIDs.has(id)) integrateMappings.delete(id);
    if (!candidates.length) { list.replaceChildren(node('p', '粘贴代码后，这里会列出函数内可替换的字符串、十六进制和十进制整数。宏、全局或静态偏移会在上方明确提示，不会静默替换。', 'picker-empty')); return; }
    list.replaceChildren(...candidates.map((candidate) => {
      const row = node('div', undefined, 'integrate-literal-row'); const title = node('label', undefined, 'integrate-literal-title');
      const check = node('input'); check.type = 'checkbox'; check.setAttribute('aria-label', `替换第 ${candidate.line} 行的 ${candidate.raw}`);
      const meta = node('span'); meta.append(node('code', candidate.raw), node('small', `第 ${candidate.line} 行 · ${candidate.owner.label} · ${integrationIsNumericLiteral(candidate) ? '偏移 / 地址' : candidate.kind === 'objc' ? 'Objective-C 字符串' : 'C 字符串'}`)); title.append(check, meta);
      const select = node('select'); select.setAttribute('aria-label', `第 ${candidate.line} 行使用的云端参数`); select.append(new Option('自动新建（值从代码提取）', '__auto__'));
      integrateParameters.forEach((item) => select.append(new Option(`${item.key} · ${item.value_type === 'by_version' ? '按版本区分' : item.value_type === 'json' ? 'JSON' : '固定值'}`, item.key)));
      const chosen = integrateMappings.get(candidate.id); check.checked = !!chosen || integrateManualAutoParameters.has(candidate.id); select.value = chosen || '__auto__'; select.disabled = !check.checked;
      const remember = () => {
        integrateMappings.delete(candidate.id); integrateManualAutoParameters.delete(candidate.id);
        if (check.checked) {
          if (select.value === '__auto__') {
            try { integrateManualAutoParameters.set(candidate.id, integrationParameterRecord(candidate, 'manual_value', integrationLiteralText(candidate))); }
            catch (error) { check.checked = false; message('integrate-error', error.message); }
          } else if (select.value) integrateMappings.set(candidate.id, select.value);
        }
        select.disabled = !check.checked; invalidateIntegration(); renderAutomaticParameters();
      };
      check.addEventListener('change', remember); select.addEventListener('change', remember);
      row.append(title, select); return row;
    }));
  }

  async function loadIntegrationParameters() {
    const appID = $('integrate-cloud-app').value; const serial = ++integrateLoadSerial;
    integrateParameters = []; integrateParametersApp = ''; integrateMappings.clear(); invalidateIntegration(); renderIntegrationLiterals();
    if (!appID) { $('integrate-cloud-status').textContent = '无需预先添加参数。直接勾选，选择所属应用后生成时自动保存；也可选择已有参数。'; return; }
    $('integrate-cloud-status').textContent = '正在加载参数…'; $('integrate-cloud-reload').disabled = true;
    try {
      const all = []; let page = 1; let pages = 1;
      do {
        const data = await api('remote_values', undefined, { app_id: appID, status: 'active', page });
        if (serial !== integrateLoadSerial) return;
        if (!Array.isArray(data.items)) throw new Error('参数列表格式无效，请刷新重试。');
        pages = Math.max(1, Math.ceil(Number(data.total || 0) / (Number(data.page_size) || 20)));
        if (pages > 100) throw new Error('参数列表超过读取上限，请减少参数后重试。');
        all.push(...data.items); page += 1;
      } while (page <= pages);
      integrateParameters = all.filter((item) => String(item.app_id) === appID && enabled(item.enabled) && !item.deleted_at && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(item.key));
      integrateParametersApp = appID;
      $('integrate-cloud-status').textContent = integrateParameters.length ? `已加载 ${integrateParameters.length} 个启用参数。勾选后默认自动新建，也可以从下拉框选择已有参数；只替换勾选的这一处。` : '无需预先添加，勾选后生成时自动保存。';
      renderIntegrationLiterals();
    } catch (error) { if (serial === integrateLoadSerial) $('integrate-cloud-status').textContent = `加载失败：${error.message}`; }
    finally { if (serial === integrateLoadSerial) $('integrate-cloud-reload').disabled = false; }
  }

  function setupIntegrationPanel() {
    const modeGuide = node('div', undefined, 'integrate-mode-guide'); modeGuide.id = 'integrate-mode-guide';
    modeGuide.append(node('strong', '不知道怎么选？按功能用途选：'),
      node('p', '打开主页、一次性初始化 → 验证成功后自动运行。授权通过后会调用一次。'),
      node('p', '按钮触发的功能、界面绘制和定时刷新 → 加验证判断。保留原调用，每次执行前检查授权。'),
      node('p', '停止、清理、退出、关闭功能 → 不改，并取消该函数的云端参数。授权失效后也要能正常清理。'),
      node('p', '绘图和每帧功能依赖当前画面或绘图上下文，请不要选自动运行。这里的提示不会替你更改选项。', 'field-hint'));
    $('integrate-functions').before(modeGuide);

    const details = node('details', undefined, 'integrate-cloud-panel'); details.id = 'integrate-cloud-panel'; details.open = true;
    details.append(node('summary', '云端参数：自动识别地址和偏移'));
    const intro = node('p', '识别到的参数已填好。点击生成时，勾选的参数名称和值保存到所选应用；源码通过当前 HTTPS 会话交给客户服务器，再由端到端加密中央通道交给私有引擎临时处理，密文任务到期自动清理。', 'field-hint');
    const autoStatus = node('p', '未识别到地址或偏移，本次不用云端参数。', 'field-hint'); autoStatus.id = 'integrate-auto-status'; autoStatus.setAttribute('role', 'status');
    const autoList = node('div'); autoList.id = 'integrate-auto-list';
    const actions = node('div', undefined, 'integrate-cloud-actions'); actions.id = 'integrate-cloud-actions'; actions.hidden = false; const app = node('select'); app.id = 'integrate-cloud-app'; app.setAttribute('aria-label', '接入应用'); app.append(new Option('请选择所属应用', ''));
    const reload = node('button', '刷新参数', 'button secondary small'); reload.id = 'integrate-cloud-reload'; reload.type = 'button';
    const add = node('button', '去新增参数', 'button secondary small'); add.type = 'button';
    const status = node('p', '无需预先添加，勾选后生成时自动保存。', 'field-hint'); status.id = 'integrate-cloud-status'; status.setAttribute('role', 'status');
    const list = node('div', undefined, 'integrate-cloud-literals'); list.id = 'integrate-cloud-literals';
    const advanced = node('details', undefined, 'integrate-cloud-advanced'); advanced.id = 'integrate-cloud-advanced'; advanced.append(node('summary', '高级：手动选择其他值和已有参数'), status, list);
    const appScope = node('div', undefined, 'integrate-app-scope'); const appLabel = node('label', '所属应用（授权、云端参数和云函数共用）'); appLabel.setAttribute('for', app.id); appScope.append(appLabel, app); modeGuide.before(appScope);
    actions.append(reload, add); details.append(intro, autoStatus, autoList, actions, advanced); $('integrate-functions').after(details);
    details.addEventListener('toggle', () => { if (details.open) { fillIntegrationApps(); renderAutomaticParameters(); renderIntegrationLiterals(); } });
    advanced.addEventListener('toggle', renderAutomaticParameters);
    app.addEventListener('change', loadIntegrationParameters); reload.addEventListener('click', loadIntegrationParameters);
    app.addEventListener('change', () => { loadAutomaticIntegrationStatus(); loadIntegrationFunctions(); loadIntegrationTLS(); });
    add.addEventListener('click', async () => { const appID = app.value; await switchView('variables'); if (appID) $('variables-app-filter').value = appID; openVariableForm(); if (appID) $('remote-value-app').value = appID; });
    const guide = node('p', '3 步完成：① 粘贴原代码　② 选择应用和要加验证的函数　③ 生成并下载完整接入包。普通地址偏移自动识别；宏、全局或静态偏移会明确提示处理，不会静默放过。', 'quiet-note integrate-quick-guide'); $('integrate-input').before(guide);
    const note = node('p', '请使用本次更新后的授权 SDK。用结果替换原业务文件；同一工程只保留一个主接入入口，两个旧示例无需添加。实例方法保持原来的调用方式。', 'field-hint'); $('integrate-run').before(note);
    const protection=node('label',undefined,'checkbox-label'),enabled=node('input');enabled.type='checkbox';enabled.id='integrate-obfuscate-enabled';enabled.checked=false;protection.append(enabled,node('span','加完验证后，再对业务代码和配套 SDK 混淆加固'));const protectionHint=node('p','勾选后使用本次独立的随机名称、三组 AES 密钥及辅助分支，同步处理私有类、方法和属性，自动识别可安全 C 直调的入口。下载完整接入包时一起处理，包内文件可以配套替换。','field-hint');protectionHint.id='integrate-obfuscate-option-hint';$('integrate-run').before(protection,protectionHint);enabled.addEventListener('change',invalidateIntegration);
    setupIntegrationFunctions(); setupIntegrationTLS(); setupIntegrationIntegrity(); setupIntegrationCloudEntry();
  }

  function setupIntegrationFunctions() {
    const panel = node('section', undefined, 'integrate-cloud-panel integrate-function-panel'); panel.id = 'integrate-function-panel'; panel.setAttribute('aria-labelledby', 'integrate-function-title');
    const step = node('div', undefined, 'step'); const titleBox = node('div'); const title = node('h2', '接入云函数（可选）'); title.id = 'integrate-function-title';
    titleBox.append(title, node('p', '函数在服务器运行；这里生成客户端的调用入口，收到结果后再交给你的功能。')); step.append(node('span', '3', 'step-no'), titleBox); panel.append(step);
    const appHint = node('p', '请先选择上方「所属应用」。', 'field-hint integrate-function-app'); appHint.id = 'integrate-function-app'; panel.append(appHint);
    const autoLabel = node('label', undefined, 'integrate-check-label'); const autoEnable = node('input'); autoEnable.type = 'checkbox'; autoEnable.id = 'integrate-auto-function-enabled'; autoEnable.checked = true; autoLabel.append(autoEnable, node('span', '自动生成并接入专属授权云函数（推荐）'));
    const autoStatus = node('p', undefined, 'field-hint'); autoStatus.id = 'integrate-auto-function-status'; autoStatus.setAttribute('role', 'status');
    const autoDetail = node('div', undefined, 'quiet-note integrate-auto-function-detail'); autoDetail.id = 'integrate-auto-function-detail'; autoDetail.setAttribute('aria-live', 'polite'); autoDetail.style.display = 'block'; autoDetail.style.overflowWrap = 'anywhere';
    const autoState = node('p'); autoState.id = 'integrate-auto-function-state'; const autoName = node('p', undefined, 'mono'); autoName.id = 'integrate-auto-function-name';
    const autoCalls = node('p'); autoCalls.id = 'integrate-auto-function-calls'; const autoPackage = node('p'); autoPackage.id = 'integrate-auto-function-package';
    const autoPrepared = node('p'); autoPrepared.id = 'integrate-auto-function-prepared'; const autoError = node('p', undefined, 'inline-message error'); autoError.id = 'integrate-auto-function-error'; autoError.hidden = true;
    const autoActions = node('div', undefined, 'integrate-function-actions'); const autoReload = node('button', '刷新授权云函数状态', 'button secondary small'); autoReload.type = 'button'; autoReload.id = 'integrate-auto-function-reload';
    const autoManage = node('button', '查看状态与调用记录', 'button secondary small'); autoManage.type = 'button'; autoManage.id = 'integrate-auto-function-manage';
    autoReload.addEventListener('click', loadAutomaticIntegrationStatus); autoManage.addEventListener('click', () => { const id = String($('integrate-cloud-app').value || ''); const item = integrateAutoStatusApp === id && integrateAutoStatus && integrateAutoStatus.item; switchView(item && !item.deleted ? 'function-edit' : 'functions', true, item && !item.deleted ? item.name : null); });
    for (const line of [autoState, autoName, autoCalls, autoPrepared, autoPackage, autoError]) line.style.margin = '6px 0'; autoActions.append(autoReload, autoManage); autoDetail.append(autoState, autoName, autoCalls, autoPrepared, autoPackage, autoError, autoActions); panel.append(autoLabel, autoStatus, autoDetail);
    autoEnable.addEventListener('change', () => { invalidateIntegration(); renderAutomaticIntegrationStatus(); });
    const label = node('label', undefined, 'integrate-check-label'); const enable = node('input'); enable.type = 'checkbox'; enable.id = 'integrate-function-enabled'; enable.checked = false;
    label.append(enable, node('span', '另加自己的业务云函数（可选）'));
    const content = node('div', undefined, 'integrate-function-fields'); content.id = 'integrate-function-fields';
    const selectLabel = node('label', '① 选择额外业务云函数（上方专属授权函数无需在此选择）'); const select = node('select'); select.id = 'integrate-function-select'; select.setAttribute('aria-label', '云函数'); selectLabel.append(select);
    const modeLabel = node('label', '② 调用方式'); const mode = node('select'); mode.id = 'integrate-function-mode'; mode.append(new Option('自动预取并保持短期有效（推荐）', 'prefetch'), new Option('业务事件手动请求（高级）', 'manual')); modeLabel.append(mode); mode.addEventListener('change', invalidateIntegration);
    const argsLabel = node('label', '③ 调用参数（从后台建议带入，可修改）'); const args = node('textarea'); args.id = 'integrate-function-args'; args.value = '{}'; args.rows = 4; args.spellcheck = false; argsLabel.append(args);
    const status = node('p', '请先选择所属应用。', 'field-hint'); status.id = 'integrate-function-status'; status.setAttribute('role', 'status');
    const reload = node('button', '刷新可用函数', 'button secondary small'); reload.type = 'button'; reload.id = 'integrate-function-reload';
    const manage = node('button', '管理云函数', 'button secondary small'); manage.type = 'button'; manage.addEventListener('click', () => switchView('functions'));
    const actions = node('div', undefined, 'integrate-function-actions'); actions.append(reload, manage);
    content.append(selectLabel, modeLabel, argsLabel, node('p', '自动预取：授权后由 SDK 获取并续期，功能入口只检查本地短期结果，不在每帧联网；原按钮与调用时机保留。高级手动模式才需要在业务事件添加调用行。', 'quiet-note'));
    panel.append(label, content, status, actions, node('p', '勾选后只需点击生成：系统会为本次接入包自动创建独立的服务器函数、密钥和随机计算图，无需客户进入云函数页面或填写参数。取消勾选就不加入云函数。生成时不会执行业务云函数；源码只用于本次加密中央引擎任务。', 'field-hint')); $('integrate-run').before(panel);
    enable.addEventListener('change', () => { integrateFunctionManualApps.add(String($('integrate-cloud-app').value || '')); invalidateIntegration(); if (enable.checked) loadIntegrationFunctions(); });
    select.addEventListener('change', () => { integrateFunctionManualApps.add(String($('integrate-cloud-app').value || '')); enable.checked = !!select.value; fillIntegrationFunctionArgs(integrateFunctions.find(item => item.name === select.value)); invalidateIntegration(); }); args.addEventListener('input', () => { integrateFunctionManualApps.add(String($('integrate-cloud-app').value || '')); invalidateIntegration(); }); reload.addEventListener('click', loadIntegrationFunctions);
    for (const view of ['functions', 'function-edit']) {
      const heading = document.querySelector('#view-' + view + ' .page-heading'); if (!heading) continue;
      const open = node('button', view === 'function-edit' ? '为此函数生成接入代码' : '去一键接入云函数', 'button primary'); open.type = 'button'; open.id = 'functions-integrate-' + view;
      open.addEventListener('click', async () => {
        const navigation = ++integrateFunctionNavigation;
        const preferredName = view === 'function-edit' ? String(state.viewArg || '') : '';
        const preferredApp = view === 'function-edit' && $('function-test-app') ? String($('function-test-app').value || '') : '';
        await switchView('integrate'); if (navigation !== integrateFunctionNavigation || state.view !== 'integrate') return; fillIntegrationApps();
        if (preferredApp && state.apps.some(app => String(app.id) === preferredApp)) $('integrate-cloud-app').value = preferredApp;
        const appID = String($('integrate-cloud-app').value || '');
        const loading = [loadIntegrationParameters(), loadAutomaticIntegrationStatus(), loadIntegrationFunctions(), loadIntegrationTLS()]; const metadataRequest = integrateFunctionSerial;
        await Promise.allSettled(loading);
        if (navigation !== integrateFunctionNavigation || state.view !== 'integrate' || String($('integrate-cloud-app').value) !== appID || metadataRequest !== integrateFunctionSerial) return;
        if (preferredName && integrateFunctions.some(item => item.name === preferredName)) { select.value = preferredName; enable.checked = true; fillIntegrationFunctionArgs(integrateFunctions.find(item => item.name === preferredName)); integrateFunctionManualApps.add(appID); invalidateIntegration(); }
        panel.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }); heading.append(open);
    }
  }

  function setupIntegrationCloudEntry() {
    const panel = node('section', undefined, 'integrate-cloud-entry'); panel.id = 'integrate-cloud-entry'; panel.hidden = true;
    panel.append(node('strong', '下一步：把这一行放进需要调用云函数的按钮或事件'));
    const row = node('div', undefined, 'integrate-cloud-entry-row'); const call = node('code'); call.id = 'integrate-cloud-entry-call';
    const copy = node('button', '复制调用这一行', 'button secondary small'); copy.type = 'button'; copy.id = 'integrate-cloud-entry-copy';
    copy.addEventListener('click', () => { if (!integratedCode || $('integrate-result').hidden || panel.hidden || !call.textContent) return; copyText(call.textContent, call, '云函数调用行'); });
    row.append(call, copy); panel.append(row, node('p', '函数在服务器执行，结果稍后返回。搜索生成代码中的【云函数结果处理】，按你的业务使用 result；这一行的返回值是请求编号，不是业务结果。入口已提前声明，可以从同一文件前面的按钮或事件调用。', 'field-hint'));
    $('integrate-result').prepend(panel);
  }

  function renderIntegrationCloudEntry(call) {
    const panel = $('integrate-cloud-entry'); if (!panel) return;
    $('integrate-cloud-entry-call').textContent = call || ''; panel.hidden = !call;
  }

  async function loadIntegrationFunctions() {
    const appID = String($('integrate-cloud-app').value || ''); const serial = ++integrateFunctionSerial;
    const app = state.apps.find(item => String(item.id) === appID); $('integrate-function-app').textContent = app ? `所属应用：${app.name} · ${appID}` : '请先选择上方「所属应用」。';
    const select = $('integrate-function-select'); const sameApp = integrateFunctionApp === appID; const previous = sameApp ? select.value : '';
    if (!sameApp) { $('integrate-function-enabled').checked = false; $('integrate-function-args').value = '{}'; }
    integrateFunctionApp = ''; integrateFunctions = []; select.replaceChildren(new Option('请选择额外业务云函数', '')); select.disabled = true; invalidateIntegration();
    if (!featureAllowed('cloud_functions')) {
      $('integrate-auto-function-enabled').checked = false; $('integrate-function-enabled').checked = false;
      $('integrate-function-status').textContent = '当前版本未开放云函数，请升级正式授权后使用。';
      applyIntegrationFeatureEntitlements(); return;
    }
    if (!appID) { $('integrate-function-status').textContent = '请先选择所属应用。'; return; }
    $('integrate-function-status').textContent = '正在读取此应用开放的函数…'; $('integrate-function-reload').disabled = true;
    try {
      const data = await api('cloud_function_metadata', undefined, { app_id: appID });
      if (serial !== integrateFunctionSerial || String($('integrate-cloud-app').value) !== appID) return;
      if (String(data.app_id) !== appID || data.client_protocol !== 2 || data.client_api_action !== 'call_function' || data.requires_device_proof !== true || !Array.isArray(data.functions)) throw new Error('云函数列表所属应用或协议不匹配。');
      integrateFunctions = data.functions.filter(item => item && item.auto_authorization !== true && /^[a-z][a-z0-9_]{0,63}$/.test(item.name) && item.input_format === 'json' && Number.isInteger(item.max_args_bytes) && item.max_args_bytes > 0 && item.max_args_bytes <= 65536);
      integrateFunctionApp = appID; select.replaceChildren(new Option('请选择额外业务云函数', ''), ...integrateFunctions.map(item => new Option(`${item.title || item.name}${item.description ? ' · ' + item.description : ''}`, item.name)));
      if (integrateFunctions.some(item => item.name === previous)) select.value = previous;
      select.disabled = !integrateFunctions.length;
      $('integrate-function-status').textContent = integrateFunctions.length ? `此应用有 ${integrateFunctions.length} 个已开放的额外业务云函数；专属授权云函数单独显示在上方。唯一匹配时会自动选好；多个不明确时请选择。调用参数按后台建议带入，请核对业务值。` : '此应用没有额外业务云函数，不影响上方的自动授权接入。需要自己的业务计算时再新增。';
      autoSelectIntegrationFunction();
    } catch (error) { if (serial === integrateFunctionSerial) $('integrate-function-status').textContent = '读取失败：' + error.message; }
    finally { if (serial === integrateFunctionSerial) $('integrate-function-reload').disabled = false; }
  }

  function fillIntegrationFunctionArgs(item) {
    if (!item) return;
    const value = item.suggested_args ?? item.default_args;
    if (value === null || typeof value !== 'object') return;
    try { const json = JSON.stringify(value); if (new TextEncoder().encode(json).length <= item.max_args_bytes) $('integrate-function-args').value = JSON.stringify(value, null, 2); } catch (_) { /* 无效建议不覆盖用户输入 */ }
  }

  function autoSelectIntegrationFunction() {
    const appID = String($('integrate-cloud-app')?.value || '');
    if (!appID || integrateFunctionApp !== appID || integrateFunctionManualApps.has(appID)) return;
    const managed = integrateFunctions.filter(item => item.kind === 'managed');
    if (!managed.length) return;
    const normalize = text => String(text || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
    const chosen = findFunctions($('integrate-input').value).filter(item => integrateChoices.has(item.key));
    const names = new Set(chosen.flatMap(item => [normalize(item.name), normalize(item.selector), normalize(item.label)]).filter(Boolean));
    const matches = managed.filter(item => names.has(normalize(item.title)) || names.has(normalize(item.name)));
    const item = matches.length === 1 ? matches[0] : managed.length === 1 ? managed[0] : null;
    if (!item) return;
    const select = $('integrate-function-select');
    const changed = select.value !== item.name || !$('integrate-function-enabled').checked;
    select.value = item.name; $('integrate-function-enabled').checked = true;
    if (changed) { fillIntegrationFunctionArgs(item); invalidateIntegration(); }
    $('integrate-function-status').textContent = `已自动选择「${item.title || item.name}」并带入后台建议参数。客户端只生成异步请求入口；实际业务结果仍须按功能使用，不会更改原按钮或每帧调用时机。`;
  }

  function renderAutomaticIntegrationStatus() {
    if (!$('integrate-auto-function-status')) return;
    if (!featureAllowed('cloud_functions')) {
      $('integrate-auto-function-enabled').checked = false;
      $('integrate-auto-function-status').textContent = '当前版本未开放云函数，请升级正式授权后使用。';
      $('integrate-auto-function-state').textContent = '服务器状态：当前套餐未开放';
      for (const id of ['integrate-auto-function-name', 'integrate-auto-function-calls', 'integrate-auto-function-prepared', 'integrate-auto-function-package', 'integrate-auto-function-error']) { if ($(id)) $(id).hidden = true; }
      $('integrate-auto-function-reload').disabled = true; $('integrate-auto-function-manage').disabled = true;
      return;
    }
    const appID = String($('integrate-cloud-app').value || '');
    const chosen = !!$('integrate-auto-function-enabled').checked;
    const app = state.apps.find(item => String(item.id) === appID);
    const scoped = integrateAutoStatusApp === appID;
    const data = scoped ? integrateAutoStatus : null;
    const item = data && data.item, binding = data && data.binding;
    const busy = scoped && integrateAutoStatusLoading;
    const count = value => value !== null && value !== undefined && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value).toLocaleString('zh-CN') : '—';
    $('integrate-auto-function-status').textContent = !appID ? '请先选择所属应用。' : chosen ? '本次已勾选自动授权接入：点击生成时检查或创建专属函数，SDK 自动调用；无需选择下面的额外业务函数。' : '本次未勾选自动授权接入；服务器现有函数的状态不会改变。';
    const label = !appID ? '尚未选择应用' : busy ? '正在读取服务器状态…' : scoped && integrateAutoStatusError ? '状态查询失败，不能据此判断已停用' : !data ? '尚未检查' : !item ? '尚未创建：点击生成时自动创建' : item.deleted ? '最近的专属函数已删除' : binding && enabled(binding.enabled) ? `已启用${data.count > 1 ? `（共 ${data.count} 个接入包专属函数）` : ''}` : '最近的专属函数已停用';
    const status = item && item.deleted ? 'deleted' : item && binding && enabled(binding.enabled) ? 'active' : 'disabled';
    const stateLine = $('integrate-auto-function-state'); stateLine.replaceChildren(node('strong', app ? `服务器状态 · ${app.name}（${appID}）：` : '服务器状态：'), badge(status, label));
    $('integrate-auto-function-name').textContent = item ? '专属函数：' + item.name : '';
    $('integrate-auto-function-name').hidden = !item;
    const callLine = $('integrate-auto-function-calls'); callLine.hidden = !item;
    if (item) callLine.textContent = `累计调用 ${count(binding && binding.call_count)} 次 / 失败 ${count(binding && binding.error_count)} 次；最近调用：${binding && binding.last_called_at ? formatTime(binding.last_called_at) : binding && Object.prototype.hasOwnProperty.call(binding, 'last_called_at') ? '尚无记录' : '请刷新查询'}。这是服务器调用记录，未运行的新接入包不会立即产生记录。`;
    const prepared = integrateAutoPrepareState && integrateAutoPrepareState.appID === appID ? integrateAutoPrepareState : null;
    $('integrate-auto-function-prepared').textContent = prepared ? prepared.message : '';
    $('integrate-auto-function-prepared').hidden = !prepared;
    const included = integrateAutoPackage && integrateAutoPackage.appID === appID && integrateAutoPackage.revision === integrateRevision && !!integratedCode;
    $('integrate-auto-function-package').textContent = included ? `当前生成包：已接入 ${integrateAutoPackage.name}；包标识 ${integrateAutoPackage.integrationID}。下载完整接入包并重新编译后生效。` : chosen ? '当前生成包：尚未生成。服务器已启用不等于本次代码已经接入。' : '当前生成包：本次不接入自动授权云函数。';
    $('integrate-auto-function-error').textContent = scoped ? integrateAutoStatusError : '';
    $('integrate-auto-function-error').hidden = !scoped || !integrateAutoStatusError;
    $('integrate-auto-function-reload').disabled = !appID || busy;
    $('integrate-auto-function-manage').disabled = !appID || !item;
  }

  async function loadAutomaticIntegrationStatus() {
    const appID = String($('integrate-cloud-app')?.value || ''); const serial = ++integrateAutoStatusSerial;
    integrateAutoStatusApp = appID; integrateAutoStatus = null; integrateAutoStatusError = ''; integrateAutoStatusLoading = !!appID;
    if (integrateAutoPrepareState && integrateAutoPrepareState.appID !== appID) integrateAutoPrepareState = null;
    if (!featureAllowed('cloud_functions')) { integrateAutoStatusLoading = false; renderAutomaticIntegrationStatus(); applyIntegrationFeatureEntitlements(); return; }
    renderAutomaticIntegrationStatus(); if (!appID) return;
    try {
      // Read-only listing includes disabled and deleted definitions; preparing merely to inspect would create a function.
      const data = await api('cloud_functions');
      if (serial !== integrateAutoStatusSerial || String($('integrate-cloud-app').value) !== appID) return;
      if (!Array.isArray(data.items)) throw new Error('服务器返回的云函数列表格式不正确。');
      const items = data.items.filter(item => item && item.auto_authorization === true && String(item.app_id) === appID && /^mcf_[a-f0-9]{32}$/.test(item.name));
      const item = items[0] || null;
      const binding = item && Array.isArray(item.bindings) ? item.bindings.find(entry => String(entry.app_id) === appID) || null : null;
      integrateAutoStatus = { item, binding, count: items.length };
    } catch (error) {
      if (serial === integrateAutoStatusSerial && String($('integrate-cloud-app').value) === appID) integrateAutoStatusError = '无法读取当前状态：' + error.message;
    } finally {
      if (serial === integrateAutoStatusSerial && String($('integrate-cloud-app').value) === appID) { integrateAutoStatusLoading = false; renderAutomaticIntegrationStatus(); }
    }
  }

  function markAutomaticIntegrationIncluded(appID, integrationID) {
    const item = $('integrate-auto-function-enabled')?.checked && integrateAutoCloudByApp.get(String(appID));
    integrateAutoPackage = item && item.integrationID === integrationID ? { appID: String(appID), name: item.name, integrationID, revision: integrateRevision } : null;
    renderAutomaticIntegrationStatus();
  }

  async function prepareAutomaticIntegrationCloud(appID, integrationID, revision) {
    if (!$('integrate-auto-function-enabled')?.checked) return null;
    if (!featureAllowed('cloud_functions')) throw new Error('当前版本未开放云函数，请升级正式授权后使用。');
    if (!appID) throw new Error('请先选择所属应用。');
    if (!/^[a-f0-9]{16}$/.test(integrationID)) throw new Error('本次接入包标识不正确，请重新生成。');
    const requestKey = appID + ':' + integrationID;
    let pending = integrateAutoCloudInflight.get(requestKey);
    if (!pending) {
      pending = api('cloud_function_auto_prepare', { app_id: appID, integration_id: integrationID });
      integrateAutoCloudInflight.set(requestKey, pending);
    }
    integrateAutoPrepareState = { appID, integrationID, message: '正在为本次接入包生成独立的专属授权云函数…' }; renderAutomaticIntegrationStatus();
    try {
      const data = await pending;
      const item = data.function;
      if (String(data.app_id) !== appID || data.integration_id !== integrationID || data.client_protocol !== 2 || data.client_api_action !== 'call_function' || data.requires_device_proof !== true || !item || item.integration_id !== integrationID || item.auto_authorization !== true || item.kind !== 'managed' || !/^mcf_[a-f0-9]{32}$/.test(item.name) || item.enabled !== true || item.allow_free !== true || item.deleted === true || item.input_format !== 'json' || item.default_args === null || typeof item.default_args !== 'object' || Array.isArray(item.default_args) || Object.keys(item.default_args).sort().join(',') !== 'integration_id,package_nonce' || item.default_args.integration_id !== integrationID || !/^[A-Za-z0-9_-]{43}$/.test(String(item.default_args.package_nonce || ''))) throw new Error('接入包专属云函数未就绪、未允许当前授权模式，或包标识不匹配。请在云函数页面检查状态后重试。');
      const json = JSON.stringify(item.default_args);
      if (new TextEncoder().encode(json).length > 65536) throw new Error('专属云函数默认参数过大。');
      const prepared = { name: item.name, json, mode: 'prefetch', integrationID, marker: item.default_args.package_nonce };
      if (revision !== integrateRevision || String($('integrate-cloud-app').value) !== appID || !$('integrate-auto-function-enabled').checked) throw new Error('接入设置已改变，请重新生成。');
      integrateAutoCloudByApp.set(appID, prepared);
      // Preparation just verified this exact function; preserve prior counters only for that same scoped identity.
      const prior = integrateAutoStatusApp === appID && integrateAutoStatus?.item?.name === item.name ? integrateAutoStatus.binding : null;
      integrateAutoStatusSerial += 1; // A read started before preparation cannot overwrite its newly verified status.
      integrateAutoStatusApp = appID; integrateAutoStatusError = ''; integrateAutoStatusLoading = false;
      const previousCount = Number(integrateAutoStatus?.count || 0);
      integrateAutoStatus = { item: { name: item.name, deleted: false }, binding: prior ? { ...prior, enabled: true } : { enabled: true, ...(data.created === true ? { call_count: 0, error_count: 0, last_called_at: null } : {}) }, count: Math.max(1, previousCount + (data.created === true ? 1 : 0)) };
      integrateAutoPrepareState = { appID, integrationID, message: `${data.created === true ? '已新建' : '已复用'}本包独立函数 ${item.name}；包标识 ${integrationID}，服务器已启用。` };
      renderAutomaticIntegrationStatus();
      return prepared;
    } catch (error) {
      if (integrateAutoCloudByApp.get(appID)?.integrationID === integrationID) integrateAutoCloudByApp.delete(appID);
      if (String($('integrate-cloud-app').value) === appID) { integrateAutoPrepareState = { appID, integrationID, message: '无法准备接入包专属授权云函数：' + error.message }; renderAutomaticIntegrationStatus(); }
      throw error;
    } finally { if (integrateAutoCloudInflight.get(requestKey) === pending) integrateAutoCloudInflight.delete(requestKey); }
  }

  function integrationFunctionSelection(appID) {
    if (!$('integrate-function-enabled') || !$('integrate-function-enabled').checked) return null;
    if (!featureAllowed('cloud_functions')) throw new Error('当前版本未开放云函数，请升级正式授权后使用。');
    if (integrateFunctionApp !== appID) throw new Error('云函数列表未就绪或所属应用已变化，请刷新可用函数。');
    const item = integrateFunctions.find(entry => entry.name === $('integrate-function-select').value);
    if (!item) throw new Error('请选择已对当前应用开放的云函数；不需要时取消云函数选项。');
    let args; try { args = JSON.parse($('integrate-function-args').value); } catch (_) { throw new Error('云函数参数不是有效 JSON，请填写对象或数组。'); }
    if (args === null || typeof args !== 'object') throw new Error('云函数参数必须是 JSON 对象或数组。');
    if (Array.isArray(item.required_args)) {
      const missing = item.required_args.filter(name => typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(args, name));
      if (missing.length) throw new Error('云函数缺少必需参数：' + missing.join('、') + '。请在后台填写默认调用参数后刷新，或在这里填写实际业务值。');
    }
    const json = JSON.stringify(args);
    if (new TextEncoder().encode(json).length > item.max_args_bytes) throw new Error(`云函数参数最多 ${item.max_args_bytes} 字节。`);
    const mode = $('integrate-function-mode')?.value === 'manual' ? 'manual' : 'prefetch';
    return { name: item.name, json, mode };
  }

  function setupIntegrationTLS() {
    const panel = node('details', undefined, 'integrate-cloud-panel integrate-tls-panel'); panel.id = 'integrate-tls-panel'; panel.open = true;
    panel.append(node('summary', '服务器证书：首次接入检测并确认一次'));
    const status = node('p', '请先选择所属应用。', 'field-hint'); status.id = 'integrate-tls-status'; status.setAttribute('role', 'status');
    const current = node('p', undefined, 'integrate-tls-value'); current.id = 'integrate-tls-current';
    const candidate = node('p', undefined, 'integrate-tls-value'); candidate.id = 'integrate-tls-candidate';
    const backup = node('p', undefined, 'integrate-tls-value'); backup.id = 'integrate-tls-backup';
    const backupLabel = node('label', '可选：准备换证书时，粘贴新证书或新公钥（PEM）作为备用'); const pem = node('textarea'); pem.id = 'integrate-tls-backup-pem'; pem.rows = 4; pem.spellcheck = false; pem.placeholder = '-----BEGIN PUBLIC KEY----- 或 -----BEGIN CERTIFICATE-----'; backupLabel.append(pem);
    const keepLabel = node('label', undefined, 'integrate-check-label'); const keep = node('input'); keep.type = 'checkbox'; keep.id = 'integrate-tls-keep-previous'; keep.checked = true; keepLabel.append(keep, node('span', '更新当前公钥时，将原公钥保留为备用（最多一个备用）'));
    const removeLabel = node('label', undefined, 'integrate-check-label'); const remove = node('input'); remove.type = 'checkbox'; remove.id = 'integrate-tls-remove-backup'; removeLabel.append(remove, node('span', '移除现有备用公钥'));
    const actions = node('div', undefined, 'integrate-tls-actions'); const probe = node('button', '一键检查并修复', 'button secondary small'); probe.type = 'button'; probe.id = 'integrate-tls-probe'; const save = node('button', '确认保存证书配置', 'button primary small'); save.type = 'button'; save.id = 'integrate-tls-save'; const reload = node('button', '刷新状态', 'button secondary small'); reload.type = 'button'; reload.id = 'integrate-tls-reload'; actions.append(probe, save, reload);
    const review = node('div', undefined, 'integrate-tls-review'); review.id = 'integrate-tls-review'; review.hidden = true;
    const reviewText = node('p'); reviewText.id = 'integrate-tls-review-text'; const confirm = node('button', '批准并保存', 'button primary small'); confirm.type = 'button'; confirm.id = 'integrate-tls-confirm'; const cancel = node('button', '取消', 'button secondary small'); cancel.type = 'button'; cancel.id = 'integrate-tls-cancel'; review.append(reviewText, confirm, cancel);
    const rotation = node('details', undefined, 'integrate-tls-rotation'); rotation.append(node('summary', '准备换证书时：设置备用公钥'), backupLabel, keepLabel, removeLabel);
    panel.append(status, current, backup, candidate, node('p', '检查会验证证书并自动尝试服务器支持的安全探测方式，不修改 PHP 系统设置，也不自动批准新公钥。', 'field-hint'), node('p', '一键检测目前仅支持公网 HTTPS 443 端口，服务器证书须可信且与接口域名或 IP 匹配。', 'field-hint'), rotation, actions, review,
      node('p', '换证书：先把新公钥保存为备用 → 导出完整配置包并让客户端更新 → 再在服务器换证书。仅换证书但沿用同一公钥时，指纹不变。检测不会自动保存；导出不会自动信任新证书。', 'quiet-note'));
    $('integrate-run').before(panel);
    reload.addEventListener('click', loadIntegrationTLS); probe.addEventListener('click', probeIntegrationTLS);
    const cancelReview = () => { review.hidden = true; confirm.onclick = null; };
    [pem, keep, remove].forEach(input => input.addEventListener('input', cancelReview)); cancel.addEventListener('click', cancelReview);
    save.addEventListener('click', () => {
      try {
        const snapshot = integrationTLSSaveInput();
        reviewText.textContent = `将保存应用 ${snapshot.app_id} 的证书公钥。客户端只信任此配置中的当前和备用公钥；请确认检测结果属于你的服务器。保存后需重新导出完整配置包。`;
        review.hidden = false; confirm.onclick = () => saveIntegrationTLS(snapshot);
      } catch (error) { status.textContent = error.message; }
    });
    renderIntegrationTLS();
  }

  function renderIntegrationTLS() {
    if (!$('integrate-tls-probe')) return;
    const appID = String($('integrate-cloud-app').value || ''); const policy = integrateTLSApp === appID ? integrateTLSPolicy : null;
    const ready = !!(policy && policy.enabled && policy.ready);
    $('integrate-tls-current').textContent = policy ? `接口：${policy.origin}\n当前公钥：${policy.current_pin || '未配置'}${policy.certificate_expires_at ? '\n证书到期：' + formatTime(policy.certificate_expires_at) : ''}` : '';
    $('integrate-tls-backup').textContent = policy ? '备用公钥：' + ((policy.backup_pins || []).join('、') || '未配置') : '';
    $('integrate-tls-candidate').textContent = integrateTLSCandidate ? `检测到的候选公钥：${integrateTLSCandidate.spki_sha256}\n证书到期：${formatTime(integrateTLSCandidate.certificate_expires_at)}（尚未批准）` : '';
    $('integrate-tls-probe').disabled = !appID || integrateTLSBusy || !policy;
    $('integrate-tls-save').disabled = !appID || integrateTLSBusy || !policy || (!policy.current_pin && !integrateTLSCandidate);
    $('integrate-tls-reload').disabled = !appID || integrateTLSBusy;
    $('integrate-tls-confirm').disabled = integrateTLSBusy; $('integrate-tls-cancel').disabled = integrateTLSBusy;
    for (const id of ['integrate-tls-backup-pem', 'integrate-tls-keep-previous', 'integrate-tls-remove-backup']) $(id).disabled = integrateTLSBusy;
    if (!integrateTLSBusy && policy) $('integrate-tls-status').textContent = ready ? '已配置。可以生成并下载接入包；换证书前先按下面步骤添加备用公钥。' : '尚未批准有效证书公钥。请检测当前证书，再确认保存；完成后才能导出新配置。';
  }

  // 只限制证书配置的读取，不重试保存或其他会改变服务器状态的操作。
  async function readIntegrationTLSPolicy(appID, controller) {
    let timer; let onAbort;
    const deadline = new Promise((resolve, reject) => {
      onAbort = () => { const error = new Error('读取已取消。'); error.code = 'REQUEST_CANCELLED'; reject(error); };
      controller.signal.addEventListener('abort', onAbort, { once: true });
      if (controller.signal.aborted) { onAbort(); return; }
      timer = setTimeout(() => {
        const error = new Error('读取超时，请点击“刷新状态”重试。'); error.code = 'READ_TIMEOUT';
        reject(error); controller.abort();
      }, 15000);
    });
    try {
      // 同一个期限覆盖响应头和完整 JSON 正文；取消网络后也不会等待迟到的正文。
      return await Promise.race([api('trust_policy', undefined, { app_id: appID }, { signal: controller.signal }), deadline]);
    } finally { clearTimeout(timer); controller.signal.removeEventListener('abort', onAbort); }
  }

  async function loadIntegrationTLS() {
    const appID = String($('integrate-cloud-app').value || ''); const serial = ++integrateTLSSerial;
    if (integrateTLSReadController) integrateTLSReadController.abort();
    const controller = appID ? new AbortController() : null; integrateTLSReadController = controller;
    integrateTLSApp = ''; integrateTLSPolicy = null; integrateTLSCandidate = null; integrateTLSBusy = false;
    $('integrate-tls-review').hidden = true; $('integrate-tls-confirm').onclick = null; $('integrate-tls-backup-pem').value = ''; $('integrate-tls-remove-backup').checked = false; $('integrate-tls-keep-previous').checked = true;
    renderIntegrationTLS(); if (!appID) { $('integrate-tls-status').textContent = '请先选择所属应用。'; return; }
    $('integrate-tls-status').textContent = '正在读取服务器证书配置…';
    try {
      const data = await readIntegrationTLSPolicy(appID, controller);
      if (serial !== integrateTLSSerial || String($('integrate-cloud-app').value) !== appID) return;
      if (String(data.app_id) !== appID || !Number.isInteger(data.revision) || !Array.isArray(data.backup_pins)) throw new Error('证书配置所属应用或格式不匹配。');
      integrateTLSApp = appID; integrateTLSPolicy = data; renderIntegrationTLS();
    } catch (error) { if (serial === integrateTLSSerial && String($('integrate-cloud-app').value || '') === appID) $('integrate-tls-status').textContent = '读取失败：' + error.message; }
    finally { if (integrateTLSReadController === controller) integrateTLSReadController = null; }
  }

  async function probeIntegrationTLS() {
    const appID = String($('integrate-cloud-app').value || ''); const serial = integrateTLSSerial;
    if (integrateTLSBusy || !appID || integrateTLSApp !== appID) return;
    integrateTLSBusy = true; integrateTLSCandidate = null; $('integrate-tls-review').hidden = true; renderIntegrationTLS(); $('integrate-tls-status').textContent = '正在验证服务器证书并检测公钥…';
    let failure = ''; let diagnostic = '';
    try {
      const data = await api('trust_policy_probe', { app_id: appID });
      if (serial !== integrateTLSSerial || String($('integrate-cloud-app').value) !== appID) return;
      if (String(data.app_id) !== appID || data.origin !== integrateTLSPolicy.origin || typeof data.candidate_id !== 'string' || !/^sha256\/[A-Za-z0-9+/]{43}=$/.test(data.spki_sha256) || !Number.isInteger(data.candidate_expires_at)) throw new Error('检测结果所属应用或接口不匹配，未采纳。');
      integrateTLSCandidate = data;
      diagnostic = typeof data.diagnostic_message === 'string' && data.diagnostic_message.trim() ? data.diagnostic_message.trim().slice(0, 1000) : '证书检查通过。';
      diagnostic += ' 请核对候选公钥，再确认保存；目前尚未更改信任配置。';
    } catch (error) { failure = '检测失败：' + error.message; }
    finally { if (serial === integrateTLSSerial) { integrateTLSBusy = false; renderIntegrationTLS(); if (failure || diagnostic) $('integrate-tls-status').textContent = failure || diagnostic; } }
  }

  function integrationTLSSaveInput() {
    const appID = String($('integrate-cloud-app').value || ''); const policy = integrateTLSPolicy; const candidate = integrateTLSCandidate;
    if (integrateTLSBusy || !policy || integrateTLSApp !== appID) throw new Error('请先读取当前应用的证书配置。');
    if (candidate && candidate.candidate_expires_at <= Math.floor(Date.now() / 1000)) throw new Error('检测结果已过期，请重新检测后保存。');
    const current = candidate ? candidate.spki_sha256 : policy.current_pin;
    if (!current) throw new Error('请先检测当前服务器证书。');
    const pem = $('integrate-tls-backup-pem').value.trim();
    if (pem && (!/^-----BEGIN (PUBLIC KEY|CERTIFICATE)-----/.test(pem) || /PRIVATE KEY/.test(pem) || new TextEncoder().encode(pem).length > 32768)) throw new Error('备用只接受 PEM 公钥或证书，不能填写私钥；最多 32 KiB。');
    const keepPrevious = $('integrate-tls-keep-previous').checked && !!policy.current_pin && current !== policy.current_pin;
    if (keepPrevious && pem) throw new Error('最多保留一个备用。填写新备用证书时，请取消“将原公钥保留为备用”。');
    const backup = pem || keepPrevious || $('integrate-tls-remove-backup').checked ? [] : (policy.backup_pins || []).slice();
    return { app_id: appID, expected_revision: policy.revision, enabled: true, current_pin: current, ...(candidate ? { candidate_id: candidate.candidate_id } : {}), backup_pins: backup, backup_public_keys: pem ? [pem] : [], keep_previous_as_backup: keepPrevious };
  }

  async function saveIntegrationTLS(snapshot) {
    const serial = integrateTLSSerial;
    if (integrateTLSBusy || snapshot.app_id !== String($('integrate-cloud-app').value) || snapshot.app_id !== integrateTLSApp) return;
    integrateTLSBusy = true; renderIntegrationTLS(); let failure = '';
    try {
      const data = await api('trust_policy_save', snapshot);
      if (serial !== integrateTLSSerial || snapshot.app_id !== String($('integrate-cloud-app').value)) return;
      if (String(data.app_id) !== snapshot.app_id || data.enabled !== true || data.ready !== true || !Array.isArray(data.backup_pins)) throw new Error('保存响应与当前应用不匹配，请刷新状态核对。');
      integrateTLSPolicy = data; integrateTLSCandidate = null; $('integrate-tls-review').hidden = true; $('integrate-tls-backup-pem').value = ''; $('integrate-tls-remove-backup').checked = false;
      toast('证书配置已保存，请重新下载完整接入包或完整配置包。');
    } catch (error) { failure = '保存失败：' + error.message + (error.code && /CHANGED|CONFLICT|STALE/.test(error.code) ? ' 请刷新状态后重新确认。' : ''); }
    finally { if (serial === integrateTLSSerial) { integrateTLSBusy = false; renderIntegrationTLS(); if (failure) $('integrate-tls-status').textContent = failure; } }
  }

  function setupIntegrationIntegrity() {
    const section = node('section', undefined, 'view-section'); section.id = 'view-file-integrity'; section.hidden = true;
    const heading = node('div', undefined, 'page-heading'); const headingText = node('div'); headingText.append(node('h1', '安全基线采集'), node('p', '唯一采集入口：自动识别最终包需要文件哈希 + 守卫双基线，还是只需要守卫基线。', 'muted')); heading.append(headingText);
    const panel = node('div', undefined, 'card integrity-page-card'); panel.id = 'integrate-integrity-panel'; panel.hidden = true;
    const detailHeading = node('div', undefined, 'panel-heading'); const detailText = node('div'); const detailTitle = node('h2', '应用安全基线'); detailTitle.id = 'integrity-detail-title'; const detailSubtitle = node('p', '只在这里采集；守卫页面不再提供第二个采集入口。'); detailSubtitle.id = 'integrity-detail-subtitle'; detailText.append(detailTitle, detailSubtitle); const back = node('button', '返回应用列表', 'button secondary small'); back.type = 'button'; back.id = 'integrity-back'; detailHeading.append(detailText, back); panel.append(detailHeading);
    const appLabel = node('label', '所属应用'); appLabel.hidden = true; const appSelect = node('select'); appSelect.id = 'integrity-app'; appSelect.setAttribute('aria-label', '哈希校验所属应用'); appLabel.append(appSelect); panel.append(appLabel);
    appSelect.addEventListener('change', () => switchView('file-integrity', true, appSelect.value || null));
    const version = node('p', undefined, 'quiet-note'); version.id = 'integrity-version'; panel.append(version);
    panel.append(node('p', 'SDK 源码编入 App 时校验主程序；编入独立 dylib / framework 时只校验 SDK 所在模块。普通用户按下面的新手流程操作即可；CI 是团队流水线高级功能，不需要填写。', 'field-hint'));
    const beginner = node('div', undefined, 'integrity-capture'); beginner.id = 'integrity-beginner'; beginner.append(node('h3', '全自动安全基线（推荐）'), node('p', '首次接入：先在“一键接入”生成完整最终包，需要文件哈希时可直接勾选。安装到作者设备，用测试卡成功验证一次来登记设备；再回本页刷新，选择该设备并开启 10 分钟采集。随后用同一份 IPA/TIPA 再验证一次，无需重新生成或编译。启用文件哈希的包会同时采集文件哈希和守卫指纹；未启用时只采集守卫指纹。完成后采集立即停止，再确认是否启用相应拦截。普通客户不参与采集。', 'field-hint')); panel.append(beginner);
    const modeLabel = node('label', '高级：文件哈希运行方式（自动流程会管理）'); const mode = node('select'); mode.id = 'integrate-integrity-mode'; mode.setAttribute('aria-label', '文件哈希校验方式'); mode.append(new Option('关闭（默认）', 'off'), new Option('仅观察：不拦截', 'observe'), new Option('启用拦截：仅批准的版本可用', 'enforce')); modeLabel.append(mode);
    const status = node('p', '请先选择所属应用。', 'field-hint'); status.id = 'integrate-integrity-status'; status.setAttribute('role', 'status');
    const list = node('div', undefined, 'integrate-integrity-list'); list.id = 'integrate-integrity-list';
    const manual = node('details', undefined, 'integrity-manual'); manual.append(node('summary', '手动批准官方文件哈希'));
    const manualEnableLabel = node('label', undefined, 'integrate-check-label'); const manualEnable = node('input'); manualEnable.id = 'integrity-manual-enabled'; manualEnable.type = 'checkbox'; manualEnableLabel.append(manualEnable, node('span', '本次同时录入并批准下面的官方文件')); manual.append(manualEnableLabel);
    const manualGrid = node('div', undefined, 'integrate-fields');
    const hashLabel = node('label', '完整 SHA-256'); const hashInput = node('input'); hashInput.id = 'integrity-manual-hash'; hashInput.type = 'text'; hashInput.placeholder = '64 位十六进制 SHA-256'; hashInput.maxLength = 64; hashInput.autocomplete = 'off'; hashLabel.append(hashInput);
    const scopeLabel = node('label', '文件范围'); const scopeInput = node('select'); scopeInput.id = 'integrity-manual-scope'; scopeInput.append(new Option('App 主程序', 'main'), new Option('SDK 所在动态库', 'sdk')); scopeLabel.append(scopeInput);
    const archLabel = node('label', '架构'); const archInput = node('select'); archInput.id = 'integrity-manual-arch'; archInput.append(new Option('arm64', 'arm64'), new Option('arm64e', 'arm64e'), new Option('x86_64', 'x86_64')); archLabel.append(archInput);
    const imageLabel = node('label', '文件名'); const imageInput = node('input'); imageInput.id = 'integrity-manual-image'; imageInput.type = 'text'; imageInput.placeholder = '例如 MyApp 或 License.dylib'; imageInput.maxLength = 128; imageLabel.append(imageInput);
    manualGrid.append(hashLabel, scopeLabel, archLabel, imageLabel); manual.append(manualGrid, node('p', '此处填写 macho-text-v1 测量值：按 SDK 同一算法测量目标 Mach-O 的指定代码段，不是整个 IPA、ZIP 或文件的普通 SHA-256 / sha256sum。所属软件版本固定为上面的当前版本；不确定时使用官方包上报候选。', 'field-hint'));

    const actions = node('div', undefined, 'integrate-tls-actions'); const beginUpdate = node('button', '开始软件更新', 'button secondary small'); beginUpdate.type = 'button'; beginUpdate.id = 'integrate-integrity-update'; const close = node('button', '关闭文件哈希', 'button secondary small'); close.type = 'button'; close.id = 'integrate-integrity-close'; const reload = node('button', '刷新候选版本', 'button secondary small'); reload.type = 'button'; reload.id = 'integrate-integrity-reload'; const save = node('button', '保存版本校验设置', 'button primary small'); save.type = 'button'; save.id = 'integrate-integrity-save'; actions.append(beginUpdate, close, reload, save);
    const review = node('div', undefined, 'integrate-tls-review'); review.id = 'integrate-integrity-review'; review.hidden = true;
    const reviewText = node('p'); reviewText.id = 'integrate-integrity-review-text'; const confirm = node('button', '确认保存', 'button primary small'); confirm.type = 'button'; confirm.id = 'integrate-integrity-confirm'; const cancel = node('button', '取消', 'button secondary small'); cancel.type = 'button'; cancel.id = 'integrate-integrity-cancel'; review.append(reviewText, confirm, cancel);
    panel.append(modeLabel, setupIntegrityCapture(), status, list, manual, setupIntegrityCiRelease(), actions, review, node('p', '可同时保留多个架构和官方版本。更新代码或修改后台软件版本号后，要用新的最终包重新建立一次官方基线；普通客户不会进入采集流程。', 'quiet-note'));
    const overview = node('div', undefined, 'card integrity-overview'); const overviewTitle = node('div', undefined, 'panel-heading'); overviewTitle.append(node('div', '应用哈希校验总览')); const overviewRefresh = node('button', '刷新总览', 'button secondary small'); overviewRefresh.type = 'button'; overviewRefresh.addEventListener('click', loadIntegrityOverview); overviewTitle.append(overviewRefresh); const overviewStatus = node('p', '正在读取各应用校验状态…', 'field-hint'); overviewStatus.id = 'integrity-overview-status'; const overviewList = node('div', undefined, 'integrity-overview-list'); overviewList.id = 'integrity-overview-list'; overview.append(overviewTitle, overviewStatus, overviewList);
    section.append(heading, overview, panel); $('view-integrate').parentNode.append(section);
    const nav = node('button', '安全基线采集', 'nav-item'); nav.type = 'button'; nav.dataset.view = 'file-integrity'; nav.dataset.feature = 'binary_integrity';
    const anchor = document.querySelector('.nav-item[data-view="variables"]'); if (anchor) anchor.after(nav);
    const guardSection = node('section', undefined, 'view-section'); guardSection.id = 'view-guard-integrity'; guardSection.hidden = true;
    const guardHeading = node('div', undefined, 'page-heading'); const guardHeadingText = node('div'); guardHeadingText.append(node('h1', '守卫指纹校验'), node('p', '收费版本按软件独立管理；免费版本不生成、不上传也不校验守卫指纹。', 'muted')); guardHeading.append(guardHeadingText);
    const guardHost = node('div'); guardHost.id = 'guard-policy-host'; guardSection.append(guardHeading, guardHost); $('view-integrate').parentNode.append(guardSection);
    const guardNav = node('button', '守卫指纹校验', 'nav-item'); guardNav.type = 'button'; guardNav.dataset.view = 'guard-integrity'; guardNav.dataset.feature = 'binary_integrity'; nav.after(guardNav);
    const option = node('div', undefined, 'integrate-cloud-panel'); const optionLabel = node('label', undefined, 'integrate-check-label'); const enable = node('input'); enable.id = 'integrate-integrity-enabled'; enable.type = 'checkbox'; enable.checked = false; optionLabel.append(enable, node('span', '启用文件哈希校验'));
    const open = node('button', '管理文件哈希', 'button secondary small'); open.type = 'button';
    const optionHint = node('p', '文件哈希可独立选择；守卫指纹由中央套餐自动决定，免费版本不携带，收费版本保持启用。', 'field-hint'); optionHint.id = 'integrate-integrity-option-hint';
    option.append(optionLabel, optionHint, open); $('integrate-run').before(option);
    enable.addEventListener('change', invalidateIntegration); open.addEventListener('click', async () => { await switchView('file-integrity', true, String($('integrate-cloud-app').value || '') || null); });
    fillIntegrityApps();
    const cancelReview = () => { review.hidden = true; confirm.onclick = null; };
    back.addEventListener('click', () => switchView('file-integrity', true, null));
    mode.addEventListener('change', cancelReview); [manualEnable, hashInput, scopeInput, archInput, imageInput].forEach(field => { field.addEventListener('input', cancelReview); field.addEventListener('change', cancelReview); }); cancel.addEventListener('click', cancelReview); reload.addEventListener('click', loadIntegrationIntegrity);
    save.addEventListener('click', () => {
      try { const snapshot = integrationIntegritySaveInput();
        reviewText.textContent = `应用 ${snapshot.app_id}：${{ off: '关闭文件哈希校验', observe: '仅采集候选版本，不拦截', enforce: '启用拦截，未批准的版本将不能使用' }[snapshot.mode]}。当前软件版本 ${integrateIntegrityPolicy.app_version}，保留批准 ${snapshot.approved_ids.length} 项${snapshot.manual_release ? '，并手动批准 1 个哈希：' + snapshot.manual_release.sha256 : ''}。历史版本不会因本次保存被误撤销；请确认选中的是你发布的官方包。`;
        confirm.textContent = '确认保存'; review.hidden = false; confirm.onclick = () => saveIntegrationIntegrity(snapshot);
      } catch (error) { status.textContent = error.message; }
    });
    beginUpdate.addEventListener('click', () => {
      if (!integrateIntegrityPolicy) return;
      const snapshot = { app_id: String(integrateIntegrityPolicy.app_id), expected_revision: integrateIntegrityPolicy.guard_revision };
      reviewText.textContent = `开始更新应用 ${snapshot.app_id}：文件哈希和守卫指纹会一起退回“仅观察”，并停止旧采集窗口；已批准旧基线会保留，现有客户不会突然被拦截。请在编译好新的最终 IPA/TIPA 后重新开启自动双基线。`;
      confirm.textContent = '确认开始软件更新'; review.hidden = false; confirm.onclick = () => beginIntegritySoftwareUpdate(snapshot);
    });
    close.addEventListener('click', () => {
      try { const snapshot = integrationIntegritySaveInput('off');
        reviewText.textContent = `关闭应用 ${snapshot.app_id} 的文件哈希校验。已批准记录会保留以便以后重新启用；当前采集立即停止。守卫指纹是独立功能，不会被关闭。`;
        confirm.textContent = '确认关闭文件哈希'; review.hidden = false; confirm.onclick = () => saveIntegrationIntegrity(snapshot);
      } catch (error) { status.textContent = error.message; }
    });
    renderIntegrationIntegrity(); applyIntegrationFeatureEntitlements();
  }

  function setupIntegrityCiRelease() {
    const box = node('details', undefined, 'integrity-manual');
    box.append(node('summary', '高级设置：CI 自动发布（普通用户无需填写）'));
    box.append(node('p', '只有已经使用 GitHub Actions、GitLab CI、Jenkins 等自动构建流水线的团队才需要这里。普通用户请保持折叠，直接使用上面的“作者设备一次性采集”。CI 私钥只能放在流水线密钥库，不能粘贴到后台或接入包。', 'field-hint'));
    const keyLabel = node('label', 'CI ECDSA P-256 公钥（PEM）'); const key = node('textarea'); key.id = 'integrity-ci-public-key'; key.rows = 7; key.spellcheck = false; key.autocomplete = 'off'; key.placeholder = '-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----'; keyLabel.append(key);
    const keyStatus = node('p', '请先选择应用。', 'field-hint'); keyStatus.id = 'integrity-ci-key-status'; keyStatus.setAttribute('role', 'status');
    const keyActions = node('div', undefined, 'integrate-tls-actions'); const keySave = node('button', '保存 / 更换 CI 公钥', 'button secondary small'); keySave.type = 'button'; keySave.id = 'integrity-ci-key-save'; const keyDisable = node('button', '停用 CI 公钥', 'button secondary small'); keyDisable.type = 'button'; keyDisable.id = 'integrity-ci-key-disable'; keyActions.append(keySave, keyDisable);
    const envelopeLabel = node('label', '已签名发布封套（JSON）'); const envelope = node('textarea'); envelope.id = 'integrity-ci-envelope'; envelope.rows = 8; envelope.spellcheck = false; envelope.autocomplete = 'off'; envelope.placeholder = '{"v":1,"alg":"ecdsa-p256-sha256",...}'; envelopeLabel.append(envelope);
    const importStatus = node('p', '登记公钥后，粘贴 CI 工具生成的完整封套。', 'field-hint'); importStatus.id = 'integrity-ci-import-status'; importStatus.setAttribute('role', 'status');
    const importActions = node('div', undefined, 'integrate-tls-actions'); const importButton = node('button', '验签并导入发布基线', 'button primary small'); importButton.type = 'button'; importButton.id = 'integrity-ci-import'; importActions.append(importButton);
    box.append(keyLabel, keyStatus, keyActions, envelopeLabel, importStatus, importActions);
    const review = (text, label, action) => {
      $('integrate-integrity-review-text').textContent = text; $('integrate-integrity-confirm').textContent = label; $('integrate-integrity-review').hidden = false; $('integrate-integrity-confirm').onclick = action;
    };
    keySave.addEventListener('click', () => {
      try { const snapshot = integrityCiKeyInput('save'); review(`为应用 ${snapshot.app_id} 保存或更换 CI 发布公钥。更换后只有新公钥签名的清单能继续导入；已批准的历史产物不自动撤销。`, '确认保存 CI 公钥', () => saveIntegrityCiKey(snapshot)); }
      catch (error) { keyStatus.textContent = error.message; }
    });
    keyDisable.addEventListener('click', () => {
      try { const snapshot = integrityCiKeyInput('disable'); review(`停用应用 ${snapshot.app_id} 的 CI 发布公钥。停用后新清单不能导入；已批准的历史产物不自动撤销。`, '确认停用 CI 公钥', () => saveIntegrityCiKey(snapshot)); }
      catch (error) { keyStatus.textContent = error.message; }
    });
    importButton.addEventListener('click', () => {
      try { const snapshot = integrityCiImportInput(); review(`验证应用 ${snapshot.app_id} 的 CI 签名发布清单。服务器将核对签名、应用、软件版本与每个最终 Mach-O 测量值；接入标识和 SDK 模板版本作为签名覆盖的构建来源记录，仅将验签通过的条目标记为 CI 批准。`, '确认验签导入', () => importIntegrityCiManifest(snapshot)); }
      catch (error) { importStatus.textContent = error.message; }
    });
    return box;
  }

  function ensureIntegrityCaptureDialog() {
    if ($('integrity-capture-dialog')) return $('integrity-capture-dialog');
    const dialog = node('dialog', undefined, 'modal integrity-capture-dialog'); dialog.id = 'integrity-capture-dialog'; dialog.setAttribute('aria-labelledby', 'integrity-capture-dialog-title');
    dialog.style.width = 'min(92vw, 42rem)'; dialog.style.maxWidth = '42rem'; dialog.style.maxHeight = '90vh'; dialog.style.padding = '0'; dialog.style.overflow = 'hidden';
    const form = node('form', undefined, 'modal-content'); form.id = 'integrity-capture-dialog-form';
    form.style.display = 'flex'; form.style.flexDirection = 'column'; form.style.width = '100%'; form.style.minWidth = '0'; form.style.maxHeight = 'min(86vh, 46rem)'; form.style.overflow = 'hidden'; form.style.boxSizing = 'border-box';
    const title = node('h2'); title.id = 'integrity-capture-dialog-title';
    const description = node('p', undefined, 'modal-description'); description.id = 'integrity-capture-dialog-description';
    description.style.overflowWrap = 'anywhere'; description.style.wordBreak = 'break-word';
    const hint = node('p', '确认后弹窗会立即关闭，采集进度会在当前页面自动更新；不需要再下滑寻找第二个按钮。', 'field-hint');
    const actions = node('div', undefined, 'modal-actions'); const cancel = node('button', '取消', 'button secondary'); cancel.type = 'button'; cancel.id = 'integrity-capture-dialog-cancel'; const confirm = node('button', '确认', 'button primary'); confirm.type = 'submit'; confirm.id = 'integrity-capture-dialog-confirm'; actions.append(cancel, confirm);
    const body = node('div', undefined, 'integrity-capture-dialog-body'); body.style.minWidth = '0'; body.style.boxSizing = 'border-box'; body.style.overflowY = 'auto'; body.style.overflowX = 'hidden'; body.style.padding = '1.25rem'; body.append(title, description, hint);
    actions.style.position = 'sticky'; actions.style.bottom = '0'; actions.style.zIndex = '1'; actions.style.width = '100%'; actions.style.minWidth = '0'; actions.style.boxSizing = 'border-box'; actions.style.margin = '0'; actions.style.flexShrink = '0'; actions.style.display = 'flex'; actions.style.flexWrap = 'wrap'; actions.style.gap = '.75rem'; actions.style.padding = '1rem 1.25rem'; actions.style.background = 'Canvas'; actions.style.borderTop = '1px solid color-mix(in srgb, CanvasText 15%, transparent)';
    cancel.style.flex = '1 1 9rem'; confirm.style.flex = '1 1 13rem';
    form.append(body, actions); dialog.append(form); document.body.append(dialog);
    cancel.addEventListener('click', () => { if (!integrateIntegrityBusy) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (integrateIntegrityBusy) event.preventDefault(); });
    dialog.addEventListener('close', () => { dialog._snapshot = null; confirm.disabled = false; cancel.disabled = false; });
    form.addEventListener('submit', event => {
      event.preventDefault(); const snapshot = dialog._snapshot;
      if (!snapshot || integrateIntegrityBusy || !dialog.open) return;
      confirm.disabled = true; cancel.disabled = true; dialog.close(); void submitIntegrityCapture(snapshot);
    });
    return dialog;
  }

  function openIntegrityCaptureDialog(snapshot) {
    const dialog = ensureIntegrityCaptureDialog();
    const wasOpen = dialog.open;
    dialog._snapshot = snapshot;
    const starting = snapshot.operation === 'start';
    const shortToken = value => { const text = String(value || ''); return text.length <= 20 ? text : `${text.slice(0, 8)}…${text.slice(-8)}`; };
    $('integrity-capture-dialog-title').textContent = starting ? '确认开启 10 分钟安全基线采集' : '确认取消本次采集';
    $('integrity-capture-dialog-description').textContent = starting
      ? `应用 ${snapshot.app_id}，当前版本 ${integrateIntegrityPolicy.app_version}：仅设备 ${shortToken(snapshot.device_id)}（公钥 ${shortToken(snapshot.key_id)}）可在 10 分钟内提交一次安全基线。请在该设备运行准备发布的同一份最终 IPA/TIPA 并成功验证；服务器会自动完成当前包需要的基线并停止采集，普通客户无需核对。`
      : `取消应用 ${snapshot.app_id} 的当前采集窗口。已批准的官方基线不会删除。`;
    $('integrity-capture-dialog-confirm').textContent = starting ? '确认开启安全基线采集' : '确认取消采集';
    if (!wasOpen) dialog.showModal();
    $('integrity-capture-dialog-confirm').focus();
  }

  function setupIntegrityCapture() {
    const box = node('div', undefined, 'integrity-capture'); box.append(node('h3', '安全基线采集（唯一入口）'));
    box.append(node('p', '首次使用时先生成完整接入包，在作者设备用测试卡验证一次并刷新本页登记设备。选定作者设备后，只有该设备及其设备私钥能在 10 分钟内提交一次最终包测量；使用同一份 IPA/TIPA 再验证一次即可采集，不必重新生成或编译。其他客户不参与采集。守卫指纹页面只负责查看与维护，不需要再次点击采集。', 'field-hint'));
    const label = node('label', '选择作者的测试设备'); const devices = node('select'); devices.id = 'integrity-capture-device'; label.append(devices); box.append(label);
    const stage = node('p', '准备：首次接入先生成完整包并在作者设备验证，登记设备后即可开启采集。', 'integrity-capture-stage'); stage.id = 'integrity-capture-stage'; stage.setAttribute('role', 'status'); stage.setAttribute('aria-live', 'polite'); box.append(stage);
    const status = node('p', undefined, 'field-hint'); status.id = 'integrity-capture-status'; status.setAttribute('role', 'status'); box.append(status);
    const actions = node('div', undefined, 'integrate-tls-actions'); const start = node('button', '开启 10 分钟安全基线采集', 'button primary small'); start.type = 'button'; start.id = 'integrity-capture-start'; const cancel = node('button', '取消本次采集', 'button secondary small'); cancel.type = 'button'; cancel.id = 'integrity-capture-cancel'; const enforce = node('button', '启用安全基线拦截', 'button primary small'); enforce.type = 'button'; enforce.id = 'integrity-capture-enforce'; enforce.hidden = true; actions.append(start, cancel, enforce); box.append(actions);
    ensureIntegrityCaptureDialog();
    devices.addEventListener('change', () => { if ($('integrity-capture-dialog').open) $('integrity-capture-dialog').close(); $('integrate-integrity-review').hidden = true; $('integrate-integrity-confirm').onclick = null; renderIntegrityCapture(integrateIntegrityPolicy); });
    for (const [button, operation] of [[start, 'start'], [cancel, 'cancel']]) button.addEventListener('click', () => {
      try {
        const snapshot = integrityCaptureInput(operation);
        openIntegrityCaptureDialog(snapshot);
      } catch (error) { $('integrity-capture-status').textContent = error.message; }
    });
    enforce.addEventListener('click', () => confirmIntegrityBaseline(true));
    return box;
  }

  function integrityAttemptDiagnostic(policy) {
    const capture = policy && policy.capture && typeof policy.capture === 'object' ? policy.capture : {};
    const rawCode = capture.last_attempt_code ?? policy?.last_attempt_code ?? '';
    const rawOutcome = capture.outcome ?? policy?.outcome ?? '';
    const rawStatus = capture.status ?? policy?.status ?? '';
    const code = String(rawCode || rawOutcome || rawStatus || '').trim().toUpperCase();
    const attemptAt = capture.last_attempt_at ?? policy?.last_attempt_at;
    const prefix = Number.isSafeInteger(attemptAt) && attemptAt > 0 ? `最近验证 ${formatTime(attemptAt)}：` : '最近一次验证：';
    const exact = {
      MISSING_BOTH: '授权成功，但客户端没有上报文件哈希或守卫指纹。请确认安装的是最新生成的完整 SDK 最终包。',
      MISSING_GUARD: '授权成功，但客户端没有上报守卫指纹。请确认安装的是最新生成的完整 SDK 最终包。',
      INVALID_GUARD: '授权成功，但守卫指纹字段不完整、格式错误或采集时间已过期。请校准设备时间并重新生成最终包。',
      INVALID_BINARY: '授权成功，但文件哈希字段格式无效。请重新生成启用文件哈希的最终包，不要手工修改测量字段。',
      MISSING_BINARY_ENFORCED: '当前已启用文件哈希拦截，但最终包没有上报文件哈希。请先开始软件更新，或重新生成启用文件哈希的最终包。',
      RELEASE_LIMIT: '安全基线记录已达到上限，请先清理不再使用的候选记录。',
      CAPTURED_GUARD_ONLY: '当前包未启用文件哈希，守卫基线已自动完成。',
      CAPTURED_DUAL: '文件哈希与守卫指纹已完整收到。'
    };
    if (exact[code]) return `${prefix}${exact[code]}`;
    if (!code || /WAIT|PENDING|ACTIVE|STARTED/.test(code)) return '';
    if (/COMPLETE|SUCCESS|APPROVED|CAPTURED|READY/.test(code)) return `${prefix}文件哈希与守卫指纹已完整收到。`;
    if (/(BINARY|FILE|HASH).*(MISSING|ABSENT|EMPTY|NOT[_-]?REPORTED)|NO[_-]?(BINARY|FILE|HASH)/.test(code)) return `${prefix}授权成功，但客户端没有上报文件哈希。请确认安装的是在一键接入中启用文件哈希后重新生成的最终包。`;
    if (/GUARD.*(MISSING|ABSENT|EMPTY|NOT[_-]?REPORTED)|NO[_-]?GUARD/.test(code)) return `${prefix}授权成功，但客户端没有上报守卫指纹。请确认安装的是最新生成的完整 SDK 最终包。`;
    if (/MEASUREMENT.*(MISSING|INCOMPLETE|ABSENT)|NO[_-]?MEASUREMENT|PARTIAL/.test(code)) return `${prefix}授权成功，但最终包没有同时提交完整测量。请不要重新签另一份包，直接检查当前安装包是否包含最新完整 SDK。`;
    if (/VERSION/.test(code)) return `${prefix}上报的软件版本与后台当前版本不一致。请核对版本号后重新安装最终包。`;
    if (/ARCH/.test(code)) return `${prefix}文件哈希与守卫指纹的架构不一致，请用同一份最终包重新验证。`;
    if (/DEVICE/.test(code)) return `${prefix}验证来自另一台设备；本窗口只接受当前选中的作者设备。`;
    if (/KEY|PROOF|IDENTITY/.test(code)) return `${prefix}设备私钥身份与采集窗口不一致，请在所选作者设备重新验证。`;
    if (/EXPIRED|TIMEOUT/.test(code)) return `${prefix}验证到达时采集窗口已经结束，请重新开启 10 分钟采集。`;
    if (/REJECT|FAIL|INVALID|ERROR/.test(code)) return `${prefix}服务器收到了验证请求，但未形成安全基线（诊断码 ${code}）。请刷新后按本页提示重新验证。`;
    return `${prefix}采集尚未完成（状态 ${code}）。`;
  }

  function renderIntegrityCapture(policy) {
    if (!$('integrity-capture-device')) return;
    const devices = policy && Array.isArray(policy.capture_devices) ? policy.capture_devices : [];
    const select = $('integrity-capture-device'); const previous = select.value;
    const identity = item => JSON.stringify([item.device_id, item.key_id]);
    const tail = value => { const text = String(value || ''); return text.length <= 10 ? text : `…${text.slice(-8)}`; };
    select.replaceChildren(new Option(devices.length ? '请选择作者设备' : '暂无已验证设备', ''), ...devices.map((item, index) => new Option(`${index === 0 ? '最近使用 · ' : ''}设备尾号 ${tail(item.device_id)} · ${formatTime(item.last_seen_at)}`, identity(item))));
    if (devices.some(item => identity(item) === previous)) select.value = previous;
    else if (devices.length === 1) select.value = identity(devices[0]);
    const capture = policy && policy.capture; const active = !!(capture && capture.active && capture.expires_at > Math.floor(Date.now() / 1000));
    const completed = !!(capture && capture.completed_at && ['dual_ready', 'guard_ready'].includes(capture.status) && (capture.binary_release_id || capture.guard_release_id));
    const displayRelease = capture && (capture.binary_release_id || capture.guard_release_id);
    const ready = !!policy;
    select.disabled = !ready || integrateIntegrityBusy || active;
    $('integrity-capture-start').disabled = !ready || integrateIntegrityBusy || active || !select.value;
    $('integrity-capture-cancel').disabled = integrateIntegrityBusy || !active;
    const canEnforce = !!(policy && policy.ready_for_enforce && !policy.fully_enforced);
    if (policy && active) baselinePopupCoordinator.markBinary(policy.app_id, { active: true, guard_revision: policy.guard_revision, expires_at: Number(capture.expires_at) * 1000 });
    else if (policy && (completed || canEnforce || policy.fully_enforced)) baselinePopupCoordinator.markBinary(policy.app_id, { active: false, guard_revision: policy.guard_revision, release_id: displayRelease });
    else if (policy && capture && !completed) baselinePopupCoordinator.clearBinary(policy.app_id);
    $('integrity-capture-enforce').hidden = !canEnforce;
    $('integrity-capture-enforce').disabled = integrateIntegrityBusy || !canEnforce;
    const diagnostic = integrityAttemptDiagnostic(policy);
    $('integrity-capture-stage').textContent = !policy ? '正在读取当前软件的安全基线状态…' : completed ? '步骤 3/3：安全基线已完整采集并批准，采集已经停止。' : active && diagnostic ? `步骤 2/3：已收到验证请求，但尚未完成。${diagnostic}` : active ? '步骤 2/3：采集窗口已开启，等待所选作者设备运行同一份最终包并再次成功验证。' : capture ? `步骤 2/3：采集窗口已结束但没有完成。${diagnostic || '请重新开启采集，并运行同一份最终包。'}` : !devices.length ? '准备：先生成完整接入包，在作者设备用测试卡验证一次来登记设备。' : '步骤 1/3：选择作者设备并开启 10 分钟安全基线采集。';
    const scopeLabel = capture?.outcome === 'guard_only' ? '守卫基线' : '文件哈希与守卫双基线';
    $('integrity-capture-status').textContent = !policy ? '正在读取当前应用，请稍候。' : active ? `当前只需留在本页等待，不要再去守卫页面点击采集。作者设备尾号 ${tail(capture.device_id)}，窗口到 ${formatTime(capture.expires_at)}。` : completed && policy.fully_enforced ? `${scopeLabel}已完成（记录 ${displayRelease}）并启用相应拦截。直接发布刚才采集的同一份 IPA/TIPA，不要重新生成或重新编译。` : completed && canEnforce ? `${scopeLabel}已自动批准（记录 ${displayRelease}），采集已停止，目前仍为观察模式。你可以现在或稍后确认启用拦截；普通客户无需操作。` : !devices.length ? '首次接入可先生成包含文件哈希的完整包，无需先开启采集。设备成功验证后点“刷新设备和候选”，选择它并开启采集，再用同一份 IPA/TIPA 验证一次。' : devices.length === 1 ? `已自动识别唯一作者设备（尾号 ${tail(devices[0].device_id)}），可直接开启安全基线采集；接下来继续使用登记设备时的同一份最终 IPA/TIPA。` : '已按最近使用时间排序；刚成功验证的作者设备会排在最前。';
    clearTimeout(integrityCapturePollTimer); integrityCapturePollTimer = 0;
    if (active && !integrateIntegrityBusy) integrityCapturePollTimer = window.setTimeout(() => { if (state.view === 'file-integrity' && String(state.viewArg || '') === String(policy.app_id)) void loadIntegrationIntegrity(true); }, 3000);
    if (canEnforce && completed) queueMicrotask(() => maybePromptIntegrityEnforce(policy));
  }

  function integrityCaptureInput(operation) {
    if (!featureAllowed('binary_integrity')) throw new Error('当前版本未开放文件哈希校验，请升级正式授权后使用。');
    const appID = String($('integrity-app').value || ''); const policy = integrateIntegrityPolicy;
    if (integrateIntegrityBusy || !policy || integrateIntegrityApp !== appID) throw new Error('请先读取当前应用的校验配置。');
    if (!['start', 'cancel'].includes(operation)) throw new Error('无效采集操作。');
    const body = { app_id: appID, expected_revision: policy.revision, operation };
    if (operation === 'start') {
      const item = (policy.capture_devices || []).find(entry => JSON.stringify([entry.device_id, entry.key_id]) === $('integrity-capture-device').value);
      if (!item) throw new Error('请先生成完整接入包，在作者设备用测试卡验证一次并刷新本页，再选择已登记的设备。');
      body.device_id = item.device_id; body.key_id = item.key_id;
    }
    return body;
  }

  async function submitIntegrityCapture(snapshot) {
    const serial = integrateIntegritySerial;
    if (integrateIntegrityBusy || snapshot.app_id !== String($('integrity-app').value) || snapshot.app_id !== integrateIntegrityApp) return;
    integrateIntegrityBusy = true; renderIntegrationIntegrity();
    try {
      const data = await api('binary_integrity_capture', snapshot);
      if (serial !== integrateIntegritySerial || snapshot.app_id !== String($('integrity-app').value)) return;
      integrateIntegrityPolicy = validateIntegrationIntegrityPolicy(data, snapshot.app_id); integrateIntegrityApproved.clear(); data.releases.filter(row => row.approved).forEach(row => integrateIntegrityApproved.add(row.id)); $('integrate-integrity-mode').value = data.mode;
      $('integrate-integrity-review').hidden = true; $('integrate-integrity-confirm').onclick = null;
      if (snapshot.operation === 'cancel') baselinePopupCoordinator.clearBinary(snapshot.app_id);
      $('integrate-integrity-status').textContent = snapshot.operation === 'start' ? '安全基线窗口已开启。现在只需在指定作者设备运行准备发布的同一份最终 IPA/TIPA 并成功验证；服务器会自动判断双基线或仅守卫基线，完成后立即停止采集。' : '采集窗口已取消。';
    } catch (error) { if (serial === integrateIntegritySerial) $('integrate-integrity-status').textContent = '采集操作失败：' + error.message + ' 请刷新后重新确认。'; }
    finally { if (serial === integrateIntegritySerial) { integrateIntegrityBusy = false; renderIntegrationIntegrity(); } }
  }

  function integrityEnforcePromptKey(policy) {
    const releaseID = policy && policy.capture && (policy.capture.binary_release_id || policy.capture.guard_release_id);
    return releaseID ? `vspnp:integrity-enforce:${policy.app_id}:${releaseID}:${policy.guard_revision}` : '';
  }

  function maybePromptIntegrityEnforce(policy) {
    if (integrateIntegrityBusy || !policy || !policy.ready_for_enforce || policy.fully_enforced) return;
    const key = integrityEnforcePromptKey(policy); if (!key) return;
    const releaseID = policy.capture.binary_release_id || policy.capture.guard_release_id;
    const claim = baselinePopupCoordinator.claim(policy.app_id, `${releaseID}:${policy.revision}:${policy.guard_revision}`, 'binary', policy.guard_revision); if (!claim) return;
    const guardOnly = policy.capture.outcome === 'guard_only';
    const enable = window.confirm(guardOnly
      ? '当前最终包未启用文件哈希，守卫基线已经自动采集并批准，采集窗口已停止。\n\n是否现在启用守卫拦截？\n\n确定：只启用守卫拦截。\n取消：继续保持观察，可稍后确认。'
      : '文件哈希与守卫双基线已经自动采集并批准，采集窗口已停止。\n\n是否现在启用文件哈希 + 运行时守卫双重拦截？\n\n确定：立即启用拦截。\n取消：继续保持观察，可稍后确认。');
    if (enable) void confirmIntegrityBaseline(true, claim);
    else baselinePopupCoordinator.release(claim);
  }

  async function confirmIntegrityBaseline(enableEnforce, popupClaim = '') {
    const policy = integrateIntegrityPolicy; const appID = String($('integrity-app').value || ''); const serial = integrateIntegritySerial;
    if (integrateIntegrityBusy || !policy || integrateIntegrityApp !== appID || !policy.ready_for_enforce) { baselinePopupCoordinator.release(popupClaim); return; }
    integrateIntegrityBusy = true; renderIntegrationIntegrity();
    try {
      const data = await api('integrity_baseline_confirm', { app_id: appID, expected_revision: policy.revision, expected_guard_revision: policy.guard_revision, enable_enforce: enableEnforce === true });
      if (serial !== integrateIntegritySerial || appID !== String($('integrity-app').value)) return;
      applyIntegrationIntegrityResponse(data, appID); renderIntegrationIntegrity();
      const guardOnly = data.capture?.outcome === 'guard_only';
      $('integrate-integrity-status').textContent = data.fully_enforced ? `${guardOnly ? '守卫' : '文件哈希与守卫双重'}拦截已启用。请直接发布刚才采集的同一份最终 IPA/TIPA，不要重新生成或重新编译。` : '官方安全基线已批准，当前保持观察模式。';
      toast(data.fully_enforced ? (guardOnly ? '守卫拦截已启用。' : '文件哈希与运行时守卫已同时启用拦截。') : '官方安全基线已保持观察。'); loadIntegrityOverview();
    } catch (error) {
      if (serial === integrateIntegritySerial) $('integrate-integrity-status').textContent = '启用拦截失败：' + error.message + ' 基线仍保持已批准状态，请刷新后重试。';
    } finally { baselinePopupCoordinator.release(popupClaim); if (serial === integrateIntegritySerial) { integrateIntegrityBusy = false; renderIntegrationIntegrity(); } }
  }

  function integrityCiKeyInput(operation) {
    if (!featureAllowed('binary_integrity')) throw new Error('当前版本未开放文件哈希校验，请升级正式授权后使用。');
    const appID = String($('integrity-app').value || ''); const policy = integrateIntegrityPolicy;
    if (integrateIntegrityBusy || !policy || integrateIntegrityApp !== appID) throw new Error('请先读取当前应用的校验配置。');
    if (!['save', 'disable'].includes(operation)) throw new Error('无效的 CI 公钥操作。');
    const body = { app_id: appID, expected_revision: policy.revision, operation };
    if (operation === 'save') {
      const pem = $('integrity-ci-public-key').value.trim() + '\n';
      if (new TextEncoder().encode(pem).length > 4096 || !/^-----BEGIN PUBLIC KEY-----\n[\s\S]+\n-----END PUBLIC KEY-----\n$/.test(pem) || /PRIVATE KEY/.test(pem)) throw new Error('只能填写 ECDSA P-256 PEM 公钥，不能填写私钥；最多 4 KiB。');
      body.public_key_pem = pem;
    } else if (!policy.ci_key) throw new Error('当前应用尚未登记 CI 公钥。');
    return body;
  }

  function integrityCiImportInput() {
    if (!featureAllowed('binary_integrity')) throw new Error('当前版本未开放文件哈希校验，请升级正式授权后使用。');
    const appID = String($('integrity-app').value || ''); const policy = integrateIntegrityPolicy;
    if (integrateIntegrityBusy || !policy || integrateIntegrityApp !== appID) throw new Error('请先读取当前应用的校验配置。');
    if (!policy.ci_key) throw new Error('请先登记 CI 发布公钥。');
    const raw = $('integrity-ci-envelope').value.trim();
    if (!raw || new TextEncoder().encode(raw).length > 65536) throw new Error('请粘贴完整的 CI 签名发布封套，最多 64 KiB。');
    let envelope; try { envelope = JSON.parse(raw); } catch { throw new Error('CI 签名发布封套必须是有效 JSON。'); }
    if (!envelope || Array.isArray(envelope) || typeof envelope !== 'object') throw new Error('CI 签名发布封套格式不正确。');
    const keys = Object.keys(envelope).sort(); if (JSON.stringify(keys) !== JSON.stringify(['alg', 'key_id', 'payload', 'signature', 'v'])) throw new Error('CI 签名发布封套字段不完整。');
    if (envelope.v !== 1 || envelope.alg !== 'ecdsa-p256-sha256' || !/^[a-f0-9]{64}$/.test(envelope.key_id || '') || !/^[A-Za-z0-9_-]+$/.test(envelope.payload || '') || !/^[A-Za-z0-9_-]+$/.test(envelope.signature || '')) throw new Error('CI 签名发布封套参数不正确。');
    return { app_id: appID, expected_revision: policy.revision, envelope };
  }

  function applyIntegrationIntegrityResponse(data, appID) {
    integrateIntegrityPolicy = validateIntegrationIntegrityPolicy(data, appID); integrateIntegrityApproved.clear(); data.releases.filter(row => row.approved).forEach(row => integrateIntegrityApproved.add(row.id)); $('integrate-integrity-mode').value = data.mode;
    $('integrity-ci-public-key').value = data.ci_key ? data.ci_key.public_key_pem : '';
    $('integrate-integrity-review').hidden = true; $('integrate-integrity-confirm').onclick = null;
  }

  async function saveIntegrityCiKey(snapshot) {
    const serial = integrateIntegritySerial;
    if (integrateIntegrityBusy || snapshot.app_id !== String($('integrity-app').value) || snapshot.app_id !== integrateIntegrityApp) return;
    integrateIntegrityBusy = true; renderIntegrationIntegrity();
    try {
      const data = await api('binary_integrity_ci_key_save', snapshot);
      if (serial !== integrateIntegritySerial || snapshot.app_id !== String($('integrity-app').value)) return;
      applyIntegrationIntegrityResponse(data, snapshot.app_id); $('integrity-ci-key-status').textContent = snapshot.operation === 'save' ? `CI 公钥已保存，指纹 ${data.ci_key.key_id}。` : 'CI 公钥已停用，新发布清单将不再接受。'; toast(snapshot.operation === 'save' ? 'CI 发布公钥已保存。' : 'CI 发布公钥已停用。');
    } catch (error) { if (serial === integrateIntegritySerial) $('integrity-ci-key-status').textContent = '操作失败：' + error.message + ' 请刷新后重新确认。'; }
    finally { if (serial === integrateIntegritySerial) { integrateIntegrityBusy = false; renderIntegrationIntegrity(); } }
  }

  async function importIntegrityCiManifest(snapshot) {
    const serial = integrateIntegritySerial;
    if (integrateIntegrityBusy || snapshot.app_id !== String($('integrity-app').value) || snapshot.app_id !== integrateIntegrityApp) return;
    integrateIntegrityBusy = true; renderIntegrationIntegrity();
    try {
      const data = await api('binary_integrity_ci_import', snapshot);
      if (serial !== integrateIntegritySerial || snapshot.app_id !== String($('integrity-app').value)) return;
      applyIntegrationIntegrityResponse(data, snapshot.app_id); $('integrity-ci-envelope').value = ''; const ciCount = data.releases.filter(row => row.approval_source === 'ci').length; const importState = data.ci_import?.status;
      if (importState === 'replayed_revoked' || importState === 'replayed_partial') $('integrity-ci-import-status').textContent = `此清单此前已导入，但其中只有 ${data.ci_import.active_releases} 个来源仍有效；为防止重放恢复已撤销授权，本次没有重新批准。请生成并签署新的发布清单。`;
      else if (importState === 'replayed_active') $('integrity-ci-import-status').textContent = `此清单此前已验签导入，当前 ${data.ci_import.active_releases} 个来源仍有效；未重复写入。`;
      else $('integrity-ci-import-status').textContent = `CI 发布清单已验签导入；当前共 ${ciCount} 个 CI 签名批准产物。`;
      $('integrate-integrity-status').textContent = `已批准 ${integrateIntegrityApproved.size} 个版本，其中 ${ciCount} 个来自 CI 签名发布基线。`; toast(importState === 'imported' ? 'CI 签名发布基线已导入。' : 'CI 发布清单已核对。'); loadIntegrityOverview();
    } catch (error) { if (serial === integrateIntegritySerial) $('integrity-ci-import-status').textContent = '导入失败：' + error.message + ' 未验签的条目不会被批准。'; }
    finally { if (serial === integrateIntegritySerial) { integrateIntegrityBusy = false; renderIntegrationIntegrity(); } }
  }

  async function loadIntegrityOverview() {
    const serial = ++integrityOverviewSerial; const status = $('integrity-overview-status'); const list = $('integrity-overview-list'); if (!status || !list) return;
    if (!featureAllowed('binary_integrity')) { status.textContent = '当前版本未开放文件哈希校验，请升级正式授权后使用。'; list.replaceChildren(); applyIntegrationFeatureEntitlements(); return; }
    status.textContent = '正在读取各应用校验状态…'; list.replaceChildren();
    try {
      const data = await api('binary_integrity_overview'); if (serial !== integrityOverviewSerial) return;
      if (!data || !Array.isArray(data.apps) || !Number.isSafeInteger(data.total) || data.total !== data.apps.length) throw new Error('哈希总览格式无效，请刷新重试。');
      const ids = new Set();
      for (const app of data.apps) {
        const id = String(app.app_id);
        if (!/^\d{2,18}$/.test(id) || ids.has(id) || typeof app.name !== 'string' || typeof app.app_version !== 'string' || !['off', 'observe', 'enforce'].includes(app.mode) || !Number.isSafeInteger(app.approved_count) || app.approved_count < 0 || !Number.isSafeInteger(app.pending_count) || app.pending_count < 0) throw new Error('哈希总览应用数据不完整，请刷新重试。');
        ids.add(id);
      }
      status.textContent = data.total ? `共 ${data.total} 个应用，以下数量仅统计各应用当前软件版本。点击查看详情并维护批准列表。` : '暂无应用，请先创建应用。';
      list.replaceChildren(...data.apps.map(app => {
        const button = node('button', undefined, 'integrity-overview-app'); button.type = 'button';
        button.append(node('strong', app.name), node('span', `${app.app_id} · v${app.app_version}`, 'mono'), node('span', `${enabled(app.enabled) ? '应用已启用' : '应用已停用'} · ${{ off: '哈希关闭', observe: '仅采集，不拦截', enforce: '拦截未批准版本' }[app.mode]}`), node('span', `已批准 ${app.approved_count} · 待核对 ${app.pending_count}`), node('span', '查看详情 →', 'field-hint'));
        button.addEventListener('click', () => switchView('file-integrity', true, String(app.app_id))); return button;
      }));
    } catch (error) { if (serial === integrityOverviewSerial) status.textContent = '读取失败：' + error.message; }
  }

  function renderIntegrityNavigation(appID = '') {
    const overview = $('integrity-overview-status')?.closest('.integrity-overview'); const panel = $('integrate-integrity-panel');
    if (!overview || !panel) return;
    const app = appID ? findApp(appID) : null;
    overview.hidden = !!app; panel.hidden = !app;
    if (!app) return;
    $('integrity-detail-title').textContent = `${app.name} · 安全基线采集`;
    $('integrity-detail-subtitle').textContent = `应用 ${app.id} · 当前软件版本 v${app.app_version || '—'}；这是当前软件唯一的采集入口。`;
  }

  function fillIntegrityApps(preferred = '') {
    const select = $('integrity-app'); if (!select) return; const previous = preferred || select.value;
    select.replaceChildren(new Option('请选择所属应用', ''), ...state.apps.map(app => new Option(`${app.name} · ${app.id}`, String(app.id))));
    if (state.apps.some(app => String(app.id) === previous)) select.value = previous;
  }

  function validateIntegrationIntegrityPolicy(data, appID) {
    if (!data || String(data.app_id) !== appID || typeof data.app_version !== 'string' || !data.app_version.length || Array.from(data.app_version).length > 32 || new TextEncoder().encode(data.app_version).length > 128 || !Number.isSafeInteger(data.revision) || data.revision < 0 || !['off', 'observe', 'enforce'].includes(data.mode) || !Array.isArray(data.releases) || data.releases.length > 100 || data.candidate_limit !== 100) throw new Error('文件哈希配置所属应用或格式不匹配。');
    if (!['off', 'observe', 'enforce'].includes(data.guard_mode) || !Number.isSafeInteger(data.guard_revision) || data.guard_revision < 0 || typeof data.ready_for_enforce !== 'boolean' || typeof data.fully_enforced !== 'boolean' || (data.fully_enforced && (data.guard_mode !== 'enforce' || (data.capture?.outcome !== 'guard_only' && data.mode !== 'enforce')))) throw new Error('安全基线策略状态格式错误，请刷新后重试。');
    if (data.ci_key !== null && (!data.ci_key || typeof data.ci_key !== 'object' || !/^[a-f0-9]{64}$/.test(data.ci_key.key_id || '') || typeof data.ci_key.public_key_pem !== 'string' || !/^-----BEGIN PUBLIC KEY-----\n[\s\S]+\n-----END PUBLIC KEY-----\n$/.test(data.ci_key.public_key_pem) || /PRIVATE KEY/.test(data.ci_key.public_key_pem) || new TextEncoder().encode(data.ci_key.public_key_pem).length > 4096 || !Number.isSafeInteger(data.ci_key.updated_at))) throw new Error('CI 发布公钥配置格式错误，请刷新后重试。');
    if (data.ci_import !== undefined && (!data.ci_import || typeof data.ci_import !== 'object' || !['imported', 'replayed_active', 'replayed_revoked', 'replayed_partial'].includes(data.ci_import.status) || !/^[a-f0-9]{64}$/.test(data.ci_import.manifest_id || '') || !Number.isSafeInteger(data.ci_import.active_releases) || data.ci_import.active_releases < 0 || data.ci_import.active_releases > 32)) throw new Error('CI 发布导入结果格式错误，请刷新后重试。');
    const ids = new Set();
    for (const row of data.releases) {
      if (!row || !Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id) || typeof row.app_version !== 'string' || !row.app_version.length || Array.from(row.app_version).length > 32 || new TextEncoder().encode(row.app_version).length > 128 || row.scheme !== 'macho-text-v1' || !/^[a-f0-9]{64}$/.test(row.sha256) || !['main', 'sdk'].includes(row.scope) || !['arm64', 'arm64e', 'x86_64'].includes(row.arch) || typeof row.image_name !== 'string' || typeof row.approved !== 'boolean' || typeof row.deletable !== 'boolean' || !Number.isSafeInteger(row.first_seen_at) || !Number.isSafeInteger(row.last_seen_at) || !Number.isSafeInteger(row.report_count) || row.report_count < 0 || !['candidate', 'manual', 'ci'].includes(row.approval_source)) throw new Error('文件哈希候选记录格式错误，请刷新后重试。');
      if ((row.approval_source === 'candidate' && row.approved) || (row.approval_source !== 'candidate' && !row.approved)) throw new Error('文件哈希候选批准来源与状态不匹配。');
      if (row.approval_source === 'ci' && (!/^[a-f0-9]{64}$/.test(row.manifest_id || '') || !/^[a-f0-9]{64}$/.test(row.signing_key_id || '') || !/^[a-f0-9]{64}$/.test(row.build_id || '') || !/^(?!0{16})[a-f0-9]{16}$/.test(row.integration_id || '') || !/^[0-9]{8,16}$/.test(row.sdk_template_version || '') || !/^[a-f0-9]{32}$/.test(row.macho_uuid || '') || !Number.isSafeInteger(row.ci_generated_at) || !Number.isSafeInteger(row.ci_imported_at))) throw new Error('CI 发布批准来源字段不完整。');
      ids.add(row.id);
    }
    if (data.capture_devices !== undefined && (!Array.isArray(data.capture_devices) || data.capture_devices.some(item => !item || typeof item.device_id !== 'string' || !item.device_id.length || !/^[a-f0-9]{64}$/.test(item.key_id) || !Number.isSafeInteger(item.last_seen_at)))) throw new Error('作者设备列表格式错误，请刷新后重试。');
    if (data.capture && (typeof data.capture.active !== 'boolean' || typeof data.capture.device_id !== 'string' || !/^[a-f0-9]{64}$/.test(data.capture.key_id) || typeof data.capture.app_version !== 'string' || !data.capture.app_version.length || !Number.isSafeInteger(data.capture.expires_at) || (data.capture.completed_at !== null && !Number.isSafeInteger(data.capture.completed_at)) || (data.capture.release_id !== null && !Number.isSafeInteger(data.capture.release_id)) || (data.capture.binary_release_id !== undefined && data.capture.binary_release_id !== null && !Number.isSafeInteger(data.capture.binary_release_id)) || (data.capture.guard_release_id !== undefined && data.capture.guard_release_id !== null && !Number.isSafeInteger(data.capture.guard_release_id)))) throw new Error('采集窗口格式错误，请刷新后重试。');
    for (const source of [data, data.capture].filter(Boolean)) {
      for (const field of ['outcome', 'status', 'last_attempt_code']) if (source[field] !== undefined && source[field] !== null && (typeof source[field] !== 'string' || new TextEncoder().encode(source[field]).length > 128)) throw new Error('采集诊断状态格式错误，请刷新后重试。');
      if (source.last_attempt_at !== undefined && source.last_attempt_at !== null && (!Number.isSafeInteger(source.last_attempt_at) || source.last_attempt_at < 0)) throw new Error('采集诊断时间格式错误，请刷新后重试。');
    }
    if (data.ready_for_enforce && (!data.capture || !data.capture.completed_at || !data.capture.guard_release_id || (data.capture.outcome === 'dual' && !data.capture.binary_release_id))) throw new Error('安全基线完成状态缺少采集凭据，请刷新后重试。');
    return data;
  }

  async function assertIntegrationIntegrityCompatibility(appID, integrityEnabled) {
    const id = String(appID || '');
    if (!id) throw new Error('请先选择所属应用。');
    if (!featureAllowed('binary_integrity')) {
      if (integrityEnabled) throw new Error('当前版本未开放文件哈希校验，不能生成含该模块的接入包。');
      return;
    }
    const policy = validateIntegrationIntegrityPolicy(await api('binary_integrity', undefined, { app_id: id }), id);
    if (integrityEnabled) {
      const current = policy.releases.filter(row => row.app_version === policy.app_version);
      const approved = current.some(row => row.approved);
      const captureActive = !!(policy.capture && policy.capture.active && policy.capture.app_version === policy.app_version && policy.capture.expires_at > Math.floor(Date.now() / 1000));
      if (captureActive) return;
      // Building the final package must precede first device registration.
      // Runtime authorization and baseline approval remain server-controlled.
      if (policy.mode === 'off' || policy.mode === 'observe') return;
      if (policy.mode === 'enforce' && !approved) {
        throw new Error('该应用已启用拦截，但当前软件版本没有官方基线。请开启作者设备自动双基线，再生成这一次最终接入包。');
      }
      return;
    }
    if (policy.mode === 'enforce') {
      throw new Error('当前应用服务端正在拦截未批准版本，不能生成未启用文件哈希校验的接入包。请先到「文件哈希校验」改为「关闭」或「仅采集」，或勾选本页的「启用文件哈希校验」后重新生成。');
    }
  }

  function renderIntegrationIntegrity() {
    if (!$('integrate-integrity-list')) return;
    if (!featureAllowed('binary_integrity')) {
      $('integrate-integrity-list').replaceChildren(node('p', '当前版本未开放文件哈希校验，请升级正式授权后使用。', 'field-hint'));
      if ($('integrate-integrity-status')) $('integrate-integrity-status').textContent = '当前版本未开放文件哈希校验，请升级正式授权后使用。';
      applyIntegrationFeatureEntitlements(); return;
    }
    const policy = integrateIntegrityApp === String($('integrity-app').value || '') ? integrateIntegrityPolicy : null;
    $('integrity-version').textContent = policy ? '当前软件版本：' + policy.app_version + '。修改后台软件版本后，旧版本批准不自动沿用。' : '';
    $('integrate-integrity-mode').disabled = !policy || integrateIntegrityBusy;
    for (const id of ['integrity-manual-enabled', 'integrity-manual-hash', 'integrity-manual-scope', 'integrity-manual-arch', 'integrity-manual-image']) $(id).disabled = !policy || integrateIntegrityBusy;
    for (const id of ['integrity-ci-public-key', 'integrity-ci-envelope']) $(id).disabled = !policy || integrateIntegrityBusy;
    $('integrity-ci-key-save').disabled = !policy || integrateIntegrityBusy;
    $('integrity-ci-key-disable').disabled = !policy || integrateIntegrityBusy || !policy.ci_key;
    $('integrity-ci-import').disabled = !policy || integrateIntegrityBusy || !policy.ci_key;
    $('integrity-ci-key-status').textContent = !policy ? '请先选择应用。' : policy.ci_key ? `已登记 CI 公钥：${policy.ci_key.key_id}（${formatTime(policy.ci_key.updated_at)} 更新）。` : '尚未登记 CI 发布公钥；新清单不会自动批准。';
    $('integrate-integrity-reload').disabled = !$('integrity-app').value || integrateIntegrityBusy;
    $('integrate-integrity-save').disabled = !policy || integrateIntegrityBusy;
    $('integrate-integrity-update').disabled = !policy || integrateIntegrityBusy;
    $('integrate-integrity-close').disabled = !policy || integrateIntegrityBusy || policy.mode === 'off';
    $('integrate-integrity-confirm').disabled = integrateIntegrityBusy; $('integrate-integrity-cancel').disabled = integrateIntegrityBusy;
    renderIntegrityCapture(policy);
    const list = $('integrate-integrity-list');
    if (!policy || !policy.releases.length) { list.replaceChildren(node('p', '尚无官方基线。首次接入先生成完整最终包，在作者设备用测试卡验证一次登记设备，再在本页开启采集并用同一份 IPA/TIPA 再次验证。需要文件哈希时可在生成包前直接勾选，无需先有基线。高级用户也可手动填写。', 'field-hint')); return; }
    list.replaceChildren(...policy.releases.map(row => {
      const item = node('div', undefined, 'integrate-integrity-release'); const check = node('input'); check.type = 'checkbox'; check.checked = integrateIntegrityApproved.has(row.id); check.disabled = integrateIntegrityBusy || row.app_version !== policy.app_version; check.setAttribute('aria-label', `批准 ${row.image_name} ${row.arch} ${row.sha256}`);
      const autoApproved = !!(policy.capture && policy.capture.completed_at && policy.capture.release_id === row.id);
      const source = row.approval_source === 'ci' ? `CI 签名批准 · 清单 ${row.manifest_id.slice(0, 12)}… · 构建 ${row.build_id.slice(0, 12)}… · 接入 ${row.integration_id} · UUID ${row.macho_uuid}` : autoApproved ? '作者设备自动批准' : row.approval_source === 'manual' ? '人工批准' : '待高级核对';
      const times = [`首次采集 ${formatTime(row.first_seen_at)}`, `最近上报 ${formatTime(row.last_seen_at)}`];
      if (row.approval_source === 'ci') times.unshift(`CI 生成 ${formatTime(row.ci_generated_at)}`);
      const debugWarning = /\.debug\.dylib$/i.test(row.image_name) ? ' · ⚠ 调试构建重新编译会改变哈希，不建议作为正式发布基线' : '';
      const body = node('span'); body.append(node('strong', `版本 ${row.app_version} · ${row.scope === 'main' ? '主程序' : 'SDK 动态库'} · ${row.arch} · ${row.image_name}`), node('code', row.sha256), node('small', `${row.app_version !== policy.app_version ? '历史版本，不可用于当前版本' : source} · 上报 ${Number(row.report_count) || 0} 次 · ${times.join(' · ')}${debugWarning}`));
      check.addEventListener('change', () => { if (check.checked) integrateIntegrityApproved.add(row.id); else integrateIntegrityApproved.delete(row.id); $('integrate-integrity-review').hidden = true; $('integrate-integrity-confirm').onclick = null; });
      const remove = node('button', '删除', 'button secondary small'); remove.type = 'button'; remove.disabled = integrateIntegrityBusy || !row.deletable;
      remove.title = !row.deletable ? 'CI 签名记录属于审计链，不能直接删除' : row.approved ? '删除这条已批准的正式基线' : '删除这条未批准候选';
      remove.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        if (remove.disabled) return;
        const snapshot = { app_id: String(policy.app_id), expected_revision: policy.revision, release_id: row.id, allow_approved: row.approved };
        $('integrate-integrity-review-text').textContent = row.approved ? `删除正式文件哈希基线 ${row.image_name} · ${row.arch} · ${row.sha256}。已经发布这个包的客户将不再匹配此基线；若这是最后一条批准基线且当前正在拦截，系统会自动退回“仅观察”，避免全部客户被误拦截。` : `删除候选 ${row.image_name} · ${row.arch} · ${row.sha256}。仅删除这条未批准记录，不改变其他应用和正式基线。`;
        $('integrate-integrity-confirm').textContent = row.approved ? '确认删除正式基线' : '确认删除候选'; $('integrate-integrity-review').hidden = false; $('integrate-integrity-confirm').onclick = () => deleteIntegrityRelease(snapshot);
      });
      item.append(check, body, remove); return item;
    }));
  }

  async function deleteIntegrityRelease(snapshot) {
    const serial = integrateIntegritySerial;
    if (integrateIntegrityBusy || snapshot.app_id !== String($('integrity-app').value) || snapshot.app_id !== integrateIntegrityApp) return;
    integrateIntegrityBusy = true; renderIntegrationIntegrity();
    try {
      const data = await api('binary_integrity_release_remove', snapshot);
      if (serial !== integrateIntegritySerial || snapshot.app_id !== String($('integrity-app').value)) return;
      applyIntegrationIntegrityResponse(data, snapshot.app_id); renderIntegrationIntegrity();
      const result = data.delete_result || {}; $('integrate-integrity-status').textContent = result.was_approved ? `正式基线已删除；剩余批准 ${result.remaining_approved} 条${result.mode_changed ? '，因已无正式基线已自动退回仅观察。' : '。'}` : '未批准候选已删除，其他应用和正式基线未改变。'; toast(result.was_approved ? '文件哈希正式基线已删除。' : '文件哈希候选已删除。'); loadIntegrityOverview();
    } catch (error) {
      if (serial === integrateIntegritySerial) $('integrate-integrity-status').textContent = '删除失败：' + error.message + ' 请刷新候选后重试。';
    } finally {
      if (serial === integrateIntegritySerial) { integrateIntegrityBusy = false; renderIntegrationIntegrity(); }
    }
  }

  async function loadIntegrationIntegrity(background = false) {
    const appID = String($('integrity-app').value || ''); const serial = ++integrateIntegritySerial;
    const preserveCurrent = !!(appID && integrateIntegrityApp === appID && integrateIntegrityPolicy);
    integrateIntegrityRefreshing = true;
    if (!preserveCurrent) {
      integrateIntegrityApp = ''; integrateIntegrityPolicy = null; integrateIntegrityApproved.clear(); $('integrate-integrity-mode').value = 'off'; $('integrate-integrity-review').hidden = true; $('integrate-integrity-confirm').onclick = null;
      $('integrity-manual-enabled').checked = false; $('integrity-manual-hash').value = ''; $('integrity-manual-image').value = '';
      $('integrity-ci-public-key').value = ''; $('integrity-ci-envelope').value = ''; $('integrity-ci-import-status').textContent = '登记公钥后，粘贴 CI 工具生成的完整封套。';
    }
    if (!featureAllowed('binary_integrity')) { integrateIntegrityRefreshing = false; renderIntegrationIntegrity(); return; }
    if (!preserveCurrent) renderIntegrationIntegrity();
    if (!appID) { integrateIntegrityRefreshing = false; $('integrate-integrity-status').textContent = '请先选择所属应用。'; return; }
    if (!preserveCurrent || !background) $('integrate-integrity-status').textContent = preserveCurrent ? '正在后台刷新安全基线状态；当前设备、候选与表单保持不变。' : '正在读取安全基线配置…';
    try { const data = await api('binary_integrity', undefined, { app_id: appID });
      if (serial !== integrateIntegritySerial || appID !== String($('integrity-app').value)) return;
      integrateIntegrityApp = appID; applyIntegrationIntegrityResponse(data, appID); renderIntegrationIntegrity();
      $('integrate-integrity-status').textContent = `当前：${{ off: '关闭', observe: '仅采集，不拦截', enforce: '拦截未批准版本' }[data.mode]}。已批准 ${integrateIntegrityApproved.size} 个，共 ${data.releases.length} 个候选。`;
    } catch (error) {
      if (serial === integrateIntegritySerial) {
        if (preserveCurrent) {
          renderIntegrityCapture(integrateIntegrityPolicy);
          $('integrate-integrity-status').textContent = '后台刷新暂时失败，页面仍保留上一次有效状态：' + error.message;
        } else $('integrate-integrity-status').textContent = '读取失败：' + error.message;
      }
    } finally { if (serial === integrateIntegritySerial) integrateIntegrityRefreshing = false; }
  }

  function integrationIntegritySaveInput(modeOverride = null) {
    if (!featureAllowed('binary_integrity')) throw new Error('当前版本未开放文件哈希校验，请升级正式授权后使用。');
    const appID = String($('integrity-app').value || ''); const policy = integrateIntegrityPolicy; const mode = modeOverride === null ? $('integrate-integrity-mode').value : modeOverride;
    if (integrateIntegrityBusy || !policy || integrateIntegrityApp !== appID) throw new Error('请先读取当前应用的文件哈希配置。');
    if (!['off', 'observe', 'enforce'].includes(mode)) throw new Error('请选择有效的校验方式。');
    const knownIDs = new Set(policy.releases.map(row => row.id)); const approved = Array.from(integrateIntegrityApproved).sort((a, b) => a - b);
    if (approved.some(id => !knownIDs.has(id))) throw new Error('候选列表已变化，请刷新后重新勾选。');
    let manual;
    if ($('integrity-manual-enabled').checked) {
      const sha256 = $('integrity-manual-hash').value.trim().toLowerCase(); const scope = $('integrity-manual-scope').value; const arch = $('integrity-manual-arch').value; const image = $('integrity-manual-image').value.trim();
      if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('手动哈希须为完整的 64 位 SHA-256 十六进制值。');
      if (!['main', 'sdk'].includes(scope) || !['arm64', 'arm64e', 'x86_64'].includes(arch)) throw new Error('请选择正确的文件范围和架构。');
      if (!image || ['.', '..'].includes(image) || /[\\/:\u0000-\u001f\u007f]/.test(image) || new TextEncoder().encode(image).length > 128) throw new Error('文件名只能填写名称，不能包含路径、控制字符；最多 128 字节。');
      manual = { scheme: 'macho-text-v1', sha256, scope, arch, image_name: image, app_version: policy.app_version };
    }
    if (mode === 'enforce' && !approved.length && !manual) throw new Error('启用拦截前，至少核对并勾选一个官方版本，或手动批准正确哈希；首次接入可先使用“仅采集”。');
    return { app_id: appID, expected_revision: policy.revision, mode, approved_ids: approved, ...(manual ? { manual_release: manual } : {}) };
  }

  async function saveIntegrationIntegrity(snapshot) {
    const serial = integrateIntegritySerial;
    if (integrateIntegrityBusy || snapshot.app_id !== String($('integrity-app').value) || snapshot.app_id !== integrateIntegrityApp) return;
    integrateIntegrityBusy = true; renderIntegrationIntegrity();
    try { const data = await api('binary_integrity_save', snapshot);
      if (serial !== integrateIntegritySerial || snapshot.app_id !== String($('integrity-app').value)) return;
      integrateIntegrityPolicy = validateIntegrationIntegrityPolicy(data, snapshot.app_id); integrateIntegrityApproved.clear(); data.releases.filter(row => row.approved).forEach(row => integrateIntegrityApproved.add(row.id)); $('integrate-integrity-mode').value = data.mode; $('integrate-integrity-review').hidden = true; $('integrate-integrity-confirm').onclick = null;
      $('integrity-manual-enabled').checked = false; $('integrity-manual-hash').value = ''; $('integrity-manual-image').value = '';
      $('integrate-integrity-status').textContent = `已保存：${{ off: '关闭', observe: '仅采集，不拦截', enforce: '拦截未批准版本' }[data.mode]}；批准 ${integrateIntegrityApproved.size} 个版本。`; toast('文件哈希校验设置已保存。'); loadIntegrityOverview();
    } catch (error) { if (serial === integrateIntegritySerial) $('integrate-integrity-status').textContent = '保存失败：' + error.message + ' 请刷新候选版本后重新确认。'; }
    finally { if (serial === integrateIntegritySerial) { integrateIntegrityBusy = false; renderIntegrationIntegrity(); } }
  }

  async function beginIntegritySoftwareUpdate(snapshot) {
    const serial = integrateIntegritySerial;
    if (integrateIntegrityBusy || snapshot.app_id !== integrateIntegrityApp) return;
    integrateIntegrityBusy = true; renderIntegrationIntegrity();
    try {
      await api('integrity_revision_begin', snapshot);
      if (serial !== integrateIntegritySerial || snapshot.app_id !== String($('integrity-app').value)) return;
      integrateIntegrityBusy = false;
      await loadIntegrationIntegrity();
      $('integrate-integrity-status').textContent = '已进入软件更新：文件哈希与守卫指纹均为仅观察，旧正式基线已保留。请构建新的最终 IPA/TIPA 后重新开启自动双基线。';
      toast('已安全进入软件更新模式。'); loadIntegrityOverview();
    } catch (error) {
      if (serial === integrateIntegritySerial) $('integrate-integrity-status').textContent = '开始软件更新失败：' + error.message;
    } finally {
      if (serial === integrateIntegritySerial) { integrateIntegrityBusy = false; renderIntegrationIntegrity(); }
    }
  }

  function newIntegrationID() {
    const bytes = new Uint8Array(8);
    let id;
    do {
      crypto.getRandomValues(bytes);
      id = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    } while (id === '0000000000000000');
    return id;
  }

  function integrationIsContextHeader(name) { return /\.(?:h|hpp)$/i.test(String(name||'')); }
  function inferredIntegrationFilename(source) {
    const text=String(source||''),swift=/^\s*import\s+(?:Foundation|UIKit|SwiftUI|Combine|Darwin|ObjectiveC)\b/m.test(text)||/\bfunc\s+[\p{L}_][\p{L}\p{N}_]*\s*(?:<[^>{}\n]+>\s*)?\(/u.test(text)||/\b(?:let|var)\s+[\p{L}_][\p{L}\p{N}_]*\s*(?::|=)/u.test(text)||/\b(?:actor|extension|protocol)\s+[\p{L}_][\p{L}\p{N}_]*\s*(?:[:{]|\b)/u.test(text)||/\benum\s+[\p{L}_][\p{L}\p{N}_]*[^{}]*\{[^{}]*\bcase\b/u.test(text)||/\b(?:struct|class|enum)\s+[\p{L}_][\p{L}\p{N}_]*(?:\s*:\s*[^{}]+)?\s*\{[^{}]*\}(?!\s*;)/u.test(text),objc=/(?:^\s*#\s*import\b|@(?:interface|implementation|protocol|class|selector|autoreleasepool|property|synthesize|dynamic)\b|\b(?:NSString|NSArray|NSDictionary|NSData|NSObject|UIView|UIViewController|UIApplication)\s*\*)/m.test(text),cpp=/\b(?:namespace\s+[A-Za-z_]\w*\s*\{|template\s*<|std\s*::|constexpr\b|decltype\s*\(|(?:static|reinterpret|const|dynamic)_cast\s*<|using\s+namespace\b|class\s+[A-Za-z_]\w*\s*(?:final\s*)?(?:[:{])|extern\s+"C"|(?:new|delete)\s+[A-Za-z_:]|[A-Za-z_]\w*(?:::\w+)*(?:\s*<[^>\n]+>)?\s*&&?\s*[A-Za-z_]\w*\s*[,)=])/.test(text);
    return 'PastedCode.'+(swift?'swift':objc&&cpp?'mm':objc?'m':cpp?'cpp':'c');
  }
  function currentIntegrationFilename() {
    const explicit=$('integrate-filename')?.value.trim();
    if(explicit)return explicit;
    if(integrateActiveFile)return integrateActiveFile;
    const source=$('integrate-input')?.value||'';
    return source.trim()?inferredIntegrationFilename(source):'';
  }
  function currentIntegrationLanguage() { const source=$('integrate-input').value;return sourceTools ? sourceTools.language(currentIntegrationFilename(),source) : 'objc'; }
  function rememberIntegrationFile() {
    if (!integrateActiveFile || !integrateFiles.has(integrateActiveFile)) return;
    const file=integrateFiles.get(integrateActiveFile);
    if(integrationIsContextHeader(file.name)){file.contextOnly=true;file.choices=new Map();file.mappings=new Map();file.auto=new Map();file.manual=new Map();return;}
    Object.assign(file, {source:$('integrate-input').value, choices:new Map(integrateChoices), mappings:new Map(integrateMappings), auto:new Map(integrateAutoParameters), manual:new Map(integrateManualAutoParameters)});
  }
  function useIntegrationFile(file, render = true) {
    integrateActiveFile = file.name; $('integrate-input').value = file.source; $('integrate-input').readOnly=integrationIsContextHeader(file.name); $('integrate-filename').value = file.name;
    for (const [target, values] of [[integrateChoices,file.choices],[integrateMappings,file.mappings],[integrateAutoParameters,file.auto],[integrateManualAutoParameters,file.manual]]) { target.clear(); for(const [key,value] of values || []) target.set(key,{...value}); }
    // choices/mappings contain strings, rather than records.
    integrateChoices.clear(); for(const [key,value] of file.choices || []) integrateChoices.set(key,value);
    integrateMappings.clear(); for(const [key,value] of file.mappings || []) integrateMappings.set(key,value);
    if (render) { renderFunctionPicker(); renderIntegrationFileList(); }
  }
  function autoProtectIntegrationFile(file) {
    file.contextOnly=integrationIsContextHeader(file.name);
    if(file.contextOnly){file.choices=new Map();file.mappings=new Map();file.auto=new Map();file.manual=new Map();file.coverage={contextOnly:true,identified:0,protected:0,retained:[],unsupported:[]};useIntegrationFile(file,false);return file.coverage;}
    useIntegrationFile(file,false);
    const items=findFunctions(file.source),chosen=new Map(),retained=[],unsupported=[];
    for(const item of items){
      const name=String(item.name||item.selector||'');
      if(item.ctor||item.load||integrationIsCleanup(item)||integrationIsLifecycle(item)||/(?:^|::|\.)main$/.test(name)||/^(?:UIApplicationMain|NSApplicationMain|NSExtensionMain)$/.test(name)){retained.push(item.label);continue;}
      if(item.ret)chosen.set(item.key,'guard');else unsupported.push(item.label+'：'+(item.diagnostic||item.returnType||'无法推断拒绝策略'));
    }
    for(const warning of integrationUnsupportedOffsetCandidates(file.source,null,items))if(warning.ownerKeys.some(key=>chosen.has(key)))unsupported.push(`第 ${warning.line} 行 ${warning.label}：${warning.reason}，请改为业务函数内的普通局部偏移`);
    file.choices=chosen;
    for(const candidate of automaticIntegrationParameters(file.source))if(!file.auto.has(candidate.id))file.auto.set(candidate.id,{...candidate,selected:chosen.has(candidate.owner.key)&&!candidate.uncertain&&!integrationIsCleanup(candidate.owner)&&!integrationIsLifecycle(candidate.owner)});
    file.coverage={identified:items.length,protected:chosen.size,retained,unsupported};
    return file.coverage;
  }
  function integrationCoverageText(file) {
    if(integrationIsContextHeader(file.name))return '声明依赖 · 原文保留 · 未添加验证';
    const info=file.coverage;
    if(!info)return sourceTools.language(file.name,file.source)+' · '+new TextEncoder().encode(file.source).length+' 字节';
    return '已自动保护 '+file.choices.size+' / '+info.identified+' 个函数'+(info.retained.length?' · 系统/清理入口保留 '+info.retained.length+' 个':'')+(info.unsupported.length?' · 需确认 '+info.unsupported.length+' 项':'');
  }
  function renderIntegrationFileList() {
    const list=$('integrate-files-list'); if(!list)return;
    list.replaceChildren(...[...integrateFiles.values()].map(file=>{
      const row=node('div',undefined,'function-row'),open=node('button',file.name,'button secondary small'),remove=node('button','移除','button secondary small');open.type=remove.type='button';open.setAttribute('aria-pressed',String(file.name===integrateActiveFile));
      open.addEventListener('click',()=>{rememberIntegrationFile();useIntegrationFile(file);});remove.addEventListener('click',()=>{rememberIntegrationFile();integrateFiles.delete(file.name);if(integrateActiveFile===file.name){const next=integrateFiles.values().next().value;if(next)useIntegrationFile(next);else{integrateActiveFile='';$('integrate-input').value='';$('integrate-input').readOnly=false;integrateChoices.clear();integrateMappings.clear();integrateAutoParameters.clear();integrateManualAutoParameters.clear();renderFunctionPicker();}}invalidateIntegration();renderIntegrationFileList();});row.append(open,node('small',integrationCoverageText(file)),remove);if(file.coverage?.unsupported.length){const details=node('details'),title=node('summary','查看需确认的函数');details.append(title,...file.coverage.unsupported.map(text=>node('p',text,'field-hint')));row.append(details);}return row;
    }));
    $('integrate-files-status').textContent=integrateFiles.size?`已加入 ${integrateFiles.size} 个文件（含 ${[...integrateFiles.values()].filter(file=>integrationIsContextHeader(file.name)).length} 个声明依赖），已自动选择实现文件的业务函数；声明头原文保留、不添加验证。`:'可直接粘贴，系统会在浏览器内自动识别代码类型和函数；点击生成后，源码才经端到端加密中央通道交给私有引擎临时处理，密文任务到期自动清理。';
  }
  async function addIntegrationFiles(files) {
    message('integrate-error','');
    try {
      rememberIntegrationFile();const incoming=Array.from(files);if(!incoming.length)return;
      if(!integrateActiveFile&&$('integrate-input').value.trim()){
        const name=sourceTools.filename(currentIntegrationFilename());
        integrateFiles.set(name,{name,source:$('integrate-input').value,choices:new Map(integrateChoices),mappings:new Map(integrateMappings),auto:new Map(integrateAutoParameters),manual:new Map(integrateManualAutoParameters)});
        integrateActiveFile=name;
      }
      // Early feedback is provisional: another drop can finish while bytes are read.
      if(integrateFiles.size+incoming.length>64)throw new Error('当前一次最多处理 64 个业务文件。');
      const names=new Set([...integrateFiles.keys()].map(name=>name.toLocaleLowerCase('en-US'))),pending=[];
      for(const file of incoming){
        const name=sourceTools.filename(file.name);
        if(/^RootLicenseProjectBridge(?:\.|_)/i.test(name))throw new Error('RootLicenseProjectBridge 文件名为接入包保留名称。');
        if(names.has(name.toLocaleLowerCase('en-US')))throw new Error('文件名重复：'+name+'。请先移除旧文件或使用不同名称。');
        if(file.size>15*1024*1024)throw new Error(name+' 超过 15 MiB。');
        const decoded=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()),source=integrationIsContextHeader(name)?decoded:decoded.replace(/\r\n?/g,'\n');
        if(source.includes('\0'))throw new Error(name+' 含空字节，不能作为源码处理。');
        if(new TextEncoder().encode(source).length>15*1024*1024)throw new Error(name+' 超过 15 MiB。');
        sourceTools.scan(source);names.add(name.toLocaleLowerCase('en-US'));
        pending.push({name,source,choices:new Map(),mappings:new Map(),auto:new Map(),manual:new Map()});
      }
      // No await below: validate the current map, prepare every choice, then
      // commit the entire batch. A concurrent import never overwrites a file.
      rememberIntegrationFile();
      const currentNames=new Set([...integrateFiles.keys()].map(name=>name.toLocaleLowerCase('en-US')));
      if(integrateFiles.size+pending.length>64)throw new Error('当前一次最多处理 64 个业务文件；其他导入已完成，请减少本批文件。');
      for(const file of pending){
        const key=file.name.toLocaleLowerCase('en-US');
        if(currentNames.has(key))throw new Error('文件名重复：'+file.name+'。其他导入已完成，请先移除旧文件或使用不同名称。');
        currentNames.add(key);
      }
      const total=[...integrateFiles.values(),...pending].reduce((size,file)=>size+new TextEncoder().encode(file.source).length,0);
      if(total>15*1024*1024)throw new Error('所有源码合计最多 15 MiB；请减少本批文件后重试。');
      const previousActive=integrateActiveFile,previousView={name:currentIntegrationFilename(),source:$('integrate-input').value,choices:new Map(integrateChoices),mappings:new Map(integrateMappings),auto:new Map(integrateAutoParameters),manual:new Map(integrateManualAutoParameters)};
      let committed=false;
      try {
        for(const file of pending)autoProtectIntegrationFile(file);
        for(const file of pending)integrateFiles.set(file.name,file);
        committed=true;
        useIntegrationFile(pending[0]);
      }catch(error){
        if(!committed){useIntegrationFile(previousView,false);integrateActiveFile=previousActive;}
        throw error;
      }
    }catch(error){message('integrate-error',error.message||'无法读取 UTF-8 源码文件。');}
  }


  function setupIntegrationFiles() {
    if(!sourceTools)return;
    const panel=node('section',undefined,'integrate-cloud-panel'),filenameOptions=node('details'),filenameSummary=node('summary','高级：自定义输出文件名（可选）'),label=node('label','输出文件名（可选）'),name=node('input');name.id='integrate-filename';name.type='text';name.value='';name.placeholder='不填会根据代码自动识别；拖入文件保留原名';name.autocomplete='off';name.maxLength=160;label.append(name);filenameOptions.append(filenameSummary,label,node('p','直接粘贴会自动生成 PastedCode.m / .mm / .c / .cpp / .swift；完整粘贴原文件时，安装脚本会用源码哈希唯一匹配真实文件。也可在这里填写原文件名。','field-hint'));
    const picker=node('input');picker.type='file';picker.multiple=true;picker.accept='.m,.mm,.swift,.c,.cc,.cpp,.cxx,.h,.hpp';picker.id='integrate-files';picker.hidden=true;picker.setAttribute('aria-label','选择一个或多个源码文件');
    const list=node('div');list.id='integrate-files-list';const status=node('p',undefined,'field-hint');status.id='integrate-files-status';status.setAttribute('role','status');
    const drop=node('div',undefined,'integrate-dropzone');drop.id='integrate-dropzone';drop.style.cssText='border:2px dashed #cbd5e1;border-radius:12px;padding:22px;text-align:center;margin-bottom:14px';const choose=node('button','选择需要验证的多个文件','button primary');choose.type='button';choose.onclick=()=>picker.click();drop.append(node('strong','把需要加验证的文件直接拖到这里'),node('p','自动识别文件名，验证实现文件的业务函数；可同时加入 .h / .hpp 声明依赖，统一下载。','field-hint'),choose);
    panel.append(drop,filenameOptions,picker,status,list,node('p','支持 .m / .mm / Swift / C / C++；.h / .hpp 仅作只读声明上下文，不添加验证。批量保留文件名与调用时机；复杂模板、引用返回、Swift 结果构建器等无法安全推断时会提示。支持 Swift 明确整数类型的地址和偏移云端替换、C++ 命名空间/重载/类方法及条件编译。','field-hint'));$('integrate-input').before(panel);
    const again=node('button','重新自动选择全部文件','button secondary small');again.type='button';again.onclick=()=>{rememberIntegrationFile();const active=integrateActiveFile;for(const file of integrateFiles.values())autoProtectIntegrationFile(file);if(active&&integrateFiles.has(active))useIntegrationFile(integrateFiles.get(active));invalidateIntegration();renderIntegrationFileList();};panel.append(again);
    picker.addEventListener('change',async()=>{await addIntegrationFiles(picker.files);picker.value='';});
    drop.addEventListener('dragover',event=>{event.preventDefault();event.dataTransfer.dropEffect='copy';drop.style.borderColor='#475569';});drop.addEventListener('dragleave',()=>{drop.style.borderColor='#cbd5e1';});drop.addEventListener('drop',event=>{event.preventDefault();drop.style.borderColor='#cbd5e1';if(event.dataTransfer?.files.length)addIntegrationFiles(event.dataTransfer.files);});
    for(const eventName of ['dragenter','dragover'])$('integrate-input').addEventListener(eventName,event=>{if(event.dataTransfer?.types.includes('Files')){event.preventDefault();event.dataTransfer.dropEffect='copy';}});
    $('integrate-input').addEventListener('drop',event=>{if(event.dataTransfer?.files.length){event.preventDefault();addIntegrationFiles(event.dataTransfer.files);}});
    name.addEventListener('change',()=>{
      const previousActive=integrateActiveFile,previousFile=integrateFiles.get(previousActive);let committedName=null;
      invalidateIntegration();
      try {
        if(!name.value.trim()){
          if(previousFile)name.value=previousFile.name;
          else{integrateChoices.clear();integrateMappings.clear();integrateAutoParameters.clear();integrateManualAutoParameters.clear();renderFunctionPicker();renderIntegrationFileList();}
          message('integrate-error','');
          return;
        }
        const next=sourceTools.filename(name.value);
        if(previousFile){
          rememberIntegrationFile();
          if([...integrateFiles.keys()].some(key=>key!==previousActive&&key.toLocaleLowerCase('en-US')===next.toLocaleLowerCase('en-US')))throw new Error('文件名已存在。');
          const languageChanged=sourceTools.language(previousFile.name,previousFile.source)!==sourceTools.language(next,previousFile.source);
          const renamed={...previousFile,name:next};
          if(languageChanged||integrationIsContextHeader(previousFile.name)!==integrationIsContextHeader(next)){
            renamed.choices=new Map();renamed.mappings=new Map();renamed.auto=new Map();renamed.manual=new Map();delete renamed.coverage;
            // Rebuild policy using the new language before replacing the old map entry.
            autoProtectIntegrationFile(renamed);
          }
          integrateFiles.delete(previousActive);integrateFiles.set(next,renamed);integrateActiveFile=next;committedName=next;
          useIntegrationFile(renamed);
          return;
        }
        // A loose pasted file has no stored policy to preserve.
        integrateChoices.clear();integrateMappings.clear();integrateAutoParameters.clear();integrateManualAutoParameters.clear();
        renderFunctionPicker();renderIntegrationFileList();
      }catch(error){
        if(previousFile){if(committedName!==null){integrateFiles.delete(committedName);integrateFiles.set(previousActive,previousFile);}useIntegrationFile(previousFile,false);integrateActiveFile=previousActive;}
        message('integrate-error',error.message);
      }
    });
    renderIntegrationFileList();
  }
  function prepareCentralIntegrationSnapshot() {
    assertIntegrationFeatureSelections();
    if (!sourceTools) throw new Error('源码分析模块未加载，请刷新页面。');
    rememberIntegrationFile();
    const name = sourceTools.filename(currentIntegrationFilename());
    const active = integrateActiveFile;
    const loose = { name, source: $('integrate-input').value, choices: new Map(integrateChoices), mappings: new Map(integrateMappings), auto: new Map(integrateAutoParameters), manual: new Map(integrateManualAutoParameters) };
    const sourceFiles = integrateFiles.size ? [...integrateFiles.values()] : [loose];
    if (!sourceFiles.length || sourceFiles.length > 64) throw new Error('一次最多处理 64 个业务文件。');
    const appID = String($('integrate-cloud-app').value || '');
    if (!appID) throw new Error('请先选择接入应用。');
    const integrationID = integrateBatchIdentity || newIntegrationID();
    integrateBatchIdentity = integrationID;
    const payloadFiles = [], selections = {}, replacements = {}, requiredParameters = new Set(), selectedParameters = [], snapshotFiles = [];
    try {
      for (const file of sourceFiles) {
        const copy = { name: sourceTools.filename(file.name), source: String(file.source || ''), choices: new Map(file.choices || []), mappings: new Map(file.mappings || []), auto: new Map(file.auto || []), manual: new Map(file.manual || []), contextOnly: integrationIsContextHeader(file.name) };
        snapshotFiles.push(copy);
        payloadFiles.push({ name: copy.name, content: copy.source });
        if (copy.contextOnly) continue;
        useIntegrationFile(copy, false);
        const discovered = findFunctions(copy.source), known = new Set(discovered.map((item) => item.key)), fileSelections = {};
        for (const [key, choice] of copy.choices) {
          if (!known.has(key)) throw new Error(copy.name + ' 的函数选择已失效，请重新自动选择。');
          if (['guard', 'guard-value-init', 'run'].includes(choice)) fileSelections[key] = choice;
        }
        if (Object.keys(fileSelections).length) selections[copy.name] = fileSelections;
        const mappings = new Map(copy.mappings);
        const automatic = [...copy.auto.values(), ...copy.manual.values()].filter((item) => item && item.selected);
        for (const item of automatic) { mappings.set(item.id, item.key); selectedParameters.push(item); }
        const blocked = integrationUnsupportedOffsetCandidates(copy.source).filter((warning) => warning.ownerKeys.some((key) => Object.prototype.hasOwnProperty.call(fileSelections, key)));
        if (blocked.length) {
          const first = blocked[0];
          throw new Error(copy.name + ' 第 ' + first.line + ' 行 ' + first.label + '：' + first.reason + '。请改为所选业务函数内的普通局部地址或偏移。');
        }
        const fileReplacements = [];
        for (const candidate of integrationLiterals(copy.source)) {
          const parameterKey = mappings.get(candidate.id);
          if (!parameterKey) continue;
          if (!known.has(candidate.owner.key)) throw new Error(copy.name + ' 的云端数值所属函数已变化，请重新选择。');
          fileReplacements.push({ candidate_id: candidate.id, parameter_key: parameterKey, owner_key: candidate.owner.key });
          requiredParameters.add(parameterKey);
        }
        if (fileReplacements.length) replacements[copy.name] = fileReplacements;
      }
    } finally {
      if (active && integrateFiles.has(active)) useIntegrationFile(integrateFiles.get(active), false);
      else { integrateActiveFile = active; useIntegrationFile(loose, false); integrateActiveFile = active; }
    }
    return {
      integrationID, appID, files: snapshotFiles, selectedParameters,
      payload: { v: 1, sdk_version: '40600', files: payloadFiles },
      options: { one_click: { integration_id: integrationID, protect_all: false, selections, replacements } },
      requiredParameters: [...requiredParameters],
      obfuscationEnabled: featureAllowed('obfuscation') && !!$('integrate-obfuscate-enabled')?.checked,
      integrityEnabled: featureAllowed('binary_integrity') && !!$('integrate-integrity-enabled')?.checked
    };
  }

  function centralIntegrationCloud(snapshot) {
    const required = [];
    const automatic = $('integrate-auto-function-enabled')?.checked ? integrateAutoCloudByApp.get(snapshot.appID) : null;
    if ($('integrate-auto-function-enabled')?.checked && (!automatic || automatic.integrationID !== snapshot.integrationID)) throw new Error('专属授权云函数尚未准备好，请重新生成。');
    if (automatic) required.push({
      name: automatic.name, json: automatic.json, mode: 'prefetch',
      cache_key: 'cloud.auth.' + snapshot.integrationID, marker: automatic.marker
    });
    const custom = integrationFunctionSelection(snapshot.appID);
    if (custom && !required.some((item) => item.name === custom.name)) required.push({
      name: custom.name, json: custom.json, mode: custom.mode, cache_key: 'cloud.result.' + snapshot.integrationID
    });
    return required;
  }

  const integrationSDKFiles = new Set([
    'www.h', 'www.m', 'RootLicenseAPI.h', 'RootLicenseAPI.m', 'RootLicenseInternal.h',
    'RootLicenseProof.h', 'RootLicenseProof.m', 'RootLicenseVault.h', 'RootLicenseVault.m',
    'RootLicenseEndpoint.h', 'RootLicenseEndpoint.m', 'RootLicenseRemoteValue.h', 'RootLicenseRemoteValue.m',
    'RootLicenseNames.h', 'RootLicenseGlassAlert.h', 'RootLicenseGlassAlert.m', 'RootLicenseDeviceProof.h',
    'RootLicenseDeviceProof.m', 'RootLicenseTransport.h', 'RootLicenseTransport.m', 'RootLicenseIMPGuard.h',
    'RootLicenseCodeGuard.h', 'RootLicenseSourceGuard.h', 'RootLicenseParameterEnvelope.h',
    'RootLicenseParameterEnvelope.m', 'RootLicenseWire.h', 'RootLicenseWire.m',
    'RootLicenseRuntimeRisk.h', 'RootLicenseRuntimeRisk.m'
  ]);
  const integrationIntegrityFiles = new Set(['RootLicenseIntegrity.h', 'RootLicenseIntegrity.m']);
  const integrationLocalConfigFiles = new Set([
    'RootLicenseConfig.h', 'RootLicenseTrust.h', 'RootLicenseTransportTrust.h', 'RootLicenseTrustSeal.h', 'RootLicenseBuildOptions.h'
  ]);
  const integrationConfigurationDependencies = [
    [/\b(?:ROOT_CONFIG_TOKEN|ROOT_WIRE_PUBLIC_KEY_BASE64)\b/, 'RootLicenseConfig.h'],
    [/\bROOT_LICENSE_SIGNING_PUBLIC_KEY\b/, 'RootLicenseTrust.h'],
    [/\bROOT_LICENSE_TLS_(?:HOST|SPKI_SHA256_CURRENT|SPKI_SHA256_BACKUP)\b/, 'RootLicenseTransportTrust.h'],
    [/\bROOT_LICENSE_TRUST_SEAL_[A-Z0-9_]+\b/, 'RootLicenseTrustSeal.h'],
    [/\bROOT_LICENSE_(?:ENABLE_INTEGRITY|ENABLE_GUARD_FINGERPRINT|ENABLE_RUNTIME_RISK|ALLOW_DEBUG|RUNTIME_RISK_PROFILE)\b/, 'RootLicenseBuildOptions.h']
  ];

  function validateIntegrationConfigurationIncludes(source, fail) {
    if (typeof source !== 'string' || !source) fail();
    for (const [usage, header] of integrationConfigurationDependencies) {
      if (!usage.test(source)) continue;
      const escaped = header.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const include = new RegExp('^\\s*#\\s*(?:import|include)\\s*[<"]' + escaped + '[>"](?:\\s*//.*)?$', 'm');
      if (!include.test(source)) fail();
    }
  }

  function validateCentralIntegrationBundle(report, snapshot) {
    const fail = () => { throw new Error('中央引擎返回的 SDK 接入包无效，请刷新后重新生成。'); };
    const bundle = report?.bundle;
    const expectedFields = ['build_manifest', 'cloud_entry_call', 'entry_capability_count', 'guard_fingerprint_enabled', 'integration_id',
      'sdk_files', 'sdk_template_version', 'support_files', 'target_count', 'v'];
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)
      || Object.keys(bundle).sort().join(',') !== expectedFields.join(',')
      || bundle.v !== 1 || bundle.integration_id !== snapshot.integrationID
      || bundle.sdk_template_version !== '2026120101'
      || typeof bundle.guard_fingerprint_enabled !== 'boolean'
      || bundle.guard_fingerprint_enabled !== featureAllowed('binary_integrity')
      || !Number.isSafeInteger(bundle.entry_capability_count) || bundle.entry_capability_count < 1
      || bundle.entry_capability_count > 256 || bundle.entry_capability_count !== report.protectedCount
      || bundle.target_count !== bundle.entry_capability_count * 2
      || typeof bundle.cloud_entry_call !== 'string'
      || (bundle.cloud_entry_call && !/^[A-Za-z_][A-Za-z0-9_]{0,95}\(\);$/.test(bundle.cloud_entry_call))) fail();

    const manifest = bundle.build_manifest;
    const runtime = manifest?.runtime_risk;
    const syscall = runtime?.syscall_table;
    const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
    const sensorsByProfile = ['p_traced','dyld_insert_environment','dyld_path_set_digest','cs_debugged_observe'];
    const bitValues = runtime?.sensor_bits && sensorsByProfile.map(name => runtime.sensor_bits[name]);
    const expectedOrder = (() => {
      const available = sensorsByProfile.slice(), output = []; let rank = Number(runtime?.variant || 0) % 24;
      while (available.length) { const pick = rank % available.length; rank = Math.floor(rank / available.length); output.push(available.splice(pick, 1)[0]); }
      return output;
    })();
    if (!exact(manifest, ['v','manifest_id','integration_id','sdk_template_version','runtime_risk'])
      || manifest.v !== 1 || !/^[0-9a-f]{64}$/.test(manifest.manifest_id)
      || manifest.integration_id !== snapshot.integrationID || manifest.sdk_template_version !== '2026120101'
      || !exact(runtime, ['v','mode','deployment','profile_version','profile','sensors','sensor_bits','check_order','sampling_budget','coverage_cycle','interval_min_ms','interval_max_ms','seed','mix','variant','variant_digest','svc_immediates','syscall_table'])
      || runtime.v !== 1 || runtime.mode !== 'observe' || runtime.deployment !== 'release_device'
      || runtime.profile_version !== 2 || runtime.profile !== 2
      || !Array.isArray(runtime.sensors) || runtime.sensors.join(',') !== sensorsByProfile.join(',')
      || !exact(runtime.sensor_bits, sensorsByProfile) || bitValues.some(value => !Number.isInteger(value) || value < 0 || value > 27)
      || new Set(bitValues).size !== sensorsByProfile.length
      || !Array.isArray(runtime.check_order) || runtime.check_order.length !== sensorsByProfile.length
      || new Set(runtime.check_order).size !== sensorsByProfile.length || sensorsByProfile.some(name => !runtime.check_order.includes(name))
      || runtime.check_order.join(',') !== expectedOrder.join(',')
      || !Number.isInteger(runtime.sampling_budget) || runtime.sampling_budget < 1 || runtime.sampling_budget > sensorsByProfile.length
      || runtime.coverage_cycle !== Math.ceil(sensorsByProfile.length / runtime.sampling_budget)
      || !Number.isInteger(runtime.interval_min_ms) || runtime.interval_min_ms < 15000 || runtime.interval_min_ms > 45000
      || !Number.isInteger(runtime.interval_max_ms) || runtime.interval_max_ms <= runtime.interval_min_ms || runtime.interval_max_ms > 75000
      || !/^[0-9a-f]{8}$/.test(runtime.seed) || !exact(runtime.mix, ['xor','odd','add'])
      || !['xor','odd','add'].every(key => /^[0-9a-f]{8}$/.test(runtime.mix[key]))
      || (Number.parseInt(runtime.mix.odd, 16) & 1) !== 1
      || !Number.isInteger(runtime.variant) || runtime.variant < 0 || runtime.variant > 23
      || !/^[0-9a-f]{64}$/.test(runtime.variant_digest)
      || !exact(runtime.svc_immediates, ['getpid','sysctl','csops','ptrace'])
      || !Object.values(runtime.svc_immediates).every(value => Number.isInteger(value) && value >= 1 && value <= 255)
      || new Set(Object.values(runtime.svc_immediates)).size !== 4
      || !exact(syscall, ['id','version','architecture','deployment_min','maximum_tested','mode'])
      || syscall.id !== 'darwin-arm64-v1' || syscall.version !== 1 || syscall.architecture !== 'arm64'
      || syscall.deployment_min !== 14 || syscall.maximum_tested !== 26 || syscall.mode !== 'observe_only') fail();

    const encoder = new TextEncoder();
    let totalBytes = 0;
    function files(rows, required, optional, maxBytes) {
      if (!Array.isArray(rows) || rows.length < required.size || rows.length > required.size + optional.size) fail();
      const seen = new Set();
      const result = rows.map(file => {
        if (!file || typeof file !== 'object' || Array.isArray(file)
          || Object.keys(file).sort().join(',') !== 'content,name'
          || typeof file.name !== 'string' || (!required.has(file.name) && !optional.has(file.name))
          || seen.has(file.name) || typeof file.content !== 'string'
          || !file.content || file.content.length > maxBytes || file.content.includes('\0')) fail();
        const bytes = encoder.encode(file.content).byteLength;
        totalBytes += bytes;
        if (bytes > maxBytes || totalBytes > 8 * 1024 * 1024) fail();
        seen.add(file.name);
        return { name: file.name, code: file.content };
      });
      if ([...required].some(name => !seen.has(name))) fail();
      return result;
    }

    const requiredSDK = new Set(integrationSDKFiles);
    if (snapshot.integrityEnabled) for (const name of integrationIntegrityFiles) requiredSDK.add(name);
    const optionalSDK = new Set(integrationLocalConfigFiles);
    if (!snapshot.integrityEnabled) for (const name of integrationIntegrityFiles) optionalSDK.add(name);
    const sdkFiles = files(bundle.sdk_files, requiredSDK, optionalSDK, 1024 * 1024);
    const implementation = sdkFiles.find(file => file.name === 'www.m')?.code;
    validateIntegrationConfigurationIncludes(implementation, fail);
    const requiredSupport = new Set(['RootLicenseProjectBridge.h', 'RootLicenseProjectBridge.m']);
    if (snapshot.files.some(file => /\.swift$/i.test(file.name))) {
      requiredSupport.add('RootLicenseProjectBridge.swift');
    }
    const supportFiles = files(bundle.support_files, requiredSupport, new Set(), 4 * 1024 * 1024);
    const names = sdkFiles.find(file => file.name === 'RootLicenseNames.h').code;
    const randomizedMappings = Array.from(names.matchAll(/^#define[ \t]+(Root[A-Za-z0-9_]+)[ \t]+([A-Za-z][A-Za-z0-9]{23,31})$/gm));
    const randomizedValues = randomizedMappings.map(match => match[2]);
    if (randomizedMappings.length < 100 || new Set(randomizedMappings.map(match => match[1])).size !== randomizedMappings.length
      || new Set(randomizedValues).size !== randomizedValues.length || randomizedValues.some(value => /^Root/.test(value))) fail();
    const define = (key, value) => {
      const lines = names.match(new RegExp('^#define[ \\t]+' + key + '\\b[^\\r\\n]*', 'gm')) || [];
      return lines.length === 1 && lines[0].trim().split(/[ \t]+/).slice(2).join(' ') === value;
    };
    if (!define('ROOT_LICENSE_INTEGRATION_ID', '0x' + snapshot.integrationID + 'ULL')
      || !define('ROOT_LICENSE_SOURCE_GUARD_REQUIRED', '1')
      || !define('ROOT_LICENSE_SOURCE_TARGET_COUNT', String(bundle.target_count) + 'u')
      || !define('ROOT_LICENSE_ENTRY_CAPABILITY_COUNT', String(bundle.entry_capability_count) + 'u')) fail();
    const riskSource = sdkFiles.find(file => file.name === 'RootLicenseRuntimeRisk.m')?.code || '';
    const macro = (name, value) => new RegExp('^#define[ \\t]+' + name + '[ \\t]+' + value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[ \\t]*$', 'm').test(riskSource);
    const sensorMacro = {p_traced:'TRACE',dyld_insert_environment:'ENV',dyld_path_set_digest:'IMAGE',cs_debugged_observe:'CSOPS'};
    const sensorIndex = {p_traced:0,dyld_insert_environment:1,dyld_path_set_digest:2,cs_debugged_observe:3};
    const svcMacro = {getpid:'GETPID',sysctl:'SYSCTL',csops:'CSOPS',ptrace:'PTRACE'};
    const order = runtime.check_order.concat(['cs_debugged_observe'].filter(name => !runtime.check_order.includes(name)));
    if (!macro('ROOT_RUNTIME_RISK_MANIFEST_ID', JSON.stringify(manifest.manifest_id))
      || !macro('ROOT_RUNTIME_RISK_BUDGET', runtime.sampling_budget + 'u')
      || !macro('ROOT_RUNTIME_RISK_INTERVAL_MIN_MS', runtime.interval_min_ms + 'u')
      || !macro('ROOT_RUNTIME_RISK_INTERVAL_MAX_MS', runtime.interval_max_ms + 'u')
      || !macro('ROOT_RUNTIME_RISK_VARIANT', runtime.variant + 'u')
      || !macro('ROOT_RUNTIME_RISK_SEED', 'UINT32_C(0x' + runtime.seed + ')')
      || !macro('ROOT_RUNTIME_RISK_MIX_XOR', 'UINT32_C(0x' + runtime.mix.xor + ')')
      || !macro('ROOT_RUNTIME_RISK_MIX_ODD', 'UINT32_C(0x' + runtime.mix.odd + ')')
      || !macro('ROOT_RUNTIME_RISK_MIX_ADD', 'UINT32_C(0x' + runtime.mix.add + ')')
      || sensorsByProfile.some(name => !macro('ROOT_RUNTIME_RISK_SENSOR_' + sensorMacro[name] + '_BIT', runtime.sensor_bits[name] + 'u'))
      || order.some((name, index) => !macro('ROOT_RUNTIME_RISK_ORDER_' + index, sensorIndex[name] + 'u'))
      || Object.entries(runtime.svc_immediates).some(([name, value]) => !macro('ROOT_RUNTIME_RISK_SVC_' + svcMacro[name], '0x' + value.toString(16).padStart(2, '0')))) fail();
    return { sdkFiles, supportFiles, cloudEntryCall: bundle.cloud_entry_call, buildManifest: manifest, guardFingerprintEnabled: bundle.guard_fingerprint_enabled };
  }

  function validateFinalIntegrationSDK(entries) {
    const fail = () => { throw new Error('最终接入包 SDK 依赖校验未通过，已停止下载，请重新生成。'); };
    if (!Array.isArray(entries) || !entries.length) fail();
    const files = new Map();
    for (const row of entries) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string'
        || typeof row[1] !== 'string' || files.has(row[0])) fail();
      files.set(row[0], row[1]);
    }
    for (const header of integrationLocalConfigFiles) {
      if (!files.has('RootLicenseSDK/' + header)) fail();
    }
    validateIntegrationConfigurationIncludes(files.get('RootLicenseSDK/www.m'), fail);
  }

  async function generateCentralIntegration(snapshot, onProgress) {
    for (const key of snapshot.requiredParameters) {
      if (!integrateParameters.some((item) => item.key === key && enabled(item.enabled) && !item.deleted_at)) throw new Error('参数 ' + key + ' 未保存到当前应用。');
    }
    const cloudFunctions = centralIntegrationCloud(snapshot);
    const options = { one_click: { ...snapshot.options.one_click, bundle: {
      v: 1, integrity_enabled: snapshot.integrityEnabled,
      required_parameters: snapshot.requiredParameters, cloud_functions: cloudFunctions
    } } };
    const result = await runCentralEngine('one_click', snapshot.payload, options, onProgress);
    if (!result.report || result.report.engine !== 'one_click' || !Array.isArray(result.report.files)
      || !Array.isArray(result.files)) throw new Error('中央一键接入引擎结果不完整。');
    const expected = new Set(snapshot.payload.files.map((file) => file.name));
    const transformed = result.files.map((file) => {
      if (!expected.delete(file.name) || typeof file.content !== 'string') throw new Error('中央引擎返回了未知或重复文件。');
      const original = snapshot.files.find((item) => item.name === file.name);
      return { name: file.name, code: file.content, generated: false, contextOnly: original?.contextOnly === true, _integrationOriginalCode: String(original?.source || '') };
    });
    if (expected.size) throw new Error('中央引擎未返回全部源码文件。');
    const project = validateCentralIntegrationBundle(result.report, snapshot);
    if (!!project.cloudEntryCall !== cloudFunctions.some(file => file.mode === 'manual')) {
      throw new Error('中央引擎返回的云函数接入信息不匹配，请重新生成。');
    }
    // 业务目录只保留客户原文件；跨语言共享桥接作为 SDK 支持文件统一编译一次。
    // 这样单个 .m/.mm 仍是一个替换文件，多文件和 Swift/C/C++ 混编也不会重复定义。
    const changes = [];
    for (const item of result.report.files || []) {
      const details = item.transform && Array.isArray(item.transform.changes) ? item.transform.changes : [];
      changes.push(...details.map((text) => item.name + '：' + text));
      for (const diagnostic of item.transform?.diagnostics || []) changes.push(item.name + '：' + diagnostic);
    }
    changes.push('中央私有引擎已处理 ' + Number(result.report.protectedCount || 0) + ' 个入口；每个入口使用独立门闸，跨文件桥接已归入 RootLicenseSDK 并由安装脚本统一加入目标。');
    return {
      code: transformed.length === 1 ? transformed[0].code : transformed.map((file) => '// ===== ' + file.name + ' =====\n' + file.code).join('\n\n'),
      transformed, changes, ...project
    };
  }

  setupAppLifecycle();
  setupIntegrationPanel();
  setupIntegrationFiles();
  $('integrate-input').addEventListener('input', () => { if (integrateActiveFile && integrateFiles.has(integrateActiveFile) && !integrationIsContextHeader(integrateActiveFile)) integrateFiles.get(integrateActiveFile).source = $('integrate-input').value; invalidateIntegration(); integrateMappings.clear(); integrateChoices.clear(); integrateAutoParameters.clear(); integrateManualAutoParameters.clear(); clearTimeout(pickerTimer); pickerTimer = setTimeout(renderFunctionPicker, 250); });
  $('integrate-run').addEventListener('click', async () => {
    message('integrate-error', ''); clearTimeout(pickerTimer); renderFunctionPicker(); invalidateIntegration(); const revision = integrateRevision; const source = $('integrate-input').value; $('integrate-run').disabled = true;
    try {
      await authorizeFeature('one_click');
      assertIntegrationFeatureSelections();
      if ($('integrate-obfuscate-enabled')?.checked) await authorizeFeature('obfuscation');
      if (revision !== integrateRevision) throw new Error('接入设置已改变，请重新生成。');
      if(!source.trim()&&!integrateFiles.size)throw new Error('请先粘贴代码，或选择、拖入源码文件。');
      rememberIntegrationFile();
      const snapshot = prepareCentralIntegrationSnapshot();
      await assertIntegrationIntegrityCompatibility(snapshot.appID, snapshot.integrityEnabled);
      if (revision !== integrateRevision) throw new Error('接入设置已改变，请重新生成。');
      // 参数冲突时先失败，不为失败的包留下孤儿云函数。
      await saveAutomaticParameters(revision, snapshot.selectedParameters);
      await prepareAutomaticIntegrationCloud(snapshot.appID, snapshot.integrationID, revision);
      const isCurrent = () => revision === integrateRevision && integrateBatchIdentity === snapshot.integrationID
        && String($('integrate-cloud-app').value) === snapshot.appID;
      if (!isCurrent()) throw new Error('接入设置已改变，请重新生成。');
      const { code, transformed, changes, cloudEntryCall, supportFiles, sdkFiles, buildManifest, guardFingerprintEnabled } = await generateCentralIntegration(snapshot, (status) => {
        if (!isCurrent()) return;
        message('integrate-error', status === 'queued' ? '中央引擎任务已排队，正在等待安全处理…' : '中央引擎正在处理源码，请勿关闭页面…');
      });
      if (!isCurrent()) throw new Error('接入设置已改变，请重新生成。');
      const { appID, integrationID, integrityEnabled, obfuscationEnabled } = snapshot;
      integratedFiles = transformed;
      integratedSupportFiles = supportFiles;
      integratedSDKFiles = sdkFiles;
      integratedBuildManifest = buildManifest;
      integratedGuardFingerprintEnabled = guardFingerprintEnabled;
      integratedAppID = appID;
      integratedIntegrationID = integrationID;
      integratedObfuscationEnabled = obfuscationEnabled;
      integratedIntegrityEnabled = integrityEnabled;
      integratedCode = code;
      message('integrate-error', '');
      $('integrate-copy').disabled=integratedObfuscationEnabled; $('integrate-download').disabled=integratedObfuscationEnabled;
      if(integratedObfuscationEnabled)changes.push('已选择接入后混淆：请下载完整接入包；完成后预览和复制内容会同步为最终保护代码。');
      markAutomaticIntegrationIncluded(appID, integrationID);
      const resultFilename=document.querySelector('#integrate-result .file-name'); if(resultFilename)resultFilename.textContent=integratedFiles.length>1?'接入后的 '+integratedFiles.length+' 个文件':currentIntegrationFilename();
      $('integrate-output').textContent = code; $('integrate-changes').replaceChildren(...changes.map((text) => node('li', text))); renderIntegrationCloudEntry(cloudEntryCall); $('integrate-result').hidden = false; $('integrate-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    catch (error) {
      const unchanged = revision === integrateRevision;
      if (unchanged) invalidateIntegration();
      message('integrate-error', unchanged ? error.message : '接入设置已改变，请重新生成。');
    }
    finally { $('integrate-run').disabled = false; }
  });
  $('integrate-copy').addEventListener('click', async () => { if (!integratedCode) return; try { await authorizeFeature('one_click'); copyText(integratedCode, $('integrate-output'), '接入后的代码'); } catch (error) { toast(error.message, true); } });
  $('integrate-download').addEventListener('click', async () => { if (!integratedCode) return; try { await authorizeFeature('one_click'); if(integratedFiles.length) download('接入后的业务文件.zip',[integrationZip(integratedFiles.map(file=>[file.name,file.code]))],'application/zip'); else download(currentIntegrationFilename(), [integratedCode], 'text/plain;charset=utf-8'); toast('已下载业务代码；请同时下载完整接入包，使用本次生成的专属命名和 SDK。'); } catch (error) { toast(error.message, true); } });

  /* 完整接入包：当前生成代码和专属命名配置必须配套下载。 */
  function integrationReleaseFiles(integrationID) {
    const buildSettings = [
      '// 可选：仅用于独立授权 SDK target 的 Release 配置。',
      '// SDK 源码直接编入宿主 App 时，不要给整个宿主套用私有导出设置。',
      '// Xcode 13 / 14 / 15 均可使用；授权 SDK 的 Objective-C 实现文件使用 ARC，最低 iOS 14。',
      '// 配置于签名前生效，保留 dSYM 供开发者定位崩溃；不要把 dSYM 随客户安装包分发。',
      'IPHONEOS_DEPLOYMENT_TARGET = 14.0',
      'CLANG_ENABLE_OBJC_ARC = YES',
      'DEBUG_INFORMATION_FORMAT = dwarf-with-dsym',
      'GCC_SYMBOLS_PRIVATE_EXTERN = YES',
      'GCC_INLINES_ARE_PRIVATE_EXTERN = YES',
      'COPY_PHASE_STRIP = YES',
      'STRIP_INSTALLED_PRODUCT = YES',
      'DEPLOYMENT_POSTPROCESSING = YES',
      'STRIP_STYLE = non-global',
      'DEAD_CODE_STRIPPING = YES',
      '// RootLicenseAPI.h 中的公开 C API 显式保留 default visibility；勿清空全部导出符号。',
      '',
    ].join('\n');
    const script = [
      '#!/bin/sh', 'set -eu', 'umask 077',
      '# 显式处理自己的单个 Mach-O 副本。输出无签名；随后再用 p12 / ldid 正式签名。',
      '# 不改原文件、不递归处理宿主、不删除 Objective-C 运行时元数据。',
      'if [ "$#" -ne 3 ] || [ "$1" != "--prepare-for-signing" ]; then',
      '  echo "用法: sh prepare-symbols.sh --prepare-for-signing 自己的Mach-O 输出新文件" >&2', '  exit 2', 'fi',
      'source_binary=$2', 'output_binary=$3',
      'if [ ! -f "$source_binary" ] || [ -L "$source_binary" ]; then echo "输入须为真实的单个 Mach-O 文件" >&2; exit 2; fi',
      'if [ -e "$output_binary" ] || [ -L "$output_binary" ]; then echo "输出已存在，拒绝覆盖" >&2; exit 2; fi',
      'if ! /usr/bin/file -b "$source_binary" | /usr/bin/grep -q "Mach-O"; then echo "输入不是 Mach-O，不能直接传入 ipa / tipa / 文件夹" >&2; exit 2; fi',
      'temporary_binary=$(/usr/bin/mktemp "${output_binary}.tmp.XXXXXX")',
      'trap \'/bin/rm -f "$temporary_binary"\' EXIT HUP INT TERM',
      '/bin/cp -p "$source_binary" "$temporary_binary"',
      'if /usr/bin/codesign -dv "$temporary_binary" >/dev/null 2>&1; then /usr/bin/codesign --remove-signature "$temporary_binary"; fi',
      '/usr/bin/xcrun strip -S -x "$temporary_binary"',
      'if /usr/bin/codesign -dv "$temporary_binary" >/dev/null 2>&1; then echo "输出仍带签名，请检查后重试" >&2; exit 1; fi',
      '# link 使用排他创建，避免并发覆盖另一份产物。',
      '/bin/ln "$temporary_binary" "$output_binary"',
      'echo "已生成去除本地符号/调试表的副本。公开导出和 ObjC runtime 数据保留；请正式签名后再打包、采集官方哈希。"', '',
    ].join('\n');
    const notes = [
      '发布防护与兼容', `本包接入标识：${integrationID}`, '',
      '接入包已为 SDK 自有类和 C 接口生成独立名称；业务属性、UIKit selector、KVC/IBOutlet 不做盲目重命名。',
      'SDK 私有授权状态与回调属性使用 direct accessor，减少动态属性/方法元数据；系统委托回调继续使用正常 runtime 调度。',
      '随机辅助运算仅改变代码结构。任何留在客户端的判断都可能被修改，固定偏移也可能在合法运行时被读取。',
      'Release 真机固定使用侧载 profile 2；ARM64 原始 SVC 立即数与传感器顺序按包差异化，实际值记录在接入清单的 build_manifest。Debug、模拟器及明确 ALLOW_DEBUG 构建不启用该路径。',
      '需要持续防止复制的核心计算应在云函数里完成，每次业务操作发送实际输入，只使用这一次返回结果，不把固定结果作为永久解锁钥匙。', '',
      '若正版 App 内嵌动态 .framework 或 .dylib，请在后台「设备黑名单 → 注入白名单」填写最终包内完整相对路径（例如 Frameworks/MyKit.framework/MyKit）；否则严格注入检测会按未批准模块拒绝。不要填写片段或通配符。',
      '发布流程：先在 Debug 验证原有功能 → Release 编译 → 可选整理自己 Mach-O 的符号 → 正式签名 → 打包 → 采集并批准官方哈希。',
      'Xcode 13 / 14 / 15 均按同一套源码接入；不依赖额外编译插件。最低 iOS 14，SDK .m 使用 ARC，客户业务文件保留原 ARC/MRC 设置。',
      '独立 SDK target 可选使用 授权SDK-Release.xcconfig。SDK 直接编入宿主 App 时，不要把隐藏导出设置套到整个客户工程。',
      '可选符号整理：sh prepare-symbols.sh --prepare-for-signing 原Mach-O 新Mach-O',
      '脚本只创建新副本；若已有签名，会在副本里移除签名，输出必须重新用 p12/ldid 签名。ipa/tipa 先处理其中你自己编译的主程序或 dylib，再签名打包。',
      '保留原产物和 dSYM 用于诊断。脚本不支持自动删除 ObjC 元数据或全部导出符号，那样会破坏消息发送、系统回调、动态加载及原有业务。',
      '',
    ].join('\n');
    return [['发布辅助/授权SDK-Release.xcconfig', buildSettings], ['发布辅助/prepare-symbols.sh', script], ['发布辅助/发布说明.txt', notes + '\n' + "可选发布权限检查：最终签名后，运行 sh check-release.sh 最终签名后的ipa或tipa或Mach-O。需要 Python 3；只读，不改原文件、签名或权限。\nRelease 中 get-task-allow=true 会报告失败；Debug 可用 --configuration Debug 仅诊断。动态库不能代表宿主权限，须另查宿主主程序。\n关闭调试附加权限只收紧系统正常调试入口，不能保证阻止越狱绕过、启动前加载或进程内 Frida Gadget；详见发布权限检查说明.txt。"], ...[["发布辅助/release-attach-check.py", "#!/usr/bin/env python3\n\"\"\"Read-only final-product entitlement check. Never edits, signs, or runs a product.\"\"\"\nimport argparse\nimport json\nimport plistlib\nimport stat\nimport struct\nimport sys\nimport zipfile\nfrom pathlib import Path, PurePosixPath\n\nMAX_FILE = 1024 * 1024 * 1024\nMAX_MEMBERS = 200000\nTASK_KEYS = ('get-task-allow', 'com.apple.security.get-task-allow')\nMACH_TYPES = {2: 'executable', 6: 'dylib', 8: 'bundle'}\n\n\nclass CheckError(ValueError):\n    pass\n\n\ndef need(value, message):\n    if not value:\n        raise CheckError(message)\n\n\ndef region(data, start, length):\n    need(isinstance(start, int) and isinstance(length, int) and start >= 0 and length >= 0\n         and start <= len(data) and length <= len(data) - start, '文件范围不合法。')\n    return data[start:start + length]\n\n\ndef der_entitlements(raw):\n    \"\"\"Bounded DER-plist reader: common codesign v1 and legacy SET dictionaries.\"\"\"\n    nodes = [0]\n\n    def tlv(data, at):\n        need(at + 2 <= len(data), 'DER 标签不完整。')\n        tag, first = data[at], data[at + 1]\n        need(tag & 31 != 31, '不支持的 DER 长标签。')\n        at += 2\n        if first < 128:\n            length = first\n        else:\n            width = first & 127\n            need(1 <= width <= 4 and at + width <= len(data) and data[at] != 0,\n                 'DER 长度不合法。')\n            length = int.from_bytes(data[at:at + width], 'big')\n            need(length >= 128, 'DER 长度不是最短编码。')\n            at += width\n        return tag, region(data, at, length), at + length\n\n    def read_value(data, at, depth=0):\n        nodes[0] += 1\n        need(depth <= 48 and nodes[0] <= 100000, 'DER 数据嵌套或条目过多。')\n        tag, body, end = tlv(data, at)\n        if tag == 1:\n            need(body in (b'\\0', b'\\xff'), 'DER BOOL 不合法。')\n            return body == b'\\xff', end\n        if tag == 2:\n            need(1 <= len(body) <= 32 and not (len(body) > 1 and\n                 ((body[0] == 0 and body[1] < 128) or (body[0] == 255 and body[1] >= 128))),\n                 'DER 整数不合法。')\n            return int.from_bytes(body, 'big', signed=True), end\n        if tag == 12:\n            return body.decode('utf-8', errors='strict'), end\n        if tag == 4:\n            return body, end\n        if tag in (0xb0, 0x31):\n            result, pos = {}, 0\n            while pos < len(body):\n                entry_tag, entry, pos = tlv(body, pos)\n                need(entry_tag == 0x30, 'DER 字典条目不合法。')\n                key, middle = read_value(entry, 0, depth + 1)\n                need(type(key) is str and key not in result, 'DER 字典键错误或重复。')\n                value, stop = read_value(entry, middle, depth + 1)\n                need(stop == len(entry), 'DER 字典条目有多余数据。')\n                result[key] = value\n            return result, end\n        if tag == 0x30:\n            result, pos = [], 0\n            while pos < len(body):\n                value, pos = read_value(body, pos, depth + 1)\n                result.append(value)\n            return result, end\n        raise CheckError('此签名含不支持的 DER entitlement 类型，不能判定权限。')\n\n    tag, body, end = tlv(raw, 0)\n    need(end == len(raw), 'DER 根节点后有多余数据。')\n    if tag == 0x70:\n        version, pos = read_value(body, 0)\n        need(type(version) is int and version == 1, '不支持的 DER entitlements 版本。')\n        result, stop = read_value(body, pos)\n        need(stop == len(body), 'DER 版本容器有多余数据。')\n    else:\n        need(tag == 0x31, '不支持的 DER entitlements 根节点。')\n        result, stop = read_value(raw, 0)\n    need(type(result) is dict, 'DER entitlements 必须是字典。')\n    return result\n\n\ndef same_values(first, second):\n    if type(first) is not type(second):\n        return False\n    if isinstance(first, dict):\n        return first.keys() == second.keys() and all(same_values(first[k], second[k]) for k in first)\n    if isinstance(first, list):\n        return len(first) == len(second) and all(same_values(a, b) for a, b in zip(first, second))\n    return first == second\n\n\ndef signature_entitlements(blob):\n    need(len(blob) >= 12, '签名 SuperBlob 不完整。')\n    magic, size, count = struct.unpack_from('>III', blob)\n    need(magic == 0xfade0cc0 and 12 <= size <= len(blob) and count <= 128\n         and count <= (size - 12) // 8, '不支持或损坏的签名 SuperBlob。')\n    xml = None\n    der = None\n    has_directory = False\n    ranges = []\n    for i in range(count):\n        slot, offset = struct.unpack_from('>II', blob, 12 + i * 8)\n        need(offset >= 12 + count * 8 and offset + 8 <= size, '签名索引越界。')\n        part_magic, part_size = struct.unpack_from('>II', blob, offset)\n        need(8 <= part_size <= size - offset, '签名条目越界。')\n        need(not any(offset < end and old < offset + part_size for old, end in ranges),\n             '签名条目重叠。')\n        ranges.append((offset, offset + part_size))\n        if part_magic == 0xfade0c02:\n            has_directory = True\n        if slot == 5 or part_magic == 0xfade7171:\n            need(slot == 5 and part_magic == 0xfade7171 and xml is None,\n                 '重复或错误的 XML entitlement 条目。')\n            raw = region(blob, offset + 8, part_size - 8)\n            try:\n                xml = plistlib.loads(raw.rstrip(b'\\0'))\n            except Exception as error:\n                raise CheckError('无法读取签名 entitlements plist。') from error\n            need(isinstance(xml, dict), 'Entitlements 必须是字典。')\n        if slot == 7 or part_magic == 0xfade7172:\n            need(slot == 7 and part_magic == 0xfade7172 and der is None,\n                 '重复或错误的 DER entitlement 条目。')\n            der = der_entitlements(region(blob, offset + 8, part_size - 8))\n    need(has_directory, '签名缺少 CodeDirectory，不能作为已签名产物检查。')\n    need(xml is None or der is None or same_values(xml, der),\n         'XML 与 DER entitlements 不一致，拒绝判定通过。')\n    return der if der is not None else xml or {}, der is not None\n\n\ndef thin_image(data, label):\n    layouts = {b'\\xce\\xfa\\xed\\xfe': ('<', False), b'\\xcf\\xfa\\xed\\xfe': ('<', True),\n               b'\\xfe\\xed\\xfa\\xce': ('>', False), b'\\xfe\\xed\\xfa\\xcf': ('>', True)}\n    need(data[:4] in layouts, '不是支持的 Mach-O。')\n    endian, is64 = layouts[data[:4]]\n    header = 32 if is64 else 28\n    need(len(data) >= header, 'Mach-O 头不完整。')\n    cpu, subtype, kind, ncmds, sizeofcmds = struct.unpack_from(endian + 'iiIII', data, 4)\n    need(ncmds <= 8192 and ncmds <= sizeofcmds // 8 and sizeofcmds <= len(data) - header,\n         'Mach-O load commands 越界。')\n    cursor = header\n    signature = None\n    for unused in range(ncmds):\n        need(cursor + 8 <= header + sizeofcmds, 'Mach-O command 头越界。')\n        command, size = struct.unpack_from(endian + 'II', data, cursor)\n        need(size >= 8 and size % 4 == 0 and size <= header + sizeofcmds - cursor,\n             'Mach-O command 长度不合法。')\n        if command == 0x1d:\n            need(size >= 16 and signature is None, '重复或错误的 LC_CODE_SIGNATURE。')\n            signature = struct.unpack_from(endian + 'II', data, cursor + 8)\n        cursor += size\n    arch = ('arm64e' if (subtype & 0xffffff) == 2 else 'arm64') if cpu == 0x100000c else \\\n        'x86_64' if cpu == 0x1000007 else str(cpu) + ':' + str(subtype & 0xffffff)\n    result = {'image': label, 'arch': arch, 'file_type': MACH_TYPES.get(kind, str(kind)),\n              'signed_metadata': signature is not None, 'task_access': {}, 'findings': []}\n    if kind != 2:\n        result['findings'].append('host_executable_required')\n    if signature is None:\n        result['findings'].append('unsigned_or_signature_missing')\n        return result\n    entitlements, has_der = signature_entitlements(region(data, *signature))\n    result['der_entitlements_present'] = has_der\n    for key in TASK_KEYS:\n        value = entitlements.get(key)\n        if key not in entitlements:\n            result['task_access'][key] = 'absent'\n        elif value is True:\n            result['task_access'][key] = True\n            result['findings'].append('debug_attach_enabled:' + key)\n        elif value is False:\n            result['task_access'][key] = False\n        else:\n            result['task_access'][key] = 'invalid_type'\n            result['findings'].append('invalid_entitlement_type:' + key)\n    return result\n\n\ndef images(data, label):\n    fat = {b'\\xca\\xfe\\xba\\xbe': ('>', False), b'\\xbe\\xba\\xfe\\xca': ('<', False),\n           b'\\xca\\xfe\\xba\\xbf': ('>', True), b'\\xbf\\xba\\xfe\\xca': ('<', True)}\n    if data[:4] not in fat:\n        return [thin_image(data, label)]\n    endian, is64 = fat[data[:4]]\n    need(len(data) >= 8, 'Fat Mach-O 头不完整。')\n    count = struct.unpack_from(endian + 'I', data, 4)[0]\n    width = 32 if is64 else 20\n    need(1 <= count <= 64 and count <= (len(data) - 8) // width, 'Fat 架构列表不合法。')\n    results, ranges = [], []\n    for i in range(count):\n        at = 8 + i * width\n        if is64:\n            offset, length = struct.unpack_from(endian + 'QQ', data, at + 8)\n        else:\n            offset, length = struct.unpack_from(endian + 'II', data, at + 8)\n        need(offset >= 8 + count * width and length >= 28 and\n             not any(offset < end and start < offset + length for start, end in ranges),\n             'Fat 架构范围重叠或不合法。')\n        part = region(data, offset, length)\n        ranges.append((offset, offset + length))\n        results.append(thin_image(part, label + '#slice' + str(i)))\n    return results\n\n\ndef archive_images(path):\n    results = []\n    with zipfile.ZipFile(path) as archive:\n        members = archive.infolist()\n        need(len(members) <= MAX_MEMBERS, '归档条目过多。')\n        names = {}\n        for item in members:\n            p = PurePosixPath(item.filename)\n            need(not p.is_absolute() and '..' not in p.parts and '\\\\' not in item.filename,\n                 '归档包含不安全路径。')\n            need(item.filename not in names, '归档包含重复路径。')\n            need(not stat.S_ISLNK(item.external_attr >> 16), '归档包含符号链接，拒绝自动检查。')\n            need(item.file_size <= MAX_FILE, '归档单个文件超过 1 GiB 检查上限。')\n            names[item.filename] = item\n        plist_names = [name for name in names if name.startswith('Payload/') and\n                       (name.endswith('.app/Info.plist') or name.endswith('.appex/Info.plist'))]\n        need(plist_names, 'IPA/TIPA 中找不到 Payload/*.app/Info.plist。')\n        need(len(plist_names) <= 512, '归档可执行 bundle 过多。')\n        seen = set()\n        for name in sorted(plist_names):\n            item = names[name]\n            need(item.file_size <= 1024 * 1024, 'Info.plist 过大。')\n            info = plistlib.loads(archive.read(item))\n            need(isinstance(info, dict), 'Info.plist 不是字典。')\n            executable = info.get('CFBundleExecutable')\n            need(isinstance(executable, str) and executable not in ('', '.', '..') and\n                 '/' not in executable and '\\\\' not in executable, 'CFBundleExecutable 不合法。')\n            target = name[:-len('Info.plist')] + executable\n            need(target in names and not names[target].is_dir(), '归档缺少 bundle 可执行文件：' + target)\n            if target not in seen:\n                results.extend(images(archive.read(names[target]), target))\n                seen.add(target)\n    return results\n\n\ndef inspect(path, configuration):\n    need(path.is_file() and not path.is_symlink(), '输入须为真实的最终 Mach-O、IPA 或 TIPA 文件。')\n    need(path.stat().st_size <= MAX_FILE, '文件超过 1 GiB 检查上限。')\n    results = archive_images(path) if path.suffix.lower() in ('.ipa', '.tipa', '.zip') else images(path.read_bytes(), path.name)\n    issues = [finding for item in results for finding in item['findings']]\n    return {'configuration': configuration, 'product': str(path),\n            'scope': 'read_only_signed_entitlement_metadata',\n            'status': ('debug_diagnostic' if configuration == 'Debug' else 'needs_attention' if issues else 'pass'),\n            'images': results, 'modified_product': False,\n            'limits': [\n                '此检查只读取签名权限，不验证证书信任链、provisioning profile、系统实际授予权限或运行时未被破解。',\n                'get-task-allow 未开放可收紧正常调试附加条件，不能阻止越狱环境绕过、启动前加载或进程内 Frida Gadget。',\n                '独立 dylib 的权限不能代表宿主；请另检查最终宿主 App 的主程序或 IPA/TIPA。',\n                '不会删除权限、修改二进制、重签、调用 ptrace、退出或改变宿主进程。']}\n\n\ndef main():\n    parser = argparse.ArgumentParser(description='只读检查最终发布产物的调试附加权限；不修改或签名文件。')\n    parser.add_argument('product', type=Path)\n    parser.add_argument('--configuration', choices=('Release', 'Debug'), default='Release')\n    args = parser.parse_args()\n    try:\n        report = inspect(args.product, args.configuration)\n        print(json.dumps(report, ensure_ascii=False, indent=2))\n        return 0 if report['status'] in ('pass', 'debug_diagnostic') else 1\n    except (OSError, ValueError, struct.error, zipfile.BadZipFile, RuntimeError) as error:\n        print(json.dumps({'status': 'cannot_check', 'error': str(error), 'modified_product': False},\n                         ensure_ascii=False), file=sys.stderr)\n        return 2\n\n\nif __name__ == '__main__':\n    sys.exit(main())\n"], ["发布辅助/check-release.sh", "#!/bin/sh\nset -eu\n# 只读检查最终已签名产物；不改权限、不重签、不执行软件。\nif [ \"$#\" -ne 1 ]; then\n  echo '用法: sh check-release.sh 最终签名后的ipa或tipa或Mach-O文件' >&2\n  exit 2\nfi\ncheck_dir=$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)\nexec /usr/bin/env python3 \"$check_dir/release-attach-check.py\" --configuration Release \"$1\"\n"], ["发布辅助/发布权限检查说明.txt", "发布前检查：调试附加权限\n\n这是可选的只读发布检查工具，放在电脑上使用，不要拖进 Xcode 的编译目标。\n需要电脑上有 Python 3。它不会运行你的软件，也不会修改二进制、权限或签名。\n\n最简单用法\n1. 先完成 Release 编译和 p12 / ldid 最终签名，得到实际发送给客户的文件。\n2. 在「发布辅助」文件夹打开终端，执行：\n   sh check-release.sh \"/完整路径/最终软件.ipa\"\n   巨魔安装包也可以：sh check-release.sh \"/完整路径/最终软件.tipa\"\n   单个主程序也可以：sh check-release.sh \"/完整路径/App.app/App\"\n3. 看报告最前面的 status：pass 表示本项签名权限检查通过；needs_attention 表示需要检查发布配置；cannot_check 表示文件格式或签名信息无法可靠解析。\n4. 本工具只检查这一项。通过后仍需实际装机测试，再采集、批准最终正式版本哈希。\n\n检查什么\n检查每个 Mach-O 架构的签名权限 get-task-allow，以及 com.apple.security.get-task-allow。\nipa / tipa 内会检查主 App 和扩展的可执行文件。Release 中任一项为 true，会返回失败状态和非零退出码。\n权限不存在或为 false，可以通过这一项检查。未签名文件或无法解释的权限信息不会假装通过。\n\n如果提示 get-task-allow=true\n回到自己的 Release 导出或签名工具，关闭允许调试附加选项后重新签名，再检查实际分发文件。\n不要直接删除其他 Apple、TrollStore 或原业务必要权限；本工具不会自动改任何权限，也不会重签。\n使用 ldid 的客户只需让自己的正式权限文件中不包含 get-task-allow=true；保留原业务确实需要的其他权限。\n\n如果分发的是 dylib / framework\ndylib 自己的签名权限不能代表加载它的宿主 App。报告会明确要求另查宿主主程序，不能据此声称宿主已限制附加。\n只分发动态库、不能取得客户宿主最终包时，这一项保持「需宿主检查」即可；不会给运行中的宿主加 ptrace、kill 或其他全局限制。\n\n开发调试\nDebug 阶段正常允许 Xcode / LLDB 调试。只查看报告、不因允许调试而阻断开发的命令：\npython3 release-attach-check.py --configuration Debug \"/完整路径/调试产物\"\nDebug 诊断不会把调试产物当成可发布的正式包。\n\n准确边界\n此工具解析签名中的 XML / DER 权限元数据，不替代 Apple 签名信任链、描述文件、设备实际生效权限或运行时完整性验证。\n关闭调试附加权限可以收紧系统正常授权的调试入口，不能保证阻止越狱环境修改权限、启动前注入或已嵌入的 Frida Gadget。\nFrida 也有进程内 Gadget 模式，不能把所有分析方式都归结成外部 task port 附加。\n本工具没有防调试私有 API、拒绝附加系统调用、终止进程、自毁或网络上传行为。\n\n开发文档\nApple 调试权限与发布签名：https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac/\nApple 新代码签名格式：https://developer.apple.com/documentation/Xcode/using-the-latest-code-signature-format\nFrida 官方 Gadget 模式：https://frida.re/docs/gadget/\n"]]];
  }

  function integrationZip(entries) {
    const encoder = new TextEncoder();
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
    const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunks = []; const directory = []; let offset = 0; let directorySize = 0;
    const write16 = (a, at, v) => new DataView(a.buffer).setUint16(at, v, true);
    const write32 = (a, at, v) => new DataView(a.buffer).setUint32(at, v, true);
    for (const [name, text] of entries) {
      const path = encoder.encode(name); const bytes = encoder.encode(text); const crc = crc32(bytes);
      if (!name || name.includes('..') || name.startsWith('/') || path.length > 65535 || bytes.length > 48 * 1024 * 1024) throw new Error('接入包文件格式异常。');
      const local = new Uint8Array(30 + path.length);
      write32(local, 0, 0x04034b50); write16(local, 4, 20); write16(local, 6, 0x0800); write16(local, 12, 33);
      write32(local, 14, crc); write32(local, 18, bytes.length); write32(local, 22, bytes.length); write16(local, 26, path.length); local.set(path, 30);
      const central = new Uint8Array(46 + path.length);
      write32(central, 0, 0x02014b50); write16(central, 4, 20); write16(central, 6, 20); write16(central, 8, 0x0800); write16(central, 14, 33);
      write32(central, 16, crc); write32(central, 20, bytes.length); write32(central, 24, bytes.length); write16(central, 28, path.length); write32(central, 42, offset); central.set(path, 46);
      chunks.push(local, bytes); directory.push(central); offset += local.length + bytes.length; directorySize += central.length;
    }
    const end = new Uint8Array(22); write32(end, 0, 0x06054b50); write16(end, 8, entries.length); write16(end, 10, entries.length); write32(end, 12, directorySize); write32(end, 16, offset);
    const output = new Uint8Array(offset + directorySize + end.length); let position = 0;
    for (const chunk of [...chunks, ...directory, end]) { output.set(chunk, position); position += chunk.length; }
    return output;
  }

  // One generated identity owns one set of obfuscation materials. Changing input
  // invalidates this cache; repeat downloads keep the visible code and ZIP equal.
  var integrationObfuscationCache = null;
  const integrationConfigurationHeaders = new Set(['RootLicenseNames.h','RootLicenseConfig.h','RootLicenseTrust.h','RootLicenseTransportTrust.h','RootLicenseTrustSeal.h','RootLicenseTLSTrust.h','RootLicenseBuildOptions.h']);
  async function integrationSourceHash(value) {
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  }
  function normalizedIntegrationSource(value) {
    return String(value??'').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  }
  function integrationBusinessSourceHash(value) {
    return integrationSourceHash(normalizedIntegrationSource(value));
  }
  async function prepareIntegrationObfuscation(sourceFiles, sdkEntries, context) {
    if(!window.RootCentralEngine?.run)throw new Error('中央引擎连接未加载，请刷新页面后重新下载。');
    // 只改写实现文件。头文件可能被多次 include；在 include guard 前注入 runtime 会造成重复定义。
    const eligible=sdkEntries.filter(([path])=>/\.(?:m|mm|c|cc|cpp|cxx|swift)$/i.test(path)&&!integrationConfigurationHeaders.has(path.split('/').pop()));
    const signature=await integrationSourceHash(JSON.stringify({integrationID:context.integrationID,appID:context.appID,names:context.names,business:sourceFiles.map(file=>[file.name,file.code]),sdk:eligible}));
    let cached=integrationObfuscationCache;
    if(!cached||cached.signature!==signature){
      cached={signature,integrationID:context.integrationID,promise:null};
      integrationObfuscationCache=cached;
      cached.promise=(async()=>{
        const processed=new Map(),fileReports=[],licenses=new Map(),chunkFallbacks=[];let protectedStrings=0,skippedStrings=0,renamedSymbols=0,renamedClasses=0,renamedMethods=0,renamedProperties=0,directMethods=0,directProperties=0,branches=0;
        const encoder=new TextEncoder();
        async function group(files,scope,renameSymbols){
          const implementationFiles=files.filter(file=>!file.contextOnly),implementationBytes=implementationFiles.reduce((total,file)=>total+encoder.encode(file.code).length,0);
          const wouldChunk=implementationFiles.length>64||implementationBytes>15*1024*1024;
          const effectiveRenameSymbols=renameSymbols&&!wouldChunk;
          if(renameSymbols&&wouldChunk)chunkFallbacks.push(scope+' 源码因超过单次 64 文件或 15 MiB 边界而分块；为保持跨文件声明/调用一致，已关闭本组符号改名和 direct call，字符串、控制流与运行时自检仍继续处理。');
          let chunk=[],bytes=0;
          async function flush(){
            if(!chunk.length)return;
            const originals=chunk;
            const aliases=originals.map((file,index)=>({alias:'Engine'+String(fileReports.length+index+1).padStart(4,'0')+'.'+String(file.name).split('.').pop().toLowerCase(),original:file}));
            const originalByAlias=new Map(aliases.map(item=>[item.alias,item.original]));
            const central=await window.RootCentralEngine.run('obfuscation',{v:1,sdk_version:'40600',files:aliases.map(item=>({name:item.alias,content:item.original.code}))},{obfuscation:{runtimeChecks:true,renameSymbols:effectiveRenameSymbols,directCalls:effectiveRenameSymbols}});
            if(!central||!Array.isArray(central.files)||!central.report)throw new Error('中央混淆引擎结果不完整，已停止下载。');
            const reportFiles=Array.isArray(central.report.files)?central.report.files.map(detail=>({...detail,name:originalByAlias.get(detail.name)?.name||detail.name})):[];
            const output={files:central.files.map(file=>({...file,name:originalByAlias.get(file.name)?.name||file.name})),report:{...central.report,files:reportFiles}};
            if(!Array.isArray(output.files)||output.files.length!==originals.length)throw new Error('混淆结果文件数量不匹配，已停止下载。');
            const byName=new Map(output.files.map(file=>[file.name,file]));
            for(const original of originals){
              const final=byName.get(original.name);
              if(!final||typeof final.content!=='string')throw new Error('混淆结果缺少 '+original.name+'，已停止下载。');
              const path=(scope==='sdk'?'RootLicenseSDK/':'业务文件/')+original.name;
              processed.set(path,final.content);
              const detail=(output.report.files||[]).find(file=>file.name===original.name)||{};
              // 发布包只保留计数和哈希，不附带“原名 -> 新名”对照表。
              fileReports.push({name:original.name,language:String(detail.language||''),path,scope,renameSymbols:effectiveRenameSymbols,directCalls:effectiveRenameSymbols,chunkSafeFallback:renameSymbols&&!effectiveRenameSymbols,runtimeChecksRequested:detail.runtimeChecksRequested===true,runtimeChecksApplied:detail.runtimeChecksApplied===true,runtimeChecksPartial:detail.runtimeChecksPartial===true,runtimeChecksNotApplicable:detail.runtimeChecksNotApplicable===true,runtimeChecksCoverage:String(detail.runtimeChecksCoverage||''),protectedStrings:Number(detail.protectedStrings||0),skippedStrings:Number(detail.skippedStrings||0),renamedSymbols:Number(detail.renamedSymbols||0),renamedClasses:Number(detail.renamedClasses||0),renamedMethods:Number(detail.renamedMethods||0),renamedProperties:Number(detail.renamedProperties||0),directMethods:Number(detail.directMethods||0),directProperties:Number(detail.directProperties||0),branches:Number(detail.branches||0),skipped:Array.isArray(detail.skipped)?detail.skipped.map(item=>({line:Number(item.line||0),reason:String(item.reason||'')})):[],input_sha256:await integrationSourceHash(original.code),output_sha256:await integrationSourceHash(final.content),changed:final.content!==original.code});
            }
            const report=output.report||{};
            protectedStrings+=Number(report.protectedStrings||0);skippedStrings+=Number(report.skippedStrings||0);renamedSymbols+=Number(report.renamedSymbols||0);renamedClasses+=Number(report.renamedClasses||0);renamedMethods+=Number(report.renamedMethods||0);renamedProperties+=Number(report.renamedProperties||0);directMethods+=Number(report.directMethods||0);directProperties+=Number(report.directProperties||0);branches+=Number(report.branches||0);
            for(const license of report.licenses||[])licenses.set(license.name,license);
            chunk=[];bytes=0;
          }
          for(const file of files){
            if(scope==='business'&&file.contextOnly){const path='业务文件/'+file.name,hash=await integrationSourceHash(file.code);processed.set(path,file.code);fileReports.push({name:file.name,path,scope,contextOnly:true,changed:false,protectedStrings:0,skippedStrings:0,renamedSymbols:0,renameSymbols:false,directCalls:false,runtimeChecksRequested:true,runtimeChecksApplied:false,runtimeChecksNotApplicable:true,runtimeChecksCoverage:'头文件没有生成运行时解码器。',input_sha256:hash,output_sha256:hash,unchangedReason:'只读声明依赖原文保留，未添加验证或混淆；用于实现文件的声明与公开接口分析。'});continue;}
            const size=encoder.encode(file.code).length;
            if(size>15*1024*1024)throw new Error(file.name+' 的接入结果超过混淆单文件 15 MiB 上限，请减少本文件处理项后重新生成。');
            if(chunk.length>=64||bytes+size>15*1024*1024)await flush();
            chunk.push(file);bytes+=size;
          }
          await flush();
        }
        // 声明头保持原文时，同批实现不做跨文件符号改名，避免声明与实现失配。
        await group(sourceFiles,'business',!sourceFiles.some(file=>file.contextOnly));
        await group(eligible.map(([path,code])=>({name:path.split('/').pop(),code})),'sdk',false);
        const checkedFiles=fileReports.filter(file=>!file.contextOnly&&Number(file.protectedStrings||0)>0);
        return {processed,report:{version:1,engine:'central-obfuscation',integration_id:context.integrationID,order:['先接入授权和云端参数','应用内统一 SDK 命名','中央私有引擎处理最终业务和 SDK 源码','打包配套配置'],runtimeChecksRequested:true,runtimeChecksApplied:checkedFiles.length>0&&checkedFiles.every(file=>file.runtimeChecksApplied===true),runtimeChecksAppliedFiles:checkedFiles.filter(file=>file.runtimeChecksApplied===true).length,runtimeChecksFullFiles:checkedFiles.filter(file=>file.runtimeChecksApplied===true&&file.runtimeChecksPartial!==true).length,runtimeChecksPartialFiles:checkedFiles.filter(file=>file.runtimeChecksPartial===true).length,runtimeChecksUnsupportedFiles:checkedFiles.filter(file=>file.runtimeChecksApplied!==true).length,protectedStrings,skippedStrings,renamedSymbols,renamedClasses,renamedMethods,renamedProperties,directMethods,directProperties,branches,files:fileReports,licenses:[...licenses.values()],limitations:['SDK 使用统一跨文件宏随机化，不按文件重命名 SDK 共享符号；业务同步改写可确认的私有类、方法、属性与内部符号。系统协议、公开 ABI 与不确定反射调用保留。','所有 .h/.hpp 头文件保持原文，避免多次 include 时注入重复 runtime；Names、Config、Trust、TLS 和 BuildOptions 配置头也明确保留。',...chunkFallbacks,'运行时自检按文件报告：Apple .m/.mm 中的 C-family 字符串在 constructor 建立基线后，会核对共享解码核心和三条 wrapper 入口的代码前缀；Objective-C @ 字符串使用解码器自检。独立 .c/.cpp 与 Swift 未覆盖代码前缀，跨翻译单元的极早期调用仅做 HMAC 数据认证并标记 Partial，不冒充完整代码防护。','客户端运行时仍可能出现合法明文；混淆不是服务端签名或 HTTPS 私钥，不能替代服务器授权。','请用 install-project.py 的 --verify-build 在实际工程检查最终代码，失败会恢复本次接入前的工程与源码。']}};
      })();
    }
    let value;
    try{value=await cached.promise;}catch(error){if(integrationObfuscationCache===cached)integrationObfuscationCache=null;throw error;}
    const finalSDK=sdkEntries.map(([path,code])=>[path,value.processed.has(path)?value.processed.get(path):code]);
    const finalFiles=sourceFiles.map(file=>({...file,code:value.processed.get('业务文件/'+file.name),_integrationBeforeObfuscationCode:file.code}));
    const preserved=sdkEntries.filter(([path])=>!value.processed.has(path)).map(([path])=>({path,changed:false,reason:/\.(?:h|hpp)$/i.test(path)?'头文件保持在原 include guard 内，不注入解码 runtime。':'应用配置、统一命名、服务器公钥或已批准 TLS/编译配置，明确保持原文。'}));
    const profiles={namespace_sha256:await integrationSourceHash(context.names),fresh_identity_on_regeneration:true,cache_on_repeat_download:true};
    const report={...value.report,profiles,preserved_configuration_headers:preserved};
    const text=['一键接入与混淆报告','处理顺序：先接入授权，再保护最终业务源码和整套 SDK。','本次接入：'+context.integrationID,'重新生成会刷新统一随机入口、名称空间及 IMP/代码守卫 profile；同次生成的重复下载复用当前最终代码。','运行时字符串按三组独立 AES/HMAC 材料与解码入口保护；完整明文和材料仍在同一客户端，不保证 hook 只能得到三分之一。','已保护字符串：'+report.protectedStrings,'按语义保留字符串：'+report.skippedStrings,'内部符号改名：'+report.renamedSymbols,'Objective-C 类 / 方法 / 属性：'+(report.renamedClasses||0)+' / '+(report.renamedMethods||0)+' / '+(report.renamedProperties||0),'自动 C 直调方法 / 属性：'+(report.directMethods||0)+' / '+(report.directProperties||0),'逆变换分支：'+report.branches,'运行时解码器自检：完整覆盖 '+Number(report.runtimeChecksFullFiles??Math.max(0,Number(report.runtimeChecksAppliedFiles||0)-Number(report.runtimeChecksPartialFiles||0)))+' 个文件，部分覆盖 '+report.runtimeChecksPartialFiles+' 个文件，未覆盖 '+report.runtimeChecksUnsupportedFiles+' 个文件。',''];
    for(const item of report.files){text.push(item.path+'：保护 '+Number(item.protectedStrings||0)+' 处，改名 '+Number(item.renamedSymbols||0)+' 项，'+(item.changed?'已处理':'原文保留'));if(item.unchangedReason)text.push(item.unchangedReason);for(const skip of item.skipped||[])text.push('  第 '+skip.line+' 行：'+skip.reason);for(const skip of item.symbolSkips||[])text.push('  保留符号 '+(skip.name||skip.symbol||'')+'：'+skip.reason);}
    text.push('',...preserved.map(file=>file.path+'：'+file.reason),'',...report.limitations);
    const extraEntries=[['混淆报告.json',JSON.stringify(report,null,2)],['混淆报告.txt',text.join('\n')]];
    if(Array.isArray(report.licenses)&&report.licenses.length)extraEntries.push(['发布辅助/字符串保护第三方许可.txt',report.licenses.map(item=>[item.name,item.license,item.source,item.commit].filter(Boolean).join('\n')).join('\n\n')+'\n']);
    return {sourceFiles:finalFiles,sdkEntries:finalSDK,extraEntries,report};
  }


  // Expected hashes come from the reviewed release, never from downloaded bytes.
  // Verify the bytes ourselves because Safari's dynamic Fetch-SRI path is not
  // consistent across releases. The signed admin.js still pins the only accepted
  // SHA-384 value, and a redirect, cross-origin response or mismatch fails closed.
  async function fetchIntegrationResource(url, integrity) {
    const message = '接入资源下载或完整性校验未通过，请刷新页面后重试。';
    try {
      if (!globalThis.crypto?.subtle || typeof atob !== 'function' || typeof Response !== 'function') throw new Error(message);
      const match = /^sha384-([A-Za-z0-9+/]+={0,2})$/.exec(String(integrity || ''));
      if (!match) throw new Error(message);
      const expected = Uint8Array.from(atob(match[1]), value => value.charCodeAt(0));
      if (expected.length !== 48) throw new Error(message);
      const expectedURL = new URL(url, location.href);
      if (expectedURL.origin !== location.origin) throw new Error(message);
      const response = await fetch(expectedURL.href, {credentials:'same-origin', cache:'no-cache', redirect:'error'});
      if (response.status !== 200 || response.type === 'opaque' || response.redirected) throw new Error(message);
      const actualURL = new URL(response.url || expectedURL.href, location.href);
      if (actualURL.origin !== location.origin || actualURL.pathname !== expectedURL.pathname || actualURL.search !== expectedURL.search) throw new Error(message);
      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > 131072) throw new Error(message);
      const actual = new Uint8Array(await crypto.subtle.digest('SHA-384', bytes));
      let difference = actual.length ^ expected.length;
      for (let index = 0; index < Math.min(actual.length, expected.length); index += 1) difference |= actual[index] ^ expected[index];
      if (difference !== 0) throw new Error(message);
      return new Response(bytes, {status:200, headers:{'Content-Type':response.headers.get('Content-Type') || 'application/octet-stream'}});
    } catch (_) { throw new Error(message); }
  }

  async function downloadIntegrationBundle(button) {
    // 读取生成时的快照，下载期间切换应用不会混入另一份配置。
    const sdkFiles = integratedSDKFiles;
    const supportFiles = integratedSupportFiles;
    const buildManifest = integratedBuildManifest;
    const guardFingerprintEnabled = integratedGuardFingerprintEnabled;
    const appID = integratedAppID;
    const integrationID = integratedIntegrationID;
    const revision = integrateRevision;
    const integrityEnabled = integratedIntegrityEnabled;
    const obfuscationEnabled = integratedObfuscationEnabled;
    const sourceFiles = integratedFiles.map(file => ({
      ...file, code: typeof file._integrationBeforeObfuscationCode === 'string' ? file._integrationBeforeObfuscationCode : file.code
    }));
    if (!sourceFiles.length || !sdkFiles.length || !supportFiles.length || !buildManifest || !appID || !integrationID) {
      toast('请先选择所属应用并生成接入代码，再下载完整接入包。'); return;
    }
    const names = sdkFiles.find(file => file.name === 'RootLicenseNames.h').code;
    const assertCurrent = () => {
      if (revision !== integrateRevision || integratedSDKFiles !== sdkFiles || integratedBuildManifest !== buildManifest || integratedIntegrationID !== integrationID
        || String($('integrate-cloud-app').value) !== appID) throw new Error('接入设置已改变，请重新生成。');
    };
    const buttonLabel=button.textContent;button.disabled = true;if(obfuscationEnabled)button.textContent='正在保护业务与 SDK…';
    try {
      await authorizeFeature('one_click');
      if (obfuscationEnabled) await authorizeFeature('obfuscation');
      assertCurrent();
      await assertIntegrationIntegrityCompatibility(appID, integrityEnabled);
      assertCurrent();
      const [data, installerResponse, releaseManifestResponse] = await Promise.all([
        api('app_config', undefined, { app_id: String(appID) }),
        fetchIntegrationResource('assets/install-project.py?v=20261127-console-v1', "sha384-Lu5G3Ov4PVGzu6+ylNscSevyfNeakrqhwN99T6v/fVCPXY7C9iLIIC2WH/wedpzi"),
        integrityEnabled ? fetchIntegrationResource('assets/release-manifest.py?v=20261125.2', "sha384-h7H5JUfqgVG7nstNshnFF7RhWXQdKIplIGD+5Ox9+FYLks+MnH+sfcIlQhksAWKb") : Promise.resolve(null),
      ]);
      if (!installerResponse.ok) throw new Error('自动接入脚本下载失败，请稍后重试。');
      const installer = await installerResponse.text(); if (!installer.startsWith('#!/usr/bin/env python3') || installer.length > 131072) throw new Error('自动接入脚本格式不正确，请刷新后重试。');
      let releaseManifestTool = '';
      if (integrityEnabled) {
        if (!releaseManifestResponse || !releaseManifestResponse.ok) throw new Error('CI 发布清单工具下载失败，请稍后重试。');
        releaseManifestTool = await releaseManifestResponse.text(); if (!releaseManifestTool.startsWith('#!/usr/bin/env python3') || releaseManifestTool.length > 131072) throw new Error('CI 发布清单工具格式不正确，请刷新后重试。');
      }
      const config = data.config || data.app || data;
      const token = typeof config.config_token === 'string' ? config.config_token : config.ios_config && config.ios_config.ROOT_CONFIG_TOKEN;
      if (typeof token !== 'string' || !token.startsWith('cfg1.') || token.length <= 5 || /\s/.test(token)) throw new Error('应用配置 Token 不完整，请保存应用设置后重试。');
      const wirePublic = verifiedWirePublicKey(config, appID);
      const configHeader = ['// 此配置属于下载时所选应用；与本包 SDK 一起编译。', '#ifndef ROOT_LICENSE_CONFIG_H', '#define ROOT_LICENSE_CONFIG_H', `#define ROOT_CONFIG_TOKEN ${JSON.stringify(token)}`, `#define ROOT_WIRE_PUBLIC_KEY_BASE64 ${JSON.stringify(wirePublic)}`, '#endif', ''].join('\n');
      const trustHeader = await verifiedTrustHeader(config, appID);
      const transportHeader = verifiedTransportTrustHeader(config, appID);
      const sealHeader = await verifiedTrustSealHeader(config, appID);
      const riskProfile = buildManifest.runtime_risk.profile_version;
      const buildOptions = ['// 本包可选能力；请连同业务代码和完整 SDK 一起替换。', '#ifndef ROOT_LICENSE_BUILD_OPTIONS_H', '#define ROOT_LICENSE_BUILD_OPTIONS_H', '#define ROOT_LICENSE_ENABLE_INTEGRITY ' + (integrityEnabled ? '1' : '0'), '#define ROOT_LICENSE_ENABLE_GUARD_FINGERPRINT ' + (guardFingerprintEnabled ? '1' : '0'), '#define ROOT_LICENSE_ENABLE_RUNTIME_RISK 1', '#define ROOT_LICENSE_ALLOW_DEBUG 0', '#define ROOT_LICENSE_RUNTIME_RISK_PROFILE ' + riskProfile, '#endif', ''].join('\n');
      let sdkEntries = sdkFiles
        .filter(file => !integrationLocalConfigFiles.has(file.name) && (integrityEnabled || !integrationIntegrityFiles.has(file.name)))
        .map(file => ['RootLicenseSDK/' + file.name, file.code]);
      sdkEntries.push(
        ['RootLicenseSDK/RootLicenseConfig.h', configHeader],
        ['RootLicenseSDK/RootLicenseTrust.h', trustHeader],
        ['RootLicenseSDK/RootLicenseTransportTrust.h', transportHeader],
        ['RootLicenseSDK/RootLicenseTrustSeal.h', sealHeader],
        ['RootLicenseSDK/RootLicenseBuildOptions.h', buildOptions]
      );
      sdkEntries.push(...supportFiles.map(file=>['RootLicenseSDK/'+file.name,file.code]));
      let finalSourceFiles=sourceFiles,obfuscationEntries=[];
      if(obfuscationEnabled){
        assertCurrent();
        const processed=await prepareIntegrationObfuscation(sourceFiles,sdkEntries,{integrationID,appID,names});
        sdkEntries=processed.sdkEntries;finalSourceFiles=processed.sourceFiles;obfuscationEntries=processed.extraEntries;
      }
      validateFinalIntegrationSDK(sdkEntries);
      const entries=[...sdkEntries,...finalSourceFiles.map(file=>['业务文件/'+file.name,file.code]),...obfuscationEntries];
      entries.push(['install-project.py', installer]);
      if (integrityEnabled) entries.push(['发布辅助/release-manifest.py', releaseManifestTool]);
      const businessSha256=Object.fromEntries(await Promise.all(sourceFiles.filter(file=>!file.generated).map(async file=>[file.name,await integrationBusinessSourceHash(typeof file._integrationOriginalCode==='string'?file._integrationOriginalCode:file.code)])));
      entries.push(['接入清单.json', JSON.stringify({version:3, app_id:String(appID), sdk_template_version:'2026120101', release_manifest_scheme:'root-release-manifest-v1', integrity_enabled:integrityEnabled, guard_fingerprint_enabled:guardFingerprintEnabled, runtime_risk_enabled:true, build_manifest_id:buildManifest.manifest_id, build_manifest:buildManifest, files:sourceFiles.map(file => file.name), business_files:sourceFiles.filter(file => !file.generated).map(file => file.name), context_headers:sourceFiles.filter(file => file.contextOnly).map(file => file.name), generated_files:sourceFiles.filter(file => file.generated).map(file => file.name), support_files:supportFiles.map(file=>file.name), business_sha256:businessSha256, integration_id:integrationID}, null, 2)]);
      entries.push(...integrationReleaseFiles(integrationID));
      entries.push(['先看这里.txt', [
        '完整接入包（最低 iOS 14）', '',
        obfuscationEnabled?'本次已先接入授权，再混淆最终业务和 SDK 实现文件；预览、复制和包内业务文件一致。请查看脱敏混淆报告。':'本次未勾选源码混淆；SDK 仍使用本次接入的统一随机命名。',
        '包内不含接入前或混淆前源码，混淆报告也不附带业务符号对照表。RootLicenseNames.h 保留整套 SDK 编译必需的宏命名关系；它用于配套构建，不是服务端秘密或反分析保证。请在自己的受控环境备份完整原工程。',
        '配置头中的服务器公钥、配置 Token 和客户端混淆材料不等同于服务端私钥。整套文件必须配套替换；不要只更新业务代码。', '',
        '推荐：自动接入（无需手动加入 SDK 文件）',
        '以下命令均在本包解压目录的终端中运行；先预检，再执行。',
        '1. 解压本包。在终端运行：python3 install-project.py "/完整路径/你的工程.xcodeproj" --dry-run，先查看接入计划。',
        '2. 确认工程和目标后，去掉 --dry-run，加 --verify-build 再运行。多目标工程加 --target 目标名称。脚本备份后自动替换业务、加入完整 SDK 支持并用原目标编译；失败恢复本次接入前文件，完整日志留在备份。',
        '3. “业务文件”只包含客户原源码，.m/.mm/C/C++/Swift 后缀和跨文件关系保持不变；共享桥接位于 RootLicenseSDK，只编译一份。脚本遇到同名或源码哈希歧义会停止，不会猜测或新增重复业务文件。',
        '4. 编译运行。验证成功且必需云端参数读取成功后，才会启动所选功能。', '',
        '自定义名称：只修改 RootLicenseSDK/RootLicenseNames.h 中宏右侧的标识符，然后整套重新编译。左侧接口名和 ROOT_LICENSE_INTEGRATION_ID 保持不变。',
        '每次重新生成使用新的统一入口、自有符号名称和 IMP/代码守卫 profile；勾选混淆后还会生成三组独立 AES/HMAC 材料及解码辅助入口。同次生成重复下载复用同一最终代码与材料；重新生成后请整套替换。',
        `本包运行时风险清单 ID：${buildManifest.manifest_id}。传感器 bit、顺序、采样预算、间隔、profile 和 variant 都是本包独立值；「接入清单.json」保留完整 build_manifest 供追溯，不要手工拼接不同包的文件。`,
        '运行时风险采样在 Release 真机启用；Debug、模拟器或 ROOT_LICENSE_ALLOW_DEBUG=1 时停用。cs_debugged_observe 只是观察信号，单一信号不直接执行永久拉黑。',
        '侧载包固定使用 profile 2：ARM64 原始 SVC 路径的 getpid/sysctl/csops/ptrace 立即数每包不同，与 bit/order/budget/interval 一起记录在 build_manifest，客户无需手工选择或配置。',
        'SDK 已统一处理运行中续期、多进程 Token 轮换冲突及本地到期截止；请整套更新 SDK，不能只复制新的业务文件。',
        '本包使用 v3 加密传输及严格 v2 设备私钥证明：每台安装独立生成设备密钥，请求签名绑定一次性服务器挑战、请求正文和令牌；服务器也会校验设备绑定。',
        'RootLicenseTrust.h 只有服务器验签公钥，RootLicenseTransportTrust.h 只有已批准的 TLS 公钥指纹，RootLicenseTrustSeal.h 只有这些公开信任根的域分离摘要。服务端私钥不会发给客户端。首次接入或更换服务器必须一起替换四个配置头文件。',
        '换证书：先加入新公钥为备用 → 让客户端更新完整配置包 → 再换服务器证书。检测不会自动批准，导出不会自动更换指纹。',
        '接口地址只接受 HTTPS，域名或 IP 均须具备可信且匹配的服务器证书；不支持 HTTP 明文接口。',
        '处理方式怎么选：',
        '• 打开主页、一次性初始化：选“验证成功后自动运行”。授权通过后调用一次；恢复授权后可能再次调用，初始化要允许重复。',
        '• 按钮触发的实际功能、界面绘制或定时刷新：选“加验证判断”。由原有按钮或循环调用，每次执行前检查授权。',
        '• 停止、清理、退出、关闭：选“不改”，并取消该函数的全部云端参数勾选，避免授权失效后无法关闭功能。',
        '• 依赖当前画面、绘图上下文的每帧函数不要选“自动运行”，请保留原调用时机。',
        '• 永久循环不能放在主线程授权回调中自动运行。请由外部线程、定时器或绘图回调调度；长循环内部也须检查授权并支持停止。',
        '需要停止的长期任务、悬浮窗或计时器，请放在生成代码的“授权失效后执行”中；清理函数本身不要加入阻断授权检查。',
        '随机名称用于减少固定符号特征，实际许可仍由服务器校验；它不保证客户端无法被修改。', '',
        '发布辅助目录提供可选 Release 配置和签名前符号整理脚本；只处理你自己的产物副本，保留公开导出和系统运行需要的 ObjC 元数据。',
        ...(integrityEnabled ? [
          '正式发布推荐：最终 link / 混淆 / strip 完成后，用「发布辅助/release-manifest.py」测量实际分发的主程序或 SDK Mach-O，并用 CI 独立保存、权限为 0600 的 ECDSA P-256 私钥签名；后台只登记公钥和导入签名封套。私钥绝不能放入接入包、App 或服务器网页目录。',
          `示例：python3 发布辅助/release-manifest.py --artifact main=/最终/App.app/App --app-id ${String(appID)} --app-version 软件版本 --integration-id ${String(integrationID)} --sdk-template-version 2026120101 --private-key /CI私有目录/release-key.pem --public-key-output ci-release-public.pem --output release-envelope.json`,
          '如果归档配置不是 Release（例如 AppStore / Production），接入时追加：--restrict-configuration AppStore；可重复指定。Archive 后用 otool -l 主程序确认同时存在 segname __RESTRICT 和 sectname __restrict。',
          '将 ci-release-public.pem 登记到后台「文件哈希校验 → CI 签名发布基线」，再粘贴 release-envelope.json 验签导入；确认通过后只能发布刚才测量的同一份字节产物。普通重签通常不改变 macho-text-v1，重新编译、strip 或改代码必须重新生成封套。',
        ] : []),
        '默认自动专属授权云函数由后台幂等创建，SDK 自动预取并续期；当前函数被停用或删除时须在后台恢复，不会偷偷重建。',
        'SDK 自有关键方法进行轻量 IMP 来源和一致性核对，检查顺序与时间间隔种子每包独立；系统方法和客户业务方法不扫描，不删除运行时元数据。',
        'SDK 自有类名、授权方法名、C 接口和私有属性在每个完整包内独立改名，声明、调用和校验目标同步；系统协议方法与业务属性保留。',
        '运行时在授权与参数读取边界核对两个根函数的有限代码前缀，并轮换核对辅助入口；异常时撤销授权、清空缓存并交付停止回调。启动前已被修改或控制整个进程仍可能绕过，不能视为完整代码证明。',
        '生成文件也会登记本次选中的业务入口和独立辅助判断：每个入口最多核对 64 字节，SDK 独立轮转检查，删除入口里的判断也不能顺便取消 SDK 对已登记前缀的复核。未选中的业务、前缀外指令及启动前修改不在这项运行时检查的保证范围内。',
        '调试时在登记入口的前缀内下软件断点会改变指令并触发保护；请在函数体后段或未保护的业务位置调试。重新编译、重新签名后需重新采集并人工批准后台哈希。',
        '敏感云端参数和云函数成功响应使用每次请求的临时密钥封套，绑定设备、会话、请求与有效期；不写入固定客户端解密密钥。合法使用时的明文仍可能被读取，固定偏移无法保证 dump 后永远不能复用。',
        '原 constructor / +load 默认保留装载时机。仅当你明确选“验证成功后自动运行”时，才移除该函数的自动入口并延后；系统生命周期回调保持不改。',
        `文件哈希：本包${integrityEnabled ? '已包含哈希实现；先到后台「文件哈希校验」选择仅采集，再用官方包授权上报，核对后批准。' : '未包含哈希实现。需要时重新勾选生成并替换整套 SDK。'}`,
        '文件哈希范围：SDK 源码编入主程序时测量主程序；编入独立 dylib / framework 时只测量 SDK 所在模块，不代表整个安装包、资源或宿主其他文件。macho-text-v1 不是整文件 sha256sum；建议运行官方包采集候选后批准。',
        '可选云函数：默认自动预取，由 SDK 在授权后获取并续期，功能入口只检查当前缓存。搜索【云函数结果读取】按真实业务使用 JSON；高级手动模式才需要在按钮或业务事件调用【云函数调用入口】。不会将整页 Objective-C 转成 PHP；不要在每帧或永久循环中发网络请求。',
        '高级备选：仅熟悉 Xcode 工程的用户手动接入',
        '自动脚本因自定义工程结构无法处理时，先完整备份，再用“业务文件”中的同名文件替换原文件；原文件位置与后缀保留，不能额外再编译原业务副本。',
        '将 RootLicenseSDK 源码和头文件加入同一目标；仅 SDK 的 .m/.mm 要求 ARC，自动脚本按文件设置 -fobjc-arc 并保留业务原有 ARC/MRC 配置。链接 Foundation、UIKit、Security、LocalAuthentication、CoreGraphics、QuartzCore，SDK 目录加入 Header Search Paths。',
        'Xcode 13 / 14 / 15 兼容：最低部署 iOS 14，无需额外编译插件。如用独立 SDK target，可引用「发布辅助/授权SDK-Release.xcconfig」；直接编入宿主时不要将私有导出选项套给整个 App。',
        'RootLicenseSDK 已包含跨文件 RootLicenseProjectBridge.m 及需要时的 RootLicenseProjectBridge.swift；Swift bridging header 导入同目录的 RootLicenseProjectBridge.h。安装脚本会清理目标中旧桥接编译成员，同一目标只保留当前一套。',
        '旧 SDK 的源码/库与旧示例入口不要重复参与当前目标编译。自定义脚本、特殊 target 或文件同步组请按真实工程核对；优先使用上方自动脚本的预检和备份能力。', '',
        `所属应用 ID：${String(appID)}`, `本次接入标识：${String(integrationID)}`, '',
      ].join('\n')]);
      assertCurrent();
      if (obfuscationEnabled) {
        integratedFiles = finalSourceFiles;
        integratedCode = finalSourceFiles.length === 1 ? finalSourceFiles[0].code
          : finalSourceFiles.map(file => '// ===== ' + file.name + ' =====\n' + file.code).join('\n\n');
        $('integrate-output').textContent = integratedCode;
        $('integrate-copy').disabled = false;
        $('integrate-download').disabled = false;
      }
      download(`授权接入包-${String(appID).replace(/[^a-zA-Z0-9_-]/g, '')}.zip`, [integrationZip(entries)], 'application/zip');
      toast('完整接入包已下载，包含专属命名、应用配置和 SDK；按“先看这里.txt”接入。');
    } catch (error) { toast(error.message || '下载接入包失败。'); }
    finally { button.disabled = false;button.textContent=buttonLabel; }
  }

  function setupIntegrationBundleDownload() {
    const old = $('integrate-download'); if (!old || $('integrate-download-bundle')) return; old.textContent = '仅下载代码';
    const button = node('button', '下载完整接入包', 'btn btn-primary'); button.type = 'button'; button.id = 'integrate-download-bundle';
    button.addEventListener('click', () => downloadIntegrationBundle(button)); old.before(button);
    const note = node('p', '首次接入或重新生成后，请下载完整接入包；专属命名、应用配置和 SDK 已配齐。', 'field-hint'); old.parentNode.after(note);
  }
  setupIntegrationBundleDownload();
  const integrationSteps = document.querySelectorAll('#view-integrate .guide-steps li');
  const stepText = [['粘贴代码', '把你的功能文件内容整段粘贴到左边'], ['选择并生成', '选择所属应用、需要验证的函数，点「生成接入代码」'], ['下载完整接入包', '用包内代码替换原业务文件，并更新整套 SDK'], ['编译运行', '验证成功且必需参数齐全后，所选功能才会启动']];
  integrationSteps.forEach((item, index) => { if (stepText[index]) item.replaceChildren(node('strong', stepText[index][0]), node('span', stepText[index][1])); });
  const integrationNote = document.querySelector('#view-integrate aside .quiet-note');
  if (integrationNote) integrationNote.textContent = '完整接入包已配齐专属命名、应用配置和 SDK。按包内「先看这里.txt」接入；同一工程使用同一份命名文件。';

  const configSteps = document.querySelectorAll('#view-app-config .guide-steps li');
  const configStepText = [['下载完整配置包', '得到应用配置、服务器公钥、证书公钥指纹和信任根封印四个头文件'], ['一起替换四个文件', '首次接入、更换服务器或更新证书公钥时，请一起更新'], ['重新编译', '使用新版授权 SDK 编译客户端后生效']];
  configSteps.forEach((item, index) => { if (configStepText[index]) item.replaceChildren(node('strong', configStepText[index][0]), node('span', configStepText[index][1])); });
  const configNote = document.querySelector('#view-app-config aside .quiet-note');
  if (configNote) configNote.textContent = '「复制」仅用于服务器和公钥不变时更新应用配置。首次接入请下载完整接入包；换证书前先配置备用公钥，让客户端更新后再换证书。包内只有公钥，不包含服务器私钥。';
  const tlsSettings = node('button', '设置服务器证书', 'button secondary small'); tlsSettings.type = 'button';
  tlsSettings.addEventListener('click', async () => {
    const appID = state.configApp && String(state.configApp.id); await switchView('integrate'); fillIntegrationApps();
    if (appID) $('integrate-cloud-app').value = appID;
    await Promise.allSettled([loadIntegrationParameters(), loadAutomaticIntegrationStatus(), loadIntegrationFunctions(), loadIntegrationTLS()]);
    $('integrate-tls-panel').open = true; $('integrate-tls-panel').scrollIntoView({ block: 'center' });
  });
  $('download-config').parentNode.after(tlsSettings);

  // ───── 导入卡密：把其他平台已售出的卡密批量迁入 ─────
  let cardImportReady = false;
  const importState = { previewSig: null };

  function importModeValue() { return (document.querySelector('input[name="import_mode"]:checked') || {}).value || 'dated'; }
  function importDurationSeconds() {
    const selected = (document.querySelector('input[name="import_duration"]:checked') || {}).value;
    if (selected === 'custom') return customSeconds($('import-duration-value').value, $('import-duration-unit').value);
    return Number(selected);
  }
  function importSignature() {
    return JSON.stringify([$('import-app').value, importModeValue(), importModeValue() === 'unused' ? importDurationSeconds() : 0, $('import-note').value, $('import-text').value]);
  }
  function resetImportCommit() {
    importState.previewSig = null;
    if ($('import-commit-btn')) { $('import-commit-btn').hidden = true; $('import-preview-btn').hidden = false; }
  }
  function syncImportMode() {
    const mode = importModeValue();
    $('import-unused-wrap').hidden = mode !== 'unused';
    $('import-dated-note').hidden = mode !== 'dated';
    $('import-sum-mode').textContent = mode === 'unused' ? '未激活·新卡' : '已售·保留到期';
  }
  function updateImportHint() {
    const app = state.apps.find((item) => String(item.id) === $('import-app').value);
    $('import-sum-app').textContent = app ? app.name : '未选择';
    $('import-length-hint').textContent = app ? `该应用卡号长度：${app.card_length} 位，不符的行会被跳过` : '';
  }

  function buildCardImport() {
    if (cardImportReady) return;
    const host = $('view-card-import');
    if (!host) return;
    const durationRadios = [[3600, '1 小时'], [86400, '1 天'], [604800, '7 天'], [2592000, '30 天'], [7776000, '90 天'], [31536000, '365 天'], [0, '永久'], ['custom', '自定义']]
      .map(([value, label], index) => `<label><input type="radio" name="import_duration" value="${value}"${index === 1 ? ' checked' : ''}><span>${label}</span></label>`).join('');
    host.innerHTML = `
      <div class="page-heading"><div><h1>导入卡密</h1><p>把其他平台已售出的卡密批量导入，迁移后老用户无需重新发卡即可继续使用</p></div></div>
      <form id="import-form" class="generate-layout" novalidate>
        <div class="generate-main">
          <article class="panel form-panel">
            <div class="step"><span class="step-no">1</span><div><h2>选择应用</h2><p>卡密导入到所选应用，卡号长度需与该应用一致</p></div></div>
            <div class="form-row"><div><label for="import-app">所属应用</label><select id="import-app"><option value="">请选择应用</option></select><p id="import-length-hint" class="field-hint" aria-live="polite"></p></div></div>
          </article>
          <article class="panel form-panel">
            <div class="step"><span class="step-no">2</span><div><h2>导入方式</h2><p>按卡密当前状态选择</p></div></div>
            <div class="segmented" role="radiogroup" aria-label="导入方式">
              <label><input type="radio" name="import_mode" value="dated" checked><span>已售 · 保留到期时间</span></label>
              <label><input type="radio" name="import_mode" value="unused"><span>未激活 · 新卡</span></label>
            </div>
            <p id="import-dated-note" class="field-hint">每行填「卡号 到期时间」，用空格或逗号分隔。到期时间支持 2026-12-31、2026-12-31 18:00 或 Unix 时间戳。导入后为「已用·未绑定」，老用户在新客户端输入原卡号即可绑定本机并保留剩余时间；已过期的行会自动跳过。</p>
            <div id="import-unused-wrap" hidden>
              <div class="segmented" role="radiogroup" aria-label="授权时长">${durationRadios}</div>
              <div id="import-custom-duration" class="custom-duration form-row" hidden><div><label for="import-duration-value">自定义时长</label><input id="import-duration-value" type="number" min="1" step="1" value="1" inputmode="numeric"></div><div><label for="import-duration-unit">单位</label><select id="import-duration-unit"><option value="seconds">秒</option><option value="minutes">分钟</option><option value="hours">小时</option><option value="days" selected>天</option><option value="weeks">周</option><option value="months">月（30 天）</option><option value="years">年（365 天）</option></select></div><p class="field-hint full-width">使用正整数，最长 10 年。</p></div>
              <p class="field-hint">未激活卡从老用户首次激活时开始计时；每行只填一张卡号。</p>
            </div>
          </article>
          <article class="panel form-panel">
            <div class="step"><span class="step-no">3</span><div><h2>卡密内容</h2><p>每行一张；可直接粘贴或上传 TXT / CSV</p></div></div>
            <div class="form-row"><div><label for="import-note">备注 <span class="muted optional">可选</span></label><input id="import-note" maxlength="200" placeholder="例如：旧平台迁移 2026-11"></div></div>
            <div class="import-upload"><input id="import-file" type="file" accept=".txt,.csv,text/plain,text/csv" hidden><button id="import-file-btn" class="button secondary" type="button">从 TXT / CSV 读取</button> <span id="import-file-name" class="muted"></span></div>
            <textarea id="import-text" rows="10" spellcheck="false" style="width:100%;margin-top:10px;font-family:ui-monospace,Menlo,Consolas,monospace" placeholder="已售模式：ABCD1234EFGH5678 2026-12-31&#10;未激活模式：ABCD1234EFGH5678"></textarea>
          </article>
        </div>
        <aside class="generate-side">
          <article class="panel summary-panel">
            <span class="eyebrow">导入预览</span>
            <dl class="summary-list">
              <div><dt>所属应用</dt><dd id="import-sum-app">未选择</dd></div>
              <div><dt>方式</dt><dd id="import-sum-mode">已售·保留到期</dd></div>
              <div><dt>可导入</dt><dd id="import-sum-valid">—</dd></div>
              <div><dt>已存在·重复</dt><dd id="import-sum-dup">—</dd></div>
              <div><dt>无效·过期</dt><dd id="import-sum-bad">—</dd></div>
            </dl>
            <div id="import-error" class="inline-message error" role="alert" hidden></div>
            <button id="import-preview-btn" class="button primary full large" type="submit">筛选预览</button>
            <button id="import-commit-btn" class="button primary full large" type="button" hidden>确认导入</button>
            <p class="summary-foot">先筛选预览；只导入通过筛选的卡密，已存在的卡号自动跳过。</p>
          </article>
        </aside>
      </form>
      <article id="import-samples" class="panel result-panel" hidden>
        <div class="result-head"><div class="result-title"><h2>筛选明细</h2><p id="import-samples-sum"></p></div></div>
        <div class="table-wrap"><table><thead><tr><th>行内容</th><th>原因</th></tr></thead><tbody id="import-samples-body"></tbody></table></div>
      </article>`;

    $('import-app').addEventListener('change', () => { updateImportHint(); resetImportCommit(); });
    document.querySelectorAll('input[name="import_mode"]').forEach((radio) => radio.addEventListener('change', () => { syncImportMode(); resetImportCommit(); }));
    document.querySelectorAll('input[name="import_duration"]').forEach((radio) => radio.addEventListener('change', () => {
      $('import-custom-duration').hidden = (document.querySelector('input[name="import_duration"]:checked') || {}).value !== 'custom';
      resetImportCommit();
    }));
    ['import-note', 'import-text', 'import-duration-value', 'import-duration-unit'].forEach((id) => { const element = $(id); if (element) element.addEventListener('input', resetImportCommit); });
    $('import-file-btn').addEventListener('click', () => $('import-file').click());
    $('import-file').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      if (file) {
        if (file.size > 2000000) message('import-error', '文件超过 2 MB，请分批导入。');
        else {
          try {
            const text = await file.text();
            const current = $('import-text').value;
            $('import-text').value = current ? current.replace(/\s*$/, '') + '\n' + text : text;
            $('import-file-name').textContent = file.name;
            resetImportCommit(); message('import-error', '');
          } catch (_) { message('import-error', '读取文件失败，请重试。'); }
        }
      }
      event.target.value = '';
    });
    $('import-form').addEventListener('submit', (event) => { event.preventDefault(); runImport(false); });
    $('import-commit-btn').addEventListener('click', () => runImport(true));
    cardImportReady = true;
    syncImportMode();
  }

  async function loadCardImport() {
    buildCardImport();
    if (!state.apps.length) await loadApps();
    const select = $('import-app'); const previous = select.value;
    select.replaceChildren(new Option('请选择应用', ''));
    state.apps.forEach((app) => select.append(new Option(app.name, String(app.id))));
    if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
    updateImportHint();
  }

  function importPayload() {
    const app = $('import-app').value;
    if (!app) throw new Error('请先选择一个应用。');
    const mode = importModeValue();
    const text = $('import-text').value;
    if (!text.trim()) throw new Error('请粘贴或上传卡密内容。');
    const payload = { app_id: app, mode, note: $('import-note').value, text };
    if (mode === 'unused') {
      const seconds = importDurationSeconds();
      if (!Number.isInteger(seconds) || seconds < 0 || seconds > 315360000) throw new Error('授权时长须为 1 秒至 10 年，或选择永久。');
      payload.duration_seconds = seconds;
    }
    return payload;
  }

  async function runImport(commit) {
    message('import-error', '');
    const form = $('import-form');
    let payload;
    try { payload = importPayload(); } catch (error) { message('import-error', error.message); return; }
    if (commit) {
      if (importState.previewSig !== importSignature()) { message('import-error', '内容已改动，请重新筛选预览。'); resetImportCommit(); return; }
      payload.commit = true;
    }
    setFormBusy(form, true); $('import-commit-btn').disabled = true;
    try {
      const data = await api('card_import', payload);
      const summary = data.summary || {};
      $('import-sum-valid').textContent = `${summary.valid ?? 0} 张`;
      $('import-sum-dup').textContent = `已存在 ${summary.db_dup ?? 0} · 重复 ${summary.batch_dup ?? 0}`;
      $('import-sum-bad').textContent = `格式 ${summary.bad_format ?? 0} · 长度 ${summary.bad_length ?? 0}${payload.mode === 'dated' ? ` · 过期 ${summary.expired ?? 0}` : ''}`;
      const body = $('import-samples-body');
      if (Array.isArray(data.samples) && data.samples.length) {
        body.replaceChildren(...data.samples.map((row) => { const tr = node('tr'); tr.append(node('td', row.line || ''), node('td', row.reason || '')); return tr; }));
        $('import-samples-sum').textContent = `共 ${summary.total_lines ?? 0} 行有效文本，以下为被跳过的示例（最多 20 条）`;
        $('import-samples').hidden = false;
      } else { $('import-samples').hidden = true; }
      if (commit) {
        toast(`已导入 ${data.imported} 张到「${data.app_name}」，批次 ${data.batch_id}。`);
        resetImportCommit();
        $('import-text').value = ''; $('import-file-name').textContent = ''; $('import-sum-valid').textContent = '—';
      } else if ((summary.valid ?? 0) > 0) {
        importState.previewSig = importSignature();
        $('import-commit-btn').hidden = false; $('import-commit-btn').textContent = `确认导入 ${summary.valid} 张`;
        $('import-preview-btn').hidden = true;
      } else {
        resetImportCommit();
        message('import-error', '没有可导入的卡密，请检查筛选明细。');
      }
    } catch (error) { message('import-error', error.message); }
    finally { setFormBusy(form, false); $('import-commit-btn').disabled = false; }
  }


  // ───── 强制更新设置：版本更新页顶部的独立面板（附加，不改原版本列表） ─────
  async function renderForcePanel() {
    const host = $('view-app-updates');
    let panel = $('force-update-panel');
    if (state.view !== 'versions') { if (panel) panel.remove(); return; }
    if (!host) return;
    if (!panel) {
      panel = node('article', undefined, 'panel');
      panel.id = 'force-update-panel';
      panel.style.marginBottom = '16px';
      host.insertBefore(panel, host.firstChild);
    }
    panel.innerHTML = '<div class="panel-heading"><div><h2>强制更新设置</h2><p>开启强制更新后，客户端版本低于「版本更新」里的最新版本时会被拦截，必须更新到最新版本才能继续使用；关闭则只提示有新版本，不拦截。</p></div></div><div class="table-wrap"><table><thead><tr><th>应用</th><th>最新版本</th><th>更新策略</th></tr></thead><tbody id="force-update-body"><tr><td colspan="3" class="empty-cell">正在加载…</td></tr></tbody></table></div>';
    try {
      const data = await api('app_policy_list');
      const apps = Array.isArray(data.apps) ? data.apps : [];
      const body = $('force-update-body');
      if (!apps.length) { body.replaceChildren(emptyRow('还没有应用，请先在应用管理中创建。')); return; }
      body.replaceChildren(...apps.map((app) => {
        const tr = node('tr');
        tr.append(node('td', app.name), node('td', 'v' + (app.app_version || '—')));
        const cell = node('td');
        const forced = app.force_update === 1;
        const btn = node('button', forced ? '强制更新 · 点击关闭' : '非强制更新 · 点击开启', 'button small ' + (forced ? 'primary' : 'secondary'));
        btn.type = 'button';
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const result = await api('app_policy_save', { app_id: app.app_id, force_update: forced ? 0 : 1 });
            toast('「' + app.name + '」已设为' + (result.force_update ? '强制更新' : '非强制更新') + '。');
            await renderForcePanel();
          } catch (error) { toast(error.message, true); btn.disabled = false; }
        });
        cell.append(btn);
        tr.append(cell);
        return tr;
      }));
    } catch (error) {
      const body = $('force-update-body');
      if (body) body.replaceChildren(emptyRow(error.message));
    }
    function emptyRow(text) { const tr = node('tr'); const td = node('td', text, 'empty-cell'); td.colSpan = 3; tr.append(td); return tr; }
  }


  // ───── 自动封禁设置：设备黑名单页顶部的独立面板（附加） ─────
  async function renderAutoBanPanel() {
    const host = $('blacklist-policy-panels');
    let panel = $('auto-ban-panel');
    if (!featureAllowed('binary_integrity')) { if (panel) panel.remove(); return; }
    if (state.view !== 'blacklist' || !state.viewArg) { if (panel) panel.remove(); return; }
    if (!host) return;
    if (!panel) {
      panel = node('article', undefined, 'panel');
      panel.id = 'auto-ban-panel';
      panel.style.marginBottom = '16px';
      host.append(panel);
    }
    panel.innerHTML = '<div class="panel-heading"><div><h2>自动封禁设置</h2><p>开启后，只要已批准版本的守卫指纹明确变化，且请求通过设备私钥与已绑定卡密的双重身份复核，系统就会自动加入黑名单、停用对应卡密并撤销会话。没有令牌的重新激活会精确核对当前卡密绑定；刷新请求会核对刷新令牌。文件哈希是另一层独立防护，未启用文件哈希也不影响守卫自动封禁。首次未绑定激活、未知版本、缺失或过期测量只会拒绝，不会误拉黑。</p></div></div><div class="table-wrap"><table><thead><tr><th>应用</th><th>守卫/文件状态</th><th>封禁策略</th></tr></thead><tbody id="auto-ban-body"><tr><td colspan="3" class="empty-cell">正在加载…</td></tr></tbody></table></div>';
    try {
      const data = await api('auto_ban_policy');
      const apps = (Array.isArray(data.apps) ? data.apps : []).filter((app) => String(app.app_id) === String(state.viewArg));
      const body = $('auto-ban-body');
      if (!apps.length) { body.replaceChildren(emptyRow('还没有应用，请先在应用管理中创建。')); return; }
      body.replaceChildren(...apps.map((app) => {
        const tr = node('tr');
        tr.append(node('td', app.name));
        const ready = app.auto_ban_ready === 1 && app.guard_ready === 1;
        const guardMode = app.guard_mode === 'enforce' ? '拦截' : app.guard_mode === 'off' ? '关闭' : '观察';
        const binaryMode = app.binary_mode === 'enforce' ? '拦截' : app.binary_mode === 'off' ? '关闭' : '观察';
        tr.append(node('td', `${ready ? '已就绪' : '未就绪'} · 守卫 ${guardMode}/${app.approved_guard_count || 0} · 最终文件 ${binaryMode}/${app.approved_binary_count || 0}`));
        const cell = node('td');
        const on = app.auto_ban === 1;
        const btn = node('button', on ? (ready ? '自动封禁 · 点击关闭' : '已开启 · 等待守卫基线就绪') : (ready ? '未开启 · 点击开启' : '守卫基线未就绪'), 'button small ' + (on && ready ? 'primary' : 'secondary'));
        btn.type = 'button';
        btn.disabled = !on && !ready;
        if (!ready) btn.title = '请先批准官方守卫指纹，并将守卫模式设为拦截。文件哈希可独立选择是否启用。';
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const result = await api('auto_ban_policy_save', { app_id: app.app_id, auto_ban: on ? 0 : 1 });
            toast('「' + app.name + '」自动封禁已' + (result.auto_ban ? '开启' : '关闭') + '。');
            await renderAutoBanPanel();
          } catch (error) { toast(error.message, true); btn.disabled = false; }
        });
        cell.append(btn);
        tr.append(cell);
        return tr;
      }));
    } catch (error) {
      const body = $('auto-ban-body');
      if (body) body.replaceChildren(emptyRow(error.message));
    }
    function emptyRow(text) { const tr = node('tr'); const td = node('td', text, 'empty-cell'); td.colSpan = 3; tr.append(td); return tr; }
  }


  // ───── 注入白名单编辑器：设备黑名单页（附加） ─────
  async function renderWhitelistPanel() {
    const host = $('blacklist-policy-panels');
    let panel = $('module-whitelist-panel');
    if (state.view !== 'blacklist' || !state.viewArg) { if (panel) panel.remove(); return; }
    if (!host) return;
    if (!panel) {
      panel = node('article', undefined, 'panel');
      panel.id = 'module-whitelist-panel';
      panel.style.marginBottom = '16px';
      host.append(panel);
    }
    panel.innerHTML = '<div class="panel-heading"><div><h2>注入白名单</h2><p>注入检测会核对 app 包内已加载的 Mach-O，包括 .dylib 和 .framework 可执行文件。正版包若内嵌动态模块，请填写它在 app 包内的完整相对路径，一行一个，例如 Frameworks/MyKit.framework/MyKit 或 Dylibs/libMyPlugin.dylib；不支持片段、通配符或只写非根目录模块的文件名，避免同名路径绕过。留空表示除主程序和授权 SDK 自身外不允许其他包内动态模块。改动在客户端下次取得配置后生效。</p></div></div><div id="module-whitelist-body"></div>';
    try {
      const data = await api('module_whitelist');
      const apps = (Array.isArray(data.apps) ? data.apps : []).filter((app) => String(app.app_id) === String(state.viewArg));
      const body = $('module-whitelist-body');
      if (!apps.length) { body.textContent = '还没有应用，请先在应用管理中创建。'; return; }
      body.replaceChildren(...apps.map((app) => {
        const wrap = node('div');
        wrap.style.cssText = 'padding:10px 0;border-top:1px solid rgba(0,0,0,0.08)';
        const label = node('div', app.name);
        label.style.cssText = 'font-weight:600;margin-bottom:6px';
        const area = node('textarea');
        area.rows = 3;
        area.style.cssText = 'width:100%;font-family:ui-monospace,Menlo,Consolas,monospace';
        area.placeholder = '例如 Frameworks/MyKit.framework/MyKit（一行一个完整包内相对路径）';
        area.value = (app.whitelist || []).join('\n');
        const btn = node('button', '保存', 'button small secondary');
        btn.type = 'button';
        btn.style.marginTop = '6px';
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const items = area.value.split('\n').map((line) => line.trim()).filter(Boolean);
            if (items.some((item) => item.length > 128 || item.startsWith('/') || item.includes('\\') || /[\p{Cc}\p{Cf}]/u.test(item) || item.split('/').some((part) => !part || part === '.' || part === '..'))) throw new Error('白名单须为最多 128 字符的标准包内相对路径，不能使用绝对路径、反斜杠、控制或格式字符、空目录、. 或 ..。');
            const result = await api('module_whitelist_save', { app_id: app.app_id, whitelist: items });
            area.value = (result.whitelist || []).join('\n');
            toast('「' + app.name + '」白名单已保存（' + (result.whitelist || []).length + ' 项）。');
          } catch (error) { toast(error.message, true); }
          finally { btn.disabled = false; }
        });
        wrap.append(label, area, btn);
        return wrap;
      }));
    } catch (error) {
      const body = $('module-whitelist-body');
      if (body) body.textContent = error.message;
    }
  }


  // ───── 系统设置：后台安全加固（IP 白名单 / 二级密码 / 访问密钥） ─────
  async function loadSettings() {
    const host = $('view-settings');
    if (!host) return;
    settingsSecurityWritable = false;
    settingsSecurityReadOnlyReason = '';
    applySecuritySettingsEntitlement();
    if (!host.dataset.built) {
      host.innerHTML = `
      <div class="page-heading"><div><h1>系统设置</h1><p>后台安全加固：登录 IP 白名单、二级密码、后台访问密钥</p></div></div>
      <p id="settings-security-lock" class="field-hint" role="status">正在核对后台安全设置权限，核对完成后可操作。</p>
      <article class="panel" style="margin-bottom:16px;border:1px solid #e0b64a">
        <div class="panel-heading"><div><h2>⚠ 恢复说明（请先看）</h2><p>下面任一项配错把自己挡在外面时：用<b>宝塔 → 文件管理器</b>打开 <code id="settings-config-path">服务器 web/var/security.json</code>，<b>删除这个文件</b>即可恢复默认（不限制 IP、无二级密码、无访问密钥）。</p></div></div>
      </article>
      <article id="settings-password-panel" class="panel" style="margin-bottom:16px">
        <div class="panel-heading"><div><h2>修改管理员密码</h2><p>修改后台登录的主密码。修改成功后当前会话继续有效，下次登录请用新密码。</p></div></div>
        <div style="padding:2px 20px 22px">
        <p id="settings-password-lock" class="field-hint" hidden></p>
        <div class="form-row"><div><label for="settings-cur-pw">当前密码</label><input id="settings-cur-pw" type="password" autocomplete="current-password" maxlength="72" placeholder="输入当前登录密码"></div><div><label for="settings-new-pw">新密码</label><input id="settings-new-pw" type="password" autocomplete="new-password" maxlength="72" placeholder="6–72 位"></div></div>
        <div class="form-row" style="margin-top:10px"><div><label for="settings-new-pw2">确认新密码</label><input id="settings-new-pw2" type="password" autocomplete="new-password" maxlength="72" placeholder="再输一次新密码"></div></div>
        <div style="margin-top:10px"><button id="settings-pw-save" class="button small primary" type="button">修改密码</button></div>
        </div>
      </article>
      <article class="panel" style="margin-bottom:16px">
        <div class="panel-heading"><div><h2>登录 IP 白名单</h2><p>只允许名单内的 IP 登录后台；留空表示不限制。当前你的 IP：<b id="settings-current-ip">—</b></p></div></div>
        <div style="padding:2px 20px 22px">
        <textarea id="settings-ip-list" rows="4" style="width:100%;font-family:ui-monospace,Menlo,Consolas,monospace" placeholder="一行一个 IP（支持 IPv4 / IPv6），留空表示不限制"></textarea>
        <div style="margin-top:10px"><button id="settings-ip-addme" class="button small secondary" type="button">加入当前 IP</button> <button id="settings-ip-save" class="button small primary" type="button">保存白名单</button></div>
        </div>
      </article>
      <article class="panel" style="margin-bottom:16px">
        <div class="panel-heading"><div><h2>二级密码</h2><p>主密码通过后，还要再输一道二级密码才能登录。当前状态：<b id="settings-second-state">—</b></p></div></div>
        <div style="padding:2px 20px 22px">
        <div class="form-row"><div><label for="settings-second-pw">设置 / 修改二级密码</label><input id="settings-second-pw" type="password" autocomplete="new-password" maxlength="128" placeholder="4–128 位"></div></div>
        <div style="margin-top:10px"><button id="settings-second-save" class="button small primary" type="button">保存二级密码</button> <button id="settings-second-clear" class="button small secondary" type="button">关闭二级密码</button></div>
        </div>
      </article>
      <article class="panel" style="margin-bottom:16px">
        <div class="panel-heading"><div><h2>后台访问密钥</h2><p>设置后，必须用带密钥的网址才能打开后台登录，破解者找到默认路径也进不来。你当前已登录的会话不受影响。</p></div></div>
        <div style="padding:2px 20px 22px">
        <div class="form-row"><div><label for="settings-access-key">访问密钥</label><input id="settings-access-key" maxlength="64" placeholder="6–64 位 字母/数字/下划线/短横线"></div></div>
        <p id="settings-access-url" class="field-hint" style="margin-top:8px"></p>
        <div style="margin-top:10px"><button id="settings-access-save" class="button small primary" type="button">保存访问密钥</button> <button id="settings-access-clear" class="button small secondary" type="button">关闭访问密钥</button></div>
        </div>
      </article>
      <article class="panel">
        <div class="panel-heading"><div><h2>数据库备份 / 迁移</h2><p>换服务器时，请用<b>宝塔自带的「数据库 → 备份 / 导入」</b>来导出、导入数据库，最稳最完整。出于安全考虑，不在网页后台提供执行任意 SQL 的入口。</p></div></div>
      </article>`;
      host.dataset.built = '1';
      applyPasswordEntitlement();
      applySecuritySettingsEntitlement();
      $('settings-pw-save').addEventListener('click', async () => {
        const cur = $('settings-cur-pw').value, np = $('settings-new-pw').value, np2 = $('settings-new-pw2').value;
        if (!cur || !np) { toast('请填写当前密码和新密码。', true); return; }
        if (np.length < 6) { toast('新密码至少 6 位。', true); return; }
        if (np !== np2) { toast('两次新密码不一致。', true); return; }
        try {
          await api('admin_password_change', { current_password: cur, new_password: np });
          $('settings-cur-pw').value = ''; $('settings-new-pw').value = ''; $('settings-new-pw2').value = '';
          toast('管理员密码已修改，下次登录请用新密码。');
        } catch (error) { toast(error.message, true); }
      });
      $('settings-ip-addme').addEventListener('click', () => {
        const ip = $('settings-current-ip').textContent;
        const cur = $('settings-ip-list').value.split('\n').map((s) => s.trim()).filter(Boolean);
        if (ip && ip !== '—' && !cur.includes(ip)) { cur.push(ip); $('settings-ip-list').value = cur.join('\n'); }
      });
      $('settings-ip-save').addEventListener('click', async () => {
        try {
          const items = $('settings-ip-list').value.split('\n').map((s) => s.trim()).filter(Boolean);
          await api('security_save', { login_ip_whitelist: items });
          toast(items.length ? ('白名单已保存，只有名单内 ' + items.length + ' 个 IP 能登录。') : '白名单已清空，不再限制登录 IP。');
        } catch (error) { toast(error.message, true); }
      });
      $('settings-second-save').addEventListener('click', async () => {
        const value = $('settings-second-pw').value;
        if (!value) { toast('请输入二级密码。', true); return; }
        try { await api('security_save', { second_password: value }); $('settings-second-pw').value = ''; toast('二级密码已设置，下次登录需要输入。'); loadSettings(); }
        catch (error) { toast(error.message, true); }
      });
      $('settings-second-clear').addEventListener('click', async () => {
        try { await api('security_save', { second_password: '__CLEAR__' }); toast('二级密码已关闭。'); loadSettings(); }
        catch (error) { toast(error.message, true); }
      });
      $('settings-access-save').addEventListener('click', async () => {
        const value = $('settings-access-key').value.trim();
        if (!value) { toast('请输入访问密钥。', true); return; }
        try { await api('security_save', { access_key: value }); $('settings-access-key').value = ''; toast('访问密钥已设置，请用下方带密钥的网址访问后台。'); loadSettings(); }
        catch (error) { toast(error.message, true); }
      });
      $('settings-access-clear').addEventListener('click', async () => {
        try { await api('security_save', { access_key: '__CLEAR__' }); toast('访问密钥已关闭。'); loadSettings(); }
        catch (error) { toast(error.message, true); }
      });
    }
    try {
      const data = await api('security_state');
      settingsSecurityWritable = data.security_settings_writable === true;
      settingsSecurityReadOnlyReason = typeof data.security_settings_read_only_reason === 'string' ? data.security_settings_read_only_reason : '';
      applySecuritySettingsEntitlement();
      if (data.config_file && $('settings-config-path')) $('settings-config-path').textContent = data.config_file;
      $('settings-current-ip').textContent = data.current_ip || '—';
      $('settings-ip-list').value = (data.login_ip_whitelist || []).join('\n');
      $('settings-second-state').textContent = data.second_password_enabled ? '已开启' : '未开启';
      const key = data.access_key || '';
      const accessUrl = new URL('index.php', document.baseURI);
      if (key) accessUrl.searchParams.set('k', String(key));
      $('settings-access-url').textContent = key ? ('当前访问地址（请收藏）：' + accessUrl.href) : '未设置：后台可被直接访问。';
    } catch (error) { toast(error.message, true); }
  }

  // ───── 数据总览今日/昨日新增 + 卡密列表清理到期（附加） ─────
  async function renderOverviewExtra() {
    try {
      const stats = await api('card_maint_stats');
      if ($('stat-today')) $('stat-today').textContent = stats.today_new ?? '—';
      if ($('stat-yesterday')) $('stat-yesterday').textContent = stats.yesterday_new ?? '—';
    } catch (error) { /* 统计失败不影响总览 */ }
  }

  function wireCardsPurge() {
    const btn = $('cards-purge-expired');
    if (!btn) return;
    const reset = () => { btn.dataset.pending = ''; btn.textContent = '清理到期卡密'; btn.style.cssText = ''; btn.disabled = false; };
    if (!btn.dataset.wired) {
      btn.dataset.wired = '1';
      btn.addEventListener('click', async () => {
        if (!btn.dataset.pending) {
          btn.disabled = true;
          try {
            const result = await api('card_purge_expired', { commit: false });
            const count = result.expired_count || 0;
            if (!count) { toast('当前没有已到期的卡密。'); btn.disabled = false; return; }
            btn.dataset.pending = String(count);
            btn.textContent = '确认清理 ' + count + ' 张到期';
            btn.style.cssText = 'background:#dc2626;border-color:#dc2626;color:#fff';
            btn.disabled = false;
          } catch (error) { toast(error.message, true); btn.disabled = false; }
        } else {
          btn.disabled = true;
          try {
            const result = await api('card_purge_expired', { commit: true });
            toast('已清理 ' + (result.cleaned || 0) + ' 张到期卡密（软删除，可在「恢复已删除」找回）。');
            reset();
            if (typeof loadCards === 'function') await loadCards();
          } catch (error) { toast(error.message, true); reset(); }
        }
      });
    }
    reset();
  }

  // ───── 代理余额账户、余额流水与充值卡 ─────
  let walletLedgerPage = 1;
  let walletLedgerRequest = 0;
  let rechargePage = 1;
  let rechargeRequest = 0;
  let rechargeIdempotency = '';
  let rechargeFormIdentity = '';
  let generatedBalanceCards = [];
  const rechargeCopyCache = new Map();
  let rechargeVisibleCards = [];
  const rechargeSelection = new Set();
  const balanceCardLabels = { unused: '未使用', used: '已充值', disabled: '已停用', expired: '已过期' };

  function clearWalletSecrets() {
    generatedBalanceCards = []; rechargeCopyCache.clear(); rechargeIdempotency = ''; rechargeFormIdentity = '';
    if ($('recharge-generated')) $('recharge-generated').hidden = true;
    $('recharge-generated-list')?.replaceChildren();
    ['recharge-copy-result', 'recharge-list-copy'].forEach((id) => { if ($(id)) { $(id).value = ''; $(id).hidden = true; } });
    document.querySelectorAll('#recharge-card-rows .wallet-card-code').forEach((element) => { element.textContent = '请重新加载充值卡'; });
    if ($('wallet-adjust-dialog')?.open) $('wallet-adjust-dialog').close();
  }

  function openManualRecharge(agent, complete) {
    let dialog = $('wallet-adjust-dialog');
    if (!dialog) {
      dialog = node('dialog', undefined, 'wallet-adjust-dialog'); dialog.id = 'wallet-adjust-dialog'; dialog.setAttribute('aria-labelledby', 'wallet-adjust-title');
      dialog.innerHTML = '<form id="wallet-adjust-form"><h2 id="wallet-adjust-title">手动充值 / 调整余额</h2><p class="muted" id="wallet-adjust-account"></p><div class="form-row"><div><label for="wallet-adjust-direction">操作</label><select id="wallet-adjust-direction"><option value="credit">充值（增加余额）</option><option value="debit">扣减（减少余额）</option></select></div><div><label for="wallet-adjust-amount">金额（元）</label><input id="wallet-adjust-amount" type="text" inputmode="decimal" maxlength="16" placeholder="输入任意金额，例如 88.50" required></div></div><p class="field-hint">每次 0.01–1,000,000.00 元，最多两位小数。扣减不能使余额小于零。</p><label for="wallet-adjust-note">操作备注 <span class="muted optional">可选</span></label><input id="wallet-adjust-note" maxlength="200" placeholder="例如：已收款，手动充值"><div class="inline-message error" id="wallet-adjust-error" role="alert" hidden></div><div class="wallet-adjust-actions"><button class="button secondary" id="wallet-adjust-cancel" type="button">取消</button><button class="button primary" id="wallet-adjust-confirm" type="submit">确认变动</button></div></form>';
      document.body.append(dialog); $('wallet-adjust-cancel').addEventListener('click', () => dialog.close());
      $('wallet-adjust-form').addEventListener('input', () => { dialog._requestId = ''; dialog._identity = ''; });
      $('wallet-adjust-form').addEventListener('change', () => { dialog._requestId = ''; dialog._identity = ''; });
      $('wallet-adjust-form').addEventListener('submit', async (event) => {
        event.preventDefault(); if (dialog._busy) return;
        message('wallet-adjust-error', ''); let amount;
        try { amount = walletMoney($('wallet-adjust-amount').value); }
        catch (error) { message('wallet-adjust-error', error.message); return; }
        const target = dialog._agent; const callback = dialog._complete;
        const payload = { agent_id: Number(target.id), amount: ($('wallet-adjust-direction').value === 'debit' ? '-' : '') + amount, note: $('wallet-adjust-note').value.trim() };
        try { const identity = JSON.stringify(payload); if (!dialog._requestId || identity !== dialog._identity) { dialog._requestId = newRechargeRequestId(); dialog._identity = identity; } payload.request_id = dialog._requestId; }
        catch (error) { message('wallet-adjust-error', error.message); return; }
        dialog._busy = true; dialog.querySelectorAll('input,select,button').forEach((element) => { element.disabled = true; });
        let data = null;
        try { data = await api('agent_recharge', payload); }
        catch (error) { message('wallet-adjust-error', !error.code ? error.message + ' 可在此直接重试，系统会取回同一笔变动，不会重复入账。' : error.message); }
        try {
          if (data) { dialog._requestId = ''; dialog._identity = ''; dialog.close(); toast(data.duplicate ? `该笔${payload.amount.startsWith('-') ? '扣减' : '充值'}已处理，无需重复入账；当时余额 ¥${data.balance}。` : `「${target.username}」余额已更新：¥${data.balance}`); try { await callback(); } catch (_) { toast('余额已更新，列表刷新失败，请手动刷新查看。', true); } }
        } finally { dialog._busy = false; dialog.querySelectorAll('input,select,button').forEach((element) => { element.disabled = false; }); }
      });
    }
    if (dialog._busy) { toast('上一笔余额变动正在处理中，请稍候。', true); return; }
    dialog._agent = agent; dialog._complete = complete; dialog._requestId = ''; dialog._identity = '';
    $('wallet-adjust-account').textContent = `${agent.username} · ${agent.level} 级代理 · 当前列表余额 ¥${agent.balance}`;
    $('wallet-adjust-direction').value = 'credit'; $('wallet-adjust-amount').value = ''; $('wallet-adjust-note').value = ''; $('wallet-adjust-confirm').disabled = false; message('wallet-adjust-error', '');
    dialog.showModal(); $('wallet-adjust-amount').focus();
  }

  function walletMoney(value) {
    const raw = String(value ?? '').trim();
    if (!/^(?:0|[1-9][0-9]{0,6})(?:\.[0-9]{1,2})?$/.test(raw)) throw new Error('金额须为正数，最多保留两位小数。');
    const [whole, fraction = ''] = raw.split('.'); const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (cents < 1 || cents > 100000000) throw new Error('单张面额须在 0.01 至 1,000,000.00 元之间。');
    return whole + '.' + fraction.padEnd(2, '0');
  }

  function newRechargeRequestId() {
    if (!window.crypto?.getRandomValues) throw new Error('浏览器不支持安全生成请求，请使用 HTTPS 和较新的浏览器。');
    return Array.from(window.crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, '0')).join('');
  }

  function walletPager(target, data, go) {
    const total = Number(data.total) || 0; const page = Math.max(1, Number(data.page) || 1);
    const pages = Math.max(1, Number(data.pages) || Math.ceil(total / Math.max(1, Number(data.page_size) || 20)));
    const summary = node('span', `共 ${total} 条 · 第 ${page} / ${pages} 页`, 'muted');
    const buttons = node('div', undefined, 'wallet-inline-actions');
    const previous = node('button', '上一页', 'button small secondary'); previous.type = 'button'; previous.disabled = page <= 1; previous.addEventListener('click', () => go(page - 1));
    const next = node('button', '下一页', 'button small secondary'); next.type = 'button'; next.disabled = page >= pages; next.addEventListener('click', () => go(page + 1));
    buttons.append(previous, next); target.replaceChildren(summary, buttons);
  }

  async function loadWalletAccounts() {
    const host = $('view-users'); if (!host) return;
    if (!host.dataset.built) {
      host.innerHTML = '<div class="page-heading"><div><h1>代理账户</h1><p>查看一、二、三级代理的余额与制卡权限。</p></div><button class="button primary" id="wallet-account-create" type="button">创建代理</button></div><article class="panel wallet-portal-panel"><div class="wallet-panel-body"><b>统一使用代理余额</b><p class="muted">充值卡兑换后直接增加代理余额，可用于购买其有权限的应用与卡种。</p><button class="button small secondary" id="wallet-account-cards" type="button">管理余额充值卡</button></div></article><article class="panel"><div class="panel-heading"><h2>账户列表</h2><input id="wallet-account-search" type="search" placeholder="搜索代理账号" aria-label="搜索代理账号"></div><div class="table-wrap"><table><thead><tr><th>代理账号</th><th>等级 / 上级</th><th>可用余额</th><th>制卡权限</th><th>状态</th><th>操作</th></tr></thead><tbody id="wallet-account-rows"></tbody></table></div></article>';
      $('wallet-account-create').addEventListener('click', async () => { await switchView('agents'); resetAgentForm(); });
      $('wallet-account-cards').addEventListener('click', () => switchView('recharge'));
      $('wallet-account-search').addEventListener('input', () => renderWalletAccounts(host._agents || []));
      host.dataset.built = '1';
    }
    tableNotice('wallet-account-rows', 6, '正在加载账户…');
    try { const data = await api('agent_list'); host._agents = data.agents || []; renderWalletAccounts(host._agents); }
    catch (error) { tableNotice('wallet-account-rows', 6, error.message); }
  }

  function renderWalletAccounts(agents) {
    const search = $('wallet-account-search').value.trim().toLowerCase();
    const records = agents.filter((agent) => String(agent.username).toLowerCase().includes(search));
    if (!records.length) { tableNotice('wallet-account-rows', 6, search ? '没有符合搜索条件的代理账户。' : '还没有代理账户。'); return; }
    fillRows('wallet-account-rows', records.map((agent) => {
      const row = node('tr'); cell(row, agent.username); cell(row, `${agent.level} 级 / ${agent.parent_name || '平台直属'}`);
      cell(row, '¥' + agent.balance, 'wallet-money'); cell(row, agentPermSummary(agent.permissions)); cell(row, enabled(agent.enabled) ? '正常' : '已停用');
      const action = cell(row); const actions = node('div', undefined, 'wallet-inline-actions'); const adjust = node('button', '充值 / 调整', 'button small secondary'); adjust.type = 'button'; adjust.addEventListener('click', () => openManualRecharge(agent, loadWalletAccounts));
      const manage = node('button', '管理账户', 'button small secondary'); manage.type = 'button';
      manage.addEventListener('click', async () => { await switchView('agents'); const latest = agentDirectory.find((item) => Number(item.id) === Number(agent.id)); if (latest) editAgent(latest); else toast('该代理已不存在，请刷新列表。', true); });
      actions.append(adjust, manage); action.append(actions); return row;
    }));
  }

  async function loadWalletLedger() {
    const host = $('view-points'); if (!host) return;
    if (!host.dataset.built) {
      host.innerHTML = '<div class="page-heading"><div><h1>余额流水</h1><p>充值卡到账、余额调整与制卡消费均可在这里核对。</p></div></div><article class="panel"><form class="wallet-toolbar" id="wallet-ledger-filter"><div><label for="wallet-ledger-agent">代理账户</label><select id="wallet-ledger-agent"><option value="">全部代理</option></select></div><div><label for="wallet-ledger-type">变动类型</label><select id="wallet-ledger-type"></select></div><button class="button secondary" type="submit">筛选</button></form><div class="table-wrap"><table><thead><tr><th>时间</th><th>代理账号</th><th>类型</th><th>说明</th><th>操作人</th><th>金额变动</th><th>变动后余额</th></tr></thead><tbody id="wallet-ledger-rows"></tbody></table></div><div class="wallet-pager" id="wallet-ledger-pager"></div></article>';
      $('wallet-ledger-type').replaceChildren(...REC_TYPES.map(([value, label]) => new Option(label, value)));
      $('wallet-ledger-filter').addEventListener('submit', (event) => { event.preventDefault(); walletLedgerPage = 1; loadWalletLedger(); });
      host.dataset.built = '1';
    }
    const request = ++walletLedgerRequest; tableNotice('wallet-ledger-rows', 7, '正在加载流水…');
    try {
      const [data, agents] = await Promise.all([api('agent_records', undefined, { page: walletLedgerPage, agent_id: $('wallet-ledger-agent').value, type: $('wallet-ledger-type').value }), api('agent_list')]);
      if (request !== walletLedgerRequest) return;
      const selected = $('wallet-ledger-agent').value;
      $('wallet-ledger-agent').replaceChildren(new Option('全部代理', ''), ...(agents.agents || []).map((agent) => new Option(`${agent.username}（${agent.level}级）`, String(agent.id)))); $('wallet-ledger-agent').value = selected;
      if (!(data.records || []).length) tableNotice('wallet-ledger-rows', 7, '没有符合条件的余额流水。');
      else fillRows('wallet-ledger-rows', data.records.map((record) => {
        const row = node('tr'); cell(row, formatTime(record.created_at)); cell(row, record.agent_name);
        cell(row, record.type_label || REC_TYPE_LABEL[record.type] || record.type); cell(row, record.detail); cell(row, record.operator || '—');
        const change = cell(row, '¥' + record.change, 'wallet-money'); change.classList.add(String(record.change).startsWith('-') ? 'wallet-negative' : 'wallet-positive');
        cell(row, '¥' + record.balance_after, 'wallet-money'); return row;
      }));
      walletPager($('wallet-ledger-pager'), data, (page) => { walletLedgerPage = page; loadWalletLedger(); });
    } catch (error) { if (request === walletLedgerRequest) { tableNotice('wallet-ledger-rows', 7, error.message); $('wallet-ledger-pager').replaceChildren(); } }
  }

  function buildRechargeView(host) {
    host.innerHTML = `
      <div class="page-heading"><div><h1>余额充值卡</h1><p>创建充值卡后发送给代理；一、二、三级代理均可在自己的后台兑换余额。</p></div></div>
      <div class="wallet-stats" id="recharge-stats"></div>
      <article class="panel wallet-generate-panel"><div class="panel-heading"><div><h2>创建余额充值卡</h2><p>每张卡只能充值一次，到账与使用记录会自动保存。</p></div></div>
        <form class="wallet-panel-body" id="recharge-generate-form">
          <label>单张面额</label><div class="segmented wallet-denominations" id="recharge-denominations">${['50', '100', '200', '500', '1000', 'custom'].map((amount) => `<label><input type="radio" name="balance_card_amount" value="${amount}"${amount === '100' ? ' checked' : ''}><span>${amount === 'custom' ? '自定义金额' : amount + ' 元'}</span></label>`).join('')}</div>
          <div class="wallet-custom-amount" id="recharge-custom-wrap" hidden><label for="recharge-custom-amount">自定义金额（元）</label><input id="recharge-custom-amount" type="text" inputmode="decimal" maxlength="16" placeholder="例如 88.50"><p class="field-hint">0.01–1,000,000.00 元，最多两位小数。</p></div>
          <div class="form-row wallet-form-row"><div><label for="recharge-count">生成数量</label><input id="recharge-count" type="number" min="1" max="200" step="1" value="1" required><p class="field-hint">每批最多 200 张。</p></div><div><label for="recharge-expires">使用截止时间 <span class="muted optional">可选</span></label><input id="recharge-expires" type="datetime-local"><p class="field-hint">留空表示长期有效；过期后不能兑换。</p></div></div>
          <div class="wallet-form-row"><label for="recharge-note">批次备注 <span class="muted optional">可选</span></label><input id="recharge-note" maxlength="200" placeholder="例如：十一月代理充值卡"></div>
          <div class="inline-message error" id="recharge-generate-error" role="alert" hidden></div><div class="wallet-generate-footer"><span class="muted" id="recharge-generate-summary"></span><button class="button primary" id="recharge-generate" type="submit">生成充值卡</button></div>
        </form>
      </article>
      <article class="panel wallet-result-panel" id="recharge-generated" hidden><div class="panel-heading"><div><h2>本次生成结果</h2><p id="recharge-result-summary"></p></div><div class="wallet-inline-actions"><button class="button small secondary" type="button" id="recharge-copy-generated">复制全部</button><button class="button small secondary" type="button" id="recharge-download-generated">下载 TXT</button></div></div><div class="wallet-generated-list" id="recharge-generated-list"></div><textarea id="recharge-copy-result" class="wallet-copy-source" aria-label="待复制的充值卡原文" readonly hidden></textarea></article>
      <article class="panel"><div class="panel-heading"><div><h2>充值卡列表</h2><p>查看面额、状态及实际充值账户。</p></div></div><form class="wallet-toolbar" id="recharge-filter"><div class="wallet-search"><label for="recharge-query">查找充值卡</label><input id="recharge-query" type="search" maxlength="200" placeholder="卡号、批次或备注"></div><div><label for="recharge-status">状态</label><select id="recharge-status"><option value="">全部状态</option><option value="unused">未使用</option><option value="used">已充值</option><option value="disabled">已停用</option><option value="expired">已过期</option></select></div><button class="button secondary" type="submit">筛选</button></form>
      <div class="wallet-selection"><label class="wallet-check"><input id="recharge-select-page" type="checkbox">全选当前页</label><span class="muted" id="recharge-selection-count">已选 0 张</span><button class="button small secondary" id="recharge-copy-selected" type="button" disabled>复制选中充值卡</button></div>
      <div class="table-wrap"><table><thead><tr><th>选择</th><th>充值卡 / 备注</th><th>面额</th><th>状态</th><th>使用账户</th><th>有效期 / 创建时间</th><th>操作</th></tr></thead><tbody id="recharge-card-rows"></tbody></table></div><div class="wallet-pager" id="recharge-pager"></div><textarea id="recharge-list-copy" class="wallet-copy-source" aria-label="选中充值卡的原文" readonly hidden></textarea></article>`;
    $('recharge-generate-form').addEventListener('submit', generateBalanceCards);
    $('recharge-generate-form').addEventListener('input', () => { rechargeIdempotency = ''; rechargeFormIdentity = ''; updateRechargeSummary(); });
    $('recharge-generate-form').addEventListener('change', updateRechargeSummary);
    $('recharge-filter').addEventListener('submit', (event) => { event.preventDefault(); rechargePage = 1; rechargeSelection.clear(); loadRechargeCards(); });
    $('recharge-select-page').addEventListener('change', () => { rechargeSelection.clear(); if ($('recharge-select-page').checked) rechargeVisibleCards.forEach((card) => rechargeSelection.add(Number(card.id))); document.querySelectorAll('.recharge-card-check').forEach((input) => { input.checked = rechargeSelection.has(Number(input.value)); }); updateRechargeSelection(); });
    $('recharge-copy-selected').addEventListener('click', () => copyBalanceCards([...rechargeSelection], $('recharge-list-copy')));
    $('recharge-copy-generated').addEventListener('click', () => copyText(generatedBalanceCards.map((card) => card.code).join('\n'), $('recharge-copy-result'), '本批充值卡'));
    $('recharge-download-generated').addEventListener('click', () => { if (generatedBalanceCards.length) download('余额充值卡.txt', [generatedBalanceCards.map((card) => `${card.code}\t${card.amount} 元`).join('\n')], 'text/plain;charset=utf-8'); });
    updateRechargeSummary(); host.dataset.built = '1';
  }

  function rechargeFormAmount() {
    const selected = document.querySelector('input[name="balance_card_amount"]:checked')?.value || '100';
    return walletMoney(selected === 'custom' ? $('recharge-custom-amount').value : selected);
  }

  function updateRechargeSummary() {
    const custom = document.querySelector('input[name="balance_card_amount"]:checked')?.value === 'custom';
    $('recharge-custom-wrap').hidden = !custom; $('recharge-custom-amount').required = custom;
    const count = Number($('recharge-count').value);
    try { $('recharge-generate-summary').textContent = `每张 ¥${rechargeFormAmount()} · ${Number.isInteger(count) && count > 0 ? count : '—'} 张`; }
    catch (_) { $('recharge-generate-summary').textContent = '请输入有效面额与数量'; }
  }

  async function generateBalanceCards(event) {
    event.preventDefault(); const form = $('recharge-generate-form'); const button = $('recharge-generate'); if (button.disabled) return;
    message('recharge-generate-error', '');
    try {
      const amount = rechargeFormAmount(); const count = Number($('recharge-count').value);
      if (!Number.isInteger(count) || count < 1 || count > 200) throw new Error('生成数量须为 1 至 200 的整数。');
      const expiresText = $('recharge-expires').value; const expires = expiresText ? Math.floor(new Date(expiresText).getTime() / 1000) : null;
      if (expires !== null && (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000))) throw new Error('使用截止时间必须晚于当前时间。');
      const payload = { amount, count, note: $('recharge-note').value.trim(), expires_at: expires };
      const identity = JSON.stringify(payload); if (!rechargeIdempotency || identity !== rechargeFormIdentity) { rechargeIdempotency = newRechargeRequestId(); rechargeFormIdentity = identity; }
      payload.request_id = rechargeIdempotency;
      form.querySelectorAll('input,button').forEach((input) => { input.disabled = true; }); button.textContent = '正在生成…';
      const data = await api('balance_card_generate', payload);
      generatedBalanceCards = Array.isArray(data.cards) ? data.cards : [];
      rechargeCopyCache.clear();
      generatedBalanceCards.forEach((card) => { if (card.code) rechargeCopyCache.set(Number(card.id), card.code); });
      rechargeIdempotency = ''; rechargeFormIdentity = '';
      $('recharge-generated').hidden = false; $('recharge-copy-result').hidden = true;
      $('recharge-result-summary').textContent = `${data.count ?? generatedBalanceCards.length} 张 · 每张 ¥${data.amount || amount} · 批次 ${data.batch_id}${data.duplicate ? '（已取回原批次，没有重复生成）' : ''}`;
      $('recharge-generated-list').replaceChildren(...generatedBalanceCards.map((card) => { const line = node('div', undefined, 'wallet-generated-card'); const code = node('code', card.code); line.append(code, node('span', '¥' + card.amount, 'muted'), copyButton(card.code, code, '充值卡')); return line; }));
      $('recharge-copy-generated').disabled = !generatedBalanceCards.length; $('recharge-download-generated').disabled = !generatedBalanceCards.length;
      toast(data.duplicate ? '已取回上一次生成的充值卡。' : '余额充值卡已生成。'); rechargePage = 1; rechargeSelection.clear(); await loadRechargeCards();
    } catch (error) { message('recharge-generate-error', error.message); }
    finally { form.querySelectorAll('input,button').forEach((input) => { input.disabled = false; }); button.textContent = '生成充值卡'; }
  }

  function updateRechargeSelection() {
    $('recharge-selection-count').textContent = `已选 ${rechargeSelection.size} 张`;
    $('recharge-copy-selected').disabled = rechargeSelection.size === 0;
    $('recharge-select-page').checked = rechargeVisibleCards.length > 0 && rechargeVisibleCards.every((card) => rechargeSelection.has(Number(card.id)));
    $('recharge-select-page').indeterminate = rechargeSelection.size > 0 && !$('recharge-select-page').checked;
  }

  async function copyBalanceCards(ids, target) {
    if (!ids.length) return;
    const button = ids.length === 1 ? null : $('recharge-copy-selected'); if (button?.disabled) return; if (button) button.disabled = true;
    try {
      let cards = ids.map((id) => ({ id, code: rechargeCopyCache.get(Number(id)) }));
      if (cards.some((card) => !card.code)) { const data = await api('balance_card_codes', { ids }); cards = Array.isArray(data.cards) ? data.cards : []; }
      const expectedIds = new Set(ids.map(Number)); const actualIds = new Set(cards.map((card) => Number(card.id)));
      if (cards.length !== ids.length || actualIds.size !== expectedIds.size || cards.some((card) => !expectedIds.has(Number(card.id)) || typeof card.code !== 'string' || !card.code || card.code.length > 256)) throw new Error('未能完整获取充值卡，请刷新后重试。');
      cards.forEach((card) => { rechargeCopyCache.set(Number(card.id), card.code); });
      while (rechargeCopyCache.size > 400) rechargeCopyCache.delete(rechargeCopyCache.keys().next().value);
      const raw = cards.map((card) => card.code).join('\n');
      if (target instanceof HTMLTextAreaElement) target.value = raw; else if (target) target.textContent = raw;
      await copyText(raw, target, cards.length === 1 ? '充值卡' : '选中的充值卡');
    } catch (error) { toast(error.message, true); }
    finally { if (button) updateRechargeSelection(); }
  }

  async function loadRechargeCards() {
    const host = $('view-recharge'); if (!host) return; if (!host.dataset.built) buildRechargeView(host);
    const request = ++rechargeRequest; tableNotice('recharge-card-rows', 7, '正在加载充值卡…');
    try {
      const data = await api('balance_cards', undefined, { page: rechargePage, status: $('recharge-status').value, q: $('recharge-query').value.trim() });
      if (request !== rechargeRequest) return;
      rechargeVisibleCards = Array.isArray(data.cards) ? data.cards : []; const visibleIds = new Set(rechargeVisibleCards.map((card) => Number(card.id)));
      [...rechargeSelection].forEach((id) => { if (!visibleIds.has(id)) rechargeSelection.delete(id); });
      const stats = data.stats || {}; $('recharge-stats').replaceChildren(...[['total', '全部充值卡'], ['unused', '未使用'], ['used', '已充值'], ['disabled', '已停用'], ['expired', '已过期']].map(([key, label]) => { const item = node('div', undefined, 'wallet-stat'); item.append(node('span', label, 'muted'), node('strong', Number(stats[key]) || 0)); return item; }));
      if (!rechargeVisibleCards.length) tableNotice('recharge-card-rows', 7, '没有符合条件的充值卡。');
      else fillRows('recharge-card-rows', rechargeVisibleCards.map((card) => {
        const row = node('tr'); const choice = cell(row); const checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.className = 'recharge-card-check'; checkbox.value = String(card.id); checkbox.checked = rechargeSelection.has(Number(card.id)); checkbox.setAttribute('aria-label', '选择充值卡 ' + card.code_hint);
        checkbox.addEventListener('change', () => { if (checkbox.checked) rechargeSelection.add(Number(card.id)); else rechargeSelection.delete(Number(card.id)); updateRechargeSelection(); }); choice.append(checkbox);
        const cardCell = cell(row); const code = node('code', card.code_hint, 'wallet-card-code'); cardCell.append(code, node('span', `#${card.id} · 批次 ${card.batch_id}`, 'cell-subtitle')); if (card.note) cardCell.append(node('span', card.note, 'cell-subtitle'));
        cell(row, '¥' + card.amount, 'wallet-money'); const status = cell(row); status.append(node('span', balanceCardLabels[card.status] || '未知状态', 'badge ' + (card.status === 'used' ? 'green' : card.status === 'unused' ? 'neutral' : 'expired')));
        const used = cell(row); used.append(node('span', card.used_by_name || (card.used_by ? '代理 #' + card.used_by : '尚未使用'))); if (card.used_at) used.append(node('span', formatTime(card.used_at), 'cell-subtitle'));
        const dates = cell(row); dates.append(node('span', card.expires_at ? '有效至 ' + formatTime(card.expires_at) : '长期有效'), node('span', '创建于 ' + formatTime(card.created_at), 'cell-subtitle'));
        const ops = cell(row); const buttons = node('div', undefined, 'wallet-inline-actions'); const copy = node('button', '复制', 'button small secondary'); copy.type = 'button'; copy.addEventListener('click', async () => { if (copy.disabled) return; copy.disabled = true; await copyBalanceCards([Number(card.id)], code); copy.disabled = false; }); buttons.append(copy);
        if (card.status !== 'used' && !card.used_by && !card.used_at) { const toggle = node('button', enabled(card.enabled) ? '停用' : '恢复', 'button small secondary'); toggle.type = 'button'; toggle.addEventListener('click', async () => { toggle.disabled = true; try { await api('balance_card_toggle', { id: Number(card.id), enabled: enabled(card.enabled) ? 0 : 1 }); toast(enabled(card.enabled) ? '充值卡已停用。' : '充值卡已恢复；超过有效期的卡仍不能兑换。'); await loadRechargeCards(); } catch (error) { toast(error.message, true); } finally { toggle.disabled = false; } }); buttons.append(toggle); }
        ops.append(buttons); return row;
      }));
      updateRechargeSelection(); walletPager($('recharge-pager'), data, (page) => { rechargePage = page; rechargeSelection.clear(); loadRechargeCards(); });
    } catch (error) { if (request === rechargeRequest) { rechargeVisibleCards = []; rechargeSelection.clear(); tableNotice('recharge-card-rows', 7, error.message); $('recharge-pager').replaceChildren(); updateRechargeSelection(); } }
  }

  // ───── 代理商管理（主后台）：代理列表 + 代理价格 ─────
  const AGENT_DUR = [[1, '1小时'], [2, '1天'], [3, '7天'], [4, '30天'], [5, '90天'], [6, '365天'], [7, '永久']];
  const AGENT_DUR_SHORT = { 1: '1时', 2: '1天', 3: '7天', 4: '30天', 5: '90天', 6: '365天', 7: '永久', 8: '自定义' };
  let agentEditId = 0;
  let agentDirectory = [];

  function walletEscape(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  }

  function agentAppDurations(permissions) {
    const p = permissions && typeof permissions === 'object' ? permissions : {};
    const mapping = {};
    if (Object.prototype.hasOwnProperty.call(p, 'app_durations')) {
      if (p.app_durations && typeof p.app_durations === 'object' && !Array.isArray(p.app_durations)) {
        Object.entries(p.app_durations).forEach(([appId, values]) => {
          if (!/^[1-9][0-9]{1,17}$/.test(appId) || !Array.isArray(values)) return;
          const types = [...new Set(values.map(Number).filter((type) => Number.isInteger(type) && type >= 1 && type <= 8))];
          if (types.length) mapping[appId] = types;
        });
      }
      return mapping;
    }
    const types = [...new Set((Array.isArray(p.durations) ? p.durations : []).map(Number).filter((type) => Number.isInteger(type) && type >= 1 && type <= 8))];
    (Array.isArray(p.apps) ? p.apps : []).forEach((value) => { const id = String(value); if (/^[1-9][0-9]{1,17}$/.test(id) && types.length) mapping[id] = [...types]; });
    return mapping;
  }

  function readAgentMatrix() {
    const mapping = {};
    document.querySelectorAll('#agent-apps .agent-app-dur:checked').forEach((input) => { (mapping[input.dataset.app] ||= []).push(Number(input.value)); });
    return mapping;
  }

  function limitAgentMatrix() {
    const parentId = $('agent-parent')?.value || '0';
    const parent = agentDirectory.find((agent) => String(agent.id) === parentId);
    const limit = parent ? agentAppDurations(parent.effective_permissions || parent.permissions) : null;
    document.querySelectorAll('#agent-apps .agent-app-dur').forEach((input) => {
      const outsideParent = limit !== null && !(limit[input.dataset.app] || []).includes(Number(input.value));
      input.disabled = !!input.dataset.legacy || outsideParent;
      input.closest('label').classList.toggle('unavailable', input.disabled);
      if (outsideParent) input.checked = false;
    });
    $('agent-permission-hint').textContent = parent ? '下级只能获得上级当前拥有的应用与卡种；灰色项目未向上级开放。' : '每个应用分别勾选卡种；未勾选的应用没有制卡权限。一级代理可在这些权限范围内分配给下级。';
  }

  async function loadAgents() {
    const host = $('view-agents');
    if (!host) return;
    if (!state.apps.length) await loadApps();
    if (!host.dataset.built) { buildAgentsView(host); host.dataset.built = '1'; }
    fillAgentApps();
    try {
      const data = await api('agent_list');
      fillAgentParents(data.agents || []);
      renderAgentRows(data.agents || []);
    } catch (error) { toast(error.message, true); }
  }

  function buildAgentsView(host) {
    host.innerHTML = `
      <div class="page-heading"><div><h1>代理商管理</h1><p>创建代理、充值余额、设置制卡权限（余额制卡，一级可发展下级）</p></div></div>
      <article class="panel wallet-portal-panel"><div class="wallet-panel-body"><b>代理专用后台地址</b><p class="muted">把地址发给代理，使用你设置的代理账号登录后即可制卡、查卡和兑换余额充值卡。</p><div class="wallet-portal-address"><code id="agent-portal-address"></code><button class="button small secondary" id="agent-copy-address" type="button">复制后台地址</button></div></div></article>
      <article class="panel" style="margin-bottom:16px">
        <div class="panel-heading"><div><h2 id="agent-form-title">新建代理</h2><p>账号密码、等级、上级、可制卡的应用与时长、是否可删卡</p></div></div>
        <div style="padding:2px 20px 22px">
          <div class="form-row"><div><label for="agent-username">代理账号</label><input id="agent-username" maxlength="64" placeholder="3-64位 字母/数字/下划线"></div><div><label for="agent-password">密码</label><input id="agent-password" type="password" maxlength="72" placeholder="6-72位（编辑时留空=不改）"></div></div>
          <div class="form-row" style="margin-top:10px"><div><label for="agent-level">等级</label><select id="agent-level"><option value="1">一级</option><option value="2">二级</option><option value="3">三级</option></select></div><div><label for="agent-parent">上级代理</label><select id="agent-parent"><option value="0">平台直属</option></select></div></div>
          <div class="agent-permission-section"><label>按应用设置制卡权限</label><p class="field-hint" id="agent-permission-hint">每个应用分别选择可制作的卡种。</p><div id="agent-apps" class="agent-permission-list"></div></div>
          <div class="form-row" style="margin-top:12px"><div><label>其他权限</label><div class="segmented" style="flex-wrap:wrap;gap:8px;margin-top:6px"><label><input type="checkbox" id="agent-candelete"><span>允许删除自己制作的卡</span></label><label><input type="checkbox" id="agent-canunbind"><span>允许解绑设备</span></label></div></div><div><label for="agent-maxbatch">单次制卡上限（0=不限）</label><input id="agent-maxbatch" type="number" min="0" max="5000" value="0"></div></div>
          <div class="form-row" style="margin-top:10px"><div><label for="agent-note">备注 <span class="muted optional">可选</span></label><input id="agent-note" maxlength="200" placeholder="例如：华东区代理"></div></div>
          <div style="margin-top:12px"><button id="agent-submit" class="button small primary" type="button">创建代理</button> <button id="agent-cancel" class="button small secondary" type="button" hidden>取消编辑</button></div>
        </div>
      </article>
      <article class="panel">
        <div class="panel-heading"><div><h2>代理列表</h2><p>充值、编辑权限、改密、停用</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>账号</th><th>等级</th><th>上级</th><th>余额</th><th>制卡权限</th><th>状态</th><th class="align-right">操作</th></tr></thead><tbody id="agent-rows"><tr><td colspan="7" class="empty-cell">正在加载…</td></tr></tbody></table></div>
      </article>`;
    $('agent-submit').addEventListener('click', submitAgent);
    $('agent-cancel').addEventListener('click', resetAgentForm);
    const portalAddress = new URL('assets/agent.html', document.baseURI).href;
    $('agent-portal-address').textContent = portalAddress;
    $('agent-copy-address').addEventListener('click', () => copyText(portalAddress, $('agent-portal-address'), '代理后台地址'));
    $('agent-level').addEventListener('change', () => { fillAgentParents(agentDirectory); limitAgentMatrix(); });
    $('agent-parent').addEventListener('change', limitAgentMatrix);
  }

  function fillAgentApps(permissions = null) {
    const box = $('agent-apps');
    if (!box) return;
    const selected = permissions === null ? readAgentMatrix() : agentAppDurations(permissions);
    if (!state.apps.length) { box.replaceChildren(node('p', '还没有应用，请先创建应用。', 'muted')); return; }
    box.replaceChildren(...state.apps.map((app) => {
      const row = node('div', undefined, 'agent-permission-row');
      row.append(node('strong', app.name, 'agent-permission-app'));
      const options = node('div', undefined, 'segmented agent-permission-options');
      AGENT_DUR.forEach(([value, label]) => {
        const wrapper = node('label'); const input = node('input');
        input.type = 'checkbox'; input.className = 'agent-app-dur'; input.dataset.app = String(app.id); input.value = String(value);
        input.checked = (selected[String(app.id)] || []).includes(value); input.setAttribute('aria-label', `${app.name} · ${label}`);
        wrapper.append(input, node('span', label)); options.append(wrapper);
      });
      if ((selected[String(app.id)] || []).includes(8)) {
        const legacy = node('label', undefined, 'unavailable'); const input = node('input');
        input.type = 'checkbox'; input.className = 'agent-app-dur'; input.dataset.app = String(app.id); input.dataset.legacy = '1'; input.value = '8'; input.checked = true; input.disabled = true;
        legacy.append(input, node('span', '历史自定义（代理后台暂不支持）')); options.append(legacy);
      }
      row.append(options); return row;
    }));
    limitAgentMatrix();
  }

  function fillAgentParents(agents) {
    agentDirectory = agents;
    const sel = $('agent-parent');
    if (!sel) return;
    const prev = sel.value;
    sel.replaceChildren(new Option('平台直属', '0'));
    const level = Number($('agent-level').value);
    agents.filter((a) => Number(a.level) < level && Number(a.id) !== agentEditId).forEach((a) => sel.append(new Option(a.username + '（' + a.level + '级）', String(a.id))));
    if (Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
    limitAgentMatrix();
  }

  function collectAgentPerms() {
    const mapping = readAgentMatrix();
    return {
      app_durations: mapping,
      apps: Object.keys(mapping),
      durations: [...new Set(Object.values(mapping).flat())],
      can_delete: $('agent-candelete').checked ? 1 : 0,
      can_unbind: $('agent-canunbind').checked ? 1 : 0,
      max_batch: Number($('agent-maxbatch').value) || 0,
    };
  }

  function resetAgentForm() {
    agentEditId = 0;
    $('agent-form-title').textContent = '新建代理';
    $('agent-submit').textContent = '创建代理';
    $('agent-cancel').hidden = true;
    ['agent-username', 'agent-password', 'agent-note'].forEach((id) => { $(id).value = ''; });
    $('agent-username').disabled = false;
    $('agent-level').disabled = false; $('agent-parent').disabled = false;
    $('agent-level').value = '1'; $('agent-parent').value = '0'; $('agent-maxbatch').value = '0';
    $('agent-candelete').checked = false; $('agent-canunbind').checked = false;
    fillAgentParents(agentDirectory); fillAgentApps({ app_durations: {} });
  }

  async function submitAgent() {
    const btn = $('agent-submit');
    btn.disabled = true;
    try {
      const perms = collectAgentPerms();
      if (agentEditId) {
        const body = { agent_id: agentEditId, permissions: perms, note: $('agent-note').value };
        if ($('agent-password').value) body.password = $('agent-password').value;
        await api('agent_change', body);
        toast('代理已更新。');
      } else {
        if (!$('agent-username').value.trim() || !$('agent-password').value) { toast('请填写账号和密码。', true); btn.disabled = false; return; }
        await api('agent_create', { username: $('agent-username').value.trim(), password: $('agent-password').value, level: Number($('agent-level').value), parent_id: Number($('agent-parent').value), permissions: perms, note: $('agent-note').value });
        toast('代理已创建。');
      }
      resetAgentForm();
      const data = await api('agent_list');
      fillAgentParents(data.agents || []);
      renderAgentRows(data.agents || []);
    } catch (error) { toast(error.message, true); }
    finally { btn.disabled = false; }
  }

  function agentPermSummary(p) {
    const nameOf = (id) => { const a = state.apps.find((x) => String(x.id) === String(id)); return a ? a.name : id; };
    const scopes = Object.entries(agentAppDurations(p)).map(([id, types]) => nameOf(id) + '：' + types.map((type) => AGENT_DUR_SHORT[type] || type).join('/'));
    return (scopes.join('；') || '无制卡权限') + (p.can_delete ? '　可删卡' : '');
  }

  function renderAgentRows(agents) {
    const body = $('agent-rows');
    if (!body) return;
    if (!agents.length) { const tr = node('tr'); const td = node('td', '还没有代理，用上面的表单创建。', 'empty-cell'); td.colSpan = 7; tr.append(td); body.replaceChildren(tr); return; }
    const refresh = async () => { const d = await api('agent_list'); renderAgentRows(d.agents || []); fillAgentParents(d.agents || []); };
    body.replaceChildren(...agents.map((a) => {
      const tr = node('tr');
      tr.append(node('td', a.username), node('td', a.level + '级'), node('td', a.parent_name || '平台'), node('td', '¥' + a.balance), node('td', agentPermSummary(a.permissions)), node('td', a.enabled ? '正常' : '已停用'));
      const ops = node('td'); ops.className = 'align-right';
      const mk = (txt, cls, fn) => { const b = node('button', txt, 'button small ' + cls); b.type = 'button'; b.style.marginLeft = '4px'; b.addEventListener('click', fn); return b; };
      ops.append(
        mk('充值 / 调整', 'secondary', () => openManualRecharge(a, refresh)),
        mk('编辑', 'secondary', () => editAgent(a)),
        mk('改密', 'secondary', async () => { const v = prompt('给「' + a.username + '」设置新密码（6-72位）：'); if (!v) return; try { await api('agent_change', { agent_id: a.id, password: v }); toast('密码已修改。'); } catch (e) { toast(e.message, true); } }),
        mk(a.enabled ? '停用' : '启用', a.enabled ? 'secondary danger' : 'primary', async () => { try { await api('agent_change', { agent_id: a.id, enabled: a.enabled ? 0 : 1 }); toast('已' + (a.enabled ? '停用' : '启用') + '「' + a.username + '」'); await refresh(); } catch (e) { toast(e.message, true); } }),
        mk('删除', 'secondary danger', async () => { if (a.sub_count > 0) { toast('该代理有 ' + a.sub_count + ' 个下级，请先删除其下级。', true); return; } if (!confirm('确定删除代理「' + a.username + '」？它制作的卡密会保留，删除不可恢复。')) return; try { await api('agent_remove', { agent_id: a.id }); toast('代理已删除。'); await refresh(); } catch (e) { toast(e.message, true); } }),
        mk('冻结', 'secondary', async () => { if (!confirm('冻结「' + a.username + '」及其下级制作的全部卡密？客户端将无法验证，可再解冻。')) return; try { const r = await api('agent_freeze_cards', { agent_id: a.id, freeze: true }); toast('已冻结 ' + r.frozen + ' 张。'); } catch (e) { toast(e.message, true); } }),
        mk('解冻', 'secondary', async () => { try { const r = await api('agent_freeze_cards', { agent_id: a.id, freeze: false }); toast('已解冻 ' + r.unfrozen + ' 张。'); } catch (e) { toast(e.message, true); } }),
      );
      tr.append(ops);
      return tr;
    }));
  }

  function editAgent(a) {
    agentEditId = a.id;
    $('agent-form-title').textContent = '编辑代理：' + a.username;
    $('agent-submit').textContent = '保存修改';
    $('agent-cancel').hidden = false;
    $('agent-username').value = a.username; $('agent-username').disabled = true;
    $('agent-password').value = '';
    $('agent-level').value = String(a.level); $('agent-parent').value = String(a.parent_id);
    fillAgentParents(agentDirectory); $('agent-parent').value = String(a.parent_id);
    $('agent-level').disabled = true; $('agent-parent').disabled = true;
    $('agent-note').value = a.note || '';
    $('agent-maxbatch').value = String(a.permissions.max_batch || 0);
    $('agent-candelete').checked = !!a.permissions.can_delete;
    $('agent-canunbind').checked = !!a.permissions.can_unbind;
    fillAgentApps(a.permissions);
    const host = $('view-agents'); if (host) host.scrollIntoView({ block: 'start' });
  }

    // ───── 制卡与充值记录 + 卡密统计（主后台） ─────
  async function adminGet(action, params) {
    const k = new URLSearchParams(location.search).get('k');
    let url = 'api.php?action=' + action;
    for (const key in (params || {})) { const v = params[key]; if (v !== '' && v != null) url += '&' + key + '=' + encodeURIComponent(v); }
    if (k) url += '&k=' + encodeURIComponent(k);
    const h = { 'Accept': 'application/json' };
    if (k) h['X-Access-Key'] = k;
    const res = await fetch(url, { headers: h, credentials: 'same-origin' });
    const d = await res.json();
    if (!d.ok) throw new Error((d.error && d.error.message) || '加载失败');
    return d.data;
  }
  const REC_TYPES = [['', '全部类型'], ['make_card', '制卡消费'], ['recharge', '转账充值'], ['recharge_card', '充值卡到账'], ['develop', '发展下级'], ['admin_adjust', '平台调整']];
  const REC_TYPE_LABEL = { make_card: '制卡消费', recharge: '转账充值', recharge_card: '充值卡到账', develop: '发展下级', admin_adjust: '平台调整' };
  let recPage = 1;
  function recFmtTime(ts) { if (!ts) return '—'; const d = new Date(ts * 1000), p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); }
  function recToUnix(s, end) { if (!s) return ''; const t = Math.floor(new Date(s + 'T00:00:00').getTime() / 1000); return end ? t + 86399 : t; }

  async function loadAgentRecords() {
    const host = $('view-agent-records');
    if (!host) return;
    if (!host.dataset.built) { buildRecordsView(host); host.dataset.built = '1'; }
    loadRecStats();
    recPage = 1; loadRecList();
    try {
      const d = await api('agent_list');
      const sel = $('rec-agent');
      if (sel) { const prev = sel.value; sel.replaceChildren(new Option('全部代理', '')); (d.agents || []).forEach((a) => sel.append(new Option(a.username + '（' + a.level + '级）', String(a.id)))); sel.value = prev; }
    } catch (e) { /* ignore */ }
  }

  function buildRecordsView(host) {
    const today = new Date(), d30 = new Date(Date.now() - 29 * 86400000);
    const fmtD = (dt) => dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    host.innerHTML = `
      <div class="page-heading"><div><h1>制卡与充值记录</h1><p>卡密统计（按区间看每个代理制作 / 激活多少张）＋ 全部代理的收支流水</p></div></div>
      <article class="panel" style="margin-bottom:16px"><div class="panel-heading"><div><h2>卡密统计</h2><p>选择日期区间，查看每个代理在区间内制作、激活的张数</p></div></div><div style="padding:2px 20px 20px">
        <div class="form-row" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));align-items:end">
          <div><label>开始日期</label><input id="rec-from" type="date" value="${fmtD(d30)}"></div>
          <div><label>结束日期</label><input id="rec-to" type="date" value="${fmtD(today)}"></div>
          <div><button id="rec-stat-go" class="button small primary" type="button">查询统计</button></div>
        </div>
        <div id="rec-stat-sum" class="muted" style="margin:14px 0 6px"></div>
        <div class="table-wrap"><table><thead><tr><th>代理</th><th>等级</th><th class="align-right">制作张数</th><th class="align-right">激活张数</th></tr></thead><tbody id="rec-stat-rows"><tr><td colspan="4" class="empty-cell">正在统计…</td></tr></tbody></table></div>
      </div></article>
      <article class="panel"><div class="panel-heading"><div><h2>收支流水</h2><p>制卡消费、上级充值、发展下级等全部记录</p></div></div>
        <div style="padding:2px 20px 12px;display:flex;gap:10px;flex-wrap:wrap;align-items:end">
          <div style="min-width:170px"><label>代理</label><select id="rec-agent"><option value="">全部代理</option></select></div>
          <div style="min-width:150px"><label>类型</label><select id="rec-type">${REC_TYPES.map((t) => '<option value="' + t[0] + '">' + t[1] + '</option>').join('')}</select></div>
          <div><button id="rec-list-go" class="button small secondary" type="button">查询</button></div>
        </div>
        <div class="table-wrap"><table><thead><tr><th>时间</th><th>代理</th><th>类型</th><th>说明</th><th class="align-right">金额</th><th class="align-right">余额后</th></tr></thead><tbody id="rec-list-rows"><tr><td colspan="6" class="empty-cell">加载中…</td></tr></tbody></table></div>
        <div id="rec-list-pager" style="display:flex;justify-content:space-between;align-items:center;padding:14px 20px"></div>
      </article>`;
    $('rec-stat-go').addEventListener('click', loadRecStats);
    $('rec-list-go').addEventListener('click', () => { recPage = 1; loadRecList(); });
  }

  async function loadRecStats() {
    const body = $('rec-stat-rows');
    if (!body) return;
    try {
      const from = recToUnix($('rec-from').value, false), to = recToUnix($('rec-to').value, true);
      const d = await adminGet('agent_card_stats', { from, to });
      $('rec-stat-sum').innerHTML = '区间内 · 制作总数 <b style="color:#15171c">' + d.total_made + '</b> 张 · 激活总数 <b style="color:#15171c">' + d.total_activated + '</b> 张';
      if (!d.rows.length) { body.innerHTML = '<tr><td colspan="4" class="empty-cell">该区间内没有制卡 / 激活记录。</td></tr>'; return; }
      body.replaceChildren(...d.rows.map((r) => {
        const tr = node('tr');
        tr.append(node('td', r.agent_name), node('td', r.level > 0 ? (r.level + '级') : '平台'));
        const m = node('td', String(r.made)); m.className = 'align-right';
        const a = node('td', String(r.activated)); a.className = 'align-right';
        tr.append(m, a);
        return tr;
      }));
    } catch (e) { tableNotice('rec-stat-rows', 4, e.message); }
  }

  async function loadRecList() {
    const body = $('rec-list-rows');
    if (!body) return;
    try {
      const d = await adminGet('agent_records', { page: recPage, agent_id: $('rec-agent') ? $('rec-agent').value : '', type: $('rec-type') ? $('rec-type').value : '' });
      if (!d.records.length) { body.innerHTML = '<tr><td colspan="6" class="empty-cell">没有符合条件的记录。</td></tr>'; $('rec-list-pager').innerHTML = ''; return; }
      body.replaceChildren(...d.records.map((r) => {
        const neg = String(r.change).trim().startsWith('-');
        const tr = node('tr');
        const tTime = node('td', recFmtTime(r.created_at)); tTime.className = 'muted-cell';
        const tAgent = node('td', r.agent_name + (r.level > 0 ? '（' + r.level + '级）' : ''));
        const badge = node('span', r.type_label || REC_TYPE_LABEL[r.type] || r.type, 'badge ' + (neg ? 'neutral' : 'green'));
        const tType = node('td'); tType.append(badge);
        const tDetail = node('td', r.detail);
        const tChange = node('td', r.change); tChange.className = 'align-right'; tChange.style.color = neg ? '#b4231f' : '#0f9d58'; tChange.style.fontWeight = '600';
        const tBal = node('td', '¥' + r.balance_after); tBal.className = 'align-right';
        tr.append(tTime, tAgent, tType, tDetail, tChange, tBal);
        return tr;
      }));
      const pages = Math.max(1, Math.ceil(d.total / d.page_size));
      const pager = $('rec-list-pager');
      pager.innerHTML = '<span class="muted">共 ' + d.total + ' 条 · 第 ' + d.page + ' / ' + pages + ' 页</span><span style="display:flex;gap:8px">' + (d.page > 1 ? '<button class="button small secondary" id="rec-prev" type="button">上一页</button>' : '') + (d.page < pages ? '<button class="button small secondary" id="rec-next" type="button">下一页</button>' : '') + '</span>';
      if ($('rec-prev')) $('rec-prev').addEventListener('click', () => { recPage--; loadRecList(); });
      if ($('rec-next')) $('rec-next').addEventListener('click', () => { recPage++; loadRecList(); });
    } catch (e) { tableNotice('rec-list-rows', 6, e.message); }
  }

async function loadAgentPricing() {
    const host = $('view-agent-pricing');
    if (!host) return;
    if (!state.apps.length) await loadApps();
    try {
      const def = await api('agent_pricing');
      const list = await api('agent_list');
      buildPricingView2(host, def.prices || {}, list.agents || []);
    } catch (error) { toast(error.message, true); }
  }
  const AP_DUR = [[1,'1小时'],[2,'1天'],[3,'7天'],[4,'30天'],[5,'90天'],[6,'365天'],[7,'永久']];
  function apPriceInput(appId, type, value, agentId, ph) {
    return '<input class="ap-price" data-app="' + walletEscape(appId) + '" data-type="' + walletEscape(type) + '" data-agent="' + walletEscape(agentId) + '" type="number" min="0" step="0.01" value="' + walletEscape(value===undefined?'':value) + '" placeholder="' + walletEscape(ph||'0.00') + '">';
  }
  function buildPricingView2(host, defaults, agents) {
    let html = '<div class="page-heading"><div><h1>代理价格</h1><p>直属代理使用平台统一价或专属价；下级逐级继承上级价格，只能加价。代理制卡按当前生效价扣余额。</p></div></div>';
    html += '<article class="panel" style="margin-bottom:16px"><div class="panel-heading"><div><h2>平台统一价（默认底价）</h2><p>所有代理默认按此价拿卡</p></div></div><div style="padding:2px 20px 20px">';
    if (!state.apps.length) html += '<div class="muted">还没有应用。</div>';
    state.apps.forEach((app) => {
      html += '<div style="margin:12px 0 6px;font-weight:600">' + walletEscape(app.name) + '</div><div class="form-row" style="grid-template-columns:repeat(auto-fit,minmax(110px,1fr))">';
      AP_DUR.forEach((d) => { const key = app.id + ':' + d[0]; html += '<div><label>' + d[1] + '</label>' + apPriceInput(app.id, d[0], defaults[key], 0, '0.00') + '</div>'; });
      html += '</div>';
    });
    html += '<div style="margin-top:14px"><button class="button small primary" id="ap-save-default" type="button">保存统一价</button></div></div></article>';
    html += '<article class="panel"><div class="panel-heading"><div><h2>代理专属价</h2><p>点代理展开定价；留空继承直属上级价格。下级价格不能低于上级拿卡价，上级涨价后底价同步生效。</p></div></div><div style="padding:6px 20px 16px" id="ap-agents"></div></article>';
    host.innerHTML = html;
    $('ap-save-default').addEventListener('click', (e) => saveApPrices(host.querySelectorAll('.ap-price[data-agent=\'0\']'), e.target, '统一价已保存'));
    const box = $('ap-agents');
    if (!agents.length) { box.innerHTML = '<div class="muted" style="padding:14px 0">还没有代理。创建代理后可在此为其单独定价。</div>'; return; }
    box.innerHTML = agents.map((ag) => '<details data-id="' + walletEscape(ag.id) + '" style="border-bottom:1px solid #eceef2;padding:10px 2px"><summary style="cursor:pointer;font-weight:600;list-style:revert">' + walletEscape(ag.username) + '　<span class="muted" style="font-weight:400">' + walletEscape(ag.level) + '级 · 点击设置专属价</span></summary><div class="ap-body" style="padding:10px 0 4px"><div class="muted">展开中…</div></div></details>').join('');
    box.querySelectorAll('details').forEach((d) => d.addEventListener('toggle', () => { if (d.open && !d.dataset.loaded) loadAgentOverride(d, agents.find((x) => String(x.id) === d.dataset.id), defaults); }));
  }
  async function loadAgentOverride(detailsEl, agent, defaults) {
    detailsEl.dataset.loaded = '1';
    const body = detailsEl.querySelector('.ap-body');
    let own = {};
    try { const data = await api('agent_pricing', undefined, { agent_id: agent.id }); own = data.prices || {}; defaults = data.defaults || {}; } catch (e) { detailsEl.dataset.loaded = ''; body.replaceChildren(node('div', '加载失败：' + e.message, 'muted')); return; }
    const mapping = agentAppDurations(agent.effective_permissions || agent.permissions);
    const apps = Object.keys(mapping);
    if (!apps.length) { body.replaceChildren(node('div', '该代理没有可制卡的应用或卡种，请先在代理列表为其分配。', 'muted')); return; }
    let html = '';
    apps.forEach((appId) => {
      const app = state.apps.find((x) => String(x.id) === String(appId)); if (!app) return;
      html += '<div style="margin:8px 0 4px;font-weight:600">' + walletEscape(app.name) + '</div><div class="form-row" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">';
      mapping[appId].filter((t) => t >= 1 && t <= 7).forEach((t) => { const lab = (AP_DUR.find((x) => x[0] === t) || [t, t])[1]; const key = appId + ':' + t; const def = defaults[key]; html += '<div><label>' + lab + '<span class="muted" style="font-weight:400"> ' + (Number(agent.parent_id) > 0 ? '上级' : '统一') + '¥' + walletEscape(def===undefined?'—':def) + '</span></label>' + apPriceInput(appId, t, own[key], agent.id, def===undefined?'0.00':def) + '</div>'; });
      html += '</div>';
    });
    html += '<div style="margin-top:12px"><button class="button small primary ap-save-agent" type="button">保存「' + walletEscape(agent.username) + '」专属价</button></div>';
    body.innerHTML = html;
    body.querySelector('.ap-save-agent').addEventListener('click', (e) => saveApPrices(body.querySelectorAll('.ap-price'), e.target, '专属价已保存'));
  }
  async function saveApPrices(inputs, btn, okMsg) {
    btn.disabled = true;
    try {
      const rows = Array.from(inputs);
      if (!rows.length) throw new Error('没有可保存的定价。');
      const agentId = Number(rows[0].dataset.agent);
      if (rows.some((input) => Number(input.dataset.agent) !== agentId)) throw new Error('请按单个代理分别保存。');
      const prices = rows.map((input) => ({ app_id: input.dataset.app, type: Number(input.dataset.type), price: input.value.trim() }));
      const result = await api('agent_pricing_save', { agent_id: agentId, prices });
      toast(okMsg + '（' + result.saved + ' 项）');
    }
    catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
  }

  function buildPricingView(host, prices) {
    let html = '<div class="page-heading"><div><h1>代理价格</h1><p>设置每个应用、每种时长的代理拿卡价（元/张）；代理制卡时按此扣余额，上级靠充值差价赚利润</p></div></div>';
    if (!state.apps.length) { host.innerHTML = html + '<article class="panel"><div style="padding:20px" class="muted">还没有应用，请先在应用管理中创建。</div></article>'; return; }
    state.apps.forEach((app) => {
      html += '<article class="panel" style="margin-bottom:16px"><div class="panel-heading"><div><h2>' + app.name + '</h2></div></div><div style="padding:2px 20px 20px"><div class="form-row" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr))">';
      AGENT_DUR.forEach(([t, label]) => { const key = app.id + ':' + t; const v = prices[key] !== undefined ? prices[key] : ''; html += '<div><label>' + label + '</label><input class="agent-price" data-app="' + app.id + '" data-type="' + t + '" type="number" min="0" step="0.01" value="' + v + '" placeholder="0.00"></div>'; });
      html += '</div><div style="margin-top:10px"><button class="button small primary agent-price-save" data-app="' + app.id + '" type="button">保存「' + app.name + '」价格</button></div></div></article>';
    });
    host.innerHTML = html;
    host.querySelectorAll('.agent-price-save').forEach((btn) => btn.addEventListener('click', async () => {
      const appId = btn.dataset.app;
      btn.disabled = true;
      try {
        const inputs = host.querySelectorAll('.agent-price[data-app="' + appId + '"]');
        let saved = 0;
        for (const inp of inputs) { const val = inp.value.trim(); if (val === '') continue; await api('agent_pricing_save', { app_id: appId, type: Number(inp.dataset.type), price: val }); saved++; }
        toast('已保存 ' + saved + ' 项价格。');
      } catch (error) { toast(error.message, true); }
      finally { btn.disabled = false; }
    }));
  }


  (async () => {
    try { const session = await api('session'); if (session.authenticated === true) await showShell(session); else showLogin(); }
    catch (error) { showLogin(); message('login-error', error.message); }
  })();
})();
