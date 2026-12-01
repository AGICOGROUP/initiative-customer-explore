import assert from "node:assert/strict";
import test from "node:test";
import type { Dossier } from "../src/domain";
import {
  applyEvidence,
  createPublicReader,
  parsePublicHtml,
  verifyEvidence,
  type readPublic,
} from "../src/evidence";
import type { Store } from "../src/store";

const site = "https://fresh-sample.example";
const peopleUrl = "https://association.example/team";
const plant = "Operamos três usinas no interior de São Paulo.";
const legal = "Registered in São Paulo.";
type Fact = Dossier["facts"][number];
const fact = (
  category: Fact["category"],
  quote: string,
  sourceUrl = site,
  eventDate = "",
): Fact => ({
  category,
  quote,
  claim: quote,
  kind: "fact",
  eventDate,
  sourceUrl,
});
const page = (url: string, text: string, links: string[] = []) => ({
  url,
  text,
  links,
  title: "",
});

test("Brazilian supplier profile verifies one person's labelled business mobile, not shared phone or masked email", () => {
  const url = "https://www.pdfma.com.br/ficticia";
  const profile = "Todas as informações foram preenchidas pela própria empresa. Razão social Example Concrete Nome Fantasia Precast Example "
    + "Atendimento comercial Ana Oliveira E-mail comercial [email protected] Telefone comercial (98) 3232-0000 Celular comercial Whatsapp (98) 98555-1111 "
    + "Atendimento comercial Carla Borges Telefone comercial (98) 3232-0000 Celular comercial (98) 98555-2222 Localização CORPORATIVO";
  const d = { ...dossier(), country: "巴西", name: "Example Concrete", aliases: [], facts: [] };
  d.contacts = ["+55 (98) 98555-1111", "(98) 3232-0000", "(98) 98555-2222", "email@protected.invalid"].map(channel => ({
    kind: "person", name: "Ana Oliveira", role: "Diretora", status: "现任待核", channel, sourceUrl: url,
  }));
  const sources = new Map([[url, page(url, profile)]]);
  const checked = applyEvidence(structuredClone(d), sources, []);
  assert.deepEqual(checked.contacts.map(c => [c.channel, c.role]), [["+55 (98) 98555-1111", ""]]);
  assert.equal(applyEvidence({ ...structuredClone(d), name: "Different Company" }, sources, []).contacts.length, 0);
});

test("联系卡按公司核对，保留原始工作渠道并拒绝子公司或公共邮箱串入个人", () => {
  const d = dossier();
  d.country = "墨西哥";
  const own = "Lara Neves";
  const sibling = "Lina Neves";
  const role = "Asesor comercial";
  const card = (name: string, company: string, email: string) =>
    `<div role="dialog" aria-label="${name}"><div>${role} · ${company}</div><h3>${name}</h3><a href="mailto:${email}">Correo</a><a href="tel:5587654321">Tel</a></div>`;
  const source = parsePublicHtml(
    peopleUrl,
    card(own, d.name, "lara@example.com") +
      card(sibling, "Other Company", "lina@example.com") +
      "<p>ventas@example.com</p>",
  );
  d.people = [
    {
      name: own,
      role,
      quote: `${role} · ${d.name} ${own}`,
      sourceUrl: peopleUrl,
    },
  ];
  d.contacts = [
    contact(own, "+52 55 8765 4321"),
    contact(own, "ventas@example.com"),
    contact(sibling, "lina@example.com"),
    contact("", "ventas@example.com", "general"),
  ];
  const verified = applyEvidence(d, new Map([[peopleUrl, source]]), []);
  assert.deepEqual(
    verified.contacts.map((c) => [c.kind, c.name, c.channel]),
    [
      ["person", own, "+52 55 8765 4321"],
      ["general", "", "ventas@example.com"],
      ["person", own, "lara@example.com"],
    ],
  );
});
function dossier(): Dossier {
  return {
    name: "Fresh Sample",
    aliases: [],
    country: "巴西",
    city: "",
    website: site,
    identityEvidence: legal,
    business: plant,
    fit: "",
    match: "matched",
    depth: "complete",
    addresses: [],
    contacts: [],
    people: [],
    size: "",
    activity: "",
    lastActivityDate: "",
    procurementRole: "",
    opportunity: "",
    score: 8,
    grade: "优先开发",
    reasons: ["有明确采购机会"],
    tags: ["AA级客户", "C1（待核实）", "常规开发", "商混"],
    suggestion: "",
    facts: [fact("主体与地点", legal), fact("业务与设备场景", plant)],
    gaps: [],
  };
}
function contact(
  name: string,
  channel: string,
  kind: "person" | "general" = "person",
): Dossier["contacts"][number] {
  return { name, channel, kind, role: "", status: "", sourceUrl: peopleUrl };
}

test("初始归属页不可读时沿已读官网的法律链接补证，同域其他法人不通过", async () => {
  const registry = "https://registry.example/unavailable";
  const legalUrl = site + "/legal-notice";
  const reads: string[] = [];
  const read: typeof readPublic = async (url) => {
    reads.push(url);
    if (url === registry) throw Error("HTTP 403");
    if (url === site)
      return page(url, "Fresh Sample Group", [
        "/legal-notice",
        "https://other.example/legal-notice",
      ]);
    return page(
      url,
      "Aviso de Privacidad para Sitio Web Identidad y domicilio del Responsable La sociedad responsable del tratamiento será Fresh Sample, S.A. de C.V. con domicilio en México",
    );
  };
  for (const name of [
    "Fresh Sample, S.A. de C.V.",
    "Fresh Sample Transport, S.A. de C.V.",
  ]) {
    const d = {
      ...dossier(),
      name,
      websiteEvidence: { sourceUrl: registry, quote: "unavailable" },
    };
    const result = await verifyEvidence(
      store,
      "fixture",
      d,
      new AbortController().signal,
      [],
      read,
    );
    if (name.includes("Transport")) {
      assert.equal(result.website, "");
      assert.equal(result.unverifiedWebsite?.url, site);
    } else {
      assert.equal(result.website, site);
      assert.equal(result.websiteEvidence?.sourceUrl, legalUrl);
      assert.equal(result.unverifiedWebsite, undefined);
      assert(!result.gaps.some((gap) => gap.detail.includes("官网归属")));
    }
  }
  assert(reads.includes(legalUrl));
  assert(!reads.includes("https://other.example/legal-notice"));
});

test("土耳其厂站段落、厂站列表及招标行核对具名渠道", () => {
  const d = dossier();
  d.country = "土耳其";
  const person = "Deniz Yılmaz";
  const localEmail = "deniz@sample.example";
  const phone = "+90 549 111 22 33";
  const wanted = [contact(person, localEmail), contact(person, phone)];
  const wrong = contact(person, "elif@sample.example");
  const scoped = [
    `<p><strong>Yetkili Kişi :</strong> ${person}<br><br>Tel: <a href="tel:05491002030">0 5</a>49 111 22 33<br><strong>E-Mail : deniz</strong><a href="/email">@sample.example</a><br>Yetkili Kişi: Elif Kaya<br>E-Mail: ${wrong.channel}</p>`,
    `<ul><li>Tesis Sorumlusu: ${person}</li><li>Telefon: 0549 111 22 33</li><li>E-Mail: ${localEmail}</li></ul><ul><li>Tesis Sorumlusu: Elif Kaya</li><li>E-Mail: ${wrong.channel}</li></ul>`,
  ];
  for (const html of scoped) {
    const read = parsePublicHtml(peopleUrl, html);
    const checked = applyEvidence(
      { ...structuredClone(d), contacts: [...wanted, wrong] },
      new Map([[peopleUrl, read]]),
      [],
    );
    assert.deepEqual(
      checked.contacts.map((c) => c.channel),
      [localEmail, phone],
    );
  }
  const tender = page(
    peopleUrl,
    `${person} – İnşaat Mühendisi- 0549 111 22 33 / ${localEmail} Elif Kaya - İnşaat Mühendisi - 0549 222 33 44 / ${wrong.channel}`,
  );
  const checked = applyEvidence(
    {
      ...d,
      contacts: [...wanted, wrong].map((c) => ({
        ...c,
        role: "İnşaat Mühendisi",
      })),
    },
    new Map([[peopleUrl, tender]]),
    [],
  );
  assert.deepEqual(
    checked.contacts.map((c) => c.channel),
    [localEmail, phone],
  );
});

test("来源正文含 NUL 时仍归档并核验", async () => {
  const d = dossier();
  const written: string[] = [];
  const store = {
    db: {
      query: async (_sql: string, args: unknown[]) => {
        written.push(args[3] as string, args[4] as string);
        return { rows: [] };
      },
    },
  } as unknown as Store;
  const checked = await verifyEvidence(
    store,
    "fixture",
    d,
    new AbortController().signal,
    [],
    async (url) => ({
      ...page(url, legal + "\0 " + plant),
      title: "公开\0目录",
    }),
  );
  assert.equal(checked.facts.length, 2);
  assert.deepEqual(written, ["公开目录", legal + " " + plant]);
});

test("保存无直联的公开人员，清空未证实的职位，排除另一人姓名中的文本及不相符的摘录", () => {
  const d = dossier();
  const quote = "João Nunes, Diretor de Operações";
  d.people = [
    {
      name: "Joao Nunes",
      role: "Diretor de Operacoes",
      quote,
      sourceUrl: peopleUrl,
    },
    {
      name: "Maria Costa",
      role: "CEO",
      quote: "Maria Costa, Gerente",
      sourceUrl: peopleUrl,
    },
    {
      name: "Ana Silva",
      role: "Diretora",
      quote: "Ana Silva, Diretora",
      sourceUrl: peopleUrl,
    },
    {
      name: "Ana Reis",
      role: "Diretora",
      quote: "Ana Reis, Diretora",
      sourceUrl: peopleUrl,
    },
    {
      name: "Olga Luz",
      role: "CEO",
      quote: "Former CEO, Olga Luz",
      sourceUrl: peopleUrl,
    },
  ];
  const p = new Map([
    [
      peopleUrl,
      page(
        peopleUrl,
        "João   Nunes, Diretor de Operações; Maria Costa, Gerente; Mariana Silva, Diretora. Former CEO, Olga Luz.",
      ),
    ],
  ]);
  const result = applyEvidence(d, p, []);
  assert.deepEqual(
    result.people?.map((p) => [p.name, p.role]),
    [
      ["Joao Nunes", "Diretor de Operacoes"],
      ["Maria Costa", ""],
    ],
  );
  assert.equal(result.contacts.length, 0);
});

test("逐行核对个人直联，巴西国家码可省略，不能匹配邻行、公共邮箱或局部地址和号码", () => {
  const d = dossier();
  d.contacts = [
    contact("Joao Nunes", "+55 (11) 91234-5678"),
    contact("Joao Nunes", "joao@corp.example"),
    contact("Joao Nunes", "maria@corp.example"),
    contact("Joao Nunes", "info@corp.example"),
    contact("", "info@corp.example", "general"),
    contact("", "oao@corp.example", "general"),
    contact("", "1234-5678", "general"),
    contact("Joao Nunes", "https://association.example/contact"),
  ];
  const text =
    "João Nunes — (11) 91234.5678\nJoão Nunes — joao@corp.example\nMaria Souza — maria@corp.example\nJoão Nunes info@corp.example";
  const result = applyEvidence(
    d,
    new Map([[peopleUrl, page(peopleUrl, text, ["/contact"])]]),
    [],
  );
  assert.deepEqual(
    result.contacts.map((c) => c.channel),
    ["+55 (11) 91234-5678", "joao@corp.example", "info@corp.example"],
  );
});

test("保留评分引用中的实际经营证据并保守下调，未引用的事实不得自动补分", () => {
  const pages = new Map([[site, page(site, legal + " " + plant)]]);
  const d = dossier();
  const lost = "Confirmed new expansion project.";
  d.facts.push(fact("项目与采购角色", lost));
  const result = applyEvidence(structuredClone(d), pages, [plant, lost]);
  assert.equal(result.score, 4);
  assert.equal(result.grade, "常规开发");
  assert.deepEqual(result.tags, ["常规开发", "商混"]);
  assert.deepEqual(
    result.assessmentEvidence?.map((e) => e.quote),
    [plant],
  );
  assert.ok(!result.reasons.includes("有明确采购机会"));
  assert.equal(applyEvidence(structuredClone(d), pages, [lost]).score, null);
  assert.equal(
    applyEvidence({ ...structuredClone(d), score: 2 }, pages, [plant, lost])
      .score,
    2,
  );
  assert.equal(
    applyEvidence({ ...structuredClone(d), score: null }, pages, [plant]).score,
    null,
  );
  assert.equal(
    applyEvidence(structuredClone(d), pages, [legal, lost]).score,
    null,
  );
});

test("HTML 表格保留原文并把隐藏在链接目标中的邮箱绑定到同一人员行", () => {
  const html = `<table>
    <tr><td><div>João Nunes</div></td>
    <td><p>Diretor</p></td><td><a href="mailto:joao@corp.example">E-mail</a></td></tr>
    <tr><td>Maria Costa</td><td>Gerente</td><td><a href="mailto:maria@corp.example">E-mail</a></td></tr>
  </table><script>Private words</script>`;
  const source = parsePublicHtml(peopleUrl, html);
  assert.ok(!source.text.includes("Private words"));
  assert.ok(!source.text.includes("mailto:"));
  const d = dossier();
  d.contacts = ["joao@corp.example", "maria@corp.example"].map((channel) => ({
    ...contact("Joao Nunes", channel),
    role: "Diretor",
  }));
  const result = applyEvidence(d, new Map([[peopleUrl, source]]), []);
  assert.deepEqual(
    result.contacts.map((c) => [c.channel, c.role]),
    [["joao@corp.example", "Diretor"]],
  );
});

test("PDF 单行人员表同时核对电话和第二个邮箱字段，并在下一人员及企业表头处止步", () => {
  const d = dossier(),
    name = "Hérisson Fagundes Ribeiro",
    role = "Diretor-administrador";
  const text = [
    "Nome: HÉRISSON FAGUNDES RIBEIRO Cargo: Diretor-administrador Celular/WhatsApp: (69)9.8133-0053 E-mail: herisson@engfr.com.br",
    "Nome: Marta Costa Cargo: Gerente Celular/WhatsApp: (69) 91234-5678 E-mail: marta@corp.example",
    "Dados da empresa Razão Social: Empresa Teste Telefone: (69) 92345-6789 E-mail: pat@corp.example",
  ].join(" ");
  d.contacts = [
    "+55 69 98133-0053",
    "herisson@engfr.com.br",
    "marta@corp.example",
    "+55 69 91234-5678",
    "+55 69 92345-6789",
    "pat@corp.example",
  ].map((channel) => ({ ...contact(name, channel), role }));
  const verified = applyEvidence(
    d,
    new Map([[peopleUrl, page(peopleUrl, text)]]),
    [],
  );
  assert.deepEqual(
    verified.contacts.map((c) => [c.channel, c.role]),
    [
      ["+55 69 98133-0053", role],
      ["herisson@engfr.com.br", role],
    ],
  );
});

test("其他语言的高分沿同一公告的主体、动作、设备与相邻日期复核", () => {
  const d = dossier(),
    date = new Date().toISOString().slice(0, 10);
  const project =
    "Fresh Sample fordert verbindliche Angebote für eine mobile Betonmischanlage.";
  const dated = "Bekanntmachung vom " + date;
  const external = "https://authority.example/tenders/fresh";
  d.facts.push(
    fact("项目与采购角色", project, external, date),
    fact("项目与采购角色", dated, external, date),
  );
  d.opportunityBasis = {
    sourceUrl: external,
    projectQuote: project,
    dateQuote: dated,
    buyer: "Fresh Sample",
    action: "fordert verbindliche Angebote für",
    asset: "eine mobile Betonmischanlage",
    kind: "open_procurement",
  };
  const assess = (
    source: string,
    sample = structuredClone(d),
    quotes = [plant, project, dated],
  ) =>
    applyEvidence(
      sample,
      new Map([
        [site, page(site, legal + " " + plant)],
        [external, page(external, source)],
      ]),
      quotes,
    );
  assert.equal(assess(dated + "\n" + project).score, 8);
  assert.equal(
    assess(dated + " Unrelated project details. " + project).score,
    5,
  );
  assert.equal(
    assess(dated + "\n" + project, structuredClone(d), [plant, project]).score,
    5,
  );
  const wrong = structuredClone(d);
  const thirdParty =
    "Fresh Sample ist Zulieferer. Andere GmbH fordert verbindliche Angebote für eine mobile Betonmischanlage.";
  wrong.facts[2].quote = thirdParty;
  wrong.opportunityBasis!.projectQuote = thirdParty;
  assert.equal(
    assess(dated + "\n" + thirdParty, wrong, [plant, thirdParty, dated]).score,
    5,
  );
});

test("高分需要全部核实的评分摘录及有日期的采购或投资依据；冲突阻止评分", () => {
  const today = new Date().toISOString().slice(0, 10);
  const assess = (quote: string, date: string, conflict = false) => {
    const d = dossier();
    d.facts.push(fact("项目与采购角色", quote, site, date));
    if (conflict)
      d.gaps.push({
        category: "项目与采购角色",
        status: "信息冲突",
        attempts: [site],
        detail: "采购主体不一致",
      });
    const pages = new Map([
      [site, page(site, [legal, plant, quote].join(" "))],
    ]);
    return applyEvidence(d, pages, [plant, quote]).score;
  };
  assert.equal(
    assess(`${today} Fresh Sample invites bids for batching equipment.`, today),
    8,
  );
  assert.equal(assess("Fresh Sample has thirty employees.", ""), 5);
  assert.equal(
    assess(
      `${today}: Fresh Sample abriu licitação para aquisição de central dosadora de concreto.`,
      today,
    ),
    8,
  );
  assert.equal(
    assess(
      `${today} Fresh Sample is a supplier. Other Corporation invites bids for batching equipment.`,
      today,
    ),
    5,
  );
  assert.equal(
    assess(
      "2015 Fresh Sample invites bids for batching equipment.",
      "2015-01-01",
    ),
    5,
  );
  assert.equal(
    assess(
      `${today} Closed request for quotation for batching equipment.`,
      today,
    ),
    5,
  );
  assert.equal(
    assess(
      `${today} Fresh Sample invites bids for batching equipment.`,
      today,
      true,
    ),
    null,
  );
});

const store = {
  db: { query: async () => {} },
  event: async () => {},
} as unknown as Store;

test("同城门牌冲突保留已核实的企业身份，运营主体或国家存疑仍为待核", () => {
  const checked = (detail: string, country: string, name: string) => {
    const d = dossier();
    d.city = "São Paulo";
    d.name = name;
    const identified = `Fresh Sample: São Paulo, ${country}.`;
    const address = "Rua Nova 30, São Paulo";
    d.addresses = [{ address, type: "通信地址", sourceUrl: site }];
    d.facts = [fact("主体与地点", identified), fact("业务与设备场景", plant)];
    d.gaps.push({
      category: "主体与地点",
      status: "信息冲突",
      detail,
      attempts: [site],
    });
    return applyEvidence(
      d,
      new Map([[site, page(site, [identified, address, plant].join(" "))]]),
      [plant],
    );
  };
  const postal = checked(
    "两份文件的通信地址门牌号分别为30号和32号",
    "Brasil",
    "Fresh Sample",
  );
  assert.equal(postal.match, "matched");
  assert.equal(postal.gaps[0].status, "信息冲突");
  assert.equal(postal.score, 5);
  for (const unresolved of [
    checked("厂站运营法人及通信地址存在冲突", "Brasil", "Fresh Sample"),
    checked("门牌号不同", "Other Country", "Fresh Sample"),
    checked("门牌号不同", "Brasil", "Different Entity"),
  ]) {
    assert.equal(unresolved.match, "pending");
    assert.equal(unresolved.score, null);
  }
});
test("优先来源遇临时错误仅重试一次，403 与其他一般来源不重试；人员页独立取证", async () => {
  const d = dossier();
  const forbidden = site + "/no-access",
    other = "https://archive.example/list";
  const registry = "https://registry.example/companies/fresh";
  const siteQuote = "Fresh Sample official website: fresh-sample.example";
  d.websiteEvidence = { sourceUrl: registry, quote: siteQuote };
  d.people = [
    {
      name: "João Nunes",
      role: "Diretor",
      sourceUrl: peopleUrl,
      quote: "João Nunes, Diretor",
    },
  ];
  d.addresses = [
    { type: "office", address: "x", sourceUrl: forbidden },
    { type: "other", address: "y", sourceUrl: other },
  ];
  const counts = new Map<string, number>();
  const read: typeof readPublic = async (url) => {
    const n = (counts.get(url) ?? 0) + 1;
    counts.set(url, n);
    if (url === forbidden) throw Error("HTTP 403");
    if (n === 1) throw Error("HTTP 503");
    if (url === registry) return page(url, siteQuote);
    return page(
      url,
      ["Fresh Sample", legal, plant, "João Nunes, Diretor"].join(" "),
    );
  };
  const result = await verifyEvidence(
    store,
    "fixture",
    d,
    new AbortController().signal,
    [plant],
    read,
  );
  assert.equal(result.people?.length, 1);
  assert.equal(result.website, site);
  assert.deepEqual(
    [site, peopleUrl, registry, forbidden, other].map((url) => counts.get(url)),
    [2, 2, 2, 1, 1],
  );
});

test("取消任务立即停止证据重试", async () => {
  const controller = new AbortController();
  let reads = 0;
  const pending = verifyEvidence(
    store,
    "fixture",
    dossier(),
    controller.signal,
    [plant],
    async () => {
      reads++;
      setImmediate(() => controller.abort());
      throw Error("HTTP 503");
    },
  );
  await assert.rejects(pending, /abort/i);
  assert.equal(reads, 1);
});

test("核验空出一个名额就启动下一页，慢网页仍会完整核验", async () => {
  const d = dossier();
  const urls = Array.from(
    { length: 7 },
    (_, i) => `https://files.example/${i}`,
  );
  d.facts = urls.map((url) => fact("业务与设备场景", plant, url));
  const slowPage = Promise.withResolvers<void>();
  const otherPages = Promise.withResolvers<void>();
  const started: string[] = [];
  let active = 0;
  let peak = 0;
  const checked = verifyEvidence(
    store,
    "fixture",
    d,
    new AbortController().signal,
    [],
    async (url) => {
      started.push(url);
      peak = Math.max(peak, ++active);
      if (url === urls[0]) await slowPage.promise;
      else await otherPages.promise;
      active--;
      return page(url, plant);
    },
  );
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(started, urls.slice(0, 4));
    otherPages.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(started, urls);
    assert.equal(peak, 4);
    assert.equal(active, 1);
  } finally {
    otherPages.resolve();
    slowPage.resolve();
    assert.equal((await checked).facts.length, urls.length);
  }
});

test("任务内共享 PDF 下载，各页单独核验，临时失败可重试", async () => {
  const pdfObjects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...["First page", "Second page"].map((text) => {
      const stream = `BT /F1 12 Tf 10 10 Td (${text}) Tj ET\n`;
      return `<< /Length ${stream.length} >>\nstream\n${stream}endstream`;
    }),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = pdfObjects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  const xref = pdf.length;
  const size = pdfObjects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const signal = new AbortController().signal;
  let downloads = 0;
  const read = createPublicReader(signal, async (url) => {
    assert.equal(url.hash, "");
    if (++downloads === 1) throw Error("HTTP 503");
    return { url, type: "application/pdf", data: Buffer.from(pdf) };
  });
  const base = "https://files.example/project.pdf";
  await assert.rejects(read(base, signal), /503/);
  const [first, second] = await Promise.all([
    read(base + "#page=1", signal),
    read(base + "#page=2", signal),
  ]);
  assert.equal(first.text, "First page");
  assert.equal(second.text, "Second page");
  assert.equal(second.url, base + "#page=2");
  assert.equal((await read(base, signal)).text, "First page\nSecond page");
  assert.equal(downloads, 2);
});

test("任务级失败缓存以 URL 为单位，临时错误的下一轮可恢复", async () => {
  const signal = new AbortController().signal;
  const hits = new Map<string, number>();
  const seen = createPublicReader(signal, async (url) => {
    const visit = (hits.get(url.pathname) || 0) + 1;
    hits.set(url.pathname, visit);
    if (url.pathname === "/gone") throw Error("HTTP 404");
    if (url.pathname === "/retry" && visit < 3) throw Error("HTTP 503");
    return { url, type: "text/html", data: Buffer.from("<p>readable page</p>") };
  }, 40);
  for (const suffix of ["#one", "#two", ""])
    await assert.rejects(seen(site + "/gone" + suffix, signal), /404/);
  await assert.rejects(seen(site + "/retry", signal), /503/);
  await assert.rejects(seen(site + "/retry", signal), /503/);
  await assert.rejects(seen(site + "/retry", signal), { name: "CachedSourceError" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const first = await seen(site + "/retry", signal);
  const second = await seen(site + "/retry", signal);
  assert.equal(first, second);
  assert.equal((await seen(site + "/other", signal)).text, "readable page");
  assert.deepEqual(Object.fromEntries(hits), { "/gone": 1, "/retry": 3, "/other": 1 });
});

test("公开企业页按原文声明解码土耳其字符", async () => {
  const signal = new AbortController().signal;
  const read = createPublicReader(signal, async (url) => ({
    url, type: "text/html",
    data: Buffer.from('<meta charset="iso-8859-9"><title>Kutlucan \xddn\xfeaat</title><p>Kay\xfdt</p>', "latin1"),
  }));
  const result = await read(site, signal);
  assert.equal(result.title, "Kutlucan İnşaat");
  assert.equal(result.text, "Kayıt");
});

test("只含 JavaScript 页壳的响应不计为已读原文", async () => {
  const signal = new AbortController().signal;
  const read = createPublicReader(signal, async (url) => ({
    url, type: "text/html",
    data: Buffer.from('<title>Company</title><body><div id="root"></div><script src="/app.js"></script></body>'),
  }));
  await assert.rejects(read(site, signal), /没有可核对的正文/);
});

test("官网结构化身份可恢复官网及页内公共邮箱，集团多主体标记不当作归属", () => {
  const raw = (orgs: unknown[]) => parsePublicHtml(site,
    `<title>Public site</title><script type="application/ld+json">${JSON.stringify(orgs)}</script>
     <body><a href="mailto:info@fresh-sample.example">Contact</a></body>`);
  const base = { ...dossier(), website: site, websiteEvidence: { sourceUrl: "", quote: "" } };
  const own = { "@type": "Organization", legalName: base.name, url: site };
  const recovery = applyEvidence(structuredClone(base), new Map([[site, raw([own])]]), []);
  assert.equal(recovery.website, site);
  assert.equal(recovery.contacts.find((contact) => contact.channel === "info@fresh-sample.example")?.kind, "general");
  const group = raw([own, { ...own, legalName: "Different Legal Entity" }]);
  assert.equal(applyEvidence(structuredClone(base), new Map([[site, group]]), []).website, "");
});

test("印度同域公司函件以法人、CIN 和明示网址核对官网", () => {
  const base = { ...dossier(), name: "Caldera Concrete Private Limited", aliases: [],
    country: "印度西部", website: site, websiteEvidence: { sourceUrl: "", quote: "" } };
  const source = site + "/filing.pdf";
  const letterhead = "Caldera Concrete Pvt. Ltd. CIN: U12345MH2020PTC123456 W: fresh-sample.example";
  const result = (text: string) => applyEvidence(structuredClone(base), new Map([[source, page(source, text)]]), []);
  assert.equal(result(letterhead).website, site);
  assert.equal(result(letterhead.replace("Caldera Concrete", "Other Concrete")).website, "");
  assert.equal(result(letterhead + " Subsidiary Holdings Limited").website, "");
});

test("巴西官方联系地址只容许同街道、门牌、市州和邮编的格式差异", () => {
  const home = site + "/";
  const legal = site + "/legal";
  const about = site + "/about";
  const title = "Caldera Concretos Ltda";
  const proof = title + " · Website: " + home;
  const submitted = "Rua Antonio Jose Fagundes, 638, Capivari de Baixo/SC, CEP 88745-000";
  const official = "R. Antônio José Fagundes, 638 88745-000 - Capivari de Baixo - SC";
  const input = { ...dossier(), name: title, website: home, websiteEvidence: {sourceUrl: legal, quote: proof}, facts: [],
    addresses: [{ type: "工厂兼注册地", address: submitted, sourceUrl: about }] };
  const read = (address: string, org = proof) => applyEvidence(structuredClone(input), new Map([
    [home, page(home, address)], [legal, page(legal, org)], [about, page(about, "Indústria")],
  ]), []);
  assert.deepEqual(read(official).addresses, [{ address: submitted, sourceUrl: home, type: "官网公开联系地址" }]);
  assert.equal(read(official.replace("638", "6380")).addresses.length, 0);
  assert.equal(read(official.replace("Fagundes", "Fernandes")).addresses.length, 0);
  assert.equal(read(official.replace("745", "744")).addresses.length, 0);
  assert.equal(read(official, "Empresa Vizinha · Website: " + home).addresses.length, 0);
  assert.equal(read(official.replace("Capivari de Baixo", "Capivari")).addresses.length, 0);
});

test("巴西官网页脚须把 CNPJ 与本法人关联，邻近集团记录不能补证", () => {
  const base = { ...dossier(), name: "Caldera Concretos Ltda",
    country: "巴西", website: site, websiteEvidence: { sourceUrl: "", quote: "" } };
  const result = (footer: string) => applyEvidence(structuredClone(base), new Map([[site,
    parsePublicHtml(site, `<body><p>Serviços de concreto</p><footer>${footer}</footer></body>`)]]), []);
  assert.equal(result("Caldera Concretos Ltda · CNPJ: 01.234.567/0001-00").website, site);
  assert.equal(result("Caldera Concretos Ltda · Empresa Vizinha · CNPJ: 01.234.567/0001-00").website, "");
  assert.equal(result("Caldera Concretos Ltda · CNPJ: 01.234.567/0001-00 · Filial CNPJ: 01.234.567/0002-00").website, "");
});

test("已核询价和近期采购预算可升等级，一般许可、旧批准、无事件日期或同项目装机不能借用高分", () => {
  const source = "https://filing.gov.tr/investments";
  const now = new Date();
  const day = (n: number) => new Date(+now + n * 86400000).toISOString().slice(0, 10);
  const d = { ...dossier(), match: "pending" as const, score: 4, facts: [], contacts: [] };
  const buy = `${d.name} approved the equipment purchase of a batching plant at North Plot for P-1 on ${day(-30)}.`;
  const offer = `${d.name} issued a request for quotation for a batching plant at North Plot for P-1 on ${day(-30)}. Deadline ${day(30)}. Submit quotations to bids@example.test.`;
  const signal = (quote: string, stage: NonNullable<Dossier["projectSignals"]>[number]["stage"],
    date = day(-30), location = "North Plot", projectId = "P-1", url = source) => ({
    sourceUrl: url, quote, stage, location, projectId, eventDate: date, deadline: stage === "open" ? day(30) : "",
    project: "", buyer: d.name, equipment: "batching plant", scope: "whole_plant" as const, nextQuestion: "",
  });
  const checked = (...signals: NonNullable<Dossier["projectSignals"]>) =>
    applyEvidence({ ...structuredClone(d), projectSignals: signals },
      new Map(signals.map(({ sourceUrl, quote }) => [sourceUrl, page(sourceUrl, quote)])), ["旁支失败的引用"]);
  assert.equal(checked(signal(offer, "open")).score, 8);
  assert.equal(checked(signal(buy, "investment")).score, 7);
  const permit = buy.replace("approved the equipment purchase of", "received a permit for");
  assert.notEqual(checked(signal(permit, "permit")).score, 7);
  assert.notEqual(checked(signal(buy.replace(day(-30), day(-440)), "investment", day(-440))).score, 7);
  const announced = signal(buy.replace(`on ${day(-30)}`, ""), "investment", "");
  assert.notEqual(checked(announced).score, 7);
  const closed = signal(`${d.name} installed the batching plant at North Plot for P-1 on ${day(-1)}.`, "installed", day(-1),
    "North Plot", "P-1", source + "/delivery");
  assert.notEqual(checked(signal(buy, "investment"), closed).score, 7);
  const otherPlant = { ...closed, location: "East Plot", quote: closed.quote.replace("North Plot", "East Plot") };
  assert.equal(checked(signal(buy, "investment"), otherPlant).score, 7);
});
