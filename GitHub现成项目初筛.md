# GitHub 参考项目与复用决策

核查日期：2026-11-17。当前决策：自主开发客户挖掘应用，借鉴流程和数据组织方式，不以任何一个候选项目作为整体 fork 基座。

本文覆盖此前“优先验证 Splee 完整基座”的建议。当前任务已变为研究、建档和卡片交付，邮件及营销流程不在首版范围。

## 1. 检查范围和结论

已查阅候选项目公开说明，并静态检查 Open Prospecting 的调查实现、KeeLead 的数据库结构。没有安装运行这些项目，没有验证作者宣称的全部功能，也没有将其源码复制到本项目。下列“借鉴”是待实现设计，不代表功能已经接通。

| 项目与证据 | 值得借鉴的点 | 本项目的落实方式 | 不直接采用的原因 |
| --- | --- | --- | --- |
| [Open Prospecting](https://github.com/adamcwade/open-prospecting)，已读 [research.ts](https://raw.githubusercontent.com/adamcwade/open-prospecting/main/src/lib/research.ts) | 企业发现与调查分阶段，模型返回结构化内容，再保存到客户记录 | 独立的发现、核实、调查、评估步骤；每步有输入、输出和状态 | 所查调查函数只抓官网首页、限制正文长度；失败时使用通用建议，仍更新为 researched。不能满足多来源深度调查和真实完成状态 |
| [Fire Enrich](https://github.com/firecrawl/fire-enrich)，以 README 为依据 | 将信息补充分解为研究阶段，汇总资料与来源 | 按档案缺口补查业务、项目、规模、联系人，最终统一校验 | 主要从已有邮件等输入补充企业信息；融资、技术栈等默认重点不适合搅拌站客户画像；不能替代主动发现 |
| [KeeLead](https://github.com/Atum246/keelead)，已读 [schema.prisma](https://raw.githubusercontent.com/Atum246/keelead/main/prisma/schema.prisma) | 线索字段、标签、状态及导出记录的组织方式 | 卡片筛选、动态标签、导出，以及独立的任务结果记录 | 所查 Lead 表以个人姓名为必填，company 是字符串，score 默认 0；不适合企业为主体、多联系人、多证据和“未知不等于零分”的要求 |
| [ProspectFinder](https://github.com/Duo-machina/ProspectFinder)，以 README 为依据 | 网站与后台任务分离，调查、评分、任务和审计分模块 | 网站创建持久任务，独立 worker 执行，按步骤记录进度和错误 | 未验证可运行性；不照搬整套 Django/Celery/Redis 或其评分体系，避免首版同时维护多套技术栈 |
| [Twenty](https://github.com/twentyhq/twenty) | 企业、联系人、筛选视图等 CRM 思路 | 采用企业主档案和联系人关系，不建设完整销售 CRM | 当前不需要完整 CRM 的业务及运维体量；行业发现和证据调查仍要自己实现 |
| [Splee](https://github.com/Iweisc/splee)、[Dittofeed](https://github.com/dittofeed/dittofeed) | 邮件及营销流程可供未来研究 | 仅保留在邮件扩展参考中 | 当前不开发邮件触达，不能因为功能多而引入无关模块 |

## 2. 转化成我们自己的实现要求

1. **研究按缺口推进。** 先确认企业主体与业务，再查项目、体量、活跃情况及联系人；不把官网首页总结当作深度调查。
2. **失败必须可见。** 搜索失败、网页打不开、模型输出无效分别记录。允许交付部分结果，不用通用内容填满档案并标成已完成。
3. **企业是主实体。** 企业可有多个别名、业务地点、联系人和项目；同一联系人或同一集团域名不代表可以合并两家企业。
4. **证据落到字段。** 每项事实关联来源与日期；推断保留理由，未知保留缺口，冲突不能静默覆盖。
5. **网页负责触发和展示，后台负责持续执行。** 浏览器关闭不影响已接收的任务；重启依据数据库检查点恢复。
6. **每次交付可复查。** 清单关联当时的档案和评价版本；公司最新资料更新后，历史任务仍可回看。

## 3. 取舍、成本和后续触发条件

自主开发能直接满足行业调查、证据分层、企业去重和搜索方向积累，但任务恢复、权限、备份与验收都要自己做好。首版采用一个应用仓库、一个关系型数据库和一个后台 worker，减少部署部件。

主要持续成本是模型、搜索/页面读取服务及服务器。暂不引用未经实测的单客户价格或处理速度；开发第一阶段记录真实调用量和耗时，再确定默认预算。

备选是成熟 CRM 加独立研究服务。只有未来需要多人销售协作、复杂权限和销售流水线时，才重新评估 Twenty 等 CRM；出现实际任务吞吐瓶颈时，再评估专用队列。当前不为这些未来可能性提前建设。

## 4. 代码与许可边界

本轮采用设计思路并独立实现，没有复制第三方代码。未来若决定复用具体文件，先记录项目、提交版本、文件路径和实际许可证，保留必要声明。不能以“开源”推断所有代码或外部 API 都可免费使用。

已有核查：Fire Enrich 的 [LICENSE](https://raw.githubusercontent.com/firecrawl/fire-enrich/main/LICENSE) 为 MIT；Splee 的 [LICENSE](https://raw.githubusercontent.com/Iweisc/splee/main/LICENSE) 为 AGPL-3.0；Twenty 的 [LICENSE](https://raw.githubusercontent.com/twentyhq/twenty/main/LICENSE) 包含不同部分的许可说明。正式复制代码前仍按具体文件核查。

下一步实施依据：[需求与数据设计](需求与数据设计.md)及[开发计划](开发计划.md)。