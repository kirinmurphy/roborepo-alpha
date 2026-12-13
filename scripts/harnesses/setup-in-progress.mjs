// Harnesses this process is setting up right now. The portal's harness check turns a newly found
// harness on before `roborepo config apply` writes its config, because the apply renders only enabled
// harnesses. Until that apply ends, the harness is on with no RoboRepo config, which is not a state
// to report on: checks that read enabled harnesses' config (the bot's Git settings) skip it, and the
// setup banner speaks for it instead.
//
// In-process only: the portal server both runs the setup and answers the checks.
const settingUp = new Set();

export function markHarnessesSettingUp(ids) {
  for (const id of ids) settingUp.add(id);
}

export function clearHarnessesSettingUp(ids) {
  for (const id of ids) settingUp.delete(id);
}

export const isHarnessSettingUp = (id) => settingUp.has(id);
