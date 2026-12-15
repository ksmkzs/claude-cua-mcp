// Run the Computer Use runtime of the installed Codex desktop app without requiring the app
// itself to be running. Builds the launch environment directly from the app's bundled
// @oai/cua-repl package on every start (so it works even if the app has never been opened, stays
// aligned across app updates, and avoids starting unused browser services). When cua-proxy is
// installed, runs it in-process so each session stays at two processes: this launcher and node_repl.
import {spawn} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const DEFAULT_TOOLS = ['js', 'js_reset', 'turn_ended'];
const NODE_REL = join('Contents', 'Resources', 'cua_node', 'bin', 'node');

function bundleVersion(appPath) {
  try {
    const plist = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8');
    const m = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    return m ? m[1].trim() : null;
  } catch { return null; }
}

function compareVersions(a, b) {
  if (!a || !b) return a ? 1 : b ? -1 : 0;
  const pa = a.split('.').map(x => Number(x));
  const pb = b.split('.').map(x => Number(x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = Number.isFinite(pa[i]) ? pa[i] : 0;
    const db = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (da !== db) return da - db;
  }
  return 0;
}

/** Resolve the desktop app bundle from CODEX_APP (set by ./launch) or from the running bundled Node path. */
export function resolveApp({env = process.env, execPath = process.execPath, exists = existsSync} = {}) {
  const fromExec = execPath.endsWith(NODE_REL) ? dirname(dirname(dirname(dirname(dirname(execPath))))) : null;
  for (const candidate of [env.CODEX_APP, fromExec]) {
    if (candidate && exists(join(candidate, 'Contents', 'Resources', 'cua_node', 'bin', 'node_repl'))) return candidate;
  }
  throw new Error('Codex desktop app not found; start through ./launch or set CODEX_APP to ChatGPT.app / Codex.app');
}

/** Pick the newest available Codex Computer Use.app (preferring codexHome when equal to keep TCC continuity). */
export function resolveServiceApp(app, codexHome, {exists = existsSync, versionOf = bundleVersion} = {}) {
  const cached = join(codexHome, 'computer-use', 'Codex Computer Use.app');
  const bundled = join(app, 'Contents', 'Resources', 'cua_node', 'lib', 'node_modules', '@oai', 'sky', 'Codex Computer Use.app');
  const hasCached = exists(cached), hasBundled = exists(bundled);
  if (hasCached && hasBundled) {
    return compareVersions(versionOf(cached), versionOf(bundled)) >= 0 ? cached : bundled;
  }
  return hasBundled ? bundled : hasCached ? cached : null;
}

/** Build launch settings directly from the installed desktop app's bundled @oai/cua-repl package. */
export async function bundledSpec(app, {surfaces, codexHome, exists = existsSync, platform = process.platform, versionOf = bundleVersion} = {}) {
  const cuaNode = join(app, 'Contents', 'Resources', 'cua_node');
  const nodePath = join(cuaNode, 'bin', 'node');
  const modulesDir = join(cuaNode, 'lib', 'node_modules');
  const pkgRoot = join(modulesDir, '@oai', 'cua-repl');
  const pkgFile = join(pkgRoot, 'package.json');
  const instructionsDir = join(pkgRoot, 'instructions');
  if (!exists(pkgFile) || !exists(instructionsDir)) {
    throw new Error(`bundled @oai/cua-repl package not found under ${pkgRoot}`);
  }
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
  const envEntry = pkg.exports?.['./environment'];
  if (typeof envEntry !== 'string') {
    throw new Error(`${pkgFile} does not export "./environment"`);
  }
  const envModule = join(pkgRoot, envEntry);
  if (!exists(envModule)) {
    throw new Error(`bundled environment module not found at ${envModule}`);
  }
  const {create_launch_environment} = await import(pathToFileURL(envModule).href);
  if (typeof create_launch_environment !== 'function') {
    throw new Error(`${envModule} does not export create_launch_environment`);
  }

  const baseEnv = {
    CUA_REPL_ENABLED_SURFACES: surfaces,
    NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS: '1000',
    NODE_REPL_NODE_MODULE_DIRS: modulesDir,
    NODE_REPL_NODE_PATH: nodePath,
    NODE_REPL_TRUSTED_CODE_PATHS: `${codexHome}:${modulesDir}`,
    CODEX_HOME: codexHome,
    NODE_REPL_LAZY_TRUSTED_WORKER: '1',
  };
  const serviceApp = resolveServiceApp(app, codexHome, {exists, versionOf});
  if (serviceApp) baseEnv.SKY_CUA_SERVICE_PATH = serviceApp;
  const cliPath = join(app, 'Contents', 'Resources', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex');
  if (exists(cliPath)) baseEnv.CODEX_CLI_PATH = cliPath;

  const built = create_launch_environment({
    env: baseEnv,
    instructions_directory: pathToFileURL(instructionsDir + '/'),
    platform,
  });

  let enabledTools = DEFAULT_TOOLS;
  const templateFile = join(pkgRoot, 'plugin', '.mcp.template.json');
  if (exists(templateFile)) {
    try {
      const tpl = JSON.parse(readFileSync(templateFile, 'utf8')).mcpServers?.cua_repl;
      if (Array.isArray(tpl?.enabled_tools)) enabledTools = tpl.enabled_tools;
    } catch { /* fall back to default tool list */ }
  }
  return {enabled_tools: enabledTools, env: built};
}

/** What to run, and with which environment. */
export async function plan({env = process.env, home = homedir(), execPath = process.execPath, exists = existsSync, app = undefined, platform = process.platform, versionOf = bundleVersion} = {}) {
  const codexHome = env.CODEX_HOME ?? join(home, '.codex');
  const surfaces = env.CLAUDE_CUA_SURFACES ?? 'computer';
  const resolvedApp = app ?? resolveApp({env, execPath, exists});
  const spec = await bundledSpec(resolvedApp, {surfaces, codexHome, exists, platform, versionOf});

  const stock = join(dirname(spec.env.NODE_REPL_NODE_PATH), 'node_repl');
  const proxyDir = env.CUA_PROXY_HOME ?? join(home, '.local', 'share', 'cua-proxy');
  const proxyModule = join(proxyDir, 'proxy.mjs');
  const useProxy = !env.CLAUDE_CUA_RUNTIME && env.CUA_PROXY !== 'off' && exists(proxyModule);
  const command = env.CLAUDE_CUA_RUNTIME ?? stock;
  // Set when a running proxy has this launcher start the runtime of an updated app (see renewal below).
  const banner = env.CLAUDE_CUA_BANNER && typeof spec.env.NODE_REPL_JS_BANNER === 'string'
    ? {NODE_REPL_JS_BANNER: spec.env.NODE_REPL_JS_BANNER + env.CLAUDE_CUA_BANNER} : {};

  return {
    command,
    stock,
    proxyModule: useProxy ? proxyModule : null,
    env: {
      ...env,
      ...spec.env,
      ...banner,
      CUA_REPL_ENABLED_SURFACES: surfaces,
      ...(Array.isArray(spec.enabled_tools) ? {CUA_PROXY_TOOLS: spec.enabled_tools.join(',')} : {}),
    },
  };
}

/**
 * How a running proxy starts the runtime again after an app update: through a new ./launch, so that
 * the Node of the installed app builds the environment and is the runtime's parent. The Computer Use
 * service refuses a runtime whose parent's file is gone, which this process's is by then.
 */
export function renewal({env = process.env, args = [], dir = dirname(fileURLToPath(import.meta.url))} = {}) {
  return banner => ({command: join(dir, 'launch'), args, env: {...env, CUA_PROXY: 'off', CLAUDE_CUA_BANNER: banner}});
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let job;
  try { job = await plan(); }
  catch (error) { process.stderr.write(`claude-cua: ${error.message}\n`); process.exit(78); }

  if (job.proxyModule) {
    try {
      const log = text => process.stderr.write(`[cua-proxy] ${text}\n`);
      const {loadFilters, start} = await import(pathToFileURL(job.proxyModule).href);
      const filters = await loadFilters({env: job.env, log});
      const proxy = start({command: job.stock, args: process.argv.slice(2), env: job.env, filters, log,
        renew: renewal({args: process.argv.slice(2)})});
      for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => void proxy.stop(0));
      process.exit(await proxy.done);
    } catch (error) {
      process.stderr.write(`claude-cua: cannot start cua-proxy (${error.message}); set CUA_PROXY=off to bypass\n`);
      process.exit(1);
    }
  }

  const child = spawn(job.command, process.argv.slice(2), {env: job.env, stdio: 'inherit'});
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  child.once('error', error => { process.stderr.write(`claude-cua: cannot start ${job.command}: ${error.message}\n`); process.exit(127); });
  child.once('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}
