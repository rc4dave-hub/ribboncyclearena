import assert from "node:assert/strict";
import test from "node:test";
import { createMatch, rle, step, unrle, COLS, cellIndex, type Queued } from "./sim.ts";

const none = (): Queued => 0;

test("left turn from east faces north and steps up the grid", () => {
  const sim = createMatch([{ id: "you", name: "Rider", color: 0, bot: false }], false);
  const bike = sim.bikes[0];
  assert.ok(bike);
  assert.equal(bike.dir, 1);
  bike.queued = -1;
  step(sim, none);
  assert.equal(bike.dir, 0);
  assert.equal(bike.x, 6);
  assert.equal(bike.y, 17);
  assert.equal(bike.alive, true);
});

test("right turn from east faces south", () => {
  const sim = createMatch([{ id: "you", name: "Rider", color: 0, bot: false }], false);
  const bike = sim.bikes[0];
  assert.ok(bike);
  bike.queued = 1;
  step(sim, none);
  assert.equal(bike.dir, 2);
  assert.equal(bike.y, 19);
});

test("a wall kills and leaves the trail behind", () => {
  const sim = createMatch([{ id: "you", name: "Rider", color: 0, bot: false }], false);
  const bike = sim.bikes[0];
  assert.ok(bike);
  bike.x = 5;
  bike.y = 1;
  bike.dir = 0;
  sim.grid[cellIndex(5, 1)] = 1;
  const ev = step(sim, none);
  assert.equal(bike.alive, false);
  assert.deepEqual(ev.died, ["you"]);
  assert.equal(sim.phase, "over");
  assert.equal(sim.grid[cellIndex(5, 1)], 1);
});

test("two bikes entering one cell both die", () => {
  const sim = createMatch(
    [
      { id: "a", name: "A", color: 0, bot: false },
      { id: "b", name: "B", color: 1, bot: false },
    ],
    false,
  );
  const a = sim.bikes[0];
  const b = sim.bikes[1];
  assert.ok(a && b);
  a.x = 10;
  a.y = 10;
  a.dir = 1;
  b.x = 12;
  b.y = 10;
  b.dir = 3;
  sim.grid.fill(0);
  sim.grid[cellIndex(0, 0)] = 255;
  sim.grid[cellIndex(10, 10)] = 1;
  sim.grid[cellIndex(12, 10)] = 2;
  step(sim, none);
  assert.equal(a.alive, false);
  assert.equal(b.alive, false);
  assert.equal(sim.winnerId, null);
  assert.equal(sim.phase, "over");
});

test("last rider standing wins", () => {
  const sim = createMatch(
    [
      { id: "a", name: "A", color: 0, bot: false },
      { id: "b", name: "B", color: 1, bot: false },
    ],
    false,
  );
  const b = sim.bikes[1];
  assert.ok(b);
  b.dir = 0;
  b.x = 10;
  b.y = 1;
  sim.grid[cellIndex(10, 1)] = 2;
  const ev = step(sim, none);
  assert.equal(ev.over, true);
  assert.equal(sim.winnerId, "a");
  assert.equal(sim.bikes[0]?.place, 1);
  assert.equal(b.place, 2);
});

test("rle round-trips the grid", () => {
  const sim = createMatch([{ id: "you", name: "Rider", color: 0, bot: false }], false);
  sim.grid[cellIndex(4, 4)] = 3;
  sim.grid[cellIndex(5, 4)] = 3;
  const copy = new Uint8Array(COLS * COLS);
  unrle(rle(sim.grid), copy);
  assert.deepEqual(copy, sim.grid);
});
