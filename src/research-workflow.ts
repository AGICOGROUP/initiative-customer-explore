import { researchProfileDefaults } from "./company-discovery";
import type { ResearchInput } from "./domain";

const production = /水泥厂|水泥生产(?:线|企业|商|厂家)?|熟料厂|熟料生产|水泥粉磨|粉磨(?:厂|站)|\b(?:(?:cement|clinker) (?:plants?|manufactur\w*|producers?|mills?|production)|cementer[ií]as?|cimenteries?|usinas de cimento|f[aá]bricas de cimento|nh[aà] m[aá]y xi m[aă]ng)\b/iu;
const otherTargets = /混凝土|搅拌站|砂浆|预制|砖厂|建筑公司|工程承包|经销|贸易商|\b(?:ready[ -]?mix|concrete|batching|precast|mortar|contractors?|distributors?|retail|terminal)\b/iu;

export function defaultResearchWorkflow(input: ResearchInput): ResearchInput {
  if (input.workflow || input.profileStrategy || !["discover", "discover_contacts"].includes(input.mode))
    return researchProfileDefaults(input);
  const type = input.type.trim();
  const scope = [input.type, input.product, input.notes].join("\n");
  const neutral = /^(?:生产商|生产企业|制造商|客户|运营商|plants?|producers?|manufacturers?|operators?)$/iu;
  const typedCementBusiness = /水泥|熟料|\b(?:cement|clinker)\b/iu.test(type) && !otherTargets.test(type);
  const targets = production.test(type) ? type : !type || neutral.test(type) || typedCementBusiness ? scope : type;
  // The target industry takes precedence over equipment sold for another line.
  return production.test(targets) && !otherTargets.test(targets) ?
    { ...input, workflow: "customer-explore-pro" } : researchProfileDefaults(input);
}
