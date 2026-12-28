import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDesktopDisplayLabel,
  matchDesktopDisplayForSlot,
  parseDesktopAuthHandoffParams,
  resolveWorkspaceDesktopAssignments,
  sanitizeDesktopReplayFileName,
  type DesktopDisplaySource,
} from './desktopBridge.ts';
import { normalizeSensorSlots } from './sensorRoi.ts';

const DISPLAYS: DesktopDisplaySource[] = [
  {
    sourceId: 'screen:101:0',
    displayId: '2528732444',
    name: 'Monitor Principal',
    width: 1920,
    height: 1080,
    x: 0,
    y: 0,
    scaleFactor: 1,
    isPrimary: true,
  },
  {
    sourceId: 'screen:102:0',
    displayId: '2779098405',
    name: 'Monitor Esquerda',
    width: 1920,
    height: 1080,
    x: -1920,
    y: 0,
    scaleFactor: 1,
    isPrimary: false,
  },
  {
    sourceId: 'screen:103:0',
    displayId: '3112200101',
    name: 'Monitor Direita',
    width: 2560,
    height: 1440,
    x: 1920,
    y: 0,
    scaleFactor: 1.25,
    isPrimary: false,
  },
];

describe('desktopBridge', () => {
  it('matches monitors by exact displayId, physical bounds fallback, and name fallback', () => {
    const byId = matchDesktopDisplayForSlot({ desktopDisplayId: '2779098405' }, DISPLAYS);
    assert.equal(byId?.sourceId, 'screen:102:0');

    // Simulates Windows changing displayId after GPU driver update while physical layout stays identical
    const byBounds = matchDesktopDisplayForSlot(
      {
        desktopDisplayId: 'old-id-999',
        desktopBounds: { x: -1920, y: 0, width: 1920, height: 1080 },
      },
      DISPLAYS
    );
    assert.equal(byBounds?.displayId, '2779098405');

    const byName = matchDesktopDisplayForSlot(
      {
        desktopDisplayId: 'gone',
        desktopDisplayName: 'Monitor Direita',
      },
      DISPLAYS
    );
    assert.equal(byName?.displayId, '3112200101');
  });

  it('builds a conflict-free auto-connect plan per workspace and skips unbound or disabled slots', () => {
    const slots = normalizeSensorSlots([
      {
        slot: 1,
        name: 'Principal Profit',
        enabled: true,
        desktopDisplayId: '2528732444',
        desktopDisplayName: 'Monitor Principal',
        desktopBounds: { x: 0, y: 0, width: 1920, height: 1080 },
        rois: [],
      },
      {
        slot: 2,
        name: 'Auxiliar',
        enabled: true,
        desktopDisplayId: '2779098405',
        rois: [],
      },
      {
        slot: 3,
        name: 'Desativada',
        enabled: false,
        desktopDisplayId: '3112200101',
        rois: [],
      },
      {
        slot: 4,
        name: 'Sem vinculo',
        enabled: true,
        rois: [],
      },
    ]);

    // Verify normalizeSensorSlots preserved desktop binding fields
    assert.equal(slots[0].desktopDisplayId, '2528732444');
    assert.deepEqual(slots[0].desktopBounds, { x: 0, y: 0, width: 1920, height: 1080 });

    const plan = resolveWorkspaceDesktopAssignments(slots, DISPLAYS);
    assert.equal(plan.length, 2);
    assert.equal(plan[0].slot.slot, 1);
    assert.equal(plan[0].display.sourceId, 'screen:101:0');
    assert.equal(plan[1].slot.slot, 2);
    assert.equal(plan[1].display.sourceId, 'screen:102:0');
  });

  it('formats monitor labels cleanly and sanitizes replay filenames against traversal', () => {
    assert.equal(formatDesktopDisplayLabel(DISPLAYS[0], 0), 'Monitor Principal · 1920×1080 · Principal');
    assert.equal(
      sanitizeDesktopReplayFileName('../../evil/2026-12-28_WDO:1?.webm'),
      '._._evil_2026-12-28_WDO_1_.webm'
    );
  });

  it('strictly validates desktop auth loopback handoff query parameters', () => {
    const validState = '0123456789abcdef0123456789abcdef0123456789abcdef';
    assert.deepEqual(
      parseDesktopAuthHandoffParams(`?desktop_auth_port=54321&desktop_auth_state=${validState}`),
      { port: 54321, state: validState }
    );
    assert.equal(parseDesktopAuthHandoffParams(`?desktop_auth_port=80&desktop_auth_state=${validState}`), null);
    assert.equal(parseDesktopAuthHandoffParams(`?desktop_auth_port=70000&desktop_auth_state=${validState}`), null);
    assert.equal(parseDesktopAuthHandoffParams('?desktop_auth_port=54321&desktop_auth_state=short'), null);
    assert.equal(parseDesktopAuthHandoffParams('?desktop_auth_port=abc&desktop_auth_state=' + validState), null);
    assert.equal(parseDesktopAuthHandoffParams(''), null);
  });

  it('matches primary monitor fallback and relaxed bounds when Windows shifts displayId or DPI', () => {
    const byRelaxed = matchDesktopDisplayForSlot(
      {
        desktopDisplayId: 'old-id',
        desktopBounds: { x: -1905, y: 12, width: 1920, height: 1080 },
      },
      DISPLAYS
    );
    assert.equal(byRelaxed?.displayId, '2779098405');

    const byPrimary = matchDesktopDisplayForSlot(
      {
        desktopDisplayId: 'expired-id',
        desktopDisplayName: 'Monitor 1 (Principal)',
        desktopBounds: { x: 0, y: 0, width: 1536, height: 864 },
      },
      DISPLAYS
    );
    assert.equal(byPrimary?.displayId, '2528732444');
  });
});
