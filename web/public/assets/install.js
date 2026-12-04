'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  let csrf = '', busy = false, ready = false;
  const showStatus = (text, error = false) => {
    const element = $('setup-status'); element.textContent = text; element.hidden = false;
    element.className = 'setup-status' + (error ? ' error' : ''); element.setAttribute('role', error ? 'alert' : 'status');
  };
  async function request(action, payload) {
    const options = { method: payload ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (payload) { options.headers['Content-Type'] = 'application/json'; options.headers['X-CSRF-Token'] = csrf; options.body = JSON.stringify(payload); }
    let response;
    try { response = await fetch('install.php?action=' + action, options); }
    catch { throw new Error('网络连接失败。若已点击安装，请先重新检查状态，不要反复提交。'); }
    let data;
    try { data = await response.json(); }
    catch { throw new Error('安装响应异常。请检查当前安装状态，不要反复提交。'); }
    if (!response.ok || !data.ok) { const error = new Error(data.error?.message || '安装无法完成，请重新检查环境。'); error.code = data.error?.code; throw error; }
    return data.data;
  }
  function checkRow(check) {
    const row = document.createElement('li'); row.className = check.ok ? 'check-ok' : 'check-error';
    const symbol = document.createElement('span'); symbol.className = 'check-symbol'; symbol.textContent = check.ok ? '✓' : '!'; symbol.setAttribute('aria-hidden', 'true');
    const text = document.createElement('div'); text.textContent = check.label;
    const hint = document.createElement('span'); hint.className = 'check-hint'; hint.textContent = check.hint;
    text.append(hint); row.append(symbol, text); return row;
  }
  function displayChecks(checks, isReady) {
    const failed = checks.filter((check) => !check.ok), passed = checks.filter((check) => check.ok);
    const panel = $('readiness-panel'); panel.className = 'readiness' + (isReady ? ' compact-success' : failed.length ? ' has-failures' : '');
    const summary = $('readiness-summary'); summary.className = 'readiness-summary' + (isReady ? ' check-ok' : ' check-error');
    const symbol = document.createElement('span'); symbol.className = 'check-summary-symbol'; symbol.textContent = isReady ? '✓' : '!'; symbol.setAttribute('aria-hidden', 'true');
    const text = document.createElement('div'), title = document.createElement('strong'), hint = document.createElement('span');
    title.textContent = isReady ? '环境检查通过' : failed.length ? `有 ${failed.length} 项需要处理` : '环境暂未就绪'; hint.className = 'check-summary-hint';
    hint.textContent = isReady ? `${passed.length} 项检查已通过，请填写下方安装信息。` : '处理下方未通过的项目后，再重新检查。';
    text.append(title, hint); summary.replaceChildren(symbol, text);
    $('readiness-list').replaceChildren(...failed.map(checkRow)); $('readiness-list').hidden = failed.length === 0;
    $('readiness-passed-list').replaceChildren(...passed.map(checkRow));
    $('readiness-details').hidden = passed.length === 0; $('readiness-details').open = false;
    $('readiness-detail-label').textContent = isReady ? `查看全部检查详情（${passed.length} 项）` : `查看已通过的检查（${passed.length} 项）`;
  }
  async function checkReadiness() {
    if (busy) return;
    busy = true; $('check-again').disabled = true; $('setup-fields').disabled = true;
    $('readiness-panel').className = 'readiness'; $('readiness-summary').className = 'readiness-summary check-pending'; $('readiness-summary').textContent = '正在检查环境…';
    $('readiness-list').hidden = true; $('readiness-details').hidden = true;
    try {
      const data = await request('readiness'); displayChecks(data.checks || [], Boolean(data.ready));
      ready = Boolean(data.ready); csrf = typeof data.csrf === 'string' ? data.csrf : '';
      $('setup-form').hidden = !ready; $('setup-fields').disabled = !ready;
      if (ready) { $('site-url').value = data.site_url; $('setup-status').hidden = true; }
      else showStatus(data.installed ? '检测到已有配置或安装锁，初始化入口已关闭。原有管理员、数据和密钥不会被重置。若上次安装中断，请由服务器管理员恢复；不要删除锁后重用已有数据库。' : '请先处理未通过的环境检查项，再点击“重新检查”。', true);
    } catch (error) { ready = false; csrf = ''; $('setup-form').hidden = true; $('readiness-summary').className = 'readiness-summary check-error'; $('readiness-summary').textContent = '环境检查未完成'; showStatus(error.message, true); }
    finally { busy = false; $('check-again').disabled = false; }
  }
  $('check-again').addEventListener('click', checkReadiness);
  $('setup-form').addEventListener('submit', async (event) => {
    event.preventDefault(); if (busy || !ready || !csrf) return;
    if ($('admin-password').value !== $('admin-confirm').value) { showStatus('两次管理员密码不一致。', true); $('admin-confirm').focus(); return; }
    const payload = {};
    for (const input of $('setup-form').querySelectorAll('input[name]')) payload[input.name] = input.value;
    busy = true; $('setup-fields').disabled = true; $('check-again').disabled = true;
    $('install-submit').textContent = '正在安装…'; showStatus('正在创建数据库结构和本站密钥，请勿关闭页面或重复提交。');
    try {
      const result = await request('install', payload);
      if (!result.installed) throw new Error('安装状态未确认，请重新检查。');
      const target = new URL(result.login_url, location.href);
      if (target.origin !== location.origin) throw new Error('登录地址异常，请手动打开本站管理后台。');
      $('setup-form').reset(); $('setup-form').hidden = true; $('readiness-panel').hidden = true;
      $('setup-status').hidden = true; $('setup-success').hidden = false; $('login-link').href = target.href;
      $('check-again').hidden = true; ready = false; csrf = '';
    } catch (error) {
      $('db-password').value = ''; $('admin-password').value = ''; $('admin-confirm').value = '';
      ready = false; csrf = ''; $('setup-form').hidden = true;
      showStatus(error.message + ' 请点击“重新检查”确认当前状态。', true);
    } finally {
      for (const key of Object.keys(payload)) delete payload[key];
      busy = false; $('check-again').disabled = false; $('install-submit').textContent = '完成安装 →';
    }
  });
  checkReadiness();
})();
