import assert from "node:assert/strict";
import test from "node:test";
import { awardRound, pointsForFinish, seriesChampion } from "./score.ts";
import { createMatch, step, takeStep, type Queued } from "./sim.ts";

const none = (): Queued => 0;

test("elimination points and the survivor's 80", () => {
  assert.equal(pointsForFinish(6, 6, false), 0);
  assert.equal(pointsForFinish(5, 6, false), 20);
  assert.equal(pointsForFinish(4, 6, false), 30);
  assert.equal(pointsForFinish(3, 6, false), 40);
  assert.equal(pointsForFinish(2, 6, false), 50);
  assert.equal(pointsForFinish(1, 6, true), 80);
  assert.equal(pointsForFinish(2, 2, false), 0);
  assert.equal(pointsForFinish(1, 2, true), 80);
});

test("a round adds points without dropping earlier totals", () => {
  const scores = new Map<string, number>([["a", 20]]);
  const awarded = awardRound(scores, [
    { id: "a", place: 1, alive: true },
    { id: "b", place: 2, alive: false },
  ]);
  assert.equal(awarded.gains.get("a"), 80);
  assert.equal(awarded.gains.get("b"), 0);
  assert.equal(awarded.scores.get("a"), 100);
  assert.equal(scores.get("a"), 20);
});

test("the goal picks the leader, then the better finish", () => {
  const bikes = [
    { id: "a", place: 2, alive: false },
    { id: "b", place: 1, alive: true },
  ];
  const scores = new Map([
    ["a", 240],
    ["b", 240],
  ]);
  assert.equal(seriesChampion(bikes, scores, 240), "b");
  assert.equal(seriesChampion(bikes, new Map([["a", 160]]), 240), null);
});

test("a banked clock still moves one cell", () => {
  const sim = createMatch(
    [
      { id: "a", name: "A", color: 0, bot: false },
      { id: "b", name: "B", color: 1, bot: false },
    ],
    false,
  );
  const before = sim.bikes[0]?.x;
  let acc = 30;
  let steps = 0;
  const pace = takeStep(acc, 0.5, sim.hz, true);
  acc = pace.acc;
  if (pace.step) {
    step(sim, none);
    steps += 1;
  }
  assert.equal(steps, 1);
  assert.equal(sim.bikes[0]?.x, (before ?? 0) + 1);
  assert.equal(takeStep(acc, 0, sim.hz, false).acc, 0);
});
