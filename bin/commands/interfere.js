import { basename, resolve } from 'path';
import { findEntry } from '../lib/workspace.js';
import {
  INTERFERE_HELP,
  formatInterferenceReport,
  parseInterfereOptions,
} from '../lib/interfere.js';
import {
  discoverInstance,
  getFreePort,
  getJson,
  postJson,
  probeHealth,
  startEphemeralServer,
} from '../lib/server-client.js';

/**
 * `fluidcad interfere` — run the engine's 3D interference check from a
 * terminal. Against a running server it inspects the scene already served;
 * otherwise it forks an ephemeral server, renders the entry file, runs
 * `POST /api/interfere`, and tears the server down.
 */

export function registerInterfereCommand(program) {
  program
    .command('interfere')
    .description('Check the model for overlapping solids between parts or assembly instances')
    .option('-w, --workspace <path>', 'workspace directory (defaults to cwd)')
    .option('-e, --entry <file>', 'entry model file: .part.js, .assembly.js or .fluid.js (auto-detected if only one exists)')
    .option('-p, --port <port>', 'check the running server on this port instead of discovering one')
    .option('--timeout <sec>', 'seconds to wait for the server to come up', '60')
    .option('--tolerance <volume>', 'minimum shared volume in document units cubed that counts as a clash (default: 1 mm³ in document units)')
    .option('--configuration <name>', 'the configurations() row to check (Default for the param() literals); defaults to the row on screen')
    .option('--instances <ids...>', 'restrict to these assembly instance ids (one checks against all others; two or more check only among themselves)')
    .option('--shapes <ids...>', 'restrict to these shape ids')
    .option('--json', 'print the interference report as JSON')
    .addHelpText('after', INTERFERE_HELP)
    .action(runner(runInterfere));
}

function runner(fn) {
  return async (opts) => {
    try {
      await fn(opts);
    } catch (err) {
      console.error(err?.message ?? err);
      process.exit(1);
    }
  };
}

async function runInterfere(opts) {
  // Validate all flags before starting or probing a server.
  const { body, json, configuration } = parseInterfereOptions(opts);
  const timeoutMs = parseTimeout(opts.timeout);
  const explicitPort = parsePort(opts.port);

  await withServer({ workspace: opts.workspace, entry: opts.entry, port: explicitPort, timeoutMs, configuration }, async (port) => {
    const result = await postJson(port, '/api/interfere', body);
    if (!result.ok) {
      const detail = typeof result.body?.error === 'string'
        ? result.body.error
        : (result.text.slice(0, 300) || `HTTP ${result.status}`);
      throw new Error(`Interference check failed: ${detail}`);
    }

    const report = result.body;
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatInterferenceReport(report));
    }

    if (!report?.ok) {
      process.exitCode = 1;
    }
  });
}

async function withServer({ workspace: workspaceOpt, entry: entryOpt, port: explicitPort, timeoutMs, configuration }, run) {
  const workspace = resolve(workspaceOpt ?? process.cwd());
  const attachedPort = await resolveAttachedPort(workspace, explicitPort);
  if (attachedPort !== null) {
    if (explicitPort === undefined && entryOpt) {
      const entry = findEntry(workspace, entryOpt);
      const served = await fetchServedFile(attachedPort);
      if (!served || resolve(served) !== entry) {
        process.stderr.write(
          `Note: running server on port ${attachedPort} is serving ${served ? basename(served) : 'no model'}, ` +
            `not ${basename(entry)} — using an ephemeral server.\n`,
        );
      } else {
        return run(attachedPort);
      }
    } else {
      await warnIfEntryDiffers(attachedPort, workspace, entryOpt);
      return run(attachedPort);
    }
  }

  const entry = findEntry(workspace, entryOpt);
  const port = await getFreePort();
  process.stderr.write(`Starting FluidCAD and rendering ${basename(entry)}...\n`);
  const server = await startEphemeralServer({
    workspacePath: workspace,
    entry,
    port,
    deadlineAt: Date.now() + timeoutMs,
    configuration,
  });

  try {
    return await run(port);
  } finally {
    server.kill();
  }
}

async function fetchServedFile(port) {
  const summary = await getJson(port, '/api/scene/summary');
  return summary.ok && typeof summary.body?.file === 'string' ? summary.body.file : null;
}

async function resolveAttachedPort(workspace, explicitPort) {
  if (explicitPort !== undefined) {
    if (!(await probeHealth(explicitPort))) {
      throw new Error(
        `No FluidCAD server is responding on port ${explicitPort}. ` +
          'Start one with `fluidcad serve`, or drop --port to let the CLI spawn its own.',
      );
    }
    return explicitPort;
  }
  const instance = await discoverInstance(workspace);
  return instance ? instance.port : null;
}

async function warnIfEntryDiffers(port, workspace, entryOption) {
  if (!entryOption) {
    return;
  }
  const summary = await getJson(port, '/api/scene/summary');
  const served = summary.ok && typeof summary.body?.file === 'string' ? summary.body.file : null;
  if (!served) {
    return;
  }
  const entry = findEntry(workspace, entryOption);
  if (resolve(served) !== entry) {
    process.stderr.write(
      `Warning: a FluidCAD server is already running on port ${port} — checking ${basename(served)}, ` +
        `not ${basename(entry)}. Stop that server to check a different file.\n`,
    );
  }
}

function parseTimeout(value) {
  if (value === undefined) {
    return 60_000;
  }
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Invalid --timeout "${value}": expected a number greater than 0.`);
  }
  return seconds * 1000;
}

function parsePort(value) {
  if (value === undefined) {
    return undefined;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid --port "${value}": expected a whole number between 1 and 65535.`);
  }
  return port;
}
