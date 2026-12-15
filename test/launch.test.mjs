import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {plan, renewal, resolveApp, resolveServiceApp} from '../launch.mjs';
import {addTo, removeFrom} from '../install.mjs';

function fakeApp() {
  const app = mkdtempSync(join(tmpdir(), 'claude-cua-app-'));
  const pkg = join(app, 'Contents', 'Resources', 'cua_node', 'lib', 'node_modules', '@oai', 'cua-repl');
  mkdirSync(join(app, 'Contents', 'Resources', 'cua_node', 'bin'), {recursive: true});
  mkdirSync(join(pkg, 'instructions'), {recursive: true});
  mkdirSync(join(pkg, 'plugin'), {recursive: true});
  mkdirSync(join(app, 'Contents', 'Resources', 'cua_node', 'lib', 'node_modules', '@oai', 'sky', 'Codex Computer Use.app', 'Contents'), {recursive: true});
  writeFileSync(join(app, 'Contents', 'Resources', 'cua_node', 'bin', 'node_repl'), '');
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({type: 'module', exports: {'./environment': './env.mjs'}}));
  writeFileSync(join(pkg, 'env.mjs'), `export function create_launch_environment({env}) {
    const surfaces = env.CUA_REPL_ENABLED_SURFACES.split(',');
    const services = {};
    if (surfaces.includes('browser')) services.browser = '@oai/browser-desktop/service';
    if (surfaces.includes('computer')) services.sky = '@oai/sky/service';
    return {...env, NODE_REPL_TRUSTED_SERVICES: JSON.stringify(services), NODE_REPL_JS_BANNER: 'BUNDLED;'};
  }\n`);
  writeFileSync(join(pkg, 'plugin', '.mcp.template.json'), JSON.stringify({mcpServers: {cua_repl: {enabled_tools: ['js', 'js_reset', 'turn_ended']}}}));
  return app;
}

test('resolveApp reads CODEX_APP or derives the bundle from the bundled Node path', () => {
  const nodeRepl = '/Apps/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl';
  const nodeBin = '/Apps/ChatGPT.app/Contents/Resources/cua_node/bin/node';
  assert.equal(resolveApp({env: {CODEX_APP: '/Apps/ChatGPT.app'}, execPath: '/usr/bin/node', exists: p => p === nodeRepl}), '/Apps/ChatGPT.app');
  assert.equal(resolveApp({env: {}, execPath: nodeBin, exists: p => p === nodeRepl}), '/Apps/ChatGPT.app');
  assert.throws(() => resolveApp({env: {}, execPath: '/usr/bin/node', exists: () => false}), /Codex desktop app not found/);
});

test('builds launch environment directly from the desktop app without any cached .mcp.json', async () => {
  const app = fakeApp();
  const emptyHome = mkdtempSync(join(tmpdir(), 'claude-cua-empty-'));
  const job = await plan({env: {PATH: '/bin', CUA_REPL_ENABLED_SURFACES: 'ignored'}, home: emptyHome, app});
  assert.equal(job.command, join(app, 'Contents', 'Resources', 'cua_node', 'bin', 'node_repl'));
  assert.equal(job.stock, job.command);
  assert.equal(job.proxyModule, null);
  assert.equal(job.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  assert.equal(job.env.NODE_REPL_JS_BANNER, 'BUNDLED;');
  assert.equal(job.env.NODE_REPL_TRUSTED_SERVICES, JSON.stringify({sky: '@oai/sky/service'}));
  assert.equal(job.env.NODE_REPL_LAZY_TRUSTED_WORKER, '1');
  assert.equal(job.env.SKY_CUA_SERVICE_PATH, join(app, 'Contents', 'Resources', 'cua_node', 'lib', 'node_modules', '@oai', 'sky', 'Codex Computer Use.app'));
  assert.equal(job.env.CUA_PROXY_TOOLS, 'js,js_reset,turn_ended');
  assert.equal(job.env.PATH, '/bin');
  const withBrowser = await plan({env: {CLAUDE_CUA_SURFACES: 'browser,computer'}, home: emptyHome, app});
  assert.equal(withBrowser.env.NODE_REPL_TRUSTED_SERVICES, JSON.stringify({browser: '@oai/browser-desktop/service', sky: '@oai/sky/service'}));
});

test('uses installed cua-proxy in-process, and honours CUA_PROXY=off and CLAUDE_CUA_RUNTIME', async () => {
  const app = fakeApp();
  const home = mkdtempSync(join(tmpdir(), 'claude-cua-proxy-'));
  const proxyDir = join(home, '.local', 'share', 'cua-proxy');
  mkdirSync(proxyDir, {recursive: true});
  const proxyModule = join(proxyDir, 'proxy.mjs');
  writeFileSync(proxyModule, '');
  const viaProxy = await plan({env: {}, home, app});
  assert.equal(viaProxy.proxyModule, proxyModule);
  assert.equal(viaProxy.command, viaProxy.stock);
  const proxyOff = await plan({env: {CUA_PROXY: 'off'}, home, app});
  assert.equal(proxyOff.proxyModule, null);
  assert.equal(proxyOff.command, proxyOff.stock);
  const custom = await plan({env: {CLAUDE_CUA_RUNTIME: '/custom', CLAUDE_CUA_SURFACES: 'browser,computer'}, home, app});
  assert.deepEqual([custom.command, custom.proxyModule, custom.env.CUA_REPL_ENABLED_SURFACES], ['/custom', null, 'browser,computer']);
});

test('a running proxy can have a new launcher start the runtime with the banner of its filters', async () => {
  const next = renewal({env: {PATH: '/bin', CLAUDE_CUA_SURFACES: 'computer'}, args: ['x'], dir: '/d'})('FILTERS;');
  assert.deepEqual([next.command, next.args], ['/d/launch', ['x']]);
  const home = mkdtempSync(join(tmpdir(), 'claude-cua-renew-'));
  mkdirSync(join(home, '.local', 'share', 'cua-proxy'), {recursive: true});
  writeFileSync(join(home, '.local', 'share', 'cua-proxy', 'proxy.mjs'), '');
  const job = await plan({env: next.env, home, app: fakeApp()});
  assert.equal(job.proxyModule, null);                                  // no proxy inside the proxy
  assert.equal(job.env.NODE_REPL_JS_BANNER, 'BUNDLED;FILTERS;');
});

test('fails loudly when the bundled @oai/cua-repl package is missing', async () => {
  const broken = mkdtempSync(join(tmpdir(), 'claude-cua-broken-'));
  await assert.rejects(() => plan({env: {}, home: broken, app: broken}), /bundled @oai\/cua-repl package not found/);
});

test('resolveServiceApp prefers bundled app when cached copy is missing or older', () => {
  const cached = '/home/.codex/computer-use/Codex Computer Use.app';
  const bundled = '/app/Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app';
  assert.equal(resolveServiceApp('/app', '/home/.codex', {exists: p => p === bundled}), bundled);
  assert.equal(resolveServiceApp('/app', '/home/.codex', {exists: () => true, versionOf: p => p === cached ? '1002000' : '1002056'}), bundled);
  assert.equal(resolveServiceApp('/app', '/home/.codex', {exists: () => true, versionOf: () => '1002056'}), cached);
});

test('settings: the hook and deny rule are added once and removed without touching anything else', () => {
  const mine = {hooks: {Stop: [{hooks: [{type: 'command', command: 'say done'}]}], PreToolUse: [{matcher: 'x', hooks: []}]}, permissions: {allow: ['Bash(ls)'], deny: ['Read(./secret)']}, model: 'm'};
  const once = addTo(mine, 'cua'), twice = addTo(once, 'cua');
  assert.deepEqual(twice, once);
  assert.equal(once.hooks.Stop.length, 2);
  assert.deepEqual(once.hooks.StopFailure[0].hooks[0], {type: 'mcp_tool', server: 'cua', tool: 'turn_ended', timeout: 15,
    input: {hook_event_name: 'Stop', session_id: '${session_id}', turn_id: '${prompt_id}'}});
  assert.deepEqual(once.permissions.deny, ['Read(./secret)', 'mcp__cua__js_add_node_module_dir']);
  assert.deepEqual(removeFrom(once, 'cua'), mine);
  assert.deepEqual(removeFrom(addTo({}, 'cua'), 'cua'), {permissions: {}});
  assert.deepEqual(removeFrom(once, 'other'), once);
});
