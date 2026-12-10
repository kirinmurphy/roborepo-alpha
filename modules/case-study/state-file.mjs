// The JSON files under `<stateRoot>/case-study/`.
import fs from "node:fs";
import path from "node:path";

export function caseStudyStatePath(stateRoot, name) {
  return path.join(stateRoot, "case-study", name);
}

// Returns `empty` only when the file does not exist. An unreadable or malformed file throws: treating
// it as empty would let the next write erase what it holds.
export function readStateFile(file, empty) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return empty;
    throw error;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON; fix or remove it`);
  }
  if (data?.schemaVersion !== empty.schemaVersion) {
    throw new Error(`${file} does not have schemaVersion ${empty.schemaVersion}; fix or remove it`);
  }
  return { ...empty, ...data };
}

// Written beside the target and renamed into place, so a crash never leaves a truncated file.
export function writeStateFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
