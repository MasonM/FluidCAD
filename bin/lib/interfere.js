/**
 * Flag validation and report formatting for `fluidcad interfere`. Pure helpers
 * so everything except talking to a server is unit-testable without spawning.
 */

/**
 * Validate `fluidcad interfere` flags and turn them into the `/api/interfere`
 * request body. Throws before any server is spawned when a flag is unusable.
 */
export function parseInterfereOptions(opts) {
  const body = {};

  if (opts.tolerance !== undefined) {
    const raw = String(opts.tolerance).trim();
    const tolerance = Number(raw);
    if (raw.length === 0 || !Number.isFinite(tolerance) || tolerance < 0) {
      throw new Error(
        `Invalid --tolerance "${opts.tolerance}". Expected a volume in document units cubed, 0 or more.`,
      );
    }
    body.tolerance = tolerance;
  }

  const instanceIds = parseIdList(opts.instances, '--instances');
  if (instanceIds) {
    body.instanceIds = instanceIds;
  }

  const shapeIds = parseIdList(opts.shapes, '--shapes');
  if (shapeIds) {
    body.shapeIds = shapeIds;
  }

  let configuration;
  if (opts.configuration !== undefined) {
    const trimmed = String(opts.configuration).trim();
    if (trimmed.length === 0) {
      throw new Error('Invalid --configuration: expected a configurations() row name or "Default".');
    }
    configuration = trimmed;
    body.configuration = trimmed;
  }

  return { body, json: opts.json === true, configuration };
}

function parseIdList(raw, flag) {
  if (raw === undefined) {
    return undefined;
  }
  const tokens = (Array.isArray(raw) ? raw : [raw])
    .flatMap((entry) => String(entry).split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (tokens.length === 0) {
    throw new Error(`Invalid ${flag}: expected at least one non-empty id.`);
  }
  return tokens;
}

/** Human-readable label for one body in an interference pair. */
export function formatBodyLabel(body) {
  if (body.instanceId) {
    return body.part ? `${body.part} (${body.instanceId})` : `${body.sceneObjectName} (${body.instanceId})`;
  }
  if (body.part) {
    return body.sceneObjectName && body.sceneObjectName !== body.part
      ? `${body.part} / ${body.sceneObjectName}`
      : body.part;
  }
  return `${body.sceneObjectName} (${body.shapeId})`;
}

/** Format a `SceneInterferenceReport` for terminal output. */
export function formatInterferenceReport(report) {
  const unit3 = `${report.unit}³`;
  const lines = [];

  if (report.ok) {
    lines.push(
      `No interference found (${report.bodies} bodies across ${report.units} units; ` +
        `${report.checked} pairs checked, tolerance ${report.tolerance} ${unit3}).`,
    );
  } else {
    if (report.clashes.length > 0) {
      const noun = report.clashes.length === 1 ? 'clash' : 'clashes';
      lines.push(
        `Interference detected: ${report.clashes.length} ${noun} ` +
          `(${report.bodies} bodies across ${report.units} units, tolerance ${report.tolerance} ${unit3}):`,
      );
      const sorted = [...report.clashes].sort((a, b) => b.volume - a.volume);
      for (const pair of sorted) {
        lines.push(`  - ${formatBodyLabel(pair.a)} <-> ${formatBodyLabel(pair.b)}: ${pair.volume} ${unit3}`);
      }
    }
    if (report.failed.length > 0) {
      const noun = report.failed.length === 1 ? 'pair' : 'pairs';
      lines.push(`Interference check failed on ${report.failed.length} ${noun}:`);
      for (const failure of report.failed) {
        lines.push(`  - ${formatBodyLabel(failure.a)} <-> ${formatBodyLabel(failure.b)}: ${failure.message}`);
      }
    }
    if (report.inconclusive) {
      lines.push(`Interference check inconclusive: ${report.inconclusive}.`);
    }
  }

  if (report.intraPart.length > 0) {
    lines.push(`Intra-part overlaps (informational, not a failure): ${report.intraPart.length}`);
    const sorted = [...report.intraPart].sort((a, b) => b.volume - a.volume);
    for (const pair of sorted) {
      lines.push(`  - ${formatBodyLabel(pair.a)} <-> ${formatBodyLabel(pair.b)}: ${pair.volume} ${unit3}`);
    }
  }

  return lines.join('\n');
}

export const INTERFERE_HELP = `
Exit codes:
  0  No clashes between parts/instances and no failed checks.
  1  One or more clashes found, a check failed or was inconclusive, or an error occurred.

Examples:
  fluidcad interfere
  fluidcad interfere -e enclosure.assembly.js --tolerance 0.01
  fluidcad interfere --configuration Check --tolerance 0.01
  fluidcad interfere --instances inst-0 inst-1 --json`;
