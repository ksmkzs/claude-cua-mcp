import test from 'node:test';
import assert from 'node:assert/strict';
import {judge} from '../scripts/check_app.mjs';

const tools = ['js', 'js_reset', 'turn_ended'];
const good = {tools, text: 'CHECK {"apps":14,"errors":[]}', error: null, stderr: ''};
const opened = {tools, text: 'OPENED Invalid app: No Such App (check)', error: null, stderr: ''};
const doc = (text, stderr = '') => ({tools, text, error: null, stderr});

test('a working app passes every check, with and without the profile', () => {
  const plain = judge({opened, inventory: good, profileInstalled: false});
  assert.deepEqual(plain.map(c => c.ok), [true, true, true, true]);
  const profiled = judge({opened, inventory: good, profileInstalled: true,
    profiled: doc('Use cua_repl. getState getAXState > Context profile: short'), stock: doc('x'.repeat(500))});
  assert.equal(profiled.length, 7);
  assert.ok(profiled.every(c => c.ok));
});

test('each thing an app update can break is named', () => {
  const failed = judge({opened, inventory: {...good, text: 'CHECK {"apps":0,"errors":["Native apps: Error: Sky Computer Use native pipe startup failed"]}'}, profileInstalled: false});
  assert.deepEqual(failed.map(c => c.ok), [true, true, false, true]);
  assert.match(failed[2].detail, /native pipe startup failed/);
  const moreTools = judge({opened, inventory: {...good, tools: ['js', 'js_new', 'js_reset', 'turn_ended']}, profileInstalled: false});
  assert.equal(moreTools[1].ok, false);
  const layoutChanged = judge({opened, inventory: good, profileInstalled: true,                    // the filter no longer recognises the text
    profiled: doc('y'.repeat(500) + ' getState getAXState cua_repl'), stock: doc('y'.repeat(500) + ' getState getAXState cua_repl')});
  assert.deepEqual(layoutChanged.map(c => c.ok), [true, true, true, true, true, false, true]);
  const notLoaded = judge({opened, inventory: good, profileInstalled: true,
    profiled: doc('short Context profile getState getAXState cua_repl', '[cua-proxy] filter docs.mjs was not loaded: boom'), stock: doc('x'.repeat(500))});
  assert.equal(notLoaded[4].ok, false);
  const guardBroken = judge({inventory: good, profileInstalled: false, opened: {...opened, text: "OPENED 'get' on proxy: property 'get_app_state' is read-only"}});
  assert.equal(guardBroken[3].ok, false);
});

test('the agent clipboard is checked when it is installed', () => {
  const base = {inventory: {tools: [], text: ''}, opened: {text: ''}, profileInstalled: false};
  const named = more => judge({...base, ...more}).find(c => /clipboard/.test(c.name));
  assert.equal(named({}), undefined);
  assert.equal(named({clipboard: {text: 'CLIPBOARD agent-日本'}}).ok, true);
  assert.equal(named({clipboard: {text: 'CLIPBOARD cua-proxy: the agent clipboard did not answer (EPERM).'}}).ok, false);
});
