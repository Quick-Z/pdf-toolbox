/* PDF 工具箱 —— 界面逻辑 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var files = [];
  var uid = 0;
  var currentOp = 'merge';
  var resultUrl = null;
  var busy = false;

  var dropzone = $('dropzone');
  var fileInput = $('file-input');
  var fileArea = $('file-area');
  var fileList = $('file-list');
  var fileSummary = $('file-summary');
  var rangeHint = $('range-hint');
  var runBtn = $('run');
  var errorEl = $('error');
  var resultEl = $('result');

  var OP_LABELS = {
    merge: '合并 PDF',
    extract: '提取页面',
    split: '拆分并打包',
    rotate: '旋转 PDF',
    watermark: '添加水印',
    pagenumbers: '添加页码'
  };

  /* ---------- 工具 ---------- */
  function fmtSize(n) {
    if (n < 1024) return n + ' B';
    var kb = n / 1024;
    if (kb < 1024) return kb.toFixed(1) + ' KB';
    return (kb / 1024).toFixed(2) + ' MB';
  }

  function friendly(e) {
    var m = (e && e.message) || String(e);
    if (/encrypt|password/i.test(m)) return '这个 PDF 有密码保护，请先解除密码再试。';
    if (/Invalid PDF|Failed to parse|Expected instance of PDFDict/i.test(m)) {
      return '文件不是有效的 PDF，或者已经损坏。';
    }
    if (/字体|font/i.test(m) && /load|加载|fetch/i.test(m)) {
      return '中文字体加载失败，检查网络后重试。ASCII 水印不受影响。';
    }
    return m;
  }

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }
  function clearError() {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }

  function totalPages() {
    return files.reduce(function (n, f) { return n + f.pages; }, 0);
  }
  function totalSize() {
    return files.reduce(function (n, f) { return n + f.size; }, 0);
  }

  /* ---------- 渲染 ---------- */
  function render() {
    fileArea.hidden = files.length === 0;
    fileSummary.textContent = files.length
      ? '共 ' + files.length + ' 个 · ' + totalPages() + ' 页 · ' + fmtSize(totalSize())
      : '';
    rangeHint.textContent = '共 ' + totalPages() + ' 页';

    fileList.innerHTML = '';
    files.forEach(function (f, i) {
      var li = document.createElement('li');
      li.className = 'file-item';

      var idx = document.createElement('span');
      idx.className = 'file-index';
      idx.textContent = String(i + 1);

      var meta = document.createElement('div');
      meta.className = 'file-meta';
      var name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = f.name;
      var sub = document.createElement('span');
      sub.className = 'file-sub';
      sub.textContent = f.pages + ' 页 · ' + fmtSize(f.size);
      meta.appendChild(name);
      meta.appendChild(sub);

      var actions = document.createElement('div');
      actions.className = 'file-actions';
      actions.appendChild(iconBtn('↑', 'up', i, '上移', i === 0));
      actions.appendChild(iconBtn('↓', 'down', i, '下移', i === files.length - 1));
      actions.appendChild(iconBtn('✕', 'remove', i, '移除', false, true));

      li.appendChild(idx);
      li.appendChild(meta);
      li.appendChild(actions);
      fileList.appendChild(li);
    });

    updateRunState();
  }

  function iconBtn(text, act, index, title, disabled, danger) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'icon-btn' + (danger ? ' danger' : '');
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.dataset.act = act;
    b.dataset.index = String(index);
    b.disabled = !!disabled;
    return b;
  }

  function updateRunState() {
    runBtn.disabled = busy || files.length === 0;
  }

  function setBusy(on, label) {
    busy = on;
    runBtn.textContent = on ? (label || '处理中…') : OP_LABELS[currentOp];
    updateRunState();
  }

  /* ---------- 读文件 ---------- */
  async function addFiles(list) {
    var pdfs = Array.prototype.filter.call(list, function (f) {
      return f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    });
    if (!pdfs.length) { showError('只支持 PDF 文件。'); return; }
    clearError();
    setBusy(true, '读取中…');

    for (var i = 0; i < pdfs.length; i++) {
      var f = pdfs[i];
      try {
        var buf = new Uint8Array(await f.arrayBuffer());
        var pages = await PDFCore.pageCount(buf);
        files.push({ id: ++uid, name: f.name, size: f.size, bytes: buf, pages: pages });
      } catch (e) {
        showError('「' + f.name + '」无法读取：' + friendly(e));
      }
    }
    setBusy(false);
    render();
  }

  /* ---------- 交互 ---------- */
  dropzone.addEventListener('click', function () { fileInput.click(); });
  dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', function () {
    if (fileInput.files && fileInput.files.length) addFiles(fileInput.files);
    fileInput.value = '';
  });
  $('add-more').addEventListener('click', function () { fileInput.click(); });

  ['dragenter', 'dragover'].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'dragend'].forEach(function (ev) {
    dropzone.addEventListener(ev, function () { dropzone.classList.remove('dragover'); });
  });
  dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
  });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });

  fileList.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var i = Number(btn.dataset.index);
    var act = btn.dataset.act;
    if (act === 'remove') {
      files.splice(i, 1);
    } else if (act === 'up' && i > 0) {
      var t = files[i - 1]; files[i - 1] = files[i]; files[i] = t;
    } else if (act === 'down' && i < files.length - 1) {
      var t2 = files[i + 1]; files[i + 1] = files[i]; files[i] = t2;
    }
    render();
  });

  /* ---------- 操作切换 ---------- */
  var opButtons = Array.prototype.slice.call(document.querySelectorAll('#ops button'));
  opButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      currentOp = btn.dataset.op;
      opButtons.forEach(function (b) {
        b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
      });
      ['merge', 'extract', 'split', 'rotate', 'watermark', 'pagenumbers'].forEach(function (op) {
        var el = $('op-' + op);
        if (el) el.hidden = op !== currentOp;
      });
      if (!busy) runBtn.textContent = OP_LABELS[currentOp];
      clearError();
    });
  });

  $('op-wm-opacity').addEventListener('input', function () {
    $('op-wm-opacity-out').textContent = this.value + '%';
  });

  /* ---------- 执行 ---------- */
  runBtn.addEventListener('click', async function () {
    if (!files.length || busy) return;
    clearError();
    resultEl.hidden = true;
    var list = files.map(function (f) { return f.bytes; });

    setBusy(true, '处理中…');
    try {
      var out, name;
      switch (currentOp) {
        case 'merge':
          out = await PDFCore.merge(list);
          name = '合并结果.pdf';
          break;
        case 'extract':
          out = await PDFCore.extract(list, $('op-range').value);
          name = '提取结果.pdf';
          break;
        case 'split':
          out = await PDFCore.splitEach(list);
          name = '拆分结果.zip';
          break;
        case 'rotate':
          out = await PDFCore.rotate(list, $('op-rotate-angle').value);
          name = '旋转结果.pdf';
          break;
        case 'watermark':
          var text = $('op-wm-text').value.trim() || '内部资料';
          out = await PDFCore.watermark(list, {
            text: text,
            size: Number($('op-wm-size').value) || 42,
            opacity: Number($('op-wm-opacity').value) / 100,
            color: $('op-wm-color').value,
            rotate: Number($('op-wm-rotate').value),
            tile: $('op-wm-tile').checked
          });
          name = '水印结果.pdf';
          break;
        case 'pagenumbers':
          out = await PDFCore.pageNumbers(list, {
            position: $('op-pn-position').value,
            format: $('op-pn-format').value,
            start: Number($('op-pn-start').value) || 1,
            size: Number($('op-pn-size').value) || 10,
            margin: Number($('op-pn-margin').value),
            skipFirst: $('op-pn-skipfirst').checked
          });
          name = '页码结果.pdf';
          break;
        default:
          throw new Error('未知操作');
      }
      showResult(out, name);
    } catch (e) {
      showError(friendly(e));
    } finally {
      setBusy(false);
      render();
    }
  });

  function showResult(bytes, filename) {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    var isZip = /\.zip$/i.test(filename);
    var blob = new Blob([bytes], { type: isZip ? 'application/zip' : 'application/pdf' });
    resultUrl = URL.createObjectURL(blob);

    $('result-name').textContent = filename;
    $('result-size').textContent = fmtSize(bytes.length);
    var a = $('result-download');
    a.href = resultUrl;
    a.download = filename;
    resultEl.hidden = false;
    resultEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  render();
})();
