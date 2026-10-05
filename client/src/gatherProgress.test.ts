import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import type { MarchView } from '../../shared/src/protocol.ts';
import { formatCompact } from '../../shared/src/format.ts';
import { gatherMs, gatherRate } from '../../shared/src/march.ts';
import { gatherProgressKey, gatherProgressLines, ownGatherAt } from './gatherProgress.ts';

const balance = loadBalance();
const HOUR = 3_600_000;

function march(over: Partial<MarchView>): MarchView {
  const arriveAt = 10 * 60_000;
  const amount = 1000;
  return {
    id: 7,
    kind: 'gather',
    state: 'gathering',
    fromX: 100,
    fromY: 100,
    toX: 110,
    toY: 105,
    resource: 'food',
    nodeLevel: 1,
    capacity: amount,
    amount,
    troops: null,
    loot: null,
    departAt: 0,
    arriveAt,
    gatherUntil: arriveAt + gatherMs(balance, amount, 'gather', 1),
    returnAt: null,
    nextEventAt: arriveAt + gatherMs(balance, amount, 'gather', 1),
    ...over,
  };
}

test('the node panel tells how much the own caravan has loaded out of how much, and how long is left', () => {
  const m = march({});
  const now = m.arriveAt + HOUR / 4;
  const loaded = Math.floor(gatherRate(balance, 'gather', 1) / 4);
  const lines = gatherProgressLines(balance, m, now);
  assert.equal(lines[0], `Ваш обоз: провиант ${formatCompact(loaded)} из ${formatCompact(1000)}`);
  assert.match(lines[1]!, /^Собирает ещё .+, потом домой$/);
});

test('a gathering army is named with its soldiers; a march on the way says when it arrives', () => {
  const army = march({ kind: 'forage', troops: { inf1: 12 } });
  assert.match(gatherProgressLines(balance, army, army.arriveAt + 1)[0]!, /^Ваше войско \(12 воинов\): провиант /);
  const going = march({ state: 'going', gatherUntil: null });
  assert.deepEqual(gatherProgressLines(balance, going, going.arriveAt - 90_000), ['Ваш обоз в пути сюда: прибудет через 1 мин 30 с']);
});

test('only the own gathering march on that node counts; one heading home does not', () => {
  const here = march({});
  const home = march({ id: 8, state: 'returning' });
  const elsewhere = march({ id: 9, toX: 1 });
  const hunt = march({ id: 10, kind: 'hunt' });
  assert.equal(ownGatherAt([home, elsewhere, hunt], 110, 105), null);
  assert.equal(ownGatherAt([home, elsewhere, here], 110, 105), here);
});

test('the panel key changes as the load grows, so the panel is redrawn', () => {
  const m = march({});
  const a = gatherProgressKey(balance, m, m.arriveAt + 1000);
  const b = gatherProgressKey(balance, m, m.arriveAt + HOUR / 2);
  assert.notEqual(a, b);
  assert.equal(gatherProgressKey(balance, null, 0), '');
});
