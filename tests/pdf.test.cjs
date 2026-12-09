/* PDF 核心逻辑测试：node tests/pdf.test.cjs */
const assert = require('node:assert');
const fflate = require('../lib/fflate.min.js');
const { PDFDocument, StandardFonts } = require('../lib/pdf-lib.min.js');
const core = require('../pdf-core.js');

async function makePdf(pages, label) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`${label} page ${i + 1}`, { x: 50, y: 780, size: 24, font });
  }
  return await doc.save();
}

(async () => {
  let pass = 0;
  const ok = (cond, msg) => { assert.ok(cond, msg); pass++; };

  // 页码表达式
  assert.deepStrictEqual(core.parseRanges('1-3,5', 5), [0, 1, 2, 4]); pass++;
  assert.deepStrictEqual(core.parseRanges('3-1', 3), [0, 1, 2]); pass++;
  assert.deepStrictEqual(core.parseRanges('2,2,3', 3), [1, 2]); pass++;
  assert.throws(() => core.parseRanges('0', 5)); pass++;
  assert.throws(() => core.parseRanges('6', 5)); pass++;
  assert.throws(() => core.parseRanges('', 5)); pass++;
  assert.throws(() => core.parseRanges('a-b', 5)); pass++;

  // 素材：3 页 + 2 页
  const a = await makePdf(3, 'A');
  const b = await makePdf(2, 'B');

  ok((await core.pageCount(a)) === 3, 'pageCount A = 3');
  ok((await core.pageCount(b)) === 2, 'pageCount B = 2');

  // 合并
  const merged = await core.merge([a, b]);
  ok((await core.pageCount(merged)) === 5, '合并后 5 页');

  // 提取
  const extracted = await core.extract([a, b], '1-2,5');
  ok((await core.pageCount(extracted)) === 3, '提取 1-2,5 后 3 页');

  // 旋转
  const rotated = await core.rotate([a], 90);
  const rdoc = await PDFDocument.load(rotated);
  ok(rdoc.getPages().every(p => p.getRotation().angle === 90), '全部页面旋转 90°');

  // 水印（ASCII 走内置字体）
  const wm = await core.watermark([a, b], {
    text: 'CONFIDENTIAL', size: 40, opacity: 0.2, color: '#888888', rotate: 45, tile: true
  });
  ok(wm.length > merged.length, '平铺水印增加了内容体积');
  ok((await core.pageCount(wm)) === 5, '水印后仍是 5 页');

  // 水印（居中）
  const wm2 = await core.watermark([a], {
    text: 'DRAFT', size: 60, opacity: 0.3, color: '#ff0000', rotate: 30, tile: false
  });
  ok((await core.pageCount(wm2)) === 3, '居中水印仍为 3 页');

  // 页码
  const pn = await core.pageNumbers([a, b], {
    format: 'n/N', size: 10, margin: 24, start: 1, skipFirst: false, position: 'bottom-center'
  });
  ok((await core.pageCount(pn)) === 5, '加页码后 5 页');

  const pn2 = await core.pageNumbers([a], {
    format: 'n', size: 9, margin: 20, start: 3, skipFirst: true, position: 'top-right'
  });
  ok((await core.pageCount(pn2)) === 3, '跳首页加页码仍为 3 页');

  // 按页拆分成 zip
  const zip = await core.splitEach([a, b]);
  const entries = Object.keys(fflate.unzipSync(zip));
  ok(entries.length === 5, '按页拆分得到 5 个文件');
  ok(entries.includes('第1页.pdf') && entries.includes('第5页.pdf'), 'zip 内文件命名正确');
  const firstPage = fflate.unzipSync(zip)['第1页.pdf'];
  ok((await core.pageCount(firstPage)) === 1, '拆分出的单页 PDF 有效');

  console.log(`✓ PDF 全部通过，共 ${pass} 条断言`);
})().catch(err => {
  console.error('✗ 测试失败：', err);
  process.exit(1);
});
