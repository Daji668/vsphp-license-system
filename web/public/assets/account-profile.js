'use strict';
(() => {
  const start = () => {
    const old = document.querySelector('.sidebar-user .avatar');
    if (!old) return;
    const button = document.createElement('button'); button.type = 'button'; button.className = old.className + ' account-avatar-button'; button.title = '更换当前账号头像'; button.textContent = old.textContent; old.replaceWith(button);
    const dialog = document.createElement('dialog'); dialog.className = 'account-profile-dialog';
    dialog.innerHTML = '<form method="dialog"><h2>账号头像</h2><p>与 App 共用同一账号头像。</p><input type="file" accept="image/jpeg,image/png,image/webp"><p class="account-profile-error" role="status"></p><div class="account-profile-actions"><button type="button" data-clear>移除头像</button><button value="close">关闭</button></div></form>';
    document.body.append(dialog);
    const error = dialog.querySelector('[role=status]'); const picker = dialog.querySelector('input');
    const request = async (action, body) => {
      let csrf = '';
      if (body !== undefined) { const s = await fetch('api.php?action=session', { credentials: 'same-origin', cache: 'no-store' }).then(r => r.json()); if (!s.ok || !s.data.authenticated) throw new Error('请先登录管理后台。'); csrf = s.data.csrf; }
      const response = await fetch('api.php?action=' + action, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: body === undefined ? undefined : JSON.stringify(body) });
      const value = await response.json(); if (!value.ok) throw new Error(value.error?.message || '头像请求失败。'); return value.data;
    };
    const render = profile => { button.replaceChildren(); if (profile.avatar_jpeg) { const img = document.createElement('img'); img.alt = '当前账号头像'; img.src = 'data:image/jpeg;base64,' + profile.avatar_jpeg; button.append(img); } else button.textContent = (profile.username || '管').slice(0, 1); };
    button.addEventListener('click', async () => { error.textContent = ''; dialog.showModal(); try { render(await request('account_profile')); } catch (e) { error.textContent = e.message; } });
    dialog.querySelector('[data-clear]').addEventListener('click', async () => { try { render(await request('account_profile_save', { avatar_jpeg: null })); error.textContent = '头像已移除。'; } catch (e) { error.textContent = e.message; } });
    picker.addEventListener('change', async () => {
      const file = picker.files?.[0]; if (!file) return; picker.disabled = true; error.textContent = '正在处理头像…';
      try {
        if (file.size > 10 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('请选择不超过 10 MiB 的 JPEG、PNG 或 WebP 图片。');
        const image = await createImageBitmap(file); const side = Math.min(image.width, image.height); const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 256;
        const context = canvas.getContext('2d'); context.fillStyle = '#ffffff'; context.fillRect(0, 0, 256, 256); context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 256, 256); image.close();
        const encoded = canvas.toDataURL('image/jpeg', 0.88).split(',')[1]; if (encoded.length > 174764) throw new Error('头像处理后过大，请选择更简单的图片。');
        render(await request('account_profile_save', { avatar_jpeg: encoded })); error.textContent = '头像已保存，App 刷新账号页面即可同步。';
      } catch (e) { error.textContent = e.message || '头像处理失败。'; } finally { picker.disabled = false; picker.value = ''; }
    });
    const shell = document.getElementById('admin-shell'); let loading = false;
    const load = async () => { if (loading || !shell || shell.hidden) return; loading = true; try { render(await request('account_profile')); } catch (_) {} finally { loading = false; } };
    if (shell) new MutationObserver(load).observe(shell, { attributes: true, attributeFilter: ['hidden'] });
    load();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
