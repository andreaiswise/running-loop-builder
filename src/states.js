// US states and DC, so the address box can tell when you've typed one.

export const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
  CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

const BY_NAME = Object.fromEntries(Object.entries(STATES).map(([code, name]) => [name.toLowerCase(), code]));
const NAMES_LONGEST_FIRST = Object.keys(BY_NAME).sort((a, b) => b.length - a.length);

// "Rockville MD", "Rockville, md", "Rockville Maryland" all become
// { place: 'Rockville', code: 'MD', name: 'Maryland' }. No state: null.
export function splitState(text) {
  const t = text.trim().replace(/[,\s]+$/, '');
  const lower = t.toLowerCase();

  for (const name of NAMES_LONGEST_FIRST) {
    if (lower.endsWith(' ' + name) || lower.endsWith(',' + name)) {
      const place = t.slice(0, t.length - name.length).replace(/[,\s]+$/, '');
      if (place) return { place, code: BY_NAME[name], name: STATES[BY_NAME[name]] };
    }
  }

  const m = t.match(/^(.+?)[,\s]+([A-Za-z]{2})$/);
  if (m && STATES[m[2].toUpperCase()]) {
    const code = m[2].toUpperCase();
    return { place: m[1].trim(), code, name: STATES[code] };
  }
  return null;
}
