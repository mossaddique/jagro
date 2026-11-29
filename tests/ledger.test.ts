import test from "node:test";
import assert from "node:assert";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fill } from "../packages/pipeline/src/fill.ts";
import { learnMapping, undoLearnedMapping, loadLearnedRules } from "../packages/pipeline/src/ledger.ts";

const FIXTURES = join(process.cwd(), "fixtures", "learning");

test("Two-visit learning cycle", async () => {
  const dir1 = join(FIXTURES, "learn-01-first");
  const dir2 = join(FIXTURES, "learn-02-next");
  
  const testDataDir = join(process.cwd(), "data-test-ledger");
  process.env.JAGRO_DATA_DIR = testDataDir;
  
  if (existsSync(testDataDir)) rmSync(testDataDir, { recursive: true, force: true });
  if (existsSync(join(dir1, "filled.json"))) rmSync(join(dir1, "filled.json"));
  if (existsSync(join(dir2, "filled.json"))) rmSync(join(dir2, "filled.json"));
  
  const f1 = await fill(dir1, { offline: true });
  const timingItem = f1.items["timing"];
  assert.equal(timingItem.status, "needs human", "Should be unrecognized phrase initially");
  
  // Correction
  learnMapping({
    itemId: "timing",
    label: "When should the project be carried out?",
    phrase: "cows come home",
    option: "p1",
    visitId: "learn-01-first",
    evidenceQuote: "Learned from correction on learn-01-first"
  });
  
  // Run on visit 2
  const f2 = await fill(dir2, { offline: true });
  const timing2 = f2.items["timing"];
  assert.equal(timing2.status, "filled", "Should be cleanly auto-filled after learning");
  assert.equal(timing2.value, "As soon as possible");
  assert.equal(timing2.evidence.some(e => e.type === "human" && (e as any).ref.includes("Learned from correction")), true);
  
  // Undo
  const rules = loadLearnedRules();
  assert.equal(rules.length, 1);
  undoLearnedMapping(rules[0].id);
  
  // Run again, should be needs human again
  const f3 = await fill(dir2, { offline: true });
  assert.equal(f3.items["timing"].status, "needs human", "Should revert to needs human after undo");
  
  // Cleanup
  rmSync(testDataDir, { recursive: true, force: true });
  delete process.env.JAGRO_DATA_DIR;
});
