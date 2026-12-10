# 检索渠道优先级

按「信息密度 ÷ 抓取成本」排序。**每家公司 3 轮预算，第 1 轮就要打高密度渠道。**

## 通用顺序

1. **公司官网** `/contact`、`/about`、`/mentions-legales`、`/nous-connaitre`
   → 法定名称、地址、总机、通用邮箱。官网联系页几乎总是最可靠的地址来源。
2. **工商/法律公告库** → RC、ICE、资本、法定代表人、成立日
3. **监管披露**（上市公司）→ 年报、招股书、治理页，含高管姓名+职位
4. **行业数据库** → 产能、厂址、投产年
5. **LinkedIn 公司页** → 员工数、总部、部分职位
6. **新闻/招标/展会** → 近两年动态、项目进度、具名项目负责人

## 摩洛哥专用

| 类型 | 渠道 |
|---|---|
| 工商与信用 | charika.ma、verif.com、kerix.net、bt-africa.com、optimus.ma、welipro.com、b-reputation |
| 法律公告 | lmbannonceslegales.com、marocannonceslegales.com、lemonopole.ma（按城市/年月归档） |
| 黄页 | telecontact.ma、yelo.ma、pagesjaunes.ma |
| 监管 | ammc.ma（招股书/年报）、casablanca-bourse.com |
| 招投标 | marchespublics.gov.ma、cpmaroc.com、mpmaroc.com |
| 行业 | Association Professionnelle des Cimentiers (APC)、GEM wiki、ccement（中文，含海外企业页） |
| 招聘 | emploi.ma、dreamjob.ma、rekrute.com（常公布 HR 邮箱） |

**摩洛哥陷阱**：

- 官网联系页大多只有表单，没有邮箱。不要因此判定"无渠道"——总机 + 转接话术也算。
- `verif.com` 常把「Chamber of Commerce Number」和「VAT」搞混，RC 号以 charika/welipro 为准。
- 同名不同实体极常见（如「Dakhla Aménagement」既是私营水泥公司又是公共 SDL）。**必须用 RC/ICE 区分**，不能只靠名称。
- 法语区公司名含 `Ciments`（复数）、`Cimenterie`（单数）、`Ciment` 三种写法，检索时都要试。

## 海湾/中东

- 工商：DED（迪拜）、MOCI（科威特）、SIJIL（沙特）
- 集团结构：IWA、Al Mada 这类控股公司官网「Nos filiales」页最准

## 欧洲

- 法国：pappers.fr、societe.com、infogreffe
- 西班牙：informa.es、einforma
- 欧盟：TED（tenders）、各国商业登记互认系统

## 中国

- 工商：国家企业信用信息公示系统、企查查、天眼查、爱企查
- 招投标：中国招标投标公共服务平台、各央企采购平台
- 行业：中国水泥网（ccement）、数字水泥网

## 反模式（别浪费轮次）

- 直接抓 Google/Bing 结果页（反爬，返回空）
- 抓 LinkedIn 个人页（登录墙，返回 999）
- 抓被 Cloudflare 保护的商业库（403）
- 只读搜索摘要不打开原文（摘要常截断，掩码看起来像真邮箱）
- 用公司名去猜域名再猜邮箱（禁止）

## 判断"够了"的标准

任一条满足即停：

1. 拿到 1 位具名联系人 + 至少一种可用联系方式（直联或可转接总机）
2. 拿到公司法定名称 + 地址 + 总机（联系人缺失时，至少保证公司可触达）
3. 3 轮用完（记录 gaps，不再纠缠）
