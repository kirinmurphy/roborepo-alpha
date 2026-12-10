// Which plans already have a saved case study. Plan ids are unique only within a repository, so an
// entry is found by both.
import { caseStudyStatePath, readStateFile, writeStateFile } from "./state-file.mjs";

const EMPTY = Object.freeze({ schemaVersion: 1, saved: [] });

export function ledgerPathFor(stateRoot) {
  return caseStudyStatePath(stateRoot, "written.json");
}

export function findSavedCaseStudy(stateRoot, { repositoryId, planId }) {
  return readLedger(stateRoot).saved
    .find((entry) => entry.planId === planId && entry.repositoryId === repositoryId) ?? null;
}

// Not locked: two saves in the same instant can lose one entry, and the cost is one extra article if
// that plan's close is ever run again.
export function recordSavedCaseStudy(stateRoot, entry) {
  const ledger = readLedger(stateRoot);
  writeStateFile(ledgerPathFor(stateRoot), { ...ledger, saved: [...ledger.saved, entry] });
}

function readLedger(stateRoot) {
  const file = ledgerPathFor(stateRoot);
  const ledger = readStateFile(file, EMPTY);
  if (!Array.isArray(ledger.saved)) throw new Error(`${file} does not hold a list of saved case studies; fix or remove it`);
  return ledger;
}
