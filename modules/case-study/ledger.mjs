// Which plans already have a saved case study. Plan ids are unique only within a repository, so an
// entry is found by both.
import { caseStudyStatePath, readStateFile, writeStateFile } from "./state-file.mjs";

const EMPTY = Object.freeze({ schemaVersion: 1, saved: [] });

export function ledgerPathFor(stateRoot) {
  return caseStudyStatePath(stateRoot, "written.json");
}

export function findSavedCaseStudy(stateRoot, { repositoryId, planId }) {
  return readStateFile(ledgerPathFor(stateRoot), EMPTY).saved
    .find((entry) => entry.planId === planId && entry.repositoryId === repositoryId) ?? null;
}

export function recordSavedCaseStudy(stateRoot, entry) {
  const ledger = readStateFile(ledgerPathFor(stateRoot), EMPTY);
  writeStateFile(ledgerPathFor(stateRoot), { ...ledger, saved: [...ledger.saved, entry] });
}
