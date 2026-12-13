import test from 'node:test';
import assert from 'node:assert/strict';
import study from '../markets.js';
import {readFileSync} from 'node:fs';

test('The same two returns compound equally until withdrawals make the order matter',()=>{
  assert.deepEqual(study.balances(0),[1000,1000]);
  assert.deepEqual(study.balances(100),[775,820]);
  for (let draw=0; draw<=300; draw+=20) {
    const [lossFirst,gainFirst]=study.balances(draw);
    assert.equal(gainFirst-lossFirst,draw*45/100);
  }
});

test('All five readings point to distinct, available Markets lessons',()=>{
  const course=JSON.parse(readFileSync(new URL('../courses/markets-mental-models.json',import.meta.url)));
  const lessons=new Set(course.units.flatMap(u=>u.lessons.map(l=>l.id)));
  assert.equal(new Set(study.readings.map(r=>r.lesson)).size,5);
  for(const reading of study.readings) assert.ok(lessons.has(reading.lesson));
});

test('The fixed payment is worth par at 3% and reprices inversely to the market yield', () => {
  assert.equal(study.price(3),100);
  assert.equal(study.price(2).toFixed(2),'100.98');
  assert.equal(study.price(4).toFixed(2),'99.04');
  for (let r=0; r<=8; r+=.25) assert.ok(Math.abs(study.price(r)*(1+r/100)-103)<1e-9);
});

test('Every market question has a stable ID, one answer and a primary source', () => {
  assert.deepEqual(study.readings.map(r=>r.id),['statements','inflation','index','bonds','curve']);
  for(const r of study.readings){
    assert.ok(Number.isInteger(r.answer) && r.options[r.answer] && r.why);
    assert.equal(new Set(r.options).size,r.options.length);
    assert.ok(['https://www.sec.gov','https://www.investor.gov','https://www.stlouisfed.org'].includes(new URL(r.url).origin));
  }
});
