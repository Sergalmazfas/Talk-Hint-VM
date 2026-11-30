/** Pure routing rules shared by the real browser graph and offline tests. */
export const ROLES = ["ownerMic", "headphones", "zoomIn", "zoomOut"];
export const PREFS_KEY = "talkhint.meeting.devices.v1";
export const isBlackHole = (label) => /blackhole/i.test(label);
export const isBlackHoleChannels = (label, channels) =>
  new RegExp(`blackhole\\s*${channels}\\s*ch\\b`, "i").test(label);

export function validateDevices(selection, devices) {
  const resolved = {};
  for (const role of ROLES) {
    const kind = role === "ownerMic" || role === "zoomIn" ? "audioinput" : "audiooutput";
    const device = devices.find(d => d.deviceId === selection[role] && d.kind === kind);
    if (!device || !device.label || ["default", "communications", ""].includes(device.deviceId)) {
      throw new Error("Выберите все четыре конкретных устройства. «По умолчанию» не подходит.");
    }
    resolved[role] = device;
  }
  if (isBlackHole(resolved.ownerMic.label) || isBlackHole(resolved.headphones.label)) {
    throw new Error("Мой микрофон и наушники должны быть физическими устройствами, не BlackHole.");
  }
  if (!isBlackHoleChannels(resolved.zoomIn.label, 16) ||
      !isBlackHoleChannels(resolved.zoomOut.label, 2)) {
    throw new Error("Звук из видеозвонка: BlackHole 16ch. Выход в видеозвонок: BlackHole 2ch.");
  }
  return resolved;
}

/** A measured level sequence must match both quiet and active pilot windows. */
export function evaluateLoop(levels, pattern) {
  if (levels.length !== pattern.length || !levels.every(Number.isFinite)) return false;
  const active = levels.filter((_, i) => pattern[i] === 1);
  const quiet = levels.filter((_, i) => pattern[i] === 0);
  if (!active.length || !quiet.length) return false;
  const minActive = Math.min(...active);
  const maxQuiet = Math.max(...quiet);
  return minActive > 0.002 && minActive > maxQuiet * 4;
}

export function readPreferences(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(PREFS_KEY) || "{}");
    return Object.fromEntries(ROLES.filter(k => typeof parsed[k] === "string").map(k => [k, parsed[k]]));
  } catch { return {}; }
}
