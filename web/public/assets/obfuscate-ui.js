(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const encoder = new TextEncoder();
  let files = [], output = null, running = false, revision = 0, outputRevision = -1;

  function note(text, error = false) {
    const element = $('obfuscate-status');
    element.textContent = text;
    element.className = error ? 'inline-message error' : 'field-hint';
  }
  function invalidateOutput() {
    revision += 1;
    output = null;
    outputRevision = -1;
    $('obfuscate-download').disabled = true;
    $('obfuscate-report-wrap').hidden = true;
  }
  function list() {
    const host = $('obfuscate-files');
    host.replaceChildren();
    files.forEach((file, index) => {
      const row = document.createElement('div');
      row.className = 'form-row';
      const name = document.createElement('span');
      name.textContent = file.name + ' · ' + encoder.encode(file.content).length.toLocaleString() + ' 字节';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'button small secondary';
      remove.textContent = '移除';
      remove.onclick = () => { files.splice(index, 1); invalidateOutput(); list(); };
      row.append(name, remove);
      host.append(row);
    });
    $('obfuscate-download').disabled = !output || outputRevision !== revision;
  }
  async function add(input) {
    try {
      const incoming = Array.from(input).filter((file) => /\.(?:m|mm|swift|c|h|cc|cpp|cxx|hpp)$/i.test(String(file.webkitRelativePath || file.name || '')));
      if (!incoming.length) return;
      if (files.length + incoming.length > 64) throw new Error('一次最多 64 个文件。');
      const names = new Set(files.map((file) => file.name.toLocaleLowerCase('en-US'))), pending = [];
      for (const file of incoming) {
        const name = String(file.webkitRelativePath || file.name).replace(/\\/g, '/');
        if (file.size > 15 * 1024 * 1024) throw new Error(name + ' 超过 15 MiB。');
        const key = name.toLocaleLowerCase('en-US');
        if (names.has(key)) throw new Error('存在重复路径：' + name + '。');
        const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        if (encoder.encode(content).length > 15 * 1024 * 1024) throw new Error(name + ' 超过 15 MiB。');
        pending.push({ name, content });
        names.add(key);
      }
      if (files.length + pending.length > 64) throw new Error('一次最多 64 个文件；其他导入已完成，请减少本批文件。');
      const currentNames = new Set(files.map((file) => file.name.toLocaleLowerCase('en-US')));
      for (const file of pending) {
        const key = file.name.toLocaleLowerCase('en-US');
        if (currentNames.has(key)) throw new Error('存在重复路径：' + file.name + '。其他导入已完成，未覆盖原文件。');
        currentNames.add(key);
      }
      if ([...files, ...pending].reduce((size, file) => size + encoder.encode(file.content).length, 0) > 15 * 1024 * 1024) throw new Error('文件总大小不能超过 15 MiB。');
      files = [...files, ...pending];
      invalidateOutput();
      list();
      note('已加载 ' + files.length + ' 个文件；生成时将由加密中央私有引擎处理。');
    } catch (error) { note(error.message, true); }
  }

  function zip(entries) {
    const table = Uint32Array.from({ length: 256 }, (_, number) => {
      for (let index = 0; index < 8; index += 1) number = number & 1 ? 0xedb88320 ^ (number >>> 1) : number >>> 1;
      return number >>> 0;
    });
    const local = [], central = [];
    let offset = 0, size = 0;
    for (const [name, text] of entries) {
      const path = encoder.encode(name), bytes = encoder.encode(text);
      let crc = 0xffffffff;
      for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
      crc = (crc ^ 0xffffffff) >>> 0;
      const head = new Uint8Array(30 + path.length), view = new DataView(head.buffer);
      view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true); view.setUint16(6, 0x800, true); view.setUint32(14, crc, true); view.setUint32(18, bytes.length, true); view.setUint32(22, bytes.length, true); view.setUint16(26, path.length, true); head.set(path, 30); local.push(head, bytes);
      const directory = new Uint8Array(46 + path.length), entry = new DataView(directory.buffer);
      entry.setUint32(0, 0x02014b50, true); entry.setUint16(4, 20, true); entry.setUint16(6, 20, true); entry.setUint16(8, 0x800, true); entry.setUint32(16, crc, true); entry.setUint32(20, bytes.length, true); entry.setUint32(24, bytes.length, true); entry.setUint16(28, path.length, true); entry.setUint32(42, offset, true); directory.set(path, 46); central.push(directory); offset += head.length + bytes.length; size += directory.length;
    }
    const end = new Uint8Array(22), footer = new DataView(end.buffer);
    footer.setUint32(0, 0x06054b50, true); footer.setUint16(8, entries.length, true); footer.setUint16(10, entries.length, true); footer.setUint32(12, size, true); footer.setUint32(16, offset, true);
    return new Blob([...local, ...central, end], { type: 'application/zip' });
  }

  function centralBatch(snapshot) {
    const aliases = snapshot.map((file, index) => ({
      alias: 'Source' + String(index + 1).padStart(4, '0') + '.' + String(file.name).split('.').pop().toLowerCase(),
      name: file.name,
      content: file.content
    }));
    return {
      payload: { v: 1, sdk_version: '40600', files: aliases.map((file) => ({ name: file.alias, content: file.content })) },
      names: new Map(aliases.map((file) => [file.alias, file.name]))
    };
  }
  function restoreCentralResult(result, names, expectedCount) {
    if (!result || !Array.isArray(result.files) || !result.report || result.report.engine !== 'obfuscation') throw new Error('中央混淆引擎结果不完整。');
    const remaining = new Set(names.keys());
    const restored = result.files.map((file) => {
      const original = names.get(file.name);
      if (!original || !remaining.delete(file.name) || typeof file.content !== 'string') throw new Error('中央引擎返回了未知或重复文件。');
      return { ...file, name: original };
    });
    if (remaining.size || restored.length !== expectedCount) throw new Error('中央引擎未返回全部源码文件。');
    const reportFiles = Array.isArray(result.report.files) ? result.report.files.map((file) => ({ ...file, name: names.get(file.name) || file.name })) : [];
    return { files: restored, report: { ...result.report, files: reportFiles } };
  }

  async function generate() {
    if (running) return;
    running = true;
    const generationRevision = revision;
    output = null; outputRevision = -1;
    $('obfuscate-download').disabled = true; $('obfuscate-report-wrap').hidden = true; $('obfuscate-generate').disabled = true;
    try {
      if (typeof window.RootEntitlementAuthorize !== 'function') throw new Error('功能授权检查未加载，请刷新页面。');
      await window.RootEntitlementAuthorize('obfuscation');
      if (!window.RootCentralEngine || typeof window.RootCentralEngine.run !== 'function') throw new Error('中央引擎连接未加载，请刷新页面。');
      let selected = files;
      if (!selected.length) {
        const name = $('obfuscate-name').value.trim() || 'Feature.m', content = $('obfuscate-input').value;
        if (!content.trim()) throw new Error('请拖入源码文件，或粘贴代码。');
        if (!/^[^\\/\x00-\x1f\x7f]{1,160}\.(?:m|mm|swift|c|h|cc|cpp|cxx|hpp)$/i.test(name)) throw new Error('文件名需保留受支持的源码后缀，且不能包含路径。');
        selected = [{ name, content }];
      }
      const snapshot = selected.map((file) => ({ name: file.name, content: file.content }));
      const snapshotBytes = snapshot.map((file) => encoder.encode(file.content).length);
      if (snapshotBytes.some((size) => size > 15 * 1024 * 1024)
          || snapshotBytes.reduce((total, size) => total + size, 0) > 15 * 1024 * 1024) {
        throw new Error('单个文件和本次源码总量均不能超过 15 MiB。');
      }
      const headers = snapshot.filter((file) => /\.(?:h|hpp)$/i.test(file.name));
      const implementations = snapshot.filter((file) => !/\.(?:h|hpp)$/i.test(file.name));
      if (!implementations.length) throw new Error('请至少加入一个 .m / .mm / .c / .cpp / .swift 实现文件；头文件只作声明上下文。');
      const renameSymbols = $('obfuscate-symbols').checked && !headers.length;
      const directCalls = $('obfuscate-direct').checked && !headers.length;
      const batch = centralBatch(snapshot);
      const central = await window.RootCentralEngine.run('obfuscation', batch.payload, { obfuscation: { runtimeChecks: $('obfuscate-checks').checked, renameSymbols, directCalls } }, (status) => {
        note(status === 'queued' ? '中央引擎任务已排队，正在等待安全处理…' : '中央引擎正在处理源码，请勿关闭页面…');
      });
      const generated = restoreCentralResult(central, batch.names, snapshot.length);
      if (headers.length && $('obfuscate-symbols').checked) generated.report.limitations = [...(generated.report.limitations || []), '本批包含头文件，为保持跨文件声明一致，已关闭符号改名和 C 直调改写；字符串与分支保护仍应用于实现文件。'];
      if (generationRevision !== revision) { note('输入或选项已改变，旧结果已丢弃，请重新生成。'); return; }
      output = generated; outputRevision = generationRevision;
      const report = output.report, completeChecks = Math.max(0, Number(report.runtimeChecksAppliedFiles || 0) - Number(report.runtimeChecksPartialFiles || 0));
      const lines = ['独立混淆报告', '已保护字符串：' + Number(report.protectedStrings || 0), '保留字符串：' + Number(report.skippedStrings || 0), '内部符号改名：' + Number(report.renamedSymbols || 0), 'Objective-C 类 / 方法 / 属性：' + Number(report.renamedClasses || 0) + ' / ' + Number(report.renamedMethods || 0) + ' / ' + Number(report.renamedProperties || 0), 'Objective-C 直调方法 / 属性：' + Number(report.directMethods || 0) + ' / ' + Number(report.directProperties || 0), '逆变换分支：' + Number(report.branches || 0), '运行时解码器自检：完整覆盖 ' + completeChecks + ' 个文件，部分覆盖 ' + Number(report.runtimeChecksPartialFiles || 0) + ' 个文件，未覆盖 ' + Number(report.runtimeChecksUnsupportedFiles || 0) + ' 个文件。', ''];
      for (const file of report.files || []) {
        lines.push(file.name + '：' + Number(file.protectedStrings || 0) + ' 处已保护');
        if (file.runtimeChecksCoverage) lines.push('运行时自检：' + file.runtimeChecksCoverage);
        if (file.renamedSymbols) lines.push('内部符号改名 ' + file.renamedSymbols + ' 项');
        if (file.unchangedReason) lines.push(file.unchangedReason);
        for (const item of file.skipped || []) lines.push('第 ' + item.line + ' 行：' + item.reason);
        for (const item of file.symbolSkips || []) lines.push('保留符号 ' + (item.name || item.symbol || '') + '：' + item.reason);
      }
      lines.push('', ...(report.limitations || []));
      $('obfuscate-report').textContent = lines.join('\n');
      $('obfuscate-report-wrap').hidden = false;
      $('obfuscate-download').disabled = false;
      note('中央私有引擎处理完成。已保留原文件名和后缀；请查看逐项报告。');
    } catch (error) {
      output = null; outputRevision = -1; $('obfuscate-download').disabled = true;
      note(generationRevision !== revision ? '输入或选项已改变，旧结果已丢弃，请重新生成。' : error.message, generationRevision === revision);
    } finally { running = false; $('obfuscate-generate').disabled = false; }
  }

  function licenseNotice(licenses) {
    if (!Array.isArray(licenses) || !licenses.length) return '';
    return licenses.map((item) => [item.name, item.license, item.source, item.commit].filter(Boolean).join('\n')).join('\n\n') + '\n';
  }
  async function downloadOutput() {
    if (!output || outputRevision !== revision) return;
    try {
      if (typeof window.RootEntitlementAuthorize !== 'function') throw new Error('功能授权检查未加载，请刷新页面。');
      await window.RootEntitlementAuthorize('obfuscation');
      const entries = output.files.map((file) => ['混淆后/' + file.name, file.content]);
      const licenses = licenseNotice(output.report && output.report.licenses);
      if (licenses) entries.push(['第三方许可证.txt', licenses]);
      const report = output.report || {}, summary = {
        version: report.version, engine: report.engine,
        protectedStrings: Number(report.protectedStrings || 0), skippedStrings: Number(report.skippedStrings || 0), renamedSymbols: Number(report.renamedSymbols || 0), renamedClasses: Number(report.renamedClasses || 0), renamedMethods: Number(report.renamedMethods || 0), renamedProperties: Number(report.renamedProperties || 0), directMethods: Number(report.directMethods || 0), directProperties: Number(report.directProperties || 0), branches: Number(report.branches || 0),
        runtimeChecksRequested: report.runtimeChecksRequested === true, runtimeChecksApplied: report.runtimeChecksApplied === true, runtimeChecksAppliedFiles: Number(report.runtimeChecksAppliedFiles || 0), runtimeChecksPartialFiles: Number(report.runtimeChecksPartialFiles || 0), runtimeChecksUnsupportedFiles: Number(report.runtimeChecksUnsupportedFiles || 0),
        files: (report.files || []).map((file) => ({ name: file.name, language: file.language, contextOnly: file.contextOnly === true, protectedStrings: Number(file.protectedStrings || 0), renamedSymbols: Number(file.renamedSymbols || 0), branches: Number(file.branches || 0), runtimeChecksRequested: file.runtimeChecksRequested === true, runtimeChecksApplied: file.runtimeChecksApplied === true, runtimeChecksPartial: file.runtimeChecksPartial === true, runtimeChecksNotApplicable: file.runtimeChecksNotApplicable === true, runtimeChecksCoverage: file.runtimeChecksCoverage || undefined, unchangedReason: file.unchangedReason || undefined })),
        limitations: report.limitations || []
      };
      entries.push(['处理报告.json', JSON.stringify(summary, null, 2)], ['使用说明.txt', '源码由加密中央私有引擎处理，客户后台不加载混淆算法源码。\n下载包只含混淆后文件和脱敏统计，不含未混淆源码或原名到新名的对照表。请你在自己的受控环境备份完整工程。\n头文件只作声明上下文且原文保留；包含头文件时会关闭跨文件符号改名，避免声明和实现失配。\n可继续配合 LLVM 编译期混淆。代码和字符串在合法运行时仍可能被读取，不能宣称绝对防 Hook 或防 AI 分析。\n']);
      const url = URL.createObjectURL(zip(entries)), anchor = document.createElement('a');
      anchor.href = url; anchor.download = '混淆加固-' + Date.now() + '.zip'; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) { note(error.message, true); }
  }

  function init() {
    if (!$('view-obfuscate')) return;
    $('obfuscate-select').onclick = () => $('obfuscate-file-input').click();
    $('obfuscate-select-folder').onclick = () => $('obfuscate-folder-input').click();
    $('obfuscate-folder-input').onchange = (event) => { add(event.target.files); event.target.value = ''; };
    $('obfuscate-file-input').onchange = (event) => { add(event.target.files); event.target.value = ''; };
    const drop = $('obfuscate-drop');
    drop.addEventListener('dragover', (event) => event.preventDefault());
    drop.addEventListener('drop', (event) => { event.preventDefault(); if (event.dataTransfer.files.length) add(event.dataTransfer.files); });
    for (const id of ['obfuscate-input', 'obfuscate-name']) $(id).addEventListener('input', invalidateOutput);
    for (const id of ['obfuscate-checks', 'obfuscate-symbols', 'obfuscate-direct']) $(id).addEventListener('change', invalidateOutput);
    $('obfuscate-generate').onclick = generate;
    $('obfuscate-download').onclick = downloadOutput;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
