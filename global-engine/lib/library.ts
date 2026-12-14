import type { DatabaseSync } from "node:sqlite";
import { contactView } from "./contact-quality";
import type { Company } from "./types";

const pageSize = 30;
const country = "COALESCE(NULLIF(trim(json_extract(c.body,'$.country')),''),j.country)";
const industry = "COALESCE(NULLIF(trim(json_extract(c.body,'$.industry')),''),j.industry)";
const name = "COALESCE(json_extract(c.body,'$.name'),'')";
const searchableName = `(${name} || ' ' || COALESCE(json_extract(c.body,'$.alternateNames'),'') || ' ' || COALESCE(json_extract(c.body,'$.brandNames'),'') || ' ' || COALESCE(json_extract(c.body,'$.groupRelations'),'') || ' ' || COALESCE(json_extract(c.body,'$.registeredName'),'') || ' ' || COALESCE(json_extract(c.body,'$.registrationId'),'') || ' ' || COALESCE(json_extract(c.body,'$.signingNotes'),''))`;
const place = ["city", "region", "state", "province", "address", "sites"]
  .map(field => `COALESCE(json_extract(c.body,'$.${field}'),'')`).join(" || ' ' || ");
const from = " FROM visible_cards c JOIN jobs j ON c.run=j.id WHERE j.kind='discover'";

export function createLibrary(db: DatabaseSync) {
  const fold = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().trim();
  db.function("archive_fold", { deterministic:true }, value => fold(String(value ?? "")));
  const countAll = db.prepare("SELECT count(*) AS n" + from);
  const options = (field: string) => db.prepare(
    `SELECT DISTINCT ${field} AS label${from} AND ${field} <> '' ORDER BY label COLLATE NOCASE`,
  );
  const countries = options(country), industries = options(industry);
  const combined = `${searchableName} || ' ' || ${country} || ' ' || ${industry} || ' ' || ${place}`;

  return (params: URLSearchParams) => {
    if (params.get("countOnly") === "1") return { total:Number(countAll.get()?.n ?? 0) };
    const bindings: string[] = [];
    let scope = from;
    for (const [key, field, exact] of [
      ["q", combined, false], ["name", searchableName, false], ["city", place, false],
      ["country", country, true], ["industry", industry, true],
    ] as const) {
      const search = fold((params.get(key) || "").slice(0, 180));
      if (!search) continue;
      scope += exact ? ` AND archive_fold(${field}) = ?` : ` AND instr(archive_fold(${field}), ?) > 0`;
      bindings.push(search);
    }
    const total = Number(db.prepare("SELECT count(*) n" + scope).get(...bindings)?.n ?? 0);
    const requested = Math.max(0, parseInt(params.get("offset") || "", 10) || 0);
    const offset = Math.min(requested, Math.floor(Math.max(0,total-1) / pageSize) * pageSize);
    const rows = db.prepare(
      `SELECT c.body, c.run, j.created, ${country} AS country, ${industry} AS industry
       ${scope} ORDER BY j.created DESC,c.run,c.position,c.id LIMIT ? OFFSET ?`,
    ).all(...bindings, pageSize, offset).map(row => {
      const company = JSON.parse(String(row.body)) as Company;
      return {
        run:String(row.run),
        created:Number(row.created),
        company:contactView({ ...company, country:String(row.country), industry:String(row.industry) }),
      };
    });
    return {
      rows, total, offset, pageSize,
      countries:countries.all().map(row=>String(row.label)),
      industries:industries.all().map(row=>String(row.label)),
    };
  };
}
