# LabFlow Windows 更新包 SFTP 预传部署交接

给已能通过 SSH 管理 Windows 部署主机的 AI：本次配置并验收 **开发机上传 → 部署主机收件 → 校验后入库**。复用现有 OpenSSH 服务和端口，更新包统一放在部署主机的 `D:\gx`。`D:\gx` 不是 LabFlow 的安装目录。

**本次只预传，不升级。** 不运行安装包，不重启 LabFlow，不修改业务数据库、应用配置、反代或防火墙端口，不接入网页安装和发布工作流。应用不需要 SSH 私钥，也不需要从 GitHub 下载整包。

## 1. 盘点现有 SSH 和目录

- 确认当前 `sshd` 的服务状态、可执行文件、版本、监听端口和实际配置路径。Windows OpenSSH 默认配置为 `%ProgramData%\ssh\sshd_config`；服务指定 `-f` 时以实际配置为准。SFTP 隔离要求 Windows OpenSSH 7.7 或更新版本。
- 验证 `D:` 是本地 NTFS 卷，拟用目录不是网站的静态文件目录，也不是链接、联接点或其他重解析点。保留 `D:\gx` 下现有文件和权限；若路径冲突或无法隔离，先报告，不改整个盘符或业务目录的权限。
- 复用已验证的管理员 SSH 连接和主机密钥。动 `sshd` 前确认有控制台、RDP 等不依赖 `sshd` 的恢复入口，并备份实际配置文件。如果只有 SSH 这一条管理通道，且没有可靠回滚手段，不要重启服务。

## 2. 建立专用账号和目录

创建普通本地用户 `labflow_sftp`，不加入管理员组，不复用管理员密钥。公钥由开发机生成；只接收 `.pub` 文件内容，私钥留在开发机。公钥还没到时先做盘点，不启用该账号的 SSH 登录。

| 部署主机路径 | 权限和用途 |
| --- | --- |
| `D:\gx\sftp` | SFTP 隔离根，由管理员或 `SYSTEM` 管理；`labflow_sftp` 可进入，不可写根目录。 |
| `D:\gx\sftp\inbox` | 唯一可写的收件目录，允许 `labflow_sftp` 上传和改名，使临时文件能在传完后改为正式名。不放业务文件。 |
| `D:\gx\verified` | 已校验包目录，位于隔离根之外。只有管理员或受信校验进程可写；上传账号无权访问，网页进程今后也不应有写权限。 |

单独检查这三个目录的 NTFS ACL，包括继承权限。上传账号不能通过继承在隔离根和 `verified` 内获得额外权限。SFTP 限制的是访问范围和登录方式，并不意味着账号对自己上传的文件只能写、不能读。

## 3. 限制专用账号只能使用 SFTP

将开发机提供的公钥单独写入 `%ProgramData%\ssh\labflow_sftp_authorized_keys`。文件由管理员或 `SYSTEM` 管理，账号可读但不可修改，不给其他普通账号写权限。不要写进 `administrators_authorized_keys`。

在实际 `sshd_config` 的 `Match` 区增加下列段落；若 `ProgramData` 不在默认位置，使用服务器真实的绝对路径。保留现有管理员配置，核对前面的 `Match`、`AllowUsers`、`AllowGroups` 等规则会不会影响新账号，不要为此放宽其他账号。

```text
Match User labflow_sftp
    AuthorizedKeysFile C:/ProgramData/ssh/labflow_sftp_authorized_keys
    AuthenticationMethods publickey
    PubkeyAuthentication yes
    PasswordAuthentication no
    ChrootDirectory D:/gx/sftp
    ForceCommand internal-sftp
    DisableForwarding yes
    PermitTTY no
```

用正在运行的 OpenSSH 版本执行 `sshd.exe -t -f <实际配置文件>` 校验语法；可用 `sshd.exe -T -C` 核对新账号命中的配置。不支持关键隔离选项、权限不符合预期或语法校验失败时，不要删掉限制来让账号登录。确认配置有效且回滚可用后，只重启 `sshd`，用新连接确认原管理员仍能登录。若失败，使用恢复入口还原配置。

参考：[Microsoft Windows OpenSSH 配置](https://learn.microsoft.com/zh-cn/windows-server/administration/openssh/openssh-server-configuration) · [Microsoft OpenSSH 密钥管理](https://learn.microsoft.com/zh-cn/windows-server/administration/openssh/openssh_keymanagement)。

## 4. 开发机生成密钥并传首包

使用开发机 PowerShell。已有这把专用密钥时，不覆盖，直接读取 `.pub`。首次生成建议设置口令；不要把私钥或口令发给部署 AI。

```powershell
$keyPath = Join-Path $HOME '.ssh\labflow_sftp'
if (!(Test-Path -LiteralPath $keyPath) -and !(Test-Path -LiteralPath "$keyPath.pub")) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $keyPath) -Force | Out-Null
    ssh-keygen.exe -t ed25519 -a 64 -f $keyPath
}
Get-Content -LiteralPath "$keyPath.pub"
```

服务端启用账号后，在存有正式 `labflow-v2.5.27-hotupdate.exe` 的本地目录运行。沿用管理员已核验的主机地址和端口；若此客户端没有对应的主机密钥记录，先独立核验指纹，不关闭主机密钥检查。

```powershell
$server = Read-Host '现有 SSH 主机名或 IP'
$port = Read-Host '现有 SSH 端口'
sftp.exe -P $port -i $keyPath -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes "labflow_sftp@$server"
```

在 `sftp>` 提示符下逐条操作。**等 `put` 成功后再 `rename`**；若上传中断，不改名。不要覆盖已有的同名正式文件。

```text
cd /inbox
put labflow-v2.5.27-hotupdate.exe labflow-v2.5.27-hotupdate.exe.part
rename labflow-v2.5.27-hotupdate.exe.part labflow-v2.5.27-hotupdate.exe
bye
```

## 5. 在服务器核验并标记就绪

首包使用 [LabFlow v2.5.27 正式 Release](https://github.com/HotLL233/labflow/releases/tag/v2.5.27) 的 Windows 热更新包。正式文件名、大小和 SHA-256 以该 Release 的 `manifest.json`、`SHA256SUMS` 和 GitHub 资产元数据为准；不要沿用历史版本的校验值。

| 项目 | 正式值 |
| --- | --- |
| 文件名 | `labflow-v2.5.27-hotupdate.exe` |
| 大小（字节） | 以 v2.5.27 Release `manifest.json` 为准 |
| SHA-256 | 以 v2.5.27 Release `SHA256SUMS` 为准 |

1. 用部署主机的管理员身份验收。只接受 `inbox` 内已传完的指定文件名，忽略 `.part`；不跟随链接或重解析点，不接受上传者指定的路径。若官方元数据取不到、与上表不符，或文件异常，暂停入库，不自行放宽校验。
2. 将文件内容复制到 `verified` 里的**新临时文件**，如 `D:\gx\verified\labflow-v2.5.27-hotupdate.exe.checking`，使用受保护目录的权限。不要直接移动收件文件、继承上传方的文件权限，或采用上传方提供的校验值。
3. 对这份受保护副本校验字节数和 `Get-FileHash -Algorithm SHA256` 的结果。两项都一致才在同目录改名为 `D:\gx\verified\labflow-v2.5.27-hotupdate.exe`；不一致不入库。同版正式包已存在时校验后复用，不覆盖。

### 验收回报

- 原管理员 SSH 仍可用；专用账号凭密钥可进 `/inbox`，不能获得 shell、执行远程命令、转发端口、写隔离根或访问隔离目录外的文件。
- 正式包已位于 `D:\gx\verified\labflow-v2.5.26-hotupdate.exe`，回报大小、SHA-256 和就绪状态。这只表示**包已就绪**，不是升级成功。
- 回报 LabFlow 仍在原版本运行，未执行安装、未重启应用、未改数据库。未进行或失败的验收项据实列出，不把待传包报成已就绪。

v2.5.27 起网页已接入在线更新入口。网页只读取 `verified` 包状态，由个人系统管理员确认固定版本后写入单个安装请求。SYSTEM 更新任务安装前重新校验、备份业务数据，不接收网页传来的路径、命令或下载地址，网页进程和应用均不持有 SSH 私钥。首次启用请使用安装包内的 `maintenance\register-online-update-task.ps1` 注册任务，并按 v2.5.27 安装包说明设置 `online_update_root = "D:/gx"`。
