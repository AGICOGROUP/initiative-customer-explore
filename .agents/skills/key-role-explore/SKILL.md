---
name: key-role-explore
description: 对一批公司名单（Excel/CSV/JSON/粘贴的表格）做企业背调 + 关键联系人挖掘，输出结构化 JSON 数组并回填表格。只要用户提到「这批公司/这份名单/这个表格」并想要「关键联系人、负责人、采购总监、联系方式、邮箱、电话、公司背景、企业画像、评级」，或说「去重后背调」「补充联系人」「结构化输出」，就使用本 skill——哪怕他们没有明确说"背调"或"联系人"这两个词。适用于任意行业、任意国家、1 家到上百家。
---

# key-role-explore

把一份公司名单变成「可直接联系的结构化客户开发数据」。

## 为什么需要这个 skill

企业背调最常见的失败不是查不到，而是**三件事同时发生**：字段名各次不同、联系方式不可用（一堆只有名字的人）、来源无法追溯。下游节点按 `contacts[0].phone` 取值，一次字段漂移就全断。

本 skill 用固定流程 + 固定字段 + 硬校验堵住这三件事。**任何一次执行都必须走完 5 个阶段，不允许中途交差。**

## 判断是否适用

适用：用户给出一批公司（≥1 家），想要联系人 + 背景 + 结构化输出。
不适用：只查一家公司的简单事实（直接用 web_search 更快）；只做财务分析不需要联系人；爬虫式批量抓取（本 skill 是检索式，不是爬虫）。

## 输入

接受任意一种：

| 形式 | 处理方式 |
|---|---|
| `.xlsx` / `.csv` 路径 | 用 `scripts/dedupe_entities.py` 解析，自动识别公司列 |
| JSON 数组 | 直接用，检查是否已有 `entity_id` |
| 粘贴的表格/列表 | 先转成 `[{"company_name": "...", "country": "..."}]` |
| 只有行业+国家 | 先做一轮名单发现（见 `references/discovery.md`），再进入去重 |

缺少的信息不要问用户等答案，用 `null` 占位并在最后 `gaps` 里列出。用户要的是结果，不是问卷。

## 五个阶段

### 阶段 1：清点与去重（不可跳过）

**去重键是「经营主体（法人）」，不是厂址。**

同一法人在不同城市有 5 个厂，只输出 1 个对象，厂址放进 `plant_sites[]`。反例：把「XX 水泥 Bouskoura 厂」「XX 水泥 Settat 厂」当成两家公司——下游会重复触达同一个采购。

去重步骤：

1. 提取每行的公司列，规范化：去首尾空格、统一大小写、去掉法律形式后缀（SA/SARL/SAS/SARL AU/SNC）后再比对。
2. 名称变体合并：`LafargeHolcim Maroc` = `Holcim Maroc`（更名）、`CIMAR` = `Ciments du Maroc`、`Ciments de l'Atlas` = `CIMAT`。
3. 输出 `dedupe_report.json`：`{original_rows, unique_entities, merges:[{canonical, aliases[], rows[]}]}`。
4. 给每个唯一主体分配 `entity_id`，建议 `{国家}-{行业}-{短码}`，如 `MA-CEM-CIM`。

**为什么这步不能省**：19 家主体的名单如果不去重会变成 36 行，检索成本翻倍，且同一个采购会被联系三次。

### 阶段 2：分批背调（每批 ≤ 8 家）

子代理并发上限通常是 8。超过就分批，不要一次性拉起 50 个。

每批用 `references/subagent-prompt.md` 的提示词模板，把 `{{items_json}}` 换成该批的 `[{input_index, company_name, country, hints}]`。

**关键约束（写进提示词，不靠模型自觉）**：

- LinkedIn（领英）公开资料为必查来源：查阅目标公司的公开企业页、动态和可公开访问的人员任职资料，按公司、地点和时间核对；如公开页面无法访问或没有结果，记录已查入口和结果。 仅查公开页面，不登录或绕过限制。
- 工作台单家和批量补齐统一使用本机独立研究会话。资料缺失、故障、拒绝和取消都按实际状态记录。
- 每家公司最多 3 轮检索，命中即停。用满 3 轮无结果 → `status` 保持原值 + `gaps` 记录，**不要静默跳过**。
- 只采信网页上完整可见的字符串。掩码（`a***i@xx.com`、`+212-***-***-6075`）一律视为没找到。
- 禁止推断邮箱格式。`名.姓@域名` 这类"看起来对"的一律拒收。
- 公司总机只能进 `contact_method_kind="routing"`，并必须写 `routing_instruction`（给业务员看的话术，不是原始号码）。
- **每位联系人必须有 `phone` 或 `email`，否则不许进 `contacts[]`**——工作台可按证据另存具名任职披露并标出任期状态；批量标准格式把只有姓名与职位的线索写进 `gaps`。

检索渠道优先级见 `references/channels.md`（含按国家/行业的渠道清单）。

### 阶段 3：校验（不过就不交付）

```bash
python scripts/validate_output.py <output.json>
```

退出码非 0 就修，不要绕过。校验器会拦：

- `contacts[].phone` 和 `.email` 同时为 null → 拒收
- 邮箱含 `*` 或 `xxx` → 拒收（掩码）
- 电话不是 E.164 → 拒收
- `contact_method_kind="routing"` 但无 `routing_instruction` → 拒收
- `source_url` 不在 `sources[]` 里 → 拒收
- `rating.breakdown` 四项加总 ≠ `total` → 拒收
- 同一 `entity_id` 出现两次 → 拒收

**为什么这一步值钱**：模型总会偷偷编一两个邮箱。校验器是最后一道闸。

### 阶段 4：合并输出

两种交付形态，按用户需要给：

1. **纯 JSON 数组**（默认）：`output.json`，字段见 `references/field-dictionary.md`。
2. **回填 Excel**（用户给的是表格时）：`scripts/merge_to_xlsx.py` 在原表右侧追加列，并新建「主体档案」「变更说明」两个 sheet。**不要覆盖原文件**，另存 `_enriched.xlsx`。

回填时只填空单元格，不覆盖用户已有数据；发现原表有错（张冠李戴、RC 冲突）时**改值并在「变更说明」里逐条记录**，不要静默修改。

### 阶段 5：交付

给三样东西：

1. 文件路径（JSON + 可选 xlsx）
2. 一张 19 行以内的总览表（公司 / 评级 / 联系人 / 职位 / 联系方式 / 直联或转接）
3. 诚实说明：几家没拿到个人直联、卡在哪、下一步怎么破

**不要**说"已完成"却藏起失败项。用户需要知道哪几家打不通。

## 输出字段（摘要）

完整定义见 `references/field-dictionary.md`，机器可校验版本见 `references/schema.json`。

```
input_index | company_name | legal_name | name_variants[] | country | status | entity_type
group | registration{rc,rc_court,ice,if,capital_mad,incorporated_at}
website | address{full,city,region,postal_code,country} | company_email | switchboard
plant_sites[] | rating{grade,total,breakdown{scale,age,disclosure,evidence},rationale}
contacts[]{rank,name,title_raw,title_zh,role_normalized,department,
           phone,email,contact_method_kind,routing_instruction,verified,confidence,source_url}
company_profile | key_facts{} | risks[] | gaps[] | conflicts[] | sources[]
```

三个字段决定下游能不能用：

- `contact_method_kind`：`direct`（个人直联）> `role`（角色信箱）> `routing`（总机转接）> `generic`（公司通用）。排序靠它，不是靠人肉看。
- `routing_instruction`：给业务员的拨号话术。没有它，`routing` 等于没用。
- `source_url`：字段级溯源。没有它，数据不可复查。

## 评级口径（写死，别让模型自由发挥）

四维各 25 分：

| 维度 | 分档 |
|---|---|
| 规模 | ≥300 万吨 25｜100–300 万 20｜50–100 万 15｜10–50 万 10｜<10 万 5；项目公司 ≤5 |
| 年限 | ≥25 年 25｜15–25 年 20｜10–15 年 15｜5–10 年 10｜<5 年 5；未投产 0 |
| 信誉披露 | 上市+审计 25｜有年报 20｜仅工商 15｜仅公告 10｜查不到 5 |
| 实绩证据 | 在产多源 25｜在产单源 20｜阶段性投产 15｜仅公告 10｜无证据 5 |

`grade`：AA≥90 / A1 80–89 / A2 70–79 / B1 60–69 / B2 45–59 / C1<45。

**下游用代码重算 total**，提示词里给分档只是让模型有量级感。同一份数据两次跑分不同，是评分没定死的信号。

## 失败分支

| 情况 | 处理 |
|---|---|
| 公司名查不到 | 保留对象，`status="unknown"`，`contacts=[]`，`gaps=["公开渠道查无此主体"]` |
| 查到公司无联系人 | `contacts=[]` + `gaps`，其余字段照填 |
| 只有姓名无联系方式 | 不进 `contacts`，写 `gaps: "姓名 X，职位 Y，无公开联系方式"` |
| 关键字段冲突（两个 RC） | 进 `conflicts`，`resolution="pending"`，主字段取更权威来源 |
| 网站/登录墙 | `gaps` 记录，`confidence="low"`，不要伪造 |
| 名称撞车（两个同名不同实体） | 各建一个对象，`name_variants` 里互指，`gaps` 提示需人工确认 |

## 自检清单（交付前逐条过）

```
□ 去重做完了吗？unique_entities 数量对得上吗？
□ 每个 contact 都有 phone 或 email？
□ 有没有把总机塞进个人电话字段？
□ 所有 routing 都写了 routing_instruction？
□ 每个非 null 字段都能追到 sources 里的 URL？
□ 电话 E.164？日期 YYYY-MM-DD？未知 null 而不是 ""？
□ rating 四维加总 = total？
□ 失败项写进 gaps 了吗，还是被藏起来了？
```

## 文件

- `references/field-dictionary.md` — 完整字段定义、枚举、示例
- `references/schema.json` — JSON Schema（可直接用于 structured output）
- `references/subagent-prompt.md` — 子代理提示词（含 3 轮预算、反幻觉规则）
- `references/channels.md` — 按国家/行业的检索渠道优先级
- `scripts/dedupe_entities.py` — 读 xlsx/csv、去重、出 worklist
- `scripts/validate_output.py` — 硬校验器
- `scripts/merge_to_xlsx.py` — 回填 Excel（追加列 + 主体档案 + 变更说明）
