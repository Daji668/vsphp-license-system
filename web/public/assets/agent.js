'use strict';
(() => {
  const EP = '../api.php';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const state = { csrf: '', agent: null, view: 'home' };
  let subsRenderId = 0, pricingRequestId = 0;

  /* ---------- toast ---------- */
  let toastTimer;
  function toast(msg, err) {
    const t = $('toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, 3200);
  }

  /* ---------- api ---------- */
  async function api(action, body) {
    const opt = { method: body ? 'POST' : 'GET', headers: { 'Accept': 'application/json' } };
    if (body) { opt.headers['Content-Type'] = 'application/json'; opt.headers['X-CSRF-Token'] = state.csrf; opt.body = JSON.stringify(body); }
    let res, json;
    try { res = await fetch(EP + '?action=' + action, opt); } catch (e) { throw new Error('网络连接失败，请重试。'); }
    try { json = await res.json(); } catch (e) { throw new Error('服务返回异常。'); }
    if (!json.ok) { const error = new Error((json.error && json.error.message) || '操作失败。'); error.code = json.error?.code; throw error; }
    return json.data;
  }

  /* ---------- helpers ---------- */
  const DUR_SECONDS = { 1: 3600, 2: 86400, 3: 604800, 4: 2592000, 5: 7776000, 6: 31536000, 7: 0 };
  function fmt(ts) {
    if (!ts) return '—';
    const d = new Date(ts * 1000), p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function stateBadge(s) {
    const m = { active: ['ok', '使用中'], unused: ['warn', '未使用'], expired: ['mut', '已过期'], disabled: ['dng', '已停用'] };
    const x = m[s] || ['mut', s]; return '<span class="badge ' + x[0] + '">' + x[1] + '</span>';
  }

  /* ---------- boot ---------- */
  async function boot() {
    try {
      const d = await api('ap_session');
      state.csrf = d.csrf;
      if (d.authenticated && d.agent) { enterApp(d.agent); }
      else showLogin();
    } catch (e) { showLogin(); toast(e.message, true); }
  }

  function showLogin() { $('app').classList.add('hidden'); $('login').classList.remove('hidden'); }

  function enterApp(agent) {
    state.agent = agent;
    $('login').classList.add('hidden'); $('app').classList.remove('hidden');
    $('sf-name').textContent = agent.username;
    $('sf-av').textContent = (agent.username || '代')[0].toUpperCase();
    $('sf-level').textContent = agent.level + ' 级代理' + (agent.parent_name ? ' · 上级 ' + agent.parent_name : '');
    $('nav-subs').classList.toggle('hidden', !agent.can_develop);
    $('top-balance').textContent = agent.balance;
    go('home');
  }

  async function refreshAgent() {
    const d = await api('ap_me');
    state.agent = d.agent;
    if (d.csrf) state.csrf = d.csrf;
    $('top-balance').textContent = d.agent.balance;
    $('nav-subs').classList.toggle('hidden', !d.agent.can_develop);
    return d.agent;
  }

  /* ---------- routing ---------- */
  const TITLES = { home: '概览', make: '制卡', cards: '我的卡密', wallet: '余额与流水', subs: '发展下级' };
  function go(view) {
    state.view = view;
    document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    ['home', 'make', 'cards', 'wallet', 'subs'].forEach((v) => $('view-' + v).classList.toggle('hidden', v !== view));
    $('page-title').textContent = TITLES[view];
    closeSidebar();
    ({ home: renderHome, make: renderMake, cards: renderCards, wallet: renderWallet, subs: renderSubs }[view])();
  }

  /* ---------- HOME ---------- */
  async function renderHome() {
    const a = state.agent, host = $('view-home');
    const appCount = a.sellable.length;
    host.innerHTML =
      '<div class="page-head"><h1>你好，' + esc(a.username) + '</h1><p>' + a.level + ' 级代理' + (a.parent_name ? ' · 上级：' + esc(a.parent_name) : ' · 平台直属') + '</p></div>' +
      '<div class="grid cards-3" style="margin-bottom:18px">' +
      '<div class="stat hero"><div class="k">账户余额</div><div class="v">¥' + esc(a.balance) + '</div></div>' +
      '<div class="stat"><div class="k">今日激活</div><div class="v">' + (a.today_activated || 0) + ' <small>张</small></div></div>' +
      '<div class="stat"><div class="k">昨日激活</div><div class="v">' + (a.yesterday_activated || 0) + ' <small>张</small></div></div>' +
      '<div class="stat"><div class="k">可制卡应用</div><div class="v">' + appCount + ' <small>个</small></div></div>' +
      '<div class="stat"><div class="k">累计制卡</div><div class="v" id="home-made">—</div></div>' +
      '</div>' +
      '<div class="panel"><div class="ph"><h3>快速制卡</h3><p>选择应用开始制卡，制卡按代理价从余额扣费</p></div><div class="pb" id="home-apps"></div></div>' +
      '<div class="panel" style="margin-top:16px"><div class="pb" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><div><b>账户安全</b><div class="hint">建议定期修改登录密码</div></div><button class="btn soft sm" id="home-chpw" type="button">修改密码</button></div></div>';
    const chpw = $('home-chpw'); if (chpw) chpw.addEventListener('click', openChangePw);
    const box = $('home-apps');
    if (!appCount) { box.innerHTML = '<div class="empty">上级还没有给你开通可制卡的应用，请联系上级。</div>'; }
    else {
      box.className = 'pb seg';
      box.innerHTML = a.sellable.map((s) => '<span class="chip" data-app="' + esc(s.app_id) + '">' + esc(s.name) + '</span>').join('');
      box.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => { go('make'); setTimeout(() => selectMakeApp(c.dataset.app), 30); }));
    }
    try { const d = await api('ap_my_cards&page=1'); $('home-made').innerHTML = d.total + ' <small>张</small>'; } catch (e) {}
  }

  /* ---------- MAKE ---------- */
  let makeApp = null, makeType = null, makingCards = false;
  function renderMake() {
    const a = state.agent, host = $('view-make');
    host.inert = makingCards;
    if (!a.sellable.length) {
      host.innerHTML = '<div class="page-head"><h1>制卡</h1></div><div class="panel"><div class="empty">上级还没有给你开通可制卡的应用。</div></div>';
      return;
    }
    host.innerHTML =
      '<div class="page-head"><h1>制卡</h1><p>按代理价从余额扣费生成卡密；制卡成功后请及时复制保存</p></div>' +
      '<div class="panel"><div class="pb">' +
      '<label>选择应用</label><div class="seg" id="mk-apps">' +
      a.sellable.map((s) => '<span class="chip" data-app="' + esc(s.app_id) + '">' + esc(s.name) + '</span>').join('') + '</div>' +
      '<div style="margin-top:16px"><label>选择时长（显示单价）</label><div class="seg" id="mk-durs"><span class="hint">请先选择应用</span></div></div>' +
      '<div class="row" style="margin-top:16px">' +
      '<div><label>制卡数量' + (a.permissions.max_batch > 0 ? '（单次上限 ' + a.permissions.max_batch + '）' : '') + '</label><input id="mk-count" type="number" min="1" max="500" value="1"></div>' +
      '<div><label>备注 <span class="hint" style="font-weight:400">可选</span></label><input id="mk-note" maxlength="120" placeholder="例如：客户A"></div>' +
      '</div>' +
      '<div style="margin-top:18px;display:flex;align-items:center;gap:14px;flex-wrap:wrap">' +
      '<button class="btn primary" id="mk-go" disabled>生成卡密</button>' +
      '<div id="mk-cost" class="hint" style="font-size:13px"></div></div>' +
      '</div></div>' +
      '<div id="mk-result"></div>';
    $('mk-apps').querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => selectMakeApp(c.dataset.app)));
    $('mk-count').addEventListener('input', updateCost);
    $('mk-go').addEventListener('click', doMake);
    makeApp = null; makeType = null;
  }
  function selectMakeApp(appId) {
    if (makingCards) return;
    makeApp = appId; makeType = null;
    const host = $('view-make'); if (!host || host.classList.contains('hidden')) { /* ok */ }
    const chips = $('mk-apps'); if (!chips) return;
    chips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.app === appId));
    const s = state.agent.sellable.find((x) => x.app_id === appId);
    const dbox = $('mk-durs');
    if (!s || !s.durations.length) { dbox.innerHTML = '<span class="hint">该应用暂无可制时长</span>'; }
    else {
      dbox.innerHTML = s.durations.map((d) => '<span class="chip' + (d.price === null ? ' off' : '') + '" data-type="' + d.type + '"' + (d.price === null ? ' title="未定价"' : '') + '>' + d.label +
        '<span class="pr">' + (d.price === null ? '未定价' : '¥' + d.price + '/张') + '</span></span>').join('');
      dbox.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
        if (makingCards) return;
        const dd = s.durations.find((x) => String(x.type) === c.dataset.type);
        if (dd.price === null) { toast('该时长未定价，请联系上级。', true); return; }
        makeType = Number(c.dataset.type);
        dbox.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === c));
        updateCost();
      }));
    }
    updateCost();
  }
  function curPrice() {
    const s = state.agent.sellable.find((x) => x.app_id === makeApp); if (!s) return null;
    const d = s.durations.find((x) => x.type === makeType); return d ? d.price : null;
  }
  function readMakeCount() {
    const raw = $('mk-count').value.trim(), count = Number(raw), maximum = Math.min(500, Number(state.agent.permissions.max_batch) || 500);
    if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(count) || count > maximum) throw new Error('制卡数量须为 1–' + maximum + ' 的整数。');
    return count;
  }
  function updateCost() {
    const go = $('mk-go'), cost = $('mk-cost'); if (!go) return;
    const price = curPrice();
    try {
      const count = readMakeCount();
      if (makeApp && makeType && price !== null) {
        const total = pricingMoney(pricingCents(price) * count);
        cost.textContent = '单价 ¥' + price + ' × ' + count + ' 张 = ¥' + total + '　当前余额 ¥' + state.agent.balance;
        go.disabled = makingCards;
      } else { cost.textContent = makeApp ? '请选择已定价的时长' : '请选择应用与时长'; go.disabled = true; }
    } catch (error) { cost.textContent = error.message; go.disabled = true; }
  }
  async function doMake() {
    if (makingCards) return;
    const agentId = state.agent.id; let request;
    try {
      if (!makeApp || !makeType || curPrice() === null) throw new Error('请先选择应用和已定价的卡种。');
      request = { app_id: makeApp, type: makeType, count: readMakeCount(), note: $('mk-note').value, expected_unit_price: curPrice() };
      makingCards = true; $('view-make').inert = true; updateCost();
      const d = await api('ap_make_cards', request);
      if (!state.agent || state.agent.id !== agentId) return;
      state.agent.balance = d.balance; $('top-balance').textContent = d.balance;
      toast('已生成 ' + d.count + ' 张，扣费 ¥' + d.spent + '，余额 ¥' + d.balance);
      const res = $('mk-result');
      const durLabel = (AGENT_DUR_MAP[request.type] || '');
      const withDur = d.codes.map((c) => c + '----' + durLabel);
      res.innerHTML = '<div class="panel"><div class="ph"><h3>本次生成 ' + d.count + ' 张</h3><p>批次 ' + esc(d.batch_id) + ' · 扣费 ¥' + esc(d.spent) + '　请立即复制保存</p></div><div class="pb">' +
        '<div style="display:flex;gap:10px;margin-bottom:12px;flex-wrap:wrap"><button class="btn soft sm" id="mk-copy">复制全部（每行一个）</button><button class="btn soft sm" id="mk-copy2">复制（卡号----时长）</button><button class="btn soft sm" id="mk-dl">下载 TXT</button></div>' +
        '<div class="mono-list" id="mk-codes">' + d.codes.map(esc).join('\n') + '</div></div></div>';
      const doCopy = (text) => { navigator.clipboard && navigator.clipboard.writeText(text).then(() => toast('已复制到剪贴板')).catch(() => fallbackCopy(text)); };
      $('mk-copy').addEventListener('click', () => doCopy(d.codes.join('\n')));
      $('mk-copy2').addEventListener('click', () => doCopy(withDur.join('\n')));
      $('mk-dl').addEventListener('click', () => {
        const blob = new Blob([withDur.join('\r\n')], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob); const link = document.createElement('a');
        link.href = url; link.download = '卡密_' + d.batch_id + '.txt'; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    } catch (error) {
      if (!state.agent || state.agent.id !== agentId) return;
      if (error.code === 'PRICE_CHANGED') {
        try {
          await refreshAgent();
          if (request && state.view === 'make') {
            makingCards = false;
            selectMakeApp(request.app_id); makeType = request.type;
            $('mk-durs')?.querySelectorAll('.chip').forEach((chip) => chip.classList.toggle('on', Number(chip.dataset.type) === request.type));
          }
        } catch (_) { /* Keep the original price-change message; never auto-retry a charge. */ }
      }
      toast(error.message + (/网络连接失败|服务返回异常/.test(error.message) ? ' 请先到“我的卡密”确认是否已生成，再决定重试。' : ''), true);
    } finally {
      makingCards = false;
      if ($('view-make')) $('view-make').inert = false;
      updateCost();
    }
  }
  function fallbackCopy(text) { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('已复制'); } catch (x) {} ta.remove(); }
  const AGENT_DUR_MAP = { 1: '1小时', 2: '1天', 3: '7天', 4: '30天', 5: '90天', 6: '365天', 7: '永久' };
  async function openChangePw() {
    const cur = window.prompt('请输入当前登录密码：'); if (cur === null) return;
    const np = window.prompt('请输入新密码（6-72位）：'); if (!np) return;
    const np2 = window.prompt('请再次输入新密码：'); if (np2 === null) return;
    if (np !== np2) { toast('两次新密码不一致。', true); return; }
    try { await api('ap_change_password', { current_password: cur, new_password: np }); toast('密码已修改，下次登录请用新密码。'); }
    catch (e) { toast(e.message, true); }
  }

  /* ---------- CARDS ---------- */
  let cardsPage = 1, cardsApp = '', cardsKw = '';
  function renderCards() {
    const a = state.agent, host = $('view-cards');
    host.innerHTML =
      '<div class="page-head"><h1>我的卡密</h1><p>你制作的全部卡密' + (a.permissions.can_delete ? ' · 可删除' : '') + (a.permissions.can_unbind ? ' · 可解绑设备' : '') + '</p></div>' +
      '<div class="panel"><div class="pb" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">' +
      '<div style="min-width:160px"><label>应用</label><select id="cd-app"><option value="">全部应用</option>' +
      a.sellable.map((s) => '<option value="' + esc(s.app_id) + '">' + esc(s.name) + '</option>').join('') + '</select></div>' +
      '<div style="flex:1;min-width:180px"><label>搜索卡密</label><input id="cd-kw" placeholder="输入卡密关键词"></div>' +
      '<button class="btn ghost" id="cd-search">查询</button></div>' +
      '<div class="table-wrap"><table><thead><tr><th>卡密</th><th>应用</th><th>时长</th><th>状态</th><th>生成时间</th><th class="right">操作</th></tr></thead>' +
      '<tbody id="cd-rows"><tr><td colspan="6" class="empty">加载中…</td></tr></tbody></table></div>' +
      '<div class="pb" id="cd-pager" style="display:flex;justify-content:space-between;align-items:center"></div></div>';
    $('cd-app').value = cardsApp; $('cd-kw').value = cardsKw;
    $('cd-search').addEventListener('click', () => { cardsApp = $('cd-app').value; cardsKw = $('cd-kw').value.trim(); cardsPage = 1; loadCards(); });
    $('cd-kw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('cd-search').click(); });
    loadCards();
  }
  async function loadCards() {
    const a = state.agent, tb = $('cd-rows');
    let q = 'ap_my_cards&page=' + cardsPage;
    if (cardsApp) q += '&app_id=' + encodeURIComponent(cardsApp);
    if (cardsKw) q += '&keyword=' + encodeURIComponent(cardsKw);
    try {
      const d = await api(q);
      if (!d.cards.length) { tb.innerHTML = '<tr><td colspan="6" class="empty">没有符合条件的卡密。</td></tr>'; $('cd-pager').innerHTML = ''; return; }
      tb.innerHTML = d.cards.map((c) => {
        let ops = '';
        if (a.permissions.can_unbind && c.state === 'active') ops += '<button class="btn soft sm" data-unbind="' + c.id + '">解绑</button> ';
        if (a.permissions.can_delete) ops += '<button class="btn danger sm" data-del="' + c.id + '">删除</button>';
        if (!ops) ops = '<span class="hint">—</span>';
        return '<tr><td class="code">' + esc(c.code) + '</td><td>' + esc(c.app_name) + '</td><td>' + esc(c.type_label) + '</td><td>' + stateBadge(c.state) +
          '</td><td class="hint">' + fmt(c.addtime) + '</td><td class="right">' + ops + '</td></tr>';
      }).join('');
      tb.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => cardAction('ap_card_remove', b.dataset.del, '确定删除该卡密？删除后不可恢复。')));
      tb.querySelectorAll('[data-unbind]').forEach((b) => b.addEventListener('click', () => cardAction('ap_card_unbind', b.dataset.unbind, '确定解绑该卡密的设备？解绑后可在新设备激活。')));
      const pages = Math.max(1, Math.ceil(d.total / d.page_size));
      $('cd-pager').innerHTML = '<span class="hint">共 ' + d.total + ' 张 · 第 ' + d.page + ' / ' + pages + ' 页</span>' +
        '<span style="display:flex;gap:8px">' + (d.page > 1 ? '<button class="btn ghost sm" id="cd-prev">上一页</button>' : '') + (d.page < pages ? '<button class="btn ghost sm" id="cd-next">下一页</button>' : '') + '</span>';
      if ($('cd-prev')) $('cd-prev').addEventListener('click', () => { cardsPage--; loadCards(); });
      if ($('cd-next')) $('cd-next').addEventListener('click', () => { cardsPage++; loadCards(); });
    } catch (e) { tb.innerHTML = '<tr><td colspan="6" class="empty">' + esc(e.message) + '</td></tr>'; }
  }
  async function cardAction(action, id, confirmMsg) {
    if (!window.confirm(confirmMsg)) return;
    try { await api(action, { id: Number(id) }); toast('操作成功。'); loadCards(); } catch (e) { toast(e.message, true); }
  }

  /* ---------- WALLET ---------- */
  let walletRequestId = 0, redemptionPending = false;
  function renderWallet() {
    const host = $('view-wallet');
    host.innerHTML = '<div class="page-head"><h1>余额与流水</h1><p>使用平台余额充值卡自助充值，一、二、三级代理均可使用；制卡与给下级充值会扣减余额</p></div>' +
      '<div class="grid cards-2" style="margin-bottom:18px"><div class="stat hero"><div class="k">当前余额</div><div class="v">¥<span id="wl-bal">' + esc(state.agent.balance) + '</span></div></div>' +
      '<div class="stat"><div class="k">近期流水记录</div><div class="v" id="wl-cnt">—</div></div></div>' +
      '<div class="panel"><div class="ph"><h3>充值卡充值</h3><p>输入平台提供的余额充值卡。每张卡只能使用一次，充值金额以卡内面额为准。</p></div><div class="pb">' +
      '<form id="wl-redeem-form" class="wallet-redeem" autocomplete="off"><div><label for="wl-code">余额充值卡</label><input id="wl-code" name="recharge_code" type="text" maxlength="96" placeholder="输入或粘贴余额充值卡" autocomplete="off" autocapitalize="characters" spellcheck="false" required></div><button class="btn primary" id="wl-redeem" type="submit">确认充值</button></form>' +
      '<p id="wl-result" class="wallet-result" role="status" aria-live="polite" hidden></p></div></div>' +
      '<div class="panel"><div class="ph wallet-heading"><h3>收支流水</h3><button class="btn ghost sm" id="wl-refresh" type="button">刷新余额与流水</button></div><div class="table-wrap"><table><thead><tr><th>时间</th><th>类型</th><th>说明</th><th class="right">金额</th><th class="right">余额</th></tr></thead><tbody id="wl-rows"><tr><td colspan="5" class="empty">加载中…</td></tr></tbody></table></div></div>';
    $('wl-redeem-form').addEventListener('submit', redeemBalanceCard);
    $('wl-refresh').addEventListener('click', loadWallet);
    updateRedemptionControls();
    if (redemptionPending) showRedemptionResult('正在处理充值，请等待结果，不要重复提交。');
    loadWallet();
  }
  function updateRedemptionControls() {
    if (!$('wl-redeem') || state.view !== 'wallet') return;
    $('wl-redeem').disabled = redemptionPending;
    $('wl-code').disabled = redemptionPending;
    $('wl-redeem').textContent = redemptionPending ? '正在充值…' : '确认充值';
    $('wl-redeem-form').setAttribute('aria-busy', redemptionPending ? 'true' : 'false');
  }
  function showRedemptionResult(message, error = false) {
    const result = $('wl-result');
    if (!result || state.view !== 'wallet') return;
    result.textContent = message; result.hidden = false;
    result.className = 'wallet-result' + (error ? ' error' : '');
    result.setAttribute('role', error ? 'alert' : 'status');
  }
  async function redeemBalanceCard(event) {
    event.preventDefault();
    if (redemptionPending) return;
    const input = $('wl-code'), code = input.value.trim(), agentId = state.agent.id;
    if (!code) { input.focus(); return; }
    redemptionPending = true; updateRedemptionControls();
    showRedemptionResult('正在验证充值卡，请勿重复提交。');
    try {
      const result = await api('ap_recharge_redeem', { code });
      if (!state.agent || state.agent.id !== agentId) return;
      state.agent.balance = result.balance;
      $('top-balance').textContent = result.balance;
      if (state.view === 'wallet' && $('wl-code')) $('wl-code').value = '';
      const message = '已充值 ¥' + result.amount + '，当前余额 ¥' + result.balance + '。';
      showRedemptionResult(message); toast(message);
      // A successful credit is final even if this following read fails. Never retry the redemption automatically.
      if (state.view === 'wallet') await loadWallet();
    } catch (error) {
      if (!state.agent || state.agent.id !== agentId) return;
      const message = error.message + (/网络|服务返回异常/.test(error.message) ? ' 请先刷新余额与流水确认是否到账，再决定是否重试。' : '');
      showRedemptionResult(message, true); toast(message, true);
    } finally { redemptionPending = false; updateRedemptionControls(); }
  }
  async function loadWallet() {
    const request = ++walletRequestId, agentId = state.agent?.id;
    const button = $('wl-refresh'); if (button) button.disabled = true;
    try {
      const data = await api('ap_wallet');
      if (request !== walletRequestId || state.view !== 'wallet' || !state.agent || state.agent.id !== agentId || !$('wl-rows')) return;
      $('wl-bal').textContent = data.balance;
      $('wl-cnt').textContent = data.logs.length + ' 条';
      $('top-balance').textContent = data.balance; state.agent.balance = data.balance;
      const rows = $('wl-rows');
      if (!data.logs.length) { rows.innerHTML = '<tr><td colspan="5" class="empty">暂无流水。</td></tr>'; return; }
      rows.innerHTML = data.logs.map((entry) => {
        const negative = String(entry.change).trim().startsWith('-');
        const label = entry.type === 'recharge_card' ? '充值卡充值' : entry.type_label;
        return '<tr><td class="hint">' + fmt(entry.created_at) + '</td><td><span class="badge ' + (negative ? 'mut' : 'ok') + '">' + esc(label) + '</span></td><td>' + esc(entry.detail) +
          '</td><td class="right" style="color:' + (negative ? '#b4231f' : '#0f9d58') + ';font-weight:600">' + esc(entry.change) + '</td><td class="right">¥' + esc(entry.balance_after) + '</td></tr>';
      }).join('');
    } catch (error) {
      if (request === walletRequestId && state.view === 'wallet' && $('wl-rows')) $('wl-rows').innerHTML = '<tr><td colspan="5" class="empty">流水刷新失败：' + esc(error.message) + '</td></tr>';
    } finally { if (request === walletRequestId && button?.isConnected) button.disabled = false; }
  }

  /* ---------- SUBS ---------- */
  function childPermissionMap(permissions) {
    const result = Object.create(null);
    if (!permissions || typeof permissions !== 'object') return result;
    if (Object.prototype.hasOwnProperty.call(permissions, 'app_durations')) {
      const map = permissions.app_durations;
      if (map && typeof map === 'object' && !Array.isArray(map)) {
        for (const [app, types] of Object.entries(map)) {
          if (/^[1-9][0-9]{1,17}$/.test(app) && Array.isArray(types)) result[app] = types.map(Number).filter((type) => Number.isInteger(type) && type >= 1 && type <= 7);
        }
      }
      return result;
    }
    // Only old stored permissions use the former application × duration format.
    const types = Array.isArray(permissions.durations) ? permissions.durations.map(Number).filter((type) => Number.isInteger(type) && type >= 1 && type <= 7) : [];
    for (const app of Array.isArray(permissions.apps) ? permissions.apps : []) {
      if (/^[1-9][0-9]{1,17}$/.test(String(app))) result[String(app)] = [...types];
    }
    return result;
  }
  function pricingCents(value) {
    if (!/^(0|[1-9][0-9]{0,9})(?:\.[0-9]{1,2})?$/.test(value)) throw new Error('价格最多保留两位小数。');
    const [whole, fraction = ''] = value.split('.');
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (!Number.isSafeInteger(cents) || cents > 10000000) throw new Error('下级价格须在 0–100000 元之间。');
    return cents;
  }
  function pricingMoney(cents) { return Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0'); }
  function makePriceControl(appId, duration, value = '', effective = null) {
    const box = document.createElement('div'); box.className = 'child-price-control';
    const cost = document.createElement('div'); cost.className = 'hint';
    cost.textContent = duration.price == null ? '我的拿卡价：未定价' : '我的拿卡价 ¥' + duration.price + ' / 张';
    const label = document.createElement('label'); label.textContent = '下级拿卡价（元 / 张）';
    const input = document.createElement('input'); input.type = 'text'; input.inputMode = 'decimal'; input.maxLength = 14;
    input.className = 'cp-price'; input.dataset.app = appId; input.dataset.type = String(duration.type);
    input.dataset.floor = duration.price == null ? '' : duration.price;
    input.setAttribute('aria-label', duration.label + '下级拿卡价');
    input.placeholder = duration.price == null ? '请先联系上级定价' : '留空继承 ¥' + duration.price;
    input.value = value == null ? '' : value; input.disabled = duration.price == null;
    const hint = document.createElement('div'); hint.className = 'hint price-preview'; hint.setAttribute('aria-live', 'polite');
    function preview() {
      input.setCustomValidity(''); hint.classList.remove('price-error');
      if (duration.price == null) { hint.textContent = '上级未定价，暂不能设置加价。'; return; }
      try {
        const floor = pricingCents(duration.price), raw = input.value.trim();
        const actual = raw === '' ? floor : pricingCents(raw);
        if (actual < floor) throw new Error('最低 ¥' + duration.price + '，不能低于我的拿卡价。');
        hint.textContent = raw === '' ? '不加价，随上级价格同步' : '每张加价 ¥' + pricingMoney(actual - floor);
      } catch (error) { hint.textContent = error.message; hint.classList.add('price-error'); input.setCustomValidity(error.message); }
    }
    input.addEventListener('input', preview); label.append(input); box.append(cost, label, hint);
    if (effective != null) { const now = document.createElement('div'); now.className = 'hint'; now.textContent = '当前生效价 ¥' + effective + ' / 张'; box.append(now); }
    preview(); return box;
  }
  function readChildPrices(container, onlySelected = false) {
    const selected = new Set(Array.from(container.querySelectorAll('input[data-permission-app]:checked'), (input) => input.dataset.permissionApp + ':' + input.dataset.permissionType));
    const prices = [];
    for (const input of container.querySelectorAll('.cp-price')) {
      if (input.disabled || (onlySelected && !selected.has(input.dataset.app + ':' + input.dataset.type))) continue;
      const raw = input.value.trim();
      try {
        if (raw !== '') {
          const amount = pricingCents(raw), floor = pricingCents(input.dataset.floor);
          if (amount < floor) throw new Error('下级价格不能低于我的拿卡价 ¥' + input.dataset.floor + '。');
        }
      } catch (error) { input.setCustomValidity(error.message); input.reportValidity(); input.focus(); throw error; }
      prices.push({ app_id: input.dataset.app, type: Number(input.dataset.type), price: raw });
    }
    if (prices.length > 500) throw new Error('每次最多保存 500 项定价，请减少选择的卡种。');
    return prices;
  }
  function renderChildPermissions(container, permissions = {}, pricing = false) {
    const selected = childPermissionMap(permissions);
    container.replaceChildren();
    let count = 0;
    for (const application of state.agent.sellable || []) {
      const appId = String(application.app_id);
      if (!/^[1-9][0-9]{1,17}$/.test(appId)) continue;
      const types = new Map();
      for (const duration of application.durations || []) {
        const type = Number(duration.type);
        if (Number.isInteger(type) && type >= 1 && type <= 7) types.set(type, duration.label || AGENT_DUR_MAP[type]);
      }
      if (!types.size) continue;
      const field = document.createElement('fieldset'); field.className = 'permission-app';
      const legend = document.createElement('legend'); legend.textContent = application.name; field.append(legend);
      const group = document.createElement('div'); group.className = pricing ? 'permission-price-grid' : 'permission-options';
      for (const [type, label] of types) {
        const option = document.createElement('label'); option.className = 'permission-choice';
        const input = document.createElement('input'); input.type = 'checkbox'; input.dataset.permissionApp = appId; input.dataset.permissionType = String(type);
        input.checked = (selected[appId] || []).includes(type);
        const text = document.createElement('span'); text.textContent = label;
        option.append(input, text);
        if (pricing) {
          const item = document.createElement('div'); item.className = 'permission-price-item';
          const duration = application.durations.find((entry) => Number(entry.type) === type);
          const control = makePriceControl(appId, duration);
          const priceInput = control.querySelector('input');
          function updateSelection() { priceInput.disabled = !input.checked || duration.price == null; item.classList.toggle('selected', input.checked); }
          input.addEventListener('change', updateSelection); updateSelection();
          item.append(option, control); group.append(item);
        } else group.append(option);
      }
      field.append(group); container.append(field); count++;
    }
    if (!count) { const empty = document.createElement('p'); empty.className = 'hint'; empty.textContent = '你当前没有可下放的制卡权限。下级仍可使用自己的余额充值功能。'; container.append(empty); }
  }
  function readChildPermissions(container, prefix) {
    const appDurations = Object.create(null);
    container.querySelectorAll('input[data-permission-app][data-permission-type]:checked').forEach((input) => {
      const appId = input.dataset.permissionApp, type = Number(input.dataset.permissionType);
      if (!/^[1-9][0-9]{1,17}$/.test(appId) || !Number.isInteger(type) || type < 1 || type > 7) return;
      (appDurations[appId] ||= []).push(type);
    });
    const raw = $(prefix + '-max').value.trim(), limit = Number(raw), ownLimit = Number(state.agent.permissions.max_batch) || 0;
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(limit) || limit < 0 || limit > 5000 || (ownLimit > 0 && (limit === 0 || limit > ownLimit))) {
      throw new Error(ownLimit > 0 ? '下级单次制卡上限须为 1–' + ownLimit + '，不能填写 0（不限）。' : '单次制卡上限须为 0–5000 的整数，0 表示不限。');
    }
    return {
      app_durations: appDurations,
      can_delete: $(prefix + '-delete')?.checked && state.agent.permissions.can_delete ? 1 : 0,
      can_unbind: $(prefix + '-unbind')?.checked && state.agent.permissions.can_unbind ? 1 : 0,
      max_batch: limit
    };
  }
  function childExtraPermissions(prefix, selected = {}) {
    const own = state.agent.permissions, ownLimit = Number(own.max_batch) || 0;
    const selectedLimit = Number(selected.max_batch) || 0;
    const limit = ownLimit > 0 && (selectedLimit === 0 || selectedLimit > ownLimit) ? ownLimit : selectedLimit;
    return '<div class="row" style="margin-top:14px"><div><label>其他权限</label><div class="permission-options">' +
      (own.can_delete ? '<label class="permission-choice"><input type="checkbox" id="' + prefix + '-delete"' + (selected.can_delete ? ' checked' : '') + '><span>允许删除卡</span></label>' : '') +
      (own.can_unbind ? '<label class="permission-choice"><input type="checkbox" id="' + prefix + '-unbind"' + (selected.can_unbind ? ' checked' : '') + '><span>允许解绑设备</span></label>' : '') +
      (!own.can_delete && !own.can_unbind ? '<span class="hint">你没有可下放的附加权限</span>' : '') + '</div></div>' +
      '<div><label for="' + prefix + '-max">单次制卡上限' + (ownLimit > 0 ? '（1–' + ownLimit + ' 张）' : '（0=不限）') + '</label><input id="' + prefix + '-max" type="number" min="' + (ownLimit > 0 ? 1 : 0) + '" max="' + (ownLimit || 5000) + '" step="1" value="' + limit + '"></div></div>';
  }
  async function renderSubs() {
    pricingRequestId++;
    const host = $('view-subs'), request = ++subsRenderId;
    host.innerHTML = '<div class="page-head"><h1>发展下级</h1></div><div class="panel"><div class="empty">正在读取可下放的权限…</div></div>';
    let a;
    try { a = await refreshAgent(); }
    catch (error) {
      if (request === subsRenderId && state.view === 'subs') host.innerHTML = '<div class="panel"><div class="empty">' + esc(error.message) + '</div></div>';
      return;
    }
    if (request !== subsRenderId || state.view !== 'subs') return;
    if (!a.can_develop) { host.innerHTML = '<div class="page-head"><h1>发展下级</h1></div><div class="panel"><div class="empty">三级代理不能发展下级。</div></div>'; return; }
    const levelNames = { 2: '二级', 3: '三级' };
    let levelOpts = '';
    for (let L = a.level + 1; L <= 3; L++) levelOpts += '<option value="' + L + '">' + (levelNames[L] || (L + '级')) + '</option>';
    host.innerHTML =
      '<div class="page-head"><h1>发展下级</h1><p>创建下级代理；下级等级必须比你低、权限不超过你，给下级充值从你的余额扣减</p></div>' +
      (a.level === 1 ? '<div class="panel"><div class="ph"><h3>下级统计</h3><p>你名下全部下级（含二、三级）的制作 / 激活，可查看日志、冻结其卡密</p></div><div class="table-wrap"><table><thead><tr><th>账号</th><th>等级</th><th>上级</th><th>余额</th><th class="right">制作</th><th class="right">激活</th><th class="right">操作</th></tr></thead><tbody id="dl-rows"><tr><td colspan="7" class="empty">加载中…</td></tr></tbody></table></div></div>' : '') +
      '<div id="sb-inline"></div>' +
      '<div class="panel"><div class="ph"><h3>新建下级代理</h3></div><div class="pb">' +
      '<div class="row"><div><label>账号</label><input id="sb-user" maxlength="64" placeholder="3-64位 字母/数字/下划线"></div><div><label>密码</label><input id="sb-pass" type="password" maxlength="72" placeholder="6-72位"></div></div>' +
      '<div class="row" style="margin-top:14px"><div><label>下级等级</label><select id="sb-level">' + levelOpts + '</select></div><div></div></div>' +
      '<div style="margin-top:14px"><label>按应用分配制卡权限</label><p class="hint">勾选卡种后可直接设置下级拿卡价。最低为你的拿卡价；留空不加价，随上级价格同步。</p><div id="sb-permissions" class="permission-matrix"></div></div>' +
      childExtraPermissions('sb') +
      '<div style="margin-top:16px"><button class="btn primary" id="sb-create">创建下级</button></div>' +
      '</div></div>' +
      '<div class="panel"><div class="ph"><h3>我的下级</h3></div><div class="table-wrap"><table><thead><tr><th>账号</th><th>等级</th><th>余额</th><th>可制卡应用</th><th>状态</th><th class="right">操作</th></tr></thead><tbody id="sb-rows"><tr><td colspan="6" class="empty">加载中…</td></tr></tbody></table></div></div>';
    renderChildPermissions($('sb-permissions'), {}, true);
    $('sb-create').addEventListener('click', createSub);
    loadSubs();
    if (a.level === 1) loadDownline();
  }
  async function loadDownline() {
    const tb = $('dl-rows'); if (!tb) return;
    try {
      const d = await api('ap_downline');
      if (!d.subs.length) { tb.innerHTML = '<tr><td colspan="7" class="empty">还没有下级代理。</td></tr>'; return; }
      tb.innerHTML = d.subs.map((s) => '<tr><td>' + esc(s.username) + '</td><td>' + s.level + ' 级</td><td>' + esc(s.parent_name) + '</td><td>¥' + esc(s.balance) +
        '</td><td class="right">' + s.made + '</td><td class="right">' + s.activated + '</td><td class="right">' +
        '<button class="btn soft sm" data-log="' + s.id + '" data-nm="' + esc(s.username) + '">日志</button> <button class="btn danger sm" data-frz="' + s.id + '" data-nm="' + esc(s.username) + '">冻结</button></td></tr>').join('');
      tb.querySelectorAll('[data-log]').forEach((b) => b.addEventListener('click', () => openSubLog(Number(b.dataset.log), b.dataset.nm)));
      tb.querySelectorAll('[data-frz]').forEach((b) => b.addEventListener('click', async () => {
        if (!window.confirm('冻结「' + b.dataset.nm + '」制作的全部卡密？客户端将无法验证，可再解冻。')) return;
        try { const r = await api('ap_freeze_sub', { sub_id: Number(b.dataset.frz), freeze: true }); toast('已冻结 ' + r.frozen + ' 张（如需解冻点下方"解冻"）。'); openUnfreeze(Number(b.dataset.frz), b.dataset.nm); } catch (e) { toast(e.message, true); }
      }));
    } catch (e) { tb.innerHTML = '<tr><td colspan="7" class="empty">' + esc(e.message) + '</td></tr>'; }
  }
  async function openUnfreeze(subId, nm) {
    const box = $('sb-inline'); if (!box) return;
    box.innerHTML = '<div class="panel"><div class="pb" style="display:flex;align-items:center;gap:12px;justify-content:space-between"><span>已冻结「' + esc(nm) + '」的卡密。</span><button class="btn soft sm" id="sb-unfrz">解冻</button></div></div>';
    $('sb-unfrz').addEventListener('click', async () => {
      try { const r = await api('ap_freeze_sub', { sub_id: subId, freeze: false }); toast('已解冻 ' + r.unfrozen + ' 张。'); box.innerHTML = ''; } catch (e) { toast(e.message, true); }
    });
  }
  async function openSubLog(subId, nm) {
    const box = $('sb-inline'); if (!box) return;
    box.innerHTML = '<div class="panel"><div class="ph"><h3>下级日志：' + esc(nm) + '</h3></div><div class="table-wrap"><table><thead><tr><th>时间</th><th>类型</th><th>说明</th><th class="right">金额</th><th class="right">余额后</th></tr></thead><tbody id="sl-rows"><tr><td colspan="5" class="empty">加载中…</td></tr></tbody></table></div></div>';
    box.scrollIntoView({ block: 'nearest' });
    try {
      const d = await api('ap_sub_log&sub_id=' + subId);
      const tb = $('sl-rows');
      if (!d.logs.length) { tb.innerHTML = '<tr><td colspan="5" class="empty">暂无日志。</td></tr>'; return; }
      tb.innerHTML = d.logs.map((l) => { const neg = String(l.change).trim().startsWith('-');
        return '<tr><td class="hint">' + fmt(l.created_at) + '</td><td>' + esc(l.type_label) + '</td><td>' + esc(l.detail) + '</td><td class="right" style="color:' + (neg ? '#b4231f' : '#0f9d58') + '">' + esc(l.change) + '</td><td class="right">¥' + esc(l.balance_after) + '</td></tr>'; }).join('');
    } catch (e) { $('sl-rows').innerHTML = '<tr><td colspan="5" class="empty">' + esc(e.message) + '</td></tr>'; }
  }
  async function openChildPricing(subId, nm) {
    const box = $('sb-inline'), request = ++pricingRequestId; if (!box) return;
    box.innerHTML = '<div class="panel"><div class="ph"><h3>给「' + esc(nm) + '」定价</h3><p>最低为你的拿卡价。留空不加价；上级涨价后，低于新底价的旧报价按新底价生效。</p></div><div class="pb" id="cp-body"><div class="hint">加载中…</div></div></div>';
    box.scrollIntoView({ block: 'nearest' });
    let data;
    try { data = await api('ap_child_prices&sub_id=' + subId); }
    catch (error) { if (request === pricingRequestId && $('cp-body')) $('cp-body').textContent = error.message; return; }
    if (request !== pricingRequestId || state.view !== 'subs' || !box.isConnected) return;
    const body = $('cp-body'); body.replaceChildren();
    if (!data.items.length) { body.textContent = '该下级没有可定价的应用 / 卡种。'; return; }
    data.items.forEach((application) => {
      const field = document.createElement('fieldset'); field.className = 'permission-app';
      const legend = document.createElement('legend'); legend.textContent = application.name;
      const grid = document.createElement('div'); grid.className = 'permission-price-grid';
      for (const duration of application.durations) {
        const item = document.createElement('div'); item.className = 'permission-price-item selected';
        const heading = document.createElement('strong'); heading.textContent = duration.label;
        item.append(heading, makePriceControl(String(application.app_id), { type: duration.type, label: duration.label, price: duration.my_cost }, duration.child_price, duration.effective_price));
        grid.append(item);
      }
      field.append(legend, grid); body.append(field);
    });
    const actions = document.createElement('div'); actions.className = 'pricing-actions';
    const save = document.createElement('button'); save.className = 'btn primary'; save.textContent = '保存全部定价';
    const close = document.createElement('button'); close.className = 'btn soft'; close.textContent = '关闭';
    close.addEventListener('click', () => { pricingRequestId++; box.replaceChildren(); });
    save.addEventListener('click', async () => {
      let prices;
      try { prices = readChildPrices(body); } catch (error) { toast(error.message, true); return; }
      if (!prices.length) { toast('当前没有可保存的定价，请先联系上级设置拿卡价。', true); return; }
      save.disabled = true; close.disabled = true;
      try {
        const result = await api('ap_set_child_price', { sub_id: subId, prices });
        toast('已保存 ' + result.saved + ' 项定价，下级下次制卡立即按新价格扣费。');
        if (request === pricingRequestId && state.view === 'subs') openChildPricing(subId, nm);
      } catch (error) { toast(error.message, true); }
      finally { if (save.isConnected) { save.disabled = false; close.disabled = false; } }
    });
    actions.append(save, close); body.append(actions);
  }
  async function createSub() {
    const btn = $('sb-create'); btn.disabled = true;
    try {
      const permissions = readChildPermissions($('sb-permissions'), 'sb');
      await api('ap_sub_create', {
        username: $('sb-user').value.trim(), password: $('sb-pass').value, level: Number($('sb-level').value) || (state.agent.level + 1),
        permissions, prices: readChildPrices($('sb-permissions'), true), note: ''
      });
      toast('下级已创建，拿卡价格已同步设置。'); $('sb-user').value = ''; $('sb-pass').value = '';
      renderChildPermissions($('sb-permissions'), {}, true);
      for (const id of ['sb-delete', 'sb-unbind']) if ($(id)) $(id).checked = false;
      loadSubs();
      if (state.agent.level === 1) loadDownline();
    } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
  }
  function subPermissionSummary(sub) {
    const permissions = childPermissionMap(sub.effective_permissions || sub.permissions);
    const names = new Map((state.agent.sellable || []).map((application) => [String(application.app_id), application.name]));
    const lines = Object.entries(permissions).filter(([, types]) => types.length).map(([appId, types]) => {
      return '<div>' + esc(names.get(appId) || ('应用 ' + appId)) + '<span class="hint"> · ' + types.map((type) => esc(AGENT_DUR_MAP[type])).join(' / ') + '</span></div>';
    });
    return lines.length ? lines.join('') : '<span class="hint">暂无有效制卡权限</span>';
  }
  async function openSubPermissions(sub) {
    pricingRequestId++;
    try { await refreshAgent(); } catch (error) { toast(error.message, true); return; }
    const box = $('sb-inline'); if (!box || state.view !== 'subs') return;
    box.innerHTML = '<div class="panel"><div class="ph"><h3>编辑下级权限：' + esc(sub.username) + '</h3><p>逐个应用选择允许制作的卡种，保存后仅保留这里勾选的权限；范围不得超过你当前的权限。</p></div><div class="pb">' +
      '<div id="se-permissions" class="permission-matrix"></div>' + childExtraPermissions('se', sub.permissions || {}) +
      '<div style="display:flex;gap:10px;margin-top:16px"><button class="btn primary" id="se-save" type="button">保存权限</button><button class="btn soft" id="se-close" type="button">取消</button></div></div></div>';
    renderChildPermissions($('se-permissions'), sub.permissions || {});
    box.scrollIntoView({ block: 'nearest' });
    let pending = false;
    $('se-close').addEventListener('click', () => { if (!pending) box.replaceChildren(); });
    $('se-save').addEventListener('click', async () => {
      if (pending) return;
      const save = $('se-save'), close = $('se-close');
      try {
        const permissions = readChildPermissions($('se-permissions'), 'se');
        pending = true; save.disabled = true; close.disabled = true;
        await api('ap_sub_change', { sub_id: sub.id, permissions });
        toast('下级制卡权限已更新。');
        if (save.isConnected) box.replaceChildren();
        loadSubs();
      } catch (error) { toast(error.message, true); }
      finally { pending = false; if (save.isConnected) { save.disabled = false; close.disabled = false; } }
    });
  }
  async function loadSubs() {
    const tb = $('sb-rows');
    try {
      const d = await api('ap_subs');
      if (tb !== $('sb-rows') || state.view !== 'subs') return;
      if (!d.subs.length) { tb.innerHTML = '<tr><td colspan="6" class="empty">还没有下级代理。</td></tr>'; return; }
      tb.innerHTML = d.subs.map((s) => '<tr><td>' + esc(s.username) + '</td><td>' + s.level + ' 级</td><td>¥' + esc(s.balance) +
        '</td><td class="permission-summary">' + subPermissionSummary(s) + '</td><td>' + (s.enabled ? '<span class="badge ok">正常</span>' : '<span class="badge dng">已停用</span>') +
        '</td><td class="right"><button class="btn soft sm" data-permissions="' + s.id + '">编辑权限</button> <button class="btn soft sm" data-price="' + s.id + '" data-nm="' + esc(s.username) + '">定价</button> <button class="btn soft sm" data-rc="' + s.id + '" data-nm="' + esc(s.username) + '">充值</button> <button class="btn soft sm" data-pw="' + s.id + '" data-nm="' + esc(s.username) + '">改密</button> <button class="btn ' + (s.enabled ? 'danger' : 'soft') + ' sm" data-tog="' + s.id + '" data-en="' + s.enabled + '">' + (s.enabled ? '停用' : '启用') + '</button></td></tr>').join('');
      tb.querySelectorAll('[data-permissions]').forEach((button) => button.addEventListener('click', () => {
        const sub = d.subs.find((entry) => String(entry.id) === button.dataset.permissions);
        if (sub) openSubPermissions(sub);
      }));
      tb.querySelectorAll('[data-price]').forEach((b) => b.addEventListener('click', () => openChildPricing(Number(b.dataset.price), b.dataset.nm)));
      tb.querySelectorAll('[data-rc]').forEach((b) => b.addEventListener('click', async () => {
        const v = window.prompt('给下级「' + b.dataset.nm + '」充值金额（元，从你的余额扣减）：', '10');
        if (v === null) return;
        try { const r = await api('ap_sub_recharge', { sub_id: Number(b.dataset.rc), amount: v }); toast('已充值，你的余额 ¥' + r.balance); state.agent.balance = r.balance; $('top-balance').textContent = r.balance; loadSubs(); } catch (e) { toast(e.message, true); }
      }));
      tb.querySelectorAll('[data-pw]').forEach((b) => b.addEventListener('click', async () => {
        const v = window.prompt('给下级「' + b.dataset.nm + '」设置新密码（6-72位）：'); if (!v) return;
        try { await api('ap_sub_change', { sub_id: Number(b.dataset.pw), password: v }); toast('密码已修改。'); } catch (e) { toast(e.message, true); }
      }));
      tb.querySelectorAll('[data-tog]').forEach((b) => b.addEventListener('click', async () => {
        try { await api('ap_sub_change', { sub_id: Number(b.dataset.tog), enabled: b.dataset.en === '1' ? 0 : 1 }); toast('已更新。'); loadSubs(); } catch (e) { toast(e.message, true); }
      }));
    } catch (e) { tb.innerHTML = '<tr><td colspan="6" class="empty">' + esc(e.message) + '</td></tr>'; }
  }

  /* ---------- sidebar (mobile) ---------- */
  function closeSidebar() { $('sidebar').classList.remove('open'); $('scrim').classList.remove('show'); }
  $('mobtoggle').addEventListener('click', () => { $('sidebar').classList.toggle('open'); $('scrim').classList.toggle('show'); });
  $('scrim').addEventListener('click', closeSidebar);

  /* ---------- events ---------- */
  document.querySelectorAll('#nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
  $('logout').addEventListener('click', async () => { try { const d = await api('ap_logout', {}); state.csrf = d.csrf; } catch (e) {} state.agent = null; showLogin(); });
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('lg-btn'); btn.disabled = true;
    try {
      const d = await api('ap_login', { username: $('lg-user').value.trim(), password: $('lg-pass').value });
      state.csrf = d.csrf; enterApp(d.agent);
      $('lg-pass').value = '';
    } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
  });

  boot();
})();
