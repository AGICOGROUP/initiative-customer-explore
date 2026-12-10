import { z } from "zod";

const value = z.string().trim().min(1).max(650);
const reference = z.object({
  source_id: z.number().int().min(1).max(12),
  quote: z.string().trim().min(8).max(1000),
  entity_quote: z.string().trim().min(3).max(650),
}).strict();
const citedValue = reference.extend({ value });
const grade = z.enum(["AA", "A", "B", "C", "C1"]);
const companyResult = z.object({
  company_id: z.string().min(1).max(128),
  website: citedValue.nullable(),
  address: citedValue.nullable(),
  company_email: citedValue.nullable(),
  switchboard: citedValue.nullable(),
  company_profile: citedValue.nullable(),
  scale: citedValue.nullable(),
  rating: grade.nullable(),
  contacts: z.array(reference.extend({
    name: z.string().trim().min(2).max(160),
    title: z.string().trim().min(2).max(180),
    work_email: citedValue.nullable(),
    work_phone: citedValue.nullable(),
  })).max(2),
}).strict();
const batch = z.array(companyResult);
export type FollowUpGrade = z.infer<typeof grade>;
export const arrayFormat = { type: "json_schema", name: "company_follow_up", strict: true,
  schema: z.toJSONSchema(batch, { target: "draft-7" }) };

type Reference = z.infer<typeof reference>;
type CitedValue = z.infer<typeof citedValue>;
export type Finding = {
  field: "website" | "address" | "officeEmail" | "officePhone" | "person" | "personEmail" | "personPhone" | "profile" | "scale";
  value: string; name: string; role: string; quote: string; entityQuote: string; page: number;
  routing?: {owner:string;instruction:string};
  roleStatus?: "current" | "needs_review" | "historical"; publishedAt?: string;
};

export function parseCompanyArray(content: string, expected: ReadonlyMap<string, number>) {
  const parsed = batch.parse(JSON.parse(content));
  if (!parsed.length) return [];
  if (parsed.length !== expected.size || new Set(parsed.map(entry => entry.company_id)).size !== expected.size ||
      parsed.some(entry => !expected.has(entry.company_id))) throw Error("二次背调回执编号与输入不一致");
  return parsed.map(entry => {
    const pageCount = expected.get(entry.company_id)!;
    const findings: Finding[] = [];
    const take = (field: Finding["field"], evidence: Reference, value: string, name = "", role = "") => {
      if (evidence.source_id > pageCount) throw Error("二次背调来源编号不属于本企业");
      findings.push({ field, value, name, role, page: evidence.source_id, quote: evidence.quote, entityQuote: evidence.entity_quote });
    };
    const singleton = (field: Finding["field"], evidence: CitedValue | null) => {
      if (evidence) take(field, evidence, evidence.value);
    };
    singleton("website", entry.website);
    singleton("address", entry.address);
    singleton("officeEmail", entry.company_email);
    singleton("officePhone", entry.switchboard);
    singleton("profile", entry.company_profile);
    singleton("scale", entry.scale);
    for (const person of entry.contacts) {
      take("person", person, person.name, person.name, person.title);
      if (person.work_email) take("personEmail", person.work_email, person.work_email.value, person.name, person.title);
      if (person.work_phone) take("personPhone", person.work_phone, person.work_phone.value, person.name, person.title);
    }
    return { id: entry.company_id, rating: entry.rating, findings };
  });
}
