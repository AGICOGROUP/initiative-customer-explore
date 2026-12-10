type Row = { region: string; group: string; site: string };
const regionKeys = ["name", "nome", "nom", "nombre", "region", "state"];
const groupKeys = ["groups", "grupos", "groupes"];
const siteKeys = ["sites", "plants", "cities", "cidades", "ciudades", "villes", "facilities"];
type RecordValue = Record<string, unknown>;

const object = (value: unknown): RecordValue | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : undefined;
const first = (record: RecordValue, keys: string[]) => keys.map(key => record[key]).find(value => value !== undefined);
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/** Parse only JSON-compatible object declarations. The source script never executes. */
export function staticDirectoryRows(source: string): Row[] {
  if (source.length > 450_000 || !/(?:groups|grupos|groupes)"?\s*:\s*\[/iu.test(source)) return [];
  const rows: Row[] = [];
  const declaration = /(?:^|[;\n>])\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(\{[\s\S]*?\}|\[[\s\S]*?\])\s*;/gu;
  const token = /"(?:\\.|[^"\\])*"|([A-Za-z_$][\w$]*)(?=\s*:)|,(?=\s*[\]}])/gu;
  for (const match of source.matchAll(declaration)) {
    let regions: unknown[];
    try {
      const parsed: unknown = JSON.parse(match[1].replace(token, (text, key?: string) =>
        key ? JSON.stringify(key) : text === "," ? "" : text));
      const indexed = object(parsed);
      regions = indexed ? Object.values(indexed) : array(parsed);
    } catch { continue; }
    for (const value of regions) {
      const region = object(value);
      if (!region) continue;
      const regionName = first(region, regionKeys);
      if (typeof regionName !== "string" || !regionName.trim()) continue;
      for (const node of array(first(region, groupKeys))) {
        const group = object(node);
        if (!group) continue;
        const groupName = first(group, regionKeys);
        if (typeof groupName !== "string" || !groupName.trim()) continue;
        for (const site of array(first(group, siteKeys))) {
          if (typeof site === "string" && site.trim())
            rows.push({ region: regionName.slice(0, 300), group: groupName.slice(0, 300), site: site.slice(0, 300) });
          if (rows.length >= 3000) return rows;
        }
      }
    }
  }
  return rows;
}
