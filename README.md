# labflow

当前正式交付版本为 **v2.5.29**，业务源码位于 `source/LabFlow-PostgreSQL-v2.5.29/`。
本版支持配置 Windows 在线更新源，默认本地预传优先、官方 GitHub 兜底。工作量 API 改为泰邦检测（HengXi 1.2.0）标准接口，输出人员工号；旧地址和令牌须替换。[更新说明](source/LabFlow-PostgreSQL-v2.5.29/更新说明.md) · [SFTP 交接](docs/Windows-SFTP预传部署交接.md)

待交付的 **v2.5.34** 开放检测应收和分析检测报表，人员工作量接口继续兼容；包含通知规则及未引用渠道的删除功能。定向验证及 HengXi 接口联调通过。[更新说明](source/LabFlow-PostgreSQL-v2.5.34/更新说明.md) · [统计 API 接入](source/LabFlow-PostgreSQL-v2.5.34/docs/工作量API接入.md)

Windows 本地补丁 **v2.5.32** 未正式发布。若安装器报告上级目录的所有者不受信，重复安装热更新包不会解决；程序及更新目录均须符合安全要求。[在线更新条件](source/LabFlow-PostgreSQL-v2.5.34/安装包说明.md#首次启用)

人员变动通知按北京时间生成每日流水编号，涉及汇总的审批只更新独立《项目及人员汇总表》。工号支持管理员独立维护及个人申请，人员导出附工号，相关统计导出含「高项」。

统一登录采用默认关闭的 Keycloak 试点，按账号绑定。只读工作量 API 支持限定数据读取范围。[统一登录试点](source/LabFlow-PostgreSQL-v2.5.29/docs/统一登录试点.md) · [工作量 API 接入](source/LabFlow-PostgreSQL-v2.5.29/docs/工作量API接入.md)

## 开始开发

先读 [PROJECT_MEMORY.md](PROJECT_MEMORY.md)。它是唯一现行共享记忆；
[AGENTS.md](AGENTS.md) 是开发助手入口，[历史索引](docs/history/README.md) 保留开发历程，
[版本与发布索引](docs/releases/版本与发布索引.csv) 标明历史状态。

项目目录由新电脑实际情况决定。以下 Windows PowerShell 7 示例只拉当前版本，避免下载历代二进制：

```powershell
$projectRoot = Read-Host '输入实际项目目录'
git clone --branch main --filter=blob:none --sparse https://github.com/HotLL233/labflow.git $projectRoot
Set-Location -LiteralPath $projectRoot
git sparse-checkout set .github scripts skills docs source/LabFlow-PostgreSQL-v2.5.29
```

根 README、PROJECT_MEMORY、AGENTS 自动保留。版本目录以当时根 README 为准，不能把目录最大值当正式版。
需要准备本机构建依赖时再取共享运行库：

```powershell
git sparse-checkout add build-resources
pwsh -NoProfile -File scripts/prepare-local-build.ps1 -SourceDir source/LabFlow-PostgreSQL-v2.5.29 -InstallDependencies
```

开发环境：Git、PowerShell 7、Node.js 24、Rust stable MSVC/C++ Build Tools；Windows本地出包需要 Inno Setup 6。
项目放在可写的本机 NTFS 目录，旧 junction 不跨机器复制；PostgreSQL 测试数据目录另用 ASCII 路径。
依赖按锁文件重新准备，身份/代理按本机实际配置。详细流程见 [开发验证与交付自动化](docs/开发验证与交付自动化.md)。

## 下载正式软件

- [v2.5.29 Release 及校验文件](https://github.com/HotLL233/labflow/releases/tag/v2.5.29)
- [已有完整服务器安装的热更新包](https://github.com/HotLL233/labflow/releases/download/v2.5.29/labflow-v2.5.29-hotupdate.exe)
- [首次安装完整包](https://github.com/HotLL233/labflow/releases/download/v2.5.29/labflow-v2.5.29.exe)
- Docker 镜像为 `ghcr.io/hotll233/labflow:2.5.29`（`linux/amd64`）。

升级前备份数据库、附件、人员变动台账和配置。已接入运营软件的用户，升级后须在原配置上轮换令牌，并在运营端同时更换地址与令牌。[安装包说明](source/LabFlow-PostgreSQL-v2.5.29/安装包说明.md)

正式源码为 `131d02d6312f9bf4171a8a421ed10248bc3aa004`。Windows 两包及三份交付文件已取回核验，两包内嵌版本均为 `2.5.29.0`。GHCR `2.5.29` 与 `latest` 的摘要均为 `sha256:4307a1cf19f291ba02e9fe7496e522efeb914b80ad1cbfed0bb575a234f5cd03`。使用既有定向联调与正式 CI 构建检查，未部署现网。

## 仓库与发布约定

- main 保存开发源码、文档、自动化和一份公共 build-resources；新版本不复制运行库。
- 历代源码和前端生产文件继续保留；旧版本复现以原 tag 为准。历史内嵌PG/PDF运行库已从main移除，原始Git历史仍在。
- 正式安装包、manifest.json、SHA256SUMS、DELIVERY-CHECKLIST.md只存对应Release；本地installers仅留下载文件并忽略入库。
- 正式版本和注释标签采用X.Y.Z/vX.Y.Z，Windows数字版本X.Y.Z.0；发布后不覆盖已有Release或镜像。
- Windows和Docker标签发布有版本、不可变资产、来源及latest门禁；手动workflow_dispatch只验证，不发布。
- Gitee发布已停用；GitHub/GHCR为唯一有效发布目标。
- 版本内旧说明代表当时流程；现行规则以根PROJECT_MEMORY和当前共享工具为准。
- 历史异常及清理去向见 [仓库治理记录](docs/仓库治理记录.md) 和 [安装包归档索引](docs/releases/安装包归档索引.json)。

删除main文件不会自动回收Git历史对象。新机用部分克隆按需取文件；本轮不强推、不删正式标签、不重写历史。

## 记忆与数据边界

项目规则和开发结论随Git同步。原始Codex/WorkBuddy会话、本地未提交设计、stash等需另行私有保留；
可放新工作区的.developer-archive/并让助手按需检索，不覆盖新机登录数据库。
治理前离线交付包只作历史备份；新机优先拉当前主线再补私有记忆，不照搬旧包的发布规则。
仓库不含生产数据库、实际配置、云盘授权或用户备份；本版不回填或重算历史业务记录。
