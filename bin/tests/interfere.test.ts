import { describe, it, expect } from 'vitest';
import { Command } from 'commander';
import { formatBodyLabel, formatInterferenceReport, parseInterfereOptions } from '../lib/interfere.js';
import { registerInterfereCommand } from '../commands/interfere.js';

describe('parseInterfereOptions', () => {
  it('sends an empty request body by default so the server applies its default tolerance', () => {
    expect(parseInterfereOptions({})).toEqual({ body: {}, json: false, configuration: undefined });
  });

  it('parses tolerance, configuration, instances, shapes, and json flags', () => {
    expect(parseInterfereOptions({
      tolerance: ' 0.01 ',
      configuration: ' Check ',
      instances: ['inst-0', 'inst-1,inst-2'],
      shapes: ['shape-a, shape-b'],
      json: true,
    })).toEqual({
      body: {
        tolerance: 0.01,
        configuration: 'Check',
        instanceIds: ['inst-0', 'inst-1', 'inst-2'],
        shapeIds: ['shape-a', 'shape-b'],
      },
      json: true,
      configuration: 'Check',
    });

    expect(parseInterfereOptions({ tolerance: '0' }).body).toEqual({ tolerance: 0 });
  });

  it('rejects empty configuration values', () => {
    expect(() => parseInterfereOptions({ configuration: '' })).toThrow(/Invalid --configuration/);
    expect(() => parseInterfereOptions({ configuration: '   ' })).toThrow(/Invalid --configuration/);
  });

  it('rejects negative, empty, or non-finite tolerance values before spawning a server', () => {
    for (const tolerance of ['', '   ', '-0.01', 'tiny', 'NaN', 'Infinity']) {
      expect(() => parseInterfereOptions({ tolerance }))
        .toThrow(/Invalid --tolerance ".*"\. Expected a volume in document units cubed, 0 or more\./);
    }
  });

  it('rejects empty instance or shape id lists', () => {
    expect(() => parseInterfereOptions({ instances: [' , '] })).toThrow(/Invalid --instances/);
    expect(() => parseInterfereOptions({ shapes: [''] })).toThrow(/Invalid --shapes/);
  });
});

describe('formatBodyLabel', () => {
  it('labels assembly instances, parts, and bare root bodies clearly', () => {
    expect(formatBodyLabel({
      shapeId: 's1', sceneObjectId: 'o1', sceneObjectName: 'Extrude 1', part: 'Left Panel', instanceId: 'inst-0',
    })).toBe('Left Panel (inst-0)');

    expect(formatBodyLabel({
      shapeId: 's1', sceneObjectId: 'o1', sceneObjectName: 'Extrude 1', part: 'BasePlate',
    })).toBe('BasePlate / Extrude 1');

    expect(formatBodyLabel({
      shapeId: 's1', sceneObjectId: 'o1', sceneObjectName: 'Extrude 1', part: null,
    })).toBe('Extrude 1 (s1)');
  });
});

describe('formatInterferenceReport', () => {
  const bodyA = { shapeId: 's1', sceneObjectId: 'o1', sceneObjectName: 'Extrude 1', part: 'Key', instanceId: 'inst-0' };
  const bodyB = { shapeId: 's2', sceneObjectId: 'o2', sceneObjectName: 'Extrude 1', part: 'Felt', instanceId: 'inst-1' };
  const bodyC = { shapeId: 's3', sceneObjectId: 'o3', sceneObjectName: 'Extrude 2', part: 'Frame', instanceId: 'inst-2' };

  it('summarizes a clean pass', () => {
    const text = formatInterferenceReport({
      ok: true,
      bodies: 12,
      units: 12,
      checked: 9,
      rejectedByBounds: 57,
      clashes: [],
      intraPart: [],
      failed: [],
      tolerance: 0.01,
      unit: 'mm',
    });
    expect(text).toBe('No interference found (12 bodies across 12 units; 9 pairs checked, tolerance 0.01 mm³).');
  });

  it('lists clashes sorted by descending volume', () => {
    const text = formatInterferenceReport({
      ok: false,
      bodies: 3,
      units: 3,
      checked: 3,
      rejectedByBounds: 0,
      clashes: [
        { a: bodyA, b: bodyB, volume: 0.42 },
        { a: bodyA, b: bodyC, volume: 12.5 },
      ],
      intraPart: [],
      failed: [],
      tolerance: 0.01,
      unit: 'mm',
    });
    const lines = text.split('\n');
    expect(lines[0]).toBe('Interference detected: 2 clashes (3 bodies across 3 units, tolerance 0.01 mm³):');
    expect(lines[1]).toBe('  - Key (inst-0) <-> Frame (inst-2): 12.5 mm³');
    expect(lines[2]).toBe('  - Key (inst-0) <-> Felt (inst-1): 0.42 mm³');
  });

  it('reports failed checks, inconclusive verdicts, and informational intra-part overlaps', () => {
    const text = formatInterferenceReport({
      ok: false,
      inconclusive: 'all 2 bodies belong to one instance; overlaps inside a instance are reported under intraPart and never fail',
      bodies: 2,
      units: 1,
      checked: 1,
      rejectedByBounds: 0,
      clashes: [],
      intraPart: [{ a: bodyA, b: bodyA, volume: 5 }],
      failed: [{ a: bodyA, b: bodyB, message: 'boolean error' }],
      tolerance: 1,
      unit: 'mm',
    });
    expect(text).toContain('Interference check failed on 1 pair:');
    expect(text).toContain('Key (inst-0) <-> Felt (inst-1): boolean error');
    expect(text).toContain('Interference check inconclusive:');
    expect(text).toContain('Intra-part overlaps (informational, not a failure): 1');
  });
});

describe('fluidcad interfere — the command', () => {
  function interfereCommand(): Command {
    const program = new Command();
    registerInterfereCommand(program);
    return program.commands.find((c) => c.name() === 'interfere')!;
  }

  it('registers with workspace, server, tolerance, filter, and json flags', () => {
    const cmd = interfereCommand();
    expect(cmd).toBeDefined();
    const flags = cmd.options.map((o) => o.long);
    expect(flags).toEqual(expect.arrayContaining([
      '--workspace', '--entry', '--port', '--timeout', '--tolerance', '--configuration', '--instances', '--shapes', '--json',
    ]));
    // Tolerance has no CLI default so the server applies its unit-aware 1 mm³ default when omitted.
    expect(cmd.options.find((o) => o.long === '--tolerance')!.defaultValue).toBeUndefined();
  });

  it('documents exit codes and examples in help output', () => {
    let help = '';
    const cmd = interfereCommand();
    cmd.configureOutput({ writeOut: (text) => { help += text; } });
    cmd.outputHelp();
    expect(help).toContain('Exit codes:');
    expect(help).toContain('--tolerance');
    expect(help).toContain('--json');
  });
});
