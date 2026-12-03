# 工作量 API：接入泰邦检测（HengXi 1.2.0）

## 配置接入

1. 系统管理员进入「管理工作区 → 数据治理 → 工作量 API 接入」。新建接入时选择工作类别、检测部门和覆盖月份。已有配置可直接「轮换令牌」保留原范围；旧版 `lfw_` 令牌和 `/workload-records` 按月接口不再支持。新令牌只在生成或轮换时显示一次。
2. 将「运营端接口地址」和新令牌分别填入 HengXi 的「数据接入 → 通过 API 接入」，点击「测试连接」，选择「人员工作量」后保存。保存会触发首次全量同步。确认首次同步成功并核对同期人员工作量及工号，再用于正式统计。
3. 跨电脑时用运营服务器能访问的可信 HTTPS 地址。将 `协议://主机[:端口]` 加入 **运营端** `.env` 的 `LAB_ANALYSIS_API_ORIGINS` 后重启运营服务。同机可放行相应的 `http://127.0.0.1:端口`。反代应直接转发 `/api/lab/integration/v1/`、保留 `X-LabOS-Integration-Token`，不重定向、不强制压缩。

运营端同一月份只有一个正式工作量来源，不会自动合并未授权部门或类别。全公司统计请授权全部应纳入的部门、类别及完整月份；选择部分范围时先确认它确实是运营端要使用的完整统计口径。授权不改变源端记录，检测应收不由本接口提供。令牌请私下交付，不放在网址、日志或 Git 中。

## 数据规则与排查

- 工作量以 LabFlow 报表的原始数量 × 历史系数计算；接口输出最多四位小数的字符串 `quantity`，不是实际检测数量或金额。检测与辅助通过 `category` 区分，关联辅助记录按报表口径去重。检测部门按记录快照筛选，待确认归属不参与。
- `employeeCode` 取实际工作人员账号在用户管理中维护的工号，不用提交账号、姓名或内部用户 ID 替代，保留前导零，须与工资表工号完全一致。授权范围内有明细无法关联有效工号时，整份快照不发布；请先补齐工号或处理历史归属，避免同步后漏算。
- 结束月份不填表示随北京时间当前月份更新；已填写则取配置结束月份和当前月份的较早者。单个授权范围最多 200,000 条明细；超限、查询失败或工号缺失均直接报错，不能当作零条数据。
- 停用、到期、删除、轮换后的旧令牌都不能读。修改范围会使旧快照失效。运营端全份读取和校验成功后才替换数据；失败保留此前同步结果。

## 接口协议

- `GET /api/lab/integration/v1/manifest`：匿名发现，返回 `code: 200`，`data` 含 `appId: "labflow"`、`apiVersion: 1`、`datasets: ["employee-workload"]`。
- `GET /api/lab/integration/v1/employee-workload?afterId=0&limit=3`：带请求头 `X-LabOS-Integration-Token` 和 `Accept-Encoding: identity`；返回 `code: 200` 和 `data`。`limit` 为 1–200。`data` 包含 `snapshot`、`firstMonth`、`throughMonth`、`totalCount`、`totalAmountCents: "0"`、`hasMore`、`nextAfterId` 和 `items`。`id` 和游标是十进制字符串，按数值升序。每条 `amountCents` 为 `"0"`。
- `hasMore: true` 时，按原地址带同一个 `snapshot` 和上一页的 `nextAfterId` 继续读取。快照闲置 5 分钟、服务重启、配置变更或同一令牌重新开始时，续读得到 `409` 后从第一页重试。多实例反代需让同一次分页落在同一实例。

如果 HengXi 提示响应异常，可用同一接口和令牌看看 LabFlow 返回的 HTTP 状态与 `message`。以下命令只读，预先在本机私下配置 `LABFLOW_API_URL`（完整标准接口地址）和 `LABFLOW_INTEGRATION_TOKEN`，不要公开返回的明细：

```powershell
$reply = Invoke-WebRequest -Uri "$($env:LABFLOW_API_URL)?afterId=0&limit=3" `
  -Headers @{ 'X-LabOS-Integration-Token' = $env:LABFLOW_INTEGRATION_TOKEN; 'Accept-Encoding' = 'identity' } -SkipHttpErrorCheck
[pscustomobject]@{ status = $reply.StatusCode; message = ($reply.Content | ConvertFrom-Json).message }
```
