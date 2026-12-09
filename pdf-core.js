/* PDF 处理核心 —— 浏览器与 Node 共用。
   依赖（全局）：PDFLib、fflate。

   中文不嵌入字体：pdf-lib 对大型 CJK 字体的子集化会丢字，不子集化又会把
   整个字体塞进 PDF。所以中文走 canvas 渲染成 PNG 再贴到页面上，体积小、不会缺字；
   纯 ASCII 仍使用内置 Helvetica，保持矢量。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PDFCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var _PL = null;
  var _CJK = null;
  var _FACE = null;

  function getPL() {
    if (!_PL) {
      if (typeof globalThis.PDFLib !== 'undefined') _PL = globalThis.PDFLib;
      else if (typeof require === 'function') _PL = require('./lib/pdf-lib.min.js');
    }
    if (!_PL) throw new Error('pdf-lib 未加载');
    return _PL;
  }

  function getFF() {
    if (typeof globalThis.fflate !== 'undefined') return globalThis.fflate;
    if (typeof require === 'function') return require('./lib/fflate.min.js');
    throw new Error('fflate 未加载');
  }

  function isAscii(s) {
    return !/[^\x00-\x7F]/.test(s);
  }

  function cssColor(hex) {
    var m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || ''));
    return m ? '#' + m[1] : '#888888';
  }

  function hexToRgb(hex) {
    var m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || ''));
    var n = m ? parseInt(m[1], 16) : 0x888888;
    return getPL().rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }

  function baseURL() {
    return (typeof document !== 'undefined' && document.baseURI) ? document.baseURI : '';
  }

  function loadCJKFont() {
    if (_CJK) return _CJK;
    if (typeof fetch !== 'function') {
      return Promise.reject(new Error('当前环境无法加载中文字体'));
    }
    _CJK = fetch(new URL('assets/NotoSansSC-Regular.ttf', baseURL()).href)
      .then(function (r) {
        if (!r.ok) throw new Error('中文字体加载失败（' + r.status + '）');
        return r.arrayBuffer();
      })
      .then(function (buf) { return new Uint8Array(buf); })
      .catch(function (e) { _CJK = null; throw e; });
    return _CJK;
  }

  // 把字体注册进 document.fonts，供 canvas 绘制
  function ensureCanvasFont() {
    if (_FACE) return _FACE;
    _FACE = loadCJKFont().then(function (bytes) {
      if (typeof document === 'undefined' || typeof FontFace === 'undefined') {
        throw new Error('中文渲染需要浏览器环境');
      }
      var ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      var face = new FontFace('PDFTextCJK', ab);
      return face.load().then(function () {
        document.fonts.add(face);
        return true;
      });
    }).catch(function (e) { _FACE = null; throw e; });
    return _FACE;
  }

  /**
   * 把一行文字渲染成透明 PNG。
   * @returns {Promise<{bytes: Uint8Array, width: number, height: number}>}
   */
  function renderTextPng(text, size, hex, scale) {
    if (typeof document === 'undefined') {
      return Promise.reject(new Error('中文渲染需要浏览器环境'));
    }
    return ensureCanvasFont().then(function () {
      scale = scale || 4;
      var maxWidth = 10000;
      var px = Math.max(8, Math.round(size * scale));
      var probe = document.createElement('canvas').getContext('2d');
      var fontCSS = px + 'px "PDFTextCJK"';
      probe.font = fontCSS;
      var tw = probe.measureText(text).width;
      var pad = Math.ceil(px * 0.1);

      if (tw + pad * 2 > maxWidth) {
        var factor = (maxWidth * 0.95) / (tw + pad * 2);
        px = Math.max(8, Math.floor(px * factor));
        fontCSS = px + 'px "PDFTextCJK"';
        probe.font = fontCSS;
        tw = probe.measureText(text).width;
        pad = Math.ceil(px * 0.1);
      }

      var cv = document.createElement('canvas');
      cv.width = Math.ceil(tw) + pad * 2;
      cv.height = Math.ceil(px * 1.4) + pad * 2;
      var ctx = cv.getContext('2d');
      ctx.font = fontCSS;
      ctx.textBaseline = 'top';
      ctx.fillStyle = cssColor(hex);
      ctx.fillText(text, pad, pad);

      return new Promise(function (resolve, reject) {
        cv.toBlob(function (blob) {
          if (!blob) { reject(new Error('文字渲染失败')); return; }
          blob.arrayBuffer().then(function (buf) {
            resolve({
              bytes: new Uint8Array(buf),
              width: cv.width / scale,
              height: cv.height / scale
            });
          }, reject);
        }, 'image/png');
      });
    });
  }

  async function asciiFont(doc) {
    if (!doc.__asciiFont) {
      doc.__asciiFont = await doc.embedFont(getPL().StandardFonts.Helvetica);
    }
    return doc.__asciiFont;
  }

  async function loadDoc(bytes) {
    return getPL().PDFDocument.load(bytes, { updateMetadata: false });
  }

  /**
   * 解析页码表达式，如 "1-3,5,7-9"。返回 0 基索引数组（保序去重）。
   */
  function parseRanges(str, total) {
    var out = [];
    var seen = {};
    var parts = String(str || '').split(/[,，\s]+/).filter(Boolean);
    if (!parts.length) throw new Error('请填写要保留的页码，例如 1-3,5');

    function push(n) {
      if (!/^\d+$/.test(String(n))) throw new Error('无法识别的页码：' + n);
      var v = parseInt(n, 10);
      if (v < 1 || v > total) throw new Error('页码 ' + v + ' 超出范围（共 ' + total + ' 页）');
      if (!seen[v]) { seen[v] = 1; out.push(v - 1); }
    }

    parts.forEach(function (part) {
      var m = part.match(/^(\d+)\s*[-~—]\s*(\d+)$/);
      if (m) {
        var a = parseInt(m[1], 10);
        var b = parseInt(m[2], 10);
        if (a > b) { var t = a; a = b; b = t; }
        for (var i = a; i <= b; i++) push(i);
      } else {
        push(part);
      }
    });
    return out;
  }

  async function pageCount(bytes) {
    var doc = await loadDoc(bytes);
    return doc.getPageCount();
  }

  async function mergedDoc(list) {
    var PL = getPL();
    var out = await PL.PDFDocument.create();
    for (var i = 0; i < list.length; i++) {
      var src = await loadDoc(list[i]);
      var pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach(function (p) { out.addPage(p); });
    }
    return out;
  }

  async function merge(list) {
    var doc = await mergedDoc(list);
    return doc.save();
  }

  async function extract(list, rangeStr) {
    var PL = getPL();
    var src = await mergedDoc(list);
    var idx = parseRanges(rangeStr, src.getPageCount());
    var out = await PL.PDFDocument.create();
    var pages = await out.copyPages(src, idx);
    pages.forEach(function (p) { out.addPage(p); });
    return out.save();
  }

  async function rotate(list, delta) {
    var PL = getPL();
    var doc = await mergedDoc(list);
    doc.getPages().forEach(function (p) {
      var cur = p.getRotation().angle || 0;
      p.setRotation(PL.degrees((cur + Number(delta) + 360) % 360));
    });
    return doc.save();
  }

  async function watermark(list, opts) {
    var PL = getPL();
    var doc = await mergedDoc(list);
    var text = opts.text || '内部资料';
    var size = Number(opts.size) || 42;
    var opacity = opts.opacity == null ? 0.16 : Number(opts.opacity);
    var angle = Number(opts.rotate);
    if (!isFinite(angle)) angle = 45;

    if (isAscii(text)) {
      var font = await asciiFont(doc);
      var color = hexToRgb(opts.color);
      var tw = font.widthOfTextAtSize(text, size);
      doc.getPages().forEach(function (page) {
        var box = page.getSize();
        if (opts.tile) {
          var stepX = Math.max(tw + size * 1.8, size * 4);
          var stepY = Math.max(size * 2.8, 64);
          var diag = Math.sqrt(box.width * box.width + box.height * box.height);
          for (var y = -diag; y < box.height + diag; y += stepY) {
            for (var x = -diag; x < box.width + diag; x += stepX) {
              page.drawText(text, {
                x: x, y: y, size: size, font: font, color: color,
                opacity: opacity, rotate: PL.degrees(angle)
              });
            }
          }
        } else {
          page.drawText(text, {
            x: (box.width - tw) / 2,
            y: (box.height - size) / 2,
            size: size, font: font, color: color,
            opacity: opacity, rotate: PL.degrees(angle)
          });
        }
      });
    } else {
      var info = await renderTextPng(text, size, opts.color, 4);
      var png = await doc.embedPng(info.bytes);
      doc.getPages().forEach(function (page) {
        var box = page.getSize();
        if (opts.tile) {
          var stepX2 = info.width + size * 1.2;
          var stepY2 = info.height + size * 1.2;
          var diag2 = Math.sqrt(box.width * box.width + box.height * box.height);
          for (var y2 = -diag2; y2 < box.height + diag2; y2 += stepY2) {
            for (var x2 = -diag2; x2 < box.width + diag2; x2 += stepX2) {
              page.drawImage(png, {
                x: x2, y: y2, width: info.width, height: info.height,
                opacity: opacity, rotate: PL.degrees(angle)
              });
            }
          }
        } else {
          page.drawImage(png, {
            x: (box.width - info.width) / 2,
            y: (box.height - info.height) / 2,
            width: info.width, height: info.height,
            opacity: opacity, rotate: PL.degrees(angle)
          });
        }
      });
    }

    return doc.save();
  }

  function buildPageLabel(format, n, total) {
    switch (format) {
      case 'n/N': return n + ' / ' + total;
      case 'page': return '第 ' + n + ' 页';
      case 'page/N': return '第 ' + n + ' 页 / 共 ' + total + ' 页';
      default: return String(n);
    }
  }

  async function pageNumbers(list, opts) {
    var PL = getPL();
    var doc = await mergedDoc(list);
    var total = doc.getPageCount();
    var format = opts.format || 'n/N';
    var size = Number(opts.size) || 10;
    var margin = Number(opts.margin);
    if (!isFinite(margin)) margin = 24;
    var start = Number(opts.start) || 1;
    var skipFirst = !!opts.skipFirst;
    var position = opts.position || 'bottom-center';

    var sample = buildPageLabel(format, 10, total);
    var useImage = !isAscii(sample);
    var font = useImage ? null : await asciiFont(doc);
    var color = PL.rgb(0.28, 0.28, 0.28);
    var pages = doc.getPages();

    for (var i = 0; i < pages.length; i++) {
      if (skipFirst && i === 0) continue;
      var page = pages[i];
      var n = start + i - (skipFirst ? 1 : 0);
      var label = buildPageLabel(format, n, total);
      var box = page.getSize();

      if (useImage) {
        var info = await renderTextPng(label, size, '#474747', 4);
        var png = await doc.embedPng(info.bytes);
        var x = position.indexOf('-left') !== -1 ? margin
          : position.indexOf('-right') !== -1 ? box.width - margin - info.width
            : (box.width - info.width) / 2;
        var y = position.indexOf('bottom') === 0 ? margin : box.height - margin - info.height;
        page.drawImage(png, { x: x, y: y, width: info.width, height: info.height });
      } else {
        var w = font.widthOfTextAtSize(label, size);
        var xv = position.indexOf('-left') !== -1 ? margin
          : position.indexOf('-right') !== -1 ? box.width - margin - w
            : (box.width - w) / 2;
        var yv = position.indexOf('bottom') === 0 ? margin : box.height - margin - size;
        page.drawText(label, { x: xv, y: yv, size: size, font: font, color: color });
      }
    }

    return doc.save();
  }

  async function splitEach(list) {
    var PL = getPL();
    var doc = await mergedDoc(list);
    var total = doc.getPageCount();
    if (total > 200) throw new Error('按页拆分最多支持 200 页，当前 ' + total + ' 页');

    var files = {};
    for (var i = 0; i < total; i++) {
      var one = await PL.PDFDocument.create();
      var copied = await one.copyPages(doc, [i]);
      one.addPage(copied[0]);
      files['第' + (i + 1) + '页.pdf'] = await one.save();
    }
    return getFF().zipSync(files, { level: 6 });
  }

  return {
    parseRanges: parseRanges,
    pageCount: pageCount,
    merge: merge,
    extract: extract,
    rotate: rotate,
    watermark: watermark,
    pageNumbers: pageNumbers,
    splitEach: splitEach
  };
});
