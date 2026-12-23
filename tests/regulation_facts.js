const assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync('site/workflow.js','utf8');
const check=new Function(source.slice(0, source.indexOf('let aiRunning ='))+'\nreturn factChecks; }')();
const issues=(koNew,vendorText)=>check({koNew,vendorText}).map(x=>x.msg);
assert(issues('','June 31, 2026').some(s=>s.includes('존재하지')));
assert(issues('','July 1, 2027 to June 30, 2027').some(s=>s.includes('시작일')));
assert.deepEqual(issues('2024년 2월 29일 200억원을 지급하여야 한다','The Exchange shall pay KRW 20 billion on February 29, 2024.'),[]);
assert.equal(issues('300억원을 지급하여야 한다','It may pay USD 30 billion.').length,2);
assert(issues('할 수 없다','may apply').some(s=>s.includes('금지')));
assert(issues('할 수 있다','shall apply').some(s=>s.includes('재량')));
assert.deepEqual(issues('1조 2억원','KRW 1,000,200,000,000'),[]);

assert(issues('① 지급하여야 한다.\n② 조정할 수 있다.','(1) It may pay.\n(2) It shall adjust.').some(s=>s.includes('제1항')));
