import test from "node:test";
import assert from "node:assert/strict";
import run from "../run.js";

test("A run stores integer metres and seconds and calculates pace from the entire run",()=>{
  assert.deepEqual(run.parse("5,125","25:38"),{meters:5125,seconds:1538});
  assert.equal(run.pace(run.parse("5","25:00")),"5:00 /km");
  assert.equal(run.pace(run.parse("10","1:03:50")),"6:23 /km");
  assert.deepEqual(run.parse("0.1",""),{meters:100,seconds:0});
  assert.equal(run.pace(run.parse("3","")),"");
});
test("Reject invalid durations, distances and forged stored values",()=>{
  for(const s of ["1:60","1:60:00","1:02:99","one hour","25:00:00","00:00","1.5","-10:05"]) assert.equal(run.parse("5",s),null);
  for(const s of ["", "5e5","-1","5.0001","0","501","5 km","<b>"]) assert.equal(run.parse(s,""),null);
  for(const v of [true, {}, {meters:"5000",seconds:0},{meters:5000,seconds:-1},{meters:NaN,seconds:0}]) assert.equal(run.read(v),null);
});
test("Use total timed distance, include untimed distance only in mileage, and compare exact 5Ks",()=>{
  const days=[{cardio:true},{_run:true},{_run:{meters:5000,seconds:1500}},{_run:{meters:1000,seconds:360}},{_run:{meters:6200,seconds:0}}];
  assert.deepEqual(run.measure(days),{runs:3,meters:12200,goals:2,best:1500,pace:"5:10 /km"});
  assert.deepEqual(run.measure([{_run:{meters:5200,seconds:0}}]),{runs:1,meters:5200,goals:1,best:0,pace:""});
  assert.equal(run.measure([{_run:{meters:5001,seconds:1000}},...days]).best,1500);
});
