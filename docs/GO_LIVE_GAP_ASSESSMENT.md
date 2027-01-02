# 上线缺口评估 (Go-live gap assessment)

状态：**草稿，待临床/药剂/合规人员审阅。** 日期：2026-12-23，基于 `master`（含 #62）加上 `@xhis/core/clinical` 入口那次提交。

## 这份文档是什么、不是什么

- **是**：读完 11 个 domain 的类型、handler、风险分级、角色、integration 文件，以及 `docs/` 里各处写明"刻意没做"的清单后，整理出的缺口清单。
- **不是**：临床验证过的需求规格，也不是合规意见。下面"临床上通常需要什么"的判断来自我的一般知识，**没有**对照台湾卫福部、医院评鉴、健保署的实际条文，也没有医师、药师、检验师审过。标注"待确认"的地方，必须由对应专业人员定。
- **没有验证**：我没有对真实数据库、真实 LDAP、真实 LIS/药局系统跑过任何东西。postgres 集成测试在我这个环境是跳过的。
- **仓库里没有上线检讨报告**（已确认）。如果别处有一份，应以它为基准，把本文对照修正。

## 总判断

目前的代码是一个**架构已被证明成立的骨架**：封闭指令集、编译器证明的穷尽性、Plan → Check → Act 管线、乐观并发、审计记录、真实的 Postgres/LDAP/K8s 接线各有一个可运作的实例。每个 domain 的类型文件里都自己写明它是"刻意最小化的 proof of concept，不是真正的 LIS/PACS/药局系统"。

所以答案是：**离真实上线还差得很远，差距主要在 domain 的临床深度，而不是架构。** 下面按 P0（没有就不能让真实患者使用）、P1（上线前应有）、P2（可上线后补）分级；分级是我的初判，待审。

---

## A. 横切缺口（所有 domain 共通）

| # | 缺口 | 现状（依据） | 级别 |
|---|---|---|---|
| A1 | **没有患者主数据** | `PatientContext` 只有 `encounters`，`EncounterRecord` 只有 `patientId`、状态、入出院时间。没有姓名、生日、性别、证号、联络人、重复病人合并（MPI）。 | P0 |
| A2 | **没有 HTTP/API、没有客户端** | `CPOE_CLIENT_PLAN.md` 第 2–7 步未开始。目前唯一的交互面是 `roleplay-cli.mjs` 演示脚本。 | P0 |
| A3 | **没有真实认证/会话** | `IdentityProvider` 只能把"已声明的 actorId"解析成角色。LDAP 实现已有（#61），`xhis-api` 现在也能从目录取角色（`XHIS_LDAP_*`，见其 README；只对本地 OpenLDAP 验证过，**没有对 Active Directory 验证**；接 Postgres 时现在必须用目录取角色，`XHIS_API_DEV_IDENTITIES` 会被启动时拒绝、且没有开关可绕过；搜索已分页，在本地 OpenLDAP 把单次上限压到 10 条、放 40 人验证过读得全，但没在真实的 1000 人以上目录上跑过；嵌套群组不展开），但没有任何东西确认调用者是谁（token/session/SSO，目前仍是 stub）。 | P0 |
| A4 | **所有 `ApprovalPolicy` 都是 `EXAMPLE_` 占位** | `AGENTIC_LAYER.md` 明说"ships no production-ready ApprovalPolicy for any domain"。谁起草、谁签核、如何留档，都未设计。**机制已补一部分**：`xhis-api` 可从部署提供的文件载入政策、启动时严格校验、持久化部署必须提供，并把政策版本写进每笔审计（见 `APPROVAL_POLICY.md`）。**政策内容本身仍是院方的决定，尚未提供**，所以这一项仍是 P0。 | P0 |
| A5 | **审计的完整性与存放未定** | 人工路径与 agentic 路径的审计是否合并同一个 store，文档标注 Still open。法规对病历修改痕迹、保存年限的要求**待确认**。另：`actHuman` 原本先提交、后写审计（两个独立事务，中间失败会留下**有医令、无审计**）；现在在 Postgres 上是**同一个事务**（`commitAndAudit`），审计写不进去时医令一并回滚，已在真实 Postgres 上验证。**没测**进程被强制终止在事务中途（依赖 Postgres 自身的原子性）；内存、文件、SQLite 三种 shell 仍是两步写。 | P0 |
| A6 | **运行层只做了一半** | `xhis-api` 现在按定时器运行 outpatient→lab、→imaging、→pharmacy 三条 relay（每科一个循环和各自的游标，可多实例同时跑、崩溃后重放无害，已对真实 Postgres 验证），并在 `GET /encounters/:id` 报告每张医令的状态；某一科读不到时只有它的医令显示"状态未知"。**仍缺**：三个科室都没有作业画面或接口，所以"已收到"只表示该科的记录里有这笔，不代表有人看到或处理；被拒绝的订单会被跳过（不重试、无死信、无告警），之后永远显示"尚未收到"；relay 卡住和"只是慢"在画面上无法区分（没有延迟指标，`/readyz` 也不反映）。 | P0 |
| A7 | **术语与编码缺失** | `testCode`、`medicationCode`、`modality` 都是自由字符串，没有对应 LOINC、药品代码（健保/ATC）、检查码、ICD。**待确认**：本院采用哪套。 | P1 |
| A8 | **PII 保护很窄** | 现有 PDPA 规则（`createRationalePiiScanVerifier`）只扫 agent 提案的 rationale 文字，不是数据层面的个资保护、存取记录或脱敏。个资法/医疗法合规**待确认**。 | P1 |
| A9 | **没有健保申报** | `ledger` 只是借贷平衡的分录，没有费用项目、批价、健保申报格式。**待确认**院内需求范围。 | P1 |
| A10 | **没有停机/离线程序** | 系统不可用时的纸本作业与事后补登流程没有任何设计。`CLAUDE.md` 把离线缓存列为客户端远期事项。 | P1 |
| A11 | **没有数据迁移/旧系统对接** | 未见任何 legacy 系统导入。HL7v2、DICOM 都没做；FHIR 只解析 `DiagnosticReport` 一种。 | P1 |
| A12 | **安全与运维基线未见** | 未见密钥管理、备份还原演练、灾难复原、渗透测试、权限定期审查的任何文件。仓库里有 `helm/`，我没有读它，不对其内容下判断。 | P1 |
| A13 | **审批粒度过粗** | 所有 `needs-human-approval` 都用同一个角色门槛，不区分是哪条规则触发，合并 verifier 结果时也丢了来源（`AGENTIC_LAYER.md` 已自述）。 | P2 |

---

## B. 药物流程（Drug / Medication）

### 现有模型
（需要院方定义的部分，已整理成可以直接拿去问的题目：[`PHARMACY_QUESTIONS.md`](PHARMACY_QUESTIONS.md)。）

两个指令：`PrescribeMedication`（只有 `prescriptionId`、`encounterId`、`medicationCode`、时间）和 `DispenseMedication`。状态只有 `prescribed → dispensed`。类型文件自己写明：处方集/交互检查、续开、分次发药"deliberately out of scope"。

### 完整药物流程与缺口

| 环节 | 缺口 | 级别 |
|---|---|---|
| **开立** | 处方**没有剂量、单位、途径、频次、疗程、数量、用药指示**——只有一个代码。没有"临时/长期医嘱"区分、没有 PRN。 | P0 |
| **开立前检查** | 没有过敏史、药物-药物交互、药物-疾病禁忌、重复用药、剂量上下限、肾/肝功能剂量调整、儿童/孕妇规则。代码里完全没有过敏模型。 | P0 |
| **处方集** | 没有药品主档/处方集，`medicationCode` 无校验，开立不存在的药也不会被拒。 | P0 |
| **药师审核** | `DispenseMedication` 是 approval-required 且需 `pharmacist`，但审核与发药是同一个动作，没有"药师审核/退回/介入"的独立步骤，也没有记录退回理由。 | P0 |
| **管制/高警讯药品** | 没有管制药品（麻醉、第一至四级管制药品）的登记、双人核对、销毁流程，没有高警讯药品标记。台湾法规细节**待确认**。 | P0 |
| **修改/停药/取消** | **没有任何取消、修改、停药指令。** 开错的处方一旦下了就无法在系统内处理。 | P0 |
| **调剂** | 没有分次发药、部分发药、替代药品（学名药/等效替代）、退药、调剂错误通报。 | P1 |
| **库存** | 没有药品库存、批号、效期、扣库、缺药处理。 | P1 |
| **给药（MAR）** | **完全没有"给药/注射/护理给药记录"这个步骤。** nursing domain 是凭证与角色授权，不是给药。没有床边条码核对（五对）、漏药、拒药、给药时间窗。 | P0（住院） |
| **药物整合（Reconciliation）** | 入院、转病房、出院时的用药核对，没有。 | P1 |
| **出院带药/门诊续药** | 没有出院处方、慢性病连续处方笺、续开。 | P1 |
| **不良反应** | 没有药品不良反应通报与过敏登录回写。 | P1 |
| **联动** | 出院**不会**取消待发药处方（`DETERMINISTIC_CORE_PATTERN.md` 自述："discharge never implied cancelling" pharmacy）；发药不触发计费（integration 里找不到 ledger 相关文件）。 | P1 |

---

## C. 检验流程（Lab）

### 现有模型
三个指令：`OrderLabTest`、`ReportLabResult`、`CancelLabOrder`。状态 `ordered | resulted | cancelled`；结果是**一个自由字符串**（`result?: string`）。

### 缺口

| 环节 | 缺口 | 级别 |
|---|---|---|
| **检验目录** | 无检验项目主档、套组（panel）、检验科别、可接受的标本类型。`testCode` 无校验。 | P0 |
| **标本** | 没有采检、标签、条码、接收、拒收、标本品质问题、容器。没有 accession number。整个"采检 → 送检 → 接收"链完全不存在。 | P0 |
| **结构化结果** | 结果是单一字符串：没有数值、单位、参考区间、异常旗标、方法、多项目结果。无法做趋势、CDSS 或危急值判断。 | P0 |
| **危急值** | 没有危急值定义、通报、确认回复、限时追踪。 | P0 |
| **结果更正** | ~~**已确认的实际缺陷**：FHIR 解析器接受 `amended`/`corrected`，但 `ReportLabResult` 对已出结果的订单一律回 `LabOrderNotPending`，更正后重发的报告会被拒收。~~ **已修复**：新增 `AmendLabResult` 指令，保留被取代的结果文字，FHIR `amended`/`corrected` 改走此路径。见 `DETERMINISTIC_CORE_PATTERN.md` 末尾 "Resolved: lab result amendment"。仍待做：更正后通知已读取旧值的医师/护理（属"通知"缺口）；imaging 同样的问题尚未处理。 | ~~P0~~ 已修 |
| **结果审核/授权** | 有 approval-required，但没有"初审/复审/发布"分阶段，也没有仪器接口与自动审核规则。 | P1 |
| **通知** | 结果出来后通知开单医师/护理的机制不存在。 | P1 |
| **重送与外送** | 没有外送检验、复检、reflex testing、检验取消的原因码。 | P2 |
| **外部协议** | 只解析 FHIR `DiagnosticReport` 的 6 个字段。不支持 `Observation` 引用、`Bundle`、HL7v2、仪器接口（ASTM/LIS）。没有 LOINC 验证。 | P1 |

---

## D. 其他 domain（简表）

| Domain | 现有 | 主要缺口 | 级别 |
|---|---|---|---|
| **outpatient / CPOE** | 签到、SOAP 记录/定稿、下单（lab/imaging/pharmacy）、结案 | 没有取消/修改订单（计划文件已自述）；订单明细极简（pharmacy 只有 `medicationCode`）；没有套餐/常用医嘱、诊断（ICD）、处置、转诊、开立证明；没有医师签章/电子签名；SOAP 定稿后的修订/加注（addendum）机制。 | P0 |
| **inpatient** | 病房指派、转病房、进度记录/定稿 | 没有入院评估、医嘱（住院医嘱与 CPOE 是两套）、会诊、手术/麻醉、护理记录、出院摘要；与 `bed` 刻意分离但没有串接。 | P0 |
| **emergency** | 挂号、检伤、处置结果 | **没有找到 emergency → inpatient 或 outpatient 的串接**（integration 目录里没有对应文件）；没有留观、重大伤病、转院；检伤只有基本信息。 | P1 |
| **imaging** | 下单、存档、报告、取消 | 没有 DICOM/PACS 对接、检查排程、造影剂过敏与肾功能检查、辐射剂量、危急发现通报、报告更正。~~报告更正~~ **已修复**：`ReportStudy` 只接受 `performed` 状态，已出报告无法更正（已用代码确认）；新增 `AmendStudyReport`，保留旧报告文字，见 `DETERMINISTIC_CORE_PATTERN.md` 末尾 "Resolved: imaging report amendment"。与 lab 不同，imaging 没有外部协议接入层，所以不存在"解析成功却被拒收"的路径，缺口只是能力缺失。仍未做：追加式附录（addendum）、更正通知。 | P1 |
| **patient / bed** | 入出院、床位指派/释放 | 没有转床、隔离、清洁状态、预约入住；`bed` 的 `BedNotFound` 依赖外部先建好床位主档，主档维护不在系统内。 | P1 |
| **scheduling** | 开刀房类预约、冲突检测 | 只检测冲突，**不求最佳排程**（类型文件自述）；没有资源（人员、设备）建模、门诊挂号、候补。 | P2 |
| **ledger** | 借贷分录、反转 | 见 A9。没有批价、折扣、押金、自费/健保拆分、对账。 | P1 |
| **nursing** | 凭证颁发/撤销、角色授予 | 刻意**没有"撤销角色授予"指令**（类型文件自述）；真正的护理作业（评估、给药、生命征象、交班）一项都没有。 | P0（住院） |
| **xguard (ops)** | K8s 动作、shadow mode | 与临床上线无关，但上线运维需要的真实遥测适配器、on-call 身份源都还没有（`XGUARD_INTEGRATION.md` 自述）。 | P1 |

---

## E. 已经做得比较扎实的部分（避免低估）

- 指令的穷尽性由编译器证明；handler 是纯函数，可重放。
- 写入前必须读最新状态（自订 lint 规则强制），乐观并发在 Postgres 层有 `UNIQUE(tenant_id, version)` 保证。
- 人工路径与 agentic 路径都经过角色检查与审计，AI 提案不能绕过 Check。
- outbox relay 有重复投递保护（用订单 ID 复用实现）、过期状态重新验证。
- `architecture/*.guard.test.ts` 把边界约定变成 CI 检查。
- 795 个核心测试，加上端到端的演示脚本，全部通过。

这些意味着：**补临床深度时，不需要改架构**，每个缺口基本上都是"再加一个指令/状态/校验"，沿用现有模式。

---

## F. 建议的推进顺序（待你确认）

1. **定范围**：本次"上线"指什么？门诊 CPOE 单一科别试行、还是全院？不同范围下 P0 清单完全不同。住院给药（MAR）与护理这两块，如果首期只做门诊就可以先不做。
2. **药物 P0**：处方明细（剂量/途径/频次/疗程）→ 药品主档与校验 → 过敏模型与交互检查 → 取消/停药指令 → 药师审核独立化。需要药剂部定规则。
3. **检验 P0**：结构化结果 → 检验目录 → 更正/修订指令（先修掉 amended/corrected 被拒的缺陷）→ 危急值。需要检验科定规则。
4. **CPOE 订单取消/修改**，并让 relay 能把取消传到 lab/imaging/pharmacy。
5. **平台 P0**（与上面并行）：API 骨架、认证、运行层（relay scheduler 与监控）、审计策略定案、`ApprovalPolicy` 治理流程。
6. **患者主数据**：先确认是自建还是对接既有 HIS/MPI。

## 需要人来定的事（我不能代替）

- 上线范围与科别。
- 药品/检验的编码体系，以及是否对接既有主档。
- 药物交互与过敏规则的来源（采购知识库还是自建）。
- 管制药品、危急值、病历修改保存的法规与院内规范。
- `ApprovalPolicy` 由谁起草与签核。
