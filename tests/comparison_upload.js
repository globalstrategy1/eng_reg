const fs = require('node:fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = fs.readFileSync('site/sinparse.js', 'utf8') + '\n' + fs.readFileSync('site/workflow.js', 'utf8').split('let aiRunning =')[0];
const {parseSin, splitVendor} = vm.runInNewContext('(() => {' + source + '\nreturn {parseSin, splitVendor};}})();');
const rows = [
  ['비고', '개 정 안', '현 행'],
  ['', '제4조(제목) ① 변경', '제4조(제목) ① 현행'],
  ['', '부칙 <제2342호, 2025. 7. 9.>\n제4조(특례) ① ---2027년 6월 30일---\n2027년 6월 30일까지 | ---', '제4조(특례) ① 종전'],
  ['', '②ㆍ③ (현행과 같음)', '②ㆍ③ (생 략)']
];
const articles = parseSin([{type:'table',rows}]);
assert.deepEqual(Array.from(articles, a => a.id), ['4','add-2342-4']);
assert.equal(articles[1].frags.join(' ').match(/2027년 6월 30일/g).length, 2);
const ps = ['§4. Body','main','ADDENDA','(Regulation No. 2342 / July 9, 2025)','§4. Interim Measures','effective date text'].map(text => ({text,runs:[{t:text}]}));
assert.equal(splitVendor(ps).arts.find(a => a.id === 'add-2342-4').text,'effective date text');
