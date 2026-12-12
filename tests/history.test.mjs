import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import history from '../history.js';

const {period, shift, nextMonth} = history;
const context = {window:{}, console, setTimeout:()=>0, clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),context);
const {DaySync, AppState} = context.window;

function model(today, store, items = {}, cardio = {}) {
  return {
    store, recordedDay:key=>DaySync.isDayKey(key) && !!store[key] && AppState.habits.daySaved(store[key],cardio[key]),
    countDay(key, state) {
      const plan = AppState.habits.planFor(items, key, today, state);
      return {plan, total:plan.length, done:plan.filter(id=>state[id]).length};
    }
  };
}

test('Calendar paging clamps the date to the destination month', () => {
  assert.equal(nextMonth('2028-01-31',1),'2028-02-29');
  assert.equal(nextMonth('2027-03-31',-1),'2027-02-28');
  assert.equal(nextMonth('2026-12-15',1),'2027-01-15');
  assert.equal(nextMonth('2027-01-15',-1),'2026-12-15');
});

test('Civil dates survive daylight-saving transitions and year boundaries', () => {
  assert.equal(shift('2026-03-08',1),'2026-03-09');
  assert.equal(shift('2026-11-01',1),'2026-11-02');
  assert.equal(shift('2027-01-01',-1),'2026-12-31');
});

test('Trends follow saved plans, exclude unscheduled checks, and preserve unknown days as gaps', () => {
  const today = '2026-12-12';
  const store = Object.freeze({
    '2026-12-09': {_plan:{pray:23,book:18,'c-math':3},pray:true,book:true,_learn:{demo:true}},
    '2026-12-11': {_plan:{pray:24,'c-math':3},pray:true,'c-math':true},
    '2026-12-13': {_plan:{pray:25},pray:true}
  });
  const stats = period(model(today,store),today,'2026-12-09','2026-12-13');
  assert.deepEqual([stats.done,stats.total,stats.recorded],[2,3,2]);
  assert.equal(stats.days.length,5);
  assert.equal(stats.days[1].counts,null);
  assert.equal(stats.days[4].counts,null);
  assert.deepEqual([...stats.habits.keys()],['pray','c-math']);
  assert.equal(stats.habits.get('pray').total,1);
  assert.deepEqual([...stats.habits.get('c-math').days.values()],[false,true]);
});

test('The old 14-habit list, an all-off plan and the current list each retain their own rules', () => {
  const today = '2026-12-12';
  const store = {
    '2026-12-10': {book:true},
    '2026-12-11': {_plan:{book:0},book:true},
    [today]: {_plan:{book:1},book:true,pray:true}
  };
  const stats = period(model(today,store,{book:{hidden:true,t:1}}),today,'2026-12-10',today);
  assert.deepEqual(stats.days.map(d=>d.counts.total),[14,0,13]);
  assert.equal(stats.recorded,3);
  assert.equal(stats.habits.get('book').total,1);
  assert.equal(stats.done,2);
});

test('No habits, no records and the AppState row never create completions', () => {
  const today='1970-01-03';
  const data = model(today,{'1970-01-01':{pray:true,_state:{}},'1970-01-02':{_plan:{}}});
  const stats = period(data,today,'1970-01-01',today);
  assert.deepEqual([stats.habits.size,stats.total,stats.done,stats.recorded],[0,0,0,1]);
});

test('Calendar and Trends agree across a month boundary without double-counting extra ticks', () => {
  const today = '2028-03-02';
  const data = model(today,{
    '2028-02-29': {_plan:{pray:1,book:0},pray:true,book:true},
    '2028-03-01': {_plan:{pray:1,book:1},book:true}
  });
  const calendar = period(data,today,'2028-02-29',today,false);
  const trends = period(data,today,'2028-02-29',today);
  assert.deepEqual([calendar.done, calendar.total, calendar.recorded],[2,3,2]);
  assert.deepEqual(calendar.days,trends.days);
  assert.equal(calendar.habits.size,0);
  assert.equal(trends.habits.size,2);
});

test('A new day stays unrecorded until the first saved task or cardio entry', () => {
  const today = '2026-12-12';
  const store = {[today]:{}};
  const stats = cardio => period(model(today,store,{},cardio),today,today,today);
  assert.equal(stats({[today]:{}}).recorded,0);
  assert.equal(stats({}).total,0);
  assert.equal(stats({[today]:{minutes:30}}).recorded,1);
  store[today].pray = true;
  assert.equal(stats({}).done,1);
});
