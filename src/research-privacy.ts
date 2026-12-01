const cpf = /(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/gu;
const labelledID = /(?<!CNPJ\s*\/\s*)\b(CPF(?:\s*\/\s*MF)?|RG(?:\s*\/\s*SSP)?|passaporte|passport|c[eé]dula de identidad|documento de identidade|DNI)(?!\p{L})\s*(?:(?:n[.\s]?[º°o]\.?|n\.|n[uú]mero|number)\s*)?[:=#-]?\s*(?=[a-z\d.-]*\d)[a-z]{0,4}\d[\d.x-]{3,20}(?![\w/-])/giu;
const combinedID = /\b(CPF\s*\/\s*CNPJ|CNPJ\s*\/\s*CPF)\s*(?:(?:n[.\s]?[º°o]\.?|n[uú]mero)\s*)?[:=]?\s*\d{11}(?![\d/.-])/giu;
const homeAddress = /\b(endere[cç]o residencial|resid[eê]ncia particular|domic[ií]lio pessoal|residente e domiciliad[oa](?:\s+na|\s+no|\s+em)?|residential address|home address|domicilio particular)\b\s*:?\s*.*?(?=;|\n|$|\.\s+(?:A |O )?(?:empresa|companhia|cons[oó]rcio|the company|project|projeto)\b|\b(?:com sede|sede social|endere[cç]o comercial|endere[cç]o da empresa|CNPJ|local da obra|local do empreendimento|capacidade instalada|licen[cç]a n[º°o.]|plant address|registered office)\b)/giu;
const privateChannel = /\b(telefone pessoal|celular pessoal|whatsapp pessoal|e-?mail pessoal|e-?mail particular|personal (?:e-?mail|phone|mobile))\b\s*:?\s*(?:[^\s;,]+@[^\s;,]+|\+?\d[\d ().-]{5,22}\d)/giu;

export function protectResearchText(text: string) {
  return text.replace(combinedID, "$1 [dado pessoal removido]")
    .replace(labelledID, "$1 [dado pessoal removido]")
    .replace(cpf, "[dado pessoal removido]")
    .replace(homeAddress, "$1 [endereço pessoal removido] ")
    .replace(privateChannel, "$1 [contato pessoal removido]");
}

export function protectResearchValue<T>(value: T): T {
  if (typeof value === "string") return protectResearchText(value) as T;
  if (Array.isArray(value)) return value.map(protectResearchValue) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, protectResearchValue(item)])) as T;
}
