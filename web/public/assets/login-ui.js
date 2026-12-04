'use strict';
// Presentation only: authentication and server entitlement stay in the existing PHP flow.
document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('login-form');
  if (!form) return;
  form.querySelectorAll('[data-password-target]').forEach(button => {
    button.addEventListener('click', () => {
      const field = document.getElementById(button.dataset.passwordTarget);
      if (!field || field.disabled) return;
      const reveal = field.type === 'password';
      field.type = reveal ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(reveal));
      button.setAttribute('aria-label', `${reveal ? '隐藏' : '显示'}${field.id === 'login-second' ? '二级密码' : '登录密码'}`);
    });
  });
  const caps = document.getElementById('lc-caps');
  const password = document.getElementById('login-password');
  if (password && caps) {
    const update = event => { caps.hidden = !event.getModifierState || !event.getModifierState('CapsLock'); };
    password.addEventListener('keydown', update);
    password.addEventListener('keyup', update);
    password.addEventListener('blur', () => { caps.hidden = true; });
  }
  const error = document.getElementById('login-error');
  const secondary = document.getElementById('lc-secondary');
  if (error && secondary) {
    new MutationObserver(() => {
      if (!error.hidden && /二级密码/.test(error.textContent)) secondary.open = true;
    }).observe(error, {childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  }
});
