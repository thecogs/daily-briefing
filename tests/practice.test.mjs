import test from "node:test";
import assert from "node:assert/strict";
import practice from "../practice.js";

test("A throttled tab counts elapsed time, not the number of callbacks", () => {
  const c = practice.clock();
  c.start(300000, 100);
  assert.equal(c.read(225100).remaining, 75000);
  assert.deepEqual(c.read(330100), {duration:300000, remaining:0, running:false});
  c.resume(450000);
  assert.equal(c.read(450000).running,false);
});
test("Pause, extend and resume keep the same remaining time across sleep", () => {
  const c = practice.clock();
  c.start(300000, 100);
  c.pause(60100);
  c.extend(300000, 890000);
  assert.deepEqual(c.read(900000), {duration:600000, remaining:540000, running:false});
  c.resume(900000);
  c.extend(300000, 910000);
  assert.equal(c.read(920000).remaining,820000);
  c.clear();
  assert.deepEqual(c.read(920001), {duration:0, remaining:0, running:false});
});
test("A clock correction cannot inflate the timer past its original duration", () => {
  const c = practice.clock();
  c.start(300000,500000);
  assert.equal(c.read(20000).remaining,300000);
});
