// SQLite's NOCASE only folds ASCII. Persist a locale-independent key so
// uniqueness does not depend on registering a collation on every connection.
export function labelKey(name: string) {
  // Lower first for capital sharp S, then fold expansions (ß/ss) and
  // contextual forms (σ/ς) to one key. The seeded ASCII keys are lowercase.
  return name.trim().normalize("NFC").toLowerCase().toUpperCase().toLowerCase().normalize("NFC");
}
