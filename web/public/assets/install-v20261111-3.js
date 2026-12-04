'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const pages = [...document.querySelectorAll('[data-page]')];
  const stepButtons = [...document.querySelectorAll('[data-step]')];
  const fields = [...$('setup-form').querySelectorAll('input[name]')];
  let current = 0, visited = 0, busy = false, ready = false, finished = false, terminal = false, csrf = '';
  const nextLabels = ['检查环境', '配置数据库', '设置管理员', '确认配置'];
  const text = (id, value) => { $(id).textContent = value; };
  const hideStatus = () => { $('setup-status').hidden = true; };
  function showStatus(message, error = false) {
    text('setup-status', message); $('setup-status').hidden = false;
    $('setup-status').className = 'notice' + (error ? ' error' : '');
    $('setup-status').setAttribute('role', error ? 'alert' : 'status');
  }
  async function request(action, payload) {
    const options = { method: payload ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (payload) { options.headers['Content-Type'] = 'application/json'; options.headers['X-CSRF-Token'] = csrf; options.body = JSON.stringify(payload); }
    let response;
    try { response = await fetch('install.php?action=' + action, options); }
    catch { throw new Error('连接失败。若已提交安装，请重新检查状态，勿重复提交。'); }
    let envelope;
    try { envelope = await response.json(); }
    catch { throw new Error('无法确认安装状态，请重新检查。'); }
    if (!response.ok || !envelope.ok) throw new Error(envelope.error?.message || '安装未完成，请重新检查环境。');
    return envelope.data;
  }
  async function endpointJson(endpoint, options, expectedStatus) {
    let response;
    try { response = await fetch(endpoint.href, options); }
    catch { throw new Error('授权入口自动自检无法访问 /10086/api.php。安装数据已保留，请联系软件提供方，不要重复提交。'); }
    const mediaType = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (response.status !== expectedStatus || mediaType !== 'application/json') {
      throw new Error('授权入口自动自检未返回预期 JSON。安装数据已保留，请联系软件提供方，不要重复提交。');
    }
    try { return await response.json(); }
    catch { throw new Error('授权入口自动自检返回的 JSON 无法解析。安装数据已保留，请联系软件提供方，不要重复提交。'); }
  }
  async function verifyAuthorizationEndpoint(rawUrl) {
    let endpoint;
    try { endpoint = new URL(rawUrl, location.href); }
    catch { throw new Error('安装结果中的授权入口不完整。安装数据已保留，请联系软件提供方，不要重复提交。'); }
    if (endpoint.protocol !== 'https:' || endpoint.origin !== location.origin || endpoint.pathname !== '/10086/api.php' || endpoint.search || endpoint.hash) {
      throw new Error('安装结果中的授权入口不安全。安装数据已保留，请联系软件提供方，不要重复提交。');
    }
    const common = { credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' };
    const health = await endpointJson(endpoint, { ...common, method: 'GET', headers: { Accept: 'application/json' } }, 200);
    if (!health || typeof health !== 'object' || Array.isArray(health) || health.ok !== true || health.data?.auth_mode !== 'token') {
      throw new Error('授权入口 GET 自检内容不完整。安装数据已保留，请联系软件提供方，不要重复提交。');
    }
    const validation = await endpointJson(endpoint, { ...common, method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: '{}' }, 400);
    if (!validation || typeof validation !== 'object' || Array.isArray(validation) || validation.ok !== false || validation.error?.code !== 'VALIDATION') {
      throw new Error('授权入口 POST 自检内容不完整。安装数据已保留，请联系软件提供方，不要重复提交。');
    }
    return endpoint;
  }
  function refreshControls() {
    $('setup-fields').disabled = busy || terminal || (current >= 2 && !ready && !finished);
    $('previous-step').hidden = current === 0;
    $('previous-step').disabled = busy || terminal;
    $('action-hint').hidden = current !== 0;
    $('next-step').hidden = current >= 4;
    $('next-step').disabled = busy || terminal || (current >= 1 && !ready);
    $('next-step').replaceChildren(document.createTextNode(nextLabels[current] || '下一步'));
    const arrow = document.createElement('span'); arrow.setAttribute('aria-hidden', 'true'); arrow.textContent = '→'; $('next-step').append(arrow);
    $('install-submit').hidden = current !== 4;
    $('install-submit').disabled = busy || !ready || finished || terminal;
    $('check-again').disabled = busy || terminal;
    $('action-bar').hidden = finished || terminal;
    text('step-counter', String(current + 1).padStart(2, '0') + ' / 06');
    stepButtons.forEach((button, index) => {
      const item = button.parentElement;
      item.classList.toggle('is-current', index === current);
      item.classList.toggle('is-complete', index < current || finished);
      button.disabled = busy || finished || terminal || index > visited || index >= 5 || (index >= 2 && !ready);
      if (index === current) button.setAttribute('aria-current', 'step'); else button.removeAttribute('aria-current');
      button.querySelector('.step-number').textContent = index < current || finished ? '✓' : String(index + 1).padStart(2, '0');
    });
  }
  function showPage(index, focus = true) {
    current = index; visited = Math.max(visited, index);
    pages.forEach((page, i) => { page.hidden = i !== index; });
    if (index === 4) {
      const host = $('db-host').value.trim();
      text('review-host', (host.includes(':') ? '[' + host + ']' : host) + ':' + $('db-port').value);
      text('review-database', $('db-name').value.trim()); text('review-user', $('db-user').value.trim());
      text('review-admin', $('admin-username').value.trim());
    }
    refreshControls();
    if (focus) pages[index].querySelector('h1').focus({ preventScroll: true });
  }
  function displayChecks(checks, isReady) {
    const failed = checks.filter((check) => !check.ok);
    text('readiness-summary', isReady ? '全部检查通过' : failed.length ? failed.length + ' 项需要处理' : '环境检查未完成');
    $('readiness-summary').className = isReady ? 'is-good' : 'is-error';
    const rows = checks.map((check) => {
      const row = document.createElement('tr'), label = document.createElement('td'), result = document.createElement('td');
      label.textContent = String(check.label || '环境检查'); result.textContent = check.ok ? '通过' : '未通过'; result.className = 'check-result';
      if (!check.ok) {
        row.className = 'check-error'; const help = document.createElement('span'); help.className = 'check-help'; help.textContent = String(check.hint || '请检查服务器配置。'); label.append(help);
      }
      row.append(label, result); return row;
    });
    $('readiness-list').replaceChildren(...rows);
  }
  async function checkReadiness() {
    if (busy || finished || terminal) return;
    busy = true; ready = false; csrf = ''; refreshControls();
    text('readiness-summary', '正在检查…'); $('readiness-summary').className = '';
    hideStatus();
    try {
      const data = await request('readiness');
      const checks = Array.isArray(data?.checks) ? data.checks : [];
      ready = data?.ready === true && checks.length > 0 && checks.every((check) => check.ok === true) && /^[a-f0-9]{64}$/.test(data.csrf || '');
      if (ready) {
        const site = new URL(data.site_url);
        if (site.protocol !== 'https:' || site.origin !== location.origin) throw new Error('站点地址与当前页面不一致。');
        $('site-url').value = site.href.replace(/\/$/, ''); csrf = data.csrf;
      }
      displayChecks(checks, ready);
      if (!ready) showStatus(data?.installed ? '此站点已安装，初始化入口已关闭。请使用原配置登录。' : '请处理未通过的检查项，再点击“重新检查”。', true);
    } catch (error) { ready = false; csrf = ''; displayChecks([], false); showStatus(error.message, true); }
    finally { busy = false; refreshControls(); }
  }
  function validatePage(index) {
    if (index === 3) {
      $('admin-confirm').setCustomValidity(''); $('admin-password').setCustomValidity('');
      const bytes = new TextEncoder().encode($('admin-password').value).length;
      if (bytes < 12 || bytes > 72) $('admin-password').setCustomValidity('密码长度须为 12–72 字节。');
      if ($('admin-confirm').value !== $('admin-password').value) $('admin-confirm').setCustomValidity('两次输入的密码不一致。');
    }
    const invalid = [...pages[index].querySelectorAll('input[name]')].find((input) => !input.checkValidity());
    if (invalid) { showPage(index); invalid.reportValidity(); return false; }
    return true;
  }
  async function advance() {
    if (busy || finished || terminal || current >= 4) return;
    if (current === 0) { hideStatus(); showPage(1); if (!ready) await checkReadiness(); return; }
    if (!ready || !csrf) return;
    if (!validatePage(current)) return;
    hideStatus(); showPage(current + 1);
  }
  $('next-step').addEventListener('click', advance);
  $('previous-step').addEventListener('click', () => { if (!busy && !terminal && current > 0) { hideStatus(); showPage(current - 1); } });
  $('check-again').addEventListener('click', checkReadiness);
  stepButtons.forEach((button) => button.addEventListener('click', () => {
    const target = Number(button.dataset.step);
    if (busy || finished || terminal || target === current || target > visited || target >= 5) return;
    if (target > current) {
      if (!ready || !csrf) return;
      for (let index = Math.max(2, current); index < target; index++) if (!validatePage(index)) return;
    }
    hideStatus(); showPage(target);
  }));
  document.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => { if (!busy && !terminal) { hideStatus(); showPage(Number(button.dataset.edit)); } }));
  document.querySelectorAll('[data-password]').forEach((button) => button.addEventListener('click', () => {
    const input = $(button.dataset.password), reveal = input.type === 'password'; input.type = reveal ? 'text' : 'password';
    button.textContent = reveal ? '隐藏' : '显示'; button.setAttribute('aria-pressed', String(reveal)); button.setAttribute('aria-label', reveal ? '隐藏登录密码' : '显示登录密码');
  }));
  $('admin-password').addEventListener('input', () => { $('admin-password').setCustomValidity(''); $('admin-confirm').setCustomValidity(''); });
  $('admin-confirm').addEventListener('input', () => $('admin-confirm').setCustomValidity(''));
  $('setup-form').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); if (current < 4) advance(); }
  });
  $('setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || finished || terminal || current !== 4 || !ready || !csrf) return;
    for (const index of [2, 3, 4]) if (!validatePage(index)) return;
    const payload = Object.fromEntries(fields.map((input) => [input.name, input.value]));
    busy = true; refreshControls(); text('install-submit', '正在安装…'); showStatus('正在创建数据表和站点配置，请保持页面打开。');
    let committed = false;
    try {
      const result = await request('install', payload);
      if (result?.installed !== true || typeof result.login_url !== 'string' || typeof result.endpoint_url !== 'string') throw new Error('未能确认安装结果，请重新检查。');
      committed = true;
      await verifyAuthorizationEndpoint(result.endpoint_url);
      const target = new URL(result.login_url, location.href);
      if (target.protocol !== 'https:' || target.origin !== location.origin) throw new Error('登录地址异常，安装结果未确认。');
      text('completed-admin', payload.admin_username.trim()); text('completed-site', payload.site_url);
      $('login-link').href = target.href;
      $('setup-form').reset(); finished = true; ready = false; csrf = ''; hideStatus(); showPage(5);
    } catch (error) {
      $('db-password').value = ''; $('admin-password').value = ''; $('admin-confirm').value = '';
      ready = false; csrf = '';
      if (committed) {
        terminal = true;
        text('confirmation-title', '授权入口自检未通过');
        text('confirmation-description', '安装数据和密钥已创建，页面已停止继续操作；不要重复安装或手工修改接口配置。');
        showPage(4); showStatus(error.message, true);
      } else {
        showPage(1); showStatus(error.message + ' 请重新检查后再继续。', true);
      }
    } finally {
      for (const key of Object.keys(payload)) delete payload[key];
      busy = false; text('install-submit', '开始安装 →'); refreshControls();
    }
  });
  showPage(0, false);
})();
