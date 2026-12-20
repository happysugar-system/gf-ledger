// Vehicle list grouping derived from the vehicle ledger's 管理区分 and 区分/ステータス.
// The value "余剰" in 管理区分 is presented to staff as "代車余剰".
export const DEFAULT_MANAGEMENT_GROUP = '通常管理';

export function managementGroup(vehicle) {
  return String(vehicle?.['管理区分'] ?? '').trim() || DEFAULT_MANAGEMENT_GROUP;
}

export function displayManagementGroup(value) {
  const name = String(value ?? '').trim() || DEFAULT_MANAGEMENT_GROUP;
  return name === '余剰' ? '代車余剰' : name;
}

export function groupNames(vehicles) {
  const categories = [...new Set((vehicles || []).map(managementGroup))]
    .filter(name => name !== DEFAULT_MANAGEMENT_GROUP && name !== '余剰' && name !== '空車' && name !== '代車余剰');
  return ['すべて', '空車', '代車余剰', ...categories];
}

export function matchesGroup(vehicle, name) {
  if (name === 'すべて') return true;
  if (name === '空車') return String(vehicle?.['区分/ステータス'] ?? '').trim() === '空車';
  if (name === '代車余剰') return ['余剰', '代車余剰'].includes(managementGroup(vehicle));
  return managementGroup(vehicle) === name;
}

export function groupVehicles(vehicles) {
  const groups = new Map();
  for (const vehicle of vehicles || []) {
    const name = managementGroup(vehicle);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(vehicle);
  }
  return [...groups.entries()].map(([name, items]) => ({
    name: displayManagementGroup(name),
    sourceName: name,
    items
  }));
}
