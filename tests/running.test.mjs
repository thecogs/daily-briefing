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
