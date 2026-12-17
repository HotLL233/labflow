# LabFlow ↔ LabOS-WZ（物资管理）同域单点登录与账号协同接入契约

> 对应 LabFlow 版本：`v2.5.38`

## 1. 总体架构

- **同域名反代入口**（Caddy / Nginx）：
  - `/`、`/api/*` → LabFlow（默认 `127.0.0.1:8000`）
  - `/wz/`、`/wz/prod-api/*` → LabOS-WZ（默认 `127.0.0.1:8188`）
- **共享密钥环境变量**：
  - LabFlow：`LABFLOW_MATERIALS_SSO_SECRET`（至少 16 个字符；可选 `LABFLOW_MATERIALS_URL`，默认 `/wz`）
  - LabOS-WZ：需配置相同密钥及 LabFlow 内网地址（如 `http://127.0.0.1:8000`）。

## 2. 权限与账号绑定规则

1. LabFlow 新增权限点 `portal:materials`（中文名：**物资管理查看**），系统管理员默认可用，公共账号（`rd_public_account` / `analysis_public_account`）明确禁止访问。
2. 账号以 **LabFlow `uid` + `username`** 绑定（同步透传 `employee_no`）。
3. **首次登录只读建档**：首次通过 LabFlow 跳转或 LabFlow 账号密码登录 `labos-wz` 的用户，若在 `labos-wz` 尚无账号，由 `labos-wz` 自动创建并默认分配为**只读账户角色**；后续由物资管理员在 `labos-wz` 分配业务角色（普通角色 / 实验室主任 / 物资管理员）。若本地已被停用，则拒绝登录。

## 3. 接口契约

### 3.1 LabFlow 签发一次性跳转票据（已由 `v2.5.38` 实现）
- **请求**：`POST /api/sso/materials-ticket`（携带用户 Bearer Token）
- **响应**：
  ```json
  {
    "code": 0,
    "message": "ok",
    "data": {
      "ticket": "<payload_b64url>.<sig_b64url>",
      "redirect_url": "/wz/sso?ticket=<payload_b64url>.<sig_b64url>",
      "expires_in": 30
    }
  }
  ```
- **票据格式**：
  - `payload`（JSON 后做 Base64URL 无填充编码）：
    ```json
    {
      "iss": "labflow",
      "aud": "labos-wz",
      "uid": 123,
      "username": "zhangsan",
      "employee_no": "0012",
      "exp": 1765269500,
      "jti": "uuid-v4"
    }
    ```
  - `sig_b64url`：对 `<payload_b64url>`（ASCII 字节）使用 `LABFLOW_MATERIALS_SSO_SECRET` 计算 `HMAC-SHA256`，再做 Base64URL 无填充编码。
- **LabOS-WZ `/wz/sso` 验收要求**：
  - 校验 HMAC-SHA256 签名；
  - 校验 `iss === "labflow"`、`aud === "labos-wz"`、`exp >= now`；
  - 在 Garnet/Redis 中以 `jti` 写入一次性防重放键（TTL 覆盖 `exp`）；
  - 按 `labflow_user_id = uid`（回退 `username`）匹配或只读建档后，签发 `labos-wz` 登录态并进入物资首页。

### 3.2 LabOS-WZ 直接登录页校验 LabFlow 账号密码（已由 `v2.5.38` 实现）
- **请求**：`POST /api/internal/auth/verify`
- **请求头**：`X-LabFlow-Internal-Auth: <LABFLOW_MATERIALS_SSO_SECRET>`
- **请求体**：`{"username": "...", "password": "..."}`
- **成功响应（HTTP 200）**：
  ```json
  {
    "code": 0,
    "message": "ok",
    "data": {
      "uid": 123,
      "username": "zhangsan",
      "employee_no": "0012",
      "is_admin": false
    }
  }
  ```
- **失败响应**：密码错误 `401`、无 `portal:materials` 权限或公共账号 `403`、内部密钥错误 `403`。
