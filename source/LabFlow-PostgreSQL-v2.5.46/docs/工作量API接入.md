# 统计 API：接入泰邦检测（HengXi 1.2.0）及分析检测报表

## 配置接入

1. 系统管理员进入「管理工作区 → 数据治理 → 统计 API 接入」。生成接入或编辑现有配置，选择覆盖月份、检测部门、工作类别和要开放的数据。已有 `hxw_` 令牌仍按原范围读取工作量，不会自动获得应收或报表权限；可单独生成金额令牌。旧版 `lfw_` 令牌和 `/workload-records` 不支持，可在原配置轮换。新令牌只显示一次。
2. 在 HengXi 的「数据接入 → 通过 API 接入」输入接口地址和令牌，测试连接后添加所需数据集。同步工作量和金额时使用站点根地址或 `/manifest` 来发现两项；只新增金额时用 `/testing-receivables` 直链，原工作量接入不必修改。旧 `/employee-workload` 直链只能发现人员工作量。首次全量同步后，核对同月的人员工作量、工号和应收总额。
3. 跨电脑时用运营服务器能访问的可信 HTTPS 地址。将 `协议://主机[:端口]` 加入 **运营端** `.env` 的 `LAB_ANALYSIS_API_ORIGINS` 后重启运营服务。同机可放行相应的 `http://127.0.0.1:端口`。反代应直接转发 `/api/lab/integration/v1/`、保留 `X-LabOS-Integration-Token`，不重定向、不强制压缩。

运营端每个数据集同一月份只有一个正式来源，不会自动合并未授权部门或类别。全公司统计请授权全部应纳入的部门、类别及完整月份。授权不改变源端记录。令牌请私下交付，不放在网址、日志或 Git 中。

## 数据规则与排查

- 工作量以 LabFlow 报表的原始数量 × 历史系数计算；接口输出最多四位小数的字符串 `quantity`，不是实际检测数量或金额。检测与辅助通过 `category` 区分，关联辅助记录按报表口径去重。检测部门按记录快照筛选，待确认归属不参与。
- `employeeCode` 取实际工作人员账号在用户管理中维护的工号，不用提交账号、姓名或内部用户 ID 替代，保留前导零，须与工资表工号完全一致。授权范围内有明细无法关联有效工号时，整份快照不发布；请先补齐工号或处理历史归属，避免同步后漏算。
- 检测应收沿用分析检测金额报表的入账范围。普通记录按工作量业务日期、检测数量、单价快照和金额倍率计费，无快照的历史记录沿用报表的方法单价回退；分步检测只取已入账且未作废的计费条目，不重复计入每个步骤或未独立收费的返工。辅助工作不计费。检测金额是应收，不是实收，不另行统计研发送样登记的金额以免和分析检测记录重复。
- 应收按每条实际计费明细用十进制计算后四舍五入到整数分，再求和。金额汇总表按原报表分组合计，若原单价或倍率使明细存在不足一分的金额，两种展示可能有分位舍入差。应收 `quantity` 为 `"0"`，不当作运营端工作量；需取计费样品数时用 `billedQuantity`。单笔无法确定价格或金额超限，整份应收快照报错，不以零元代替。
- 分步应收按批次及金额倍率对应到有效步骤，只在实际检测人唯一、归属已确认、在授权部门范围内且有有效工号时提供 `employeeCode` 和 `employeeName`。独立收费的返工则取返工记录的实际检测人。人员不确定或无工号时仍同步金额，不自动分摊或按录入账号归属。补齐工号后重新同步检测应收即可，无需新建链接。
- 结束月份不填表示随北京时间当前月份更新；已填写则取配置结束月份和当前月份的较早者。每个标准数据集的授权范围最多 200,000 条明细；超限、查询失败或数据不合规均直接报错，不能当作零条数据。
- 停用、到期、删除、轮换后的旧令牌都不能读。修改范围会使旧快照失效。运营端全份读取和校验成功后才替换数据；失败保留此前同步结果。

## 接口协议

- `GET /api/lab/integration/v1/manifest`：匿名发现，只列出已实现标准数据集 `employee-workload`、`testing-receivables`，不代表具体令牌已获授权。
- `GET /api/lab/integration/v1/employee-workload?afterId=0&limit=3`：带请求头 `X-LabOS-Integration-Token` 和 `Accept-Encoding: identity`；返回 `code: 200` 和 `data`。`limit` 为 1–200。`data` 包含 `snapshot`、`firstMonth`、`throughMonth`、`totalCount`、`totalAmountCents: "0"`、`hasMore`、`nextAfterId` 和 `items`。`id` 和游标是十进制字符串，按数值升序。每条 `amountCents` 为 `"0"`。
- `GET /api/lab/integration/v1/testing-receivables?afterId=0&limit=3`：使用相同鉴权头和分页结构。`amountCents` 与 `totalAmountCents` 都是整数分字符串；`state` 为 `accrued`。普通记录和分步计费条目使用各自原主键分隔编号；作废的计费条目从下次全量中移除。
- `hasMore: true` 时，在同一数据集、同一令牌上带同一个 `snapshot` 和上一页的 `nextAfterId` 继续读取。快照闲置 5 分钟、服务重启、配置变更或同一数据集重新开始时，续读得到 `409` 后从第一页重试；撤销授权后返回拒绝访问。多实例反代需让同一次分页落在同一实例。

## 分析检测统计报表

`GET /api/lab/integration/v1/analysis-statistics/{report}` 使用相同的令牌头，但需要单独勾选「分析检测统计报表」。这是 LabFlow 报表查询接口，不是 HengXi 自动接入的数据集。数据来自现有统计和导出查询，不开放样品内容、附件或独立研发送样统计。

| `report` | 内容 |
| --- | --- |
| `summary` | 概况、按日／周／月统计，使用 `groupBy=day/week/month` |
| `by-user`、`by-project`、`by-type`、`by-instrument`、`by-division` | 人员、项目、仪器类型、仪器及检测部门的统计图表数据 |
| `sheet1`、`sheet2` | 实验室－项目－方法、仪器每日汇总 |
| `sheet3`、`sheet4` | 项目／实验室的检测金额汇总 |
| `sheet5`、`sheet6` | 检测人原始记录及含系数的人员汇总 |
| `sheet7`、`sheet8` | 实验室／项目分类总表，含金额 |
| `sheet9`、`sheet10`、`sheet11` | 仪器类型、理化方法、检测部门－送样部门汇总 |
| `sheet12`、`sheet13` | 辅助工作汇总明细、按人员及检测类型汇总 |
| `workload-report` | 人员和类型矩阵、部门、实验室、项目、方法、仪器、来源、辅助分类和区域、趋势及分页明细 |

- `start`、`end` 同时填写 `YYYY-MM-DD`，包含首尾日期，必须在授权月份内；省略时查询最后一个覆盖月。例如 `/analysis-statistics/sheet3?start=2026-01-01&end=2026-01-31`。
- 响应为 `code: 200`，`data` 含 `report`、实际 `start`、`end` 和 `result`。金额报表的 `total_amount` 单位为元，需要同时授权「检测应收」。报表按选定工作类别裁剪；检测类报表不能用仅辅助的令牌查询，`sheet12` 需要辅助范围。
- `sheet5` 用 `page`、`pageSize`（1–200）读 `result.items`，按 `result.hasMore` 决定是否继续。`workload-report` 用相同参数分页读 `result.details`，其中 `total` 是完整明细数。两者是当前报表结果而非跨页冻结快照；需要固定的金额或工作量对账数据时使用上方标准数据集。其他汇总报表单次返回，超限可缩小日期区间分段读取。

如果 HengXi 提示响应异常，可用同一接口和令牌看看 LabFlow 返回的 HTTP 状态与 `message`。以下命令只读，预先在本机私下配置 `LABFLOW_API_URL`（完整标准接口地址）和 `LABFLOW_INTEGRATION_TOKEN`，不要公开返回的明细：

```powershell
$reply = Invoke-WebRequest -Uri "$($env:LABFLOW_API_URL)?afterId=0&limit=3" `
  -Headers @{ 'X-LabOS-Integration-Token' = $env:LABFLOW_INTEGRATION_TOKEN; 'Accept-Encoding' = 'identity' } -SkipHttpErrorCheck
[pscustomobject]@{ status = $reply.StatusCode; message = ($reply.Content | ConvertFrom-Json).message }
```
