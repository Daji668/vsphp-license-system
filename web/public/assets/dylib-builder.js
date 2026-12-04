'use strict';
(() => {
  const BUILD_ID = /^[a-f0-9]{32}$/;
  const LIBRARY_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
  const COMPLETE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}\.dylib$/;
  const APP_ID = /^[0-9]{2,18}$/;
  const MAX_FILE_SIZE = 20 * 1024 * 1024;
  const REBUILD_CODES = new Set(['STANDALONE_PROFILE_REVOKED', 'DYLIB_CONFIGURATION_CHANGED']);
  const enabled = (value) => value === true || value === 1 || value === '1';
  const incompatible = (value) => value === false || value === 0 || value === '0';
  const pending = (job) => !!job && (job.status === 'queued' || job.status === 'building');
  const safeText = (value, limit = 600) => typeof value === 'string' ? value.slice(0, limit) : '';

  function parameters(fields) {
    const appID = fields.app.trim();
    if (!APP_ID.test(appID)) throw new Error('请选择所属应用。');
    const delay = fields.delay.trim();
    if (!/^[0-9]{1,3}$/.test(delay) || Number(delay) < 1 || Number(delay) > 300) throw new Error('弹窗延迟须为 1–300 秒之间的整数。');
    const name = fields.name.trim().replace(/\.dylib$/i, '');
    if (!LIBRARY_NAME.test(name)) throw new Error('验证库名称须以字母开头，使用 1–40 位字母、数字、下划线或短横线。');
    return { app_id: appID, delay_seconds: Number(delay), library_name: name };
  }

  function requestID() {
    if (!window.crypto?.getRandomValues) throw new Error('请通过 HTTPS 使用较新的浏览器生成验证库。');
    return Array.from(window.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function verifiedJob(value, expected = '') {
    if (!value || !BUILD_ID.test(value.build_id) || (expected && value.build_id !== expected)
      || !['queued', 'building', 'ready', 'failed'].includes(value.status)
      || !COMPLETE_NAME.test(value.library_name) || !APP_ID.test(String(value.app_id))
      || !Number.isInteger(value.delay_seconds) || value.delay_seconds < 1 || value.delay_seconds > 300
      || (value.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(value.sha256))
      || (value.size !== undefined && (!Number.isSafeInteger(value.size) || value.size < 0 || value.size > MAX_FILE_SIZE))) {
      throw new Error('生成结果格式异常，请刷新生成状态后重试。');
    }
    if (value.status === 'ready' && value.size !== undefined && value.size < 4) throw new Error('生成的文件不完整，请重新生成。');
    return { ...value, app_id: String(value.app_id), message: safeText(value.message) };
  }

  function create(context) {
    const $ = (id) => document.getElementById(id);
    const state = { epoch: 0, infoSerial: 0, ready: false, infoLoading: false, apps: [], info: null, posting: false, downloading: false, statusLoading: false, request: '', signature: '', uncertain: false, job: null, snapshot: null, timer: null, pollCount: 0, pollErrors: 0, urls: new Set() };
    const error = (text) => { $('dylib-error').textContent = text || ''; $('dylib-error').hidden = !text; };
    const selectedApp = () => state.apps.find((app) => app.id === $('dylib-app').value) || null;
    const input = () => parameters({ app: $('dylib-app').value, delay: $('dylib-delay').value, name: $('dylib-name').value });
    const appAllowed = () => {
      const app = selectedApp();
      return !!app && enabled(app.enabled) && !incompatible(app.compatible) && !incompatible(state.info?.compatible);
    };
    const clearTimer = () => { if (state.timer !== null) clearTimeout(state.timer); state.timer = null; };
    const requireRebuild = (failure) => { if (REBUILD_CODES.has(failure.code)) { state.job = null; state.request = ''; state.signature = ''; state.uncertain = false; clearTimer(); $('dylib-result').hidden = true; return true; } return false; };

    function controls() {
      const busy = state.posting || pending(state.job);
      $('dylib-fields').disabled = busy || state.infoLoading;
      let valid = false;
      try { input(); valid = true; } catch (_) {}
      $('dylib-submit').disabled = busy || state.infoLoading || !state.ready || !appAllowed() || !valid;
      $('dylib-submit').textContent = state.posting ? '正在生成…' : pending(state.job) ? '正在生成…' : state.uncertain ? '重试本次生成' : state.job ? '重新生成一份' : '生成验证库';
      $('dylib-form').setAttribute('aria-busy', String(busy));
      $('dylib-download').disabled = state.downloading || !state.job || state.job.status !== 'ready';
      $('dylib-download').textContent = state.downloading ? '正在下载…' : '下载 dylib';
      $('dylib-status-refresh').disabled = state.statusLoading;
    }

    function preview() {
      const name = $('dylib-name').value.trim().replace(/\.dylib$/i, '');
      $('dylib-filename').textContent = LIBRARY_NAME.test(name) ? name + '.dylib' : '请填写有效的验证库名称';
      const app = selectedApp();
      $('dylib-app-hint').textContent = !state.apps.length ? '还没有可用应用，请先在应用管理中创建。' : !app ? '选择这份安装包要使用的授权应用。' : !enabled(app.enabled) ? '此应用已停用，请先启用应用。' : safeText(app.reason) || (incompatible(app.compatible) || incompatible(state.info?.compatible) ? '此应用暂不可生成独立验证库，请查看上方说明。' : '这份验证库只验证所选应用的卡密，显示到期时间与公告；不提供云端参数、云函数或完整 SDK 能力。');
      controls();
    }

    function populateApps(values) {
      const previous = $('dylib-app').value;
      state.apps = values.filter((app) => app && APP_ID.test(String(app.id)) && typeof app.name === 'string' && !app.deleted && app.deleted_at == null).map((app) => ({ ...app, id: String(app.id), name: app.name.slice(0, 200) }));
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = '请选择所属应用';
      $('dylib-app').replaceChildren(placeholder, ...state.apps.map((app) => {
        const option = document.createElement('option'); option.value = app.id;
        option.textContent = app.name + (!enabled(app.enabled) ? '（已停用）' : incompatible(app.compatible) ? '（暂不可用）' : '');
        return option;
      }));
      if (state.apps.some((app) => app.id === previous)) $('dylib-app').value = previous;
    }

    async function loadInfo() {
      const serial = ++state.infoSerial, epoch = state.epoch;
      state.infoLoading = true; controls();
      $('dylib-environment').className = 'dylib-environment'; $('dylib-environment').textContent = '正在检查生成服务…';
      const selection = $('dylib-app').value;
      try {
        const info = await context.api('dylib_build_info', undefined, selection ? { app_id: selection } : {});
        if (epoch !== state.epoch || serial !== state.infoSerial) return;
        if (!info || typeof info.ready !== 'boolean') throw new Error('生成服务信息异常，请刷新重试。');
        state.info = info; state.ready = info.ready;
        populateApps(Array.isArray(info.apps) ? info.apps : context.getApps());
        $('dylib-environment').className = 'dylib-environment ' + (state.ready ? 'ready' : 'unavailable');
        $('dylib-environment').textContent = safeText(info.message) || (state.ready ? '生成服务已就绪。选择应用后即可生成独立验证库。' : '生成服务暂不可用，请联系管理员检查。');
        const target = typeof info.deployment_target === 'string' && /^[0-9]{1,2}(?:\.[0-9]{1,2})?$/.test(info.deployment_target) ? info.deployment_target.replace(/\.0$/, '') : '13';
        $('dylib-target').textContent = 'iOS ' + target + ' 及以上 · arm64';
      } catch (failure) {
        if (epoch !== state.epoch || serial !== state.infoSerial) return;
        state.ready = false; state.info = null;
        $('dylib-environment').className = 'dylib-environment unavailable';
        $('dylib-environment').textContent = safeText(failure.message) || '生成服务检查失败，请刷新重试。';
      } finally {
        if (epoch === state.epoch && serial === state.infoSerial) { state.infoLoading = false; preview(); }
      }
    }

    function showJob(job) {
      state.job = job; state.uncertain = false;
      $('dylib-result').hidden = false;
      const labels = { queued: '等待生成', building: '正在生成', ready: '生成完成', failed: '生成失败' };
      $('dylib-result-title').textContent = labels[job.status]; $('dylib-result-state').textContent = labels[job.status];
      $('dylib-result-description').textContent = job.status === 'ready' ? '下载后注入你的安装包，再重新签名。' : job.status === 'failed' ? '此次没有可下载的验证库，请检查提示后重新生成。' : '请等待生成结果，无需重复提交。';
      $('dylib-result-name').textContent = job.library_name;
      const app = state.apps.find((item) => item.id === job.app_id);
      $('dylib-result-app').textContent = (state.snapshot?.app_id === job.app_id ? state.snapshot.app_name : app?.name) || job.app_id;
      $('dylib-result-delay').textContent = '启动后延迟 ' + job.delay_seconds + ' 秒';
      $('dylib-result-size').textContent = job.status === 'ready' && Number.isSafeInteger(job.size) ? (job.size < 1024 * 1024 ? (job.size / 1024).toFixed(1) + ' KB' : (job.size / (1024 * 1024)).toFixed(2) + ' MB') : '—';
      $('dylib-result-message').textContent = job.message || (job.status === 'ready' ? '独立验证库已生成，不包含混淆和反 Hook 等加固。' : '');
      $('dylib-status-refresh').hidden = !pending(job);
      controls();
    }

    function schedulePoll() {
      clearTimer();
      if (!pending(state.job) || state.pollErrors >= 3 || state.pollCount >= 60) return;
      state.timer = setTimeout(() => { state.timer = null; if (context.isActive()) refreshStatus(false); }, 1500);
    }

    async function refreshStatus(manual = true) {
      if (!state.job || !pending(state.job) || state.statusLoading) return;
      const epoch = state.epoch, buildID = state.job.build_id;
      state.statusLoading = true;
      if (manual) { state.pollErrors = 0; state.pollCount = 0; }
      controls();
      try {
        const value = await context.api('dylib_build_status', undefined, { build_id: buildID });
        if (epoch !== state.epoch || state.job?.build_id !== buildID) return;
        const job = verifiedJob(value, buildID); state.pollErrors = 0; ++state.pollCount; showJob(job);
        if (pending(job) && state.pollCount >= 60) $('dylib-result-message').textContent = '生成时间较长，可稍后点击“刷新生成状态”继续查询。';
      } catch (failure) {
        if (epoch !== state.epoch || state.job?.build_id !== buildID) return;
        if (requireRebuild(failure)) { error(safeText(failure.message) || '请重新生成验证库。'); return; }
        ++state.pollErrors;
        $('dylib-result-message').textContent = (safeText(failure.message) || '暂未取得生成状态。') + ' 可点击“刷新生成状态”继续查询。';
      } finally {
        if (epoch === state.epoch) { state.statusLoading = false; controls(); schedulePoll(); }
      }
    }

    function changed() {
      if (state.posting || pending(state.job)) return;
      let signature = null;
      try { signature = JSON.stringify(input()); } catch (_) {}
      if (signature !== state.signature) { state.request = ''; state.signature = ''; state.uncertain = false; }
      error(''); preview();
    }

    $('dylib-app').addEventListener('change', () => { changed(); loadInfo(); });
    ['dylib-delay', 'dylib-name'].forEach((id) => $(id).addEventListener('input', changed));
    $('dylib-status-refresh').addEventListener('click', () => refreshStatus(true));
    $('dylib-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      if (state.posting || pending(state.job) || state.infoLoading) return;
      error('');
      const epoch = state.epoch;
      let request;
      try {
        request = input();
        if (!state.ready || !appAllowed()) throw new Error('当前应用或生成服务尚未就绪，请检查上方提示。');
        const signature = JSON.stringify(request);
        if (signature !== state.signature || !state.request || (state.job && !pending(state.job) && !state.uncertain)) state.request = requestID();
        state.signature = signature;
        state.snapshot = { ...request, app_name: selectedApp().name };
      } catch (failure) { error(failure.message); controls(); return; }
      state.posting = true; state.job = null; clearTimer(); state.pollCount = 0; state.pollErrors = 0;
      $('dylib-result').hidden = true; controls();
      try {
        const value = await context.api('dylib_build', { ...request, request_id: state.request });
        if (epoch !== state.epoch) return;
        const job = verifiedJob(value);
        if (job.app_id !== request.app_id || job.delay_seconds !== request.delay_seconds || job.library_name !== request.library_name + '.dylib') throw new Error('返回的验证库与本次设置不一致，请刷新后重新生成。');
        showJob(job);
      } catch (failure) {
        if (epoch !== state.epoch) return;
        state.uncertain = !failure.code || failure.code === 'DYLIB_BUILD_BUSY';
        if (!state.uncertain) { state.request = ''; state.signature = ''; }
        error((safeText(failure.message) || '生成未完成。') + (state.uncertain ? ' 结果尚未确认；点击“重试本次生成”会使用同一次请求，不会重复创建。' : ''));
      } finally {
        if (epoch === state.epoch) { state.posting = false; controls(); schedulePoll(); }
      }
    });

    $('dylib-download').addEventListener('click', async () => {
      if (state.downloading || state.job?.status !== 'ready') return;
      const epoch = state.epoch, job = { ...state.job };
      state.downloading = true; error(''); controls();
      try {
        const url = new URL('api.php', document.baseURI); url.searchParams.set('action', 'dylib_download'); url.searchParams.set('build_id', job.build_id);
        const headers = { Accept: 'application/octet-stream' };
        const accessKey = new URLSearchParams(location.search).get('k'); if (accessKey) headers['X-Access-Key'] = accessKey;
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers });
        if (epoch !== state.epoch) return;
        if (!response.ok) {
          if (response.status === 401) { context.onUnauthorized?.(); return; }
          let description = '验证库下载失败，请刷新状态后重试。';
          let code = '';
          try { const value = await response.json(); description = safeText(value.error?.message) || description; code = safeText(value.error?.code, 80); } catch (_) {}
          const failure = new Error(description); failure.code = code; throw failure;
        }
        const type = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
        const length = Number(response.headers.get('Content-Length'));
        if (!['application/octet-stream', 'application/x-mach-binary', 'application/vnd.apple.mach-o'].includes(type) || (length > MAX_FILE_SIZE)) throw new Error('下载响应不是有效的验证库，请重试。');
        const blob = await response.blob();
        if (epoch !== state.epoch) return;
        if (blob.size < 4 || blob.size > MAX_FILE_SIZE || (Number.isSafeInteger(job.size) && blob.size !== job.size)) throw new Error('下载的验证库不完整，请重试。');
        const bytes = await blob.arrayBuffer(), magic = new Uint8Array(bytes, 0, 4);
        if (magic[0] !== 0xcf || magic[1] !== 0xfa || magic[2] !== 0xed || magic[3] !== 0xfe) throw new Error('下载文件格式异常，请勿注入，重新下载后再试。');
        if (job.sha256) {
          if (!window.crypto?.subtle) throw new Error('当前浏览器无法校验下载文件，请通过 HTTPS 使用较新的浏览器。');
          const digest = Array.from(new Uint8Array(await window.crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
          if (digest !== job.sha256) throw new Error('下载文件校验失败，请勿注入，重新下载后再试。');
        }
        if (epoch !== state.epoch) return;
        const objectURL = URL.createObjectURL(blob); state.urls.add(objectURL);
        const link = document.createElement('a'); link.href = objectURL; link.download = job.library_name; document.body.append(link); link.click(); link.remove();
        setTimeout(() => { URL.revokeObjectURL(objectURL); state.urls.delete(objectURL); }, 1000);
        $('dylib-result-message').textContent = '下载已开始。将验证库注入安装包后，使用你的签名工具重新签名。';
      } catch (failure) { if (epoch === state.epoch) { requireRebuild(failure); error(safeText(failure.message) || '下载失败，请重试。'); } }
      finally { if (epoch === state.epoch) { state.downloading = false; controls(); } }
    });

    return {
      async open() {
        if (!state.apps.length) populateApps(context.getApps());
        await loadInfo();
        if (pending(state.job)) await refreshStatus(true);
      },
      reset() {
        ++state.epoch; ++state.infoSerial; clearTimer();
        for (const url of state.urls) URL.revokeObjectURL(url); state.urls.clear();
        Object.assign(state, { ready: false, infoLoading: false, info: null, apps: [], posting: false, downloading: false, statusLoading: false, request: '', signature: '', uncertain: false, job: null, snapshot: null, pollCount: 0, pollErrors: 0 });
        $('dylib-app').replaceChildren(); $('dylib-delay').value = '5'; $('dylib-name').value = 'LicenseVerify'; $('dylib-result').hidden = true; error(''); preview();
      }
    };
  }

  window.RootDylibBuilder = { create };
})();
