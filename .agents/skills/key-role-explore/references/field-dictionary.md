# 字段字典

## 顶层（数组元素）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `input_index` | int | ✅ | 与输入对齐，回填用 |
| `company_name` | str | ✅ | 常用名 |
| `legal_name` | str\|null | ✅ | 法定全称（含法律形式） |
| `name_variants` | str[] | ❌ | 别名/曾用名/拼写变体（去重靠它） |
| `country` | str | ✅ | ISO-3166 alpha-2，`MA` |
| `status` | enum | ✅ | `operating` / `project` / `historical` / `unknown` |
| `entity_type` | enum | ✅ | `SA` / `SARL` / `SARL_AU` / `SAS` / `SNC` / `GIE` / `unknown` |
| `group` | str\|null | ❌ | 集团/控股股东 |
| `registration` | obj\|null | ❌ | 见下 |
| `website` | str\|null | ✅ | 无官网填 null，不要填集团页 |
| `address` | obj | ✅ | 见下 |
| `company_email` | str\|null | ❌ | 公司通用邮箱（非个人） |
| `switchboard` | str\|null | ❌ | 公司总机 |
| `plant_sites` | obj[] | ❌ | 多厂址：`{site_name,address,capacity_tpy,status}` |
| `rating` | obj | ✅ | 见评级 |
| `contacts` | obj[] | ✅ | 可为空数组 |
| `company_profile` | str | ✅ | 3–5 句，≤200 字 |
| `key_facts` | obj | ❌ | 见下 |
| `risks` | str[] | ❌ | 3–5 条 |
| `gaps` | str[] | ✅ | 缺什么（诚实清单） |
| `conflicts` | obj[] | ❌ | `{field,values[],resolution}` |
| `sources` | str[] | ✅ | ≥1 个 URL |

### registration

```json
{"rc":"15359","rc_court":"Dakhla","ice":"001726721000031",
 "if":null,"capital_mad":4000000,"incorporated_at":"2020-02-14"}
```

`ice` 必须 15 位数字。`capital_mad` 是数值（单位写在字段名里）。

### address

```json
{"full":"Av. Al Oualaa N°08, Dakhla, Maroc","city":"Dakhla",
 "region":"Dakhla-Oued Ed-Dahab","postal_code":null,"country":"MA"}
```

### key_facts

```json
{"capacity_cement_tpy":100000,"capacity_clinker_tpy":null,"market_share_pct":0.4,
 "plants":1,"revenue_2025_mad":null,"listing":"非上市","employees":35}
```

## contacts[]

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `rank` | int | ✅ | 1 = 最优 |
| `name` | str | ✅ | 具名；不得为"采购部"这类部门名 |
| `title_raw` | str | ✅ | 职位原文，逐字 |
| `title_zh` | str\|null | ❌ | 中文译名 |
| `role_normalized` | enum | ✅ | 见下 |
| `department` | enum | ❌ | `management`/`procurement`/`industrial`/`logistics`/`commercial`/`finance`/`legal`/`other` |
| `phone` | str\|null | ✅* | E.164；routing 时填总机 |
| `email` | str\|null | ✅* | *phone 与 email 至少一个非 null |
| `contact_method_kind` | enum | ✅ | `direct`/`role`/`routing`/`generic` |
| `routing_instruction` | str\|null | ❌ | `kind=routing` 时必填 |
| `verified` | bool | ✅ | 是否实测（默认 false） |
| `confidence` | enum | ✅ | `high`/`medium`/`low` |
| `source_url` | str | ✅ | 该联系人信息出处 |

`role_normalized` 枚举：
`procurement_director` / `procurement_staff` / `plant_manager` / `ceo` / `industrial_director` / `logistics_director` / `commercial_director` / `cfo` / `legal_representative` / `board_member` / `other`

**联系人优先级**（写进提示词，决定 rank）：
采购总监 > 厂长/工业总监 > 总经理/CEO > 法定代表人 > 其他

## rating

```json
{"grade":"B2","total":59,
 "breakdown":{"scale":9,"age":15,"disclosure":16,"evidence":19},
 "rationale":"单体 10 万吨/年，2018 投产，无财报披露，工商与公告可核"}
```

四维各 25 分，`total = Σ`，`grade` 按 AA≥90 / A1 80–89 / A2 70–79 / B1 60–69 / B2 45–59 / C1<45。

## 枚举速查

| 枚举 | 取值 |
|---|---|
| `status` | operating / project / historical / unknown |
| `entity_type` | SA / SARL / SARL_AU / SAS / SNC / GIE / unknown |
| `contact_method_kind` | direct / role / routing / generic |
| `confidence` | high / medium / low |
| `rating.grade` | AA / A1 / A2 / B1 / B2 / C1 |
| `conflicts[].resolution` | pending / resolved |

## 空值语义

- 未知 → `null`。**不要** `""`、`"N/A"`、`"unknown"`、`"-"`。
- 空数组 → `[]`（如 `contacts`、`plant_sites`）。
- 数值不带单位后缀；单位写在字段名里（`_tpy` = tons per year，`_mad` = 迪拉姆）。
- 电话一律 E.164；日期一律 `YYYY-MM-DD`。
