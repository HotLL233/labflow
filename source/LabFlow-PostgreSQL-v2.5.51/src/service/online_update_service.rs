use crate::config::AppConfig;
use crate::error::{AppError, Result};
#[cfg(any(windows, test))]
use anyhow::Context;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const CURRENT: &str = env!("CARGO_PKG_VERSION");
const RELEASE_API: &str = "https://api.github.com/repos/HotLL233/labflow/releases";
const MAX_PACKAGE: u64 = 256 * 1024 * 1024;
const MAX_METADATA: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Identity {
    pub version: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Package {
    #[serde(flatten)]
    pub identity: Identity,
    pub size: u64,
    #[cfg(windows)]
    #[serde(skip_serializing)]
    asset_id: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SourcePolicy {
    LocalFirst,
    LocalOnly,
    GithubOnly,
}

pub fn source_policy(config: &AppConfig) -> Result<SourcePolicy> {
    match config
        .online_update_source
        .as_ref()
        .map(toml::Value::as_str)
    {
        None | Some(Some("local_first")) => Ok(SourcePolicy::LocalFirst),
        Some(Some("local_only")) => Ok(SourcePolicy::LocalOnly),
        Some(Some("github_only")) => Ok(SourcePolicy::GithubOnly),
        _ => Err(AppError::Validation(
            "服务器的 online_update_source 配置无效".into(),
        )),
    }
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    id: u64,
    name: String,
    state: String,
    size: u64,
    digest: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Request {
    pub id: String,
    pub version: String,
    pub sha256: String,
    pub requested_at: i64,
    pub user_id: i64,
    pub source: Option<SourcePolicy>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Queued,
    Preparing,
    Verifying,
    Stopping,
    BackingUp,
    Installing,
    Restarting,
    Succeeded,
    Failed,
    NeedsAttention,
}

impl Phase {
    pub fn blocks_install(self) -> bool {
        !matches!(self, Phase::Succeeded | Phase::Failed)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub version: String,
    pub phase: Phase,
    pub updated_at: i64,
    pub reason: Option<String>,
}

impl From<Request> for Job {
    fn from(request: Request) -> Self {
        Self {
            id: request.id,
            version: request.version,
            phase: Phase::Queued,
            updated_at: request.requested_at,
            reason: None,
        }
    }
}

#[derive(Deserialize)]
pub struct WorkerStatus {
    pub heartbeat_at: i64,
    pub ready: bool,
    pub install_dir: PathBuf,
    pub config_path: PathBuf,
    pub server_port: u16,
    pub job: Option<Job>,
}

pub(crate) fn version_tuple(value: &str) -> Option<[u16; 3]> {
    let mut out = [0; 3];
    let mut parts = value.split('.');
    for component in &mut out {
        let part = parts.next()?;
        if part.is_empty()
            || part.len() > 5
            || (part.len() > 1 && part.starts_with('0'))
            || !part.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        *component = part.parse().ok()?;
    }
    parts.next().is_none().then_some(out)
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn package_name(version: &str) -> String {
    format!("labflow-v{version}-hotupdate.exe")
}

fn select_release(release: Release, current: &str) -> Result<Option<Package>> {
    let invalid = || AppError::Validation("GitHub 正式发布的热更新包信息不完整，未允许安装".into());
    let version = release.tag_name.strip_prefix('v').ok_or_else(invalid)?;
    let target = version_tuple(version).ok_or_else(invalid)?;
    if release.draft || release.prerelease {
        return Err(invalid());
    }
    if target <= version_tuple(current).expect("validated build version") {
        return Ok(None);
    }
    let name = package_name(version);
    let mut matching = release
        .assets
        .into_iter()
        .filter(|asset| asset.name == name);
    let asset = matching.next().ok_or_else(invalid)?;
    if matching.next().is_some()
        || asset.id == 0
        || asset.state != "uploaded"
        || !(1..=MAX_PACKAGE).contains(&asset.size)
    {
        return Err(invalid());
    }
    let digest = asset
        .digest
        .as_deref()
        .and_then(|digest| digest.strip_prefix("sha256:"))
        .filter(|digest| valid_digest(digest))
        .ok_or_else(invalid)?;
    Ok(Some(Package {
        identity: Identity {
            version: version.into(),
            sha256: digest.into(),
        },
        size: asset.size,
        #[cfg(windows)]
        asset_id: asset.id,
    }))
}

fn github_client() -> reqwest::blocking::ClientBuilder {
    reqwest::blocking::Client::builder()
        .no_proxy()
        .https_only(true)
        .connect_timeout(Duration::from_secs(8))
        .user_agent(concat!(
            "LabFlow/",
            env!("CARGO_PKG_VERSION"),
            " OnlineUpdate"
        ))
}

pub fn latest() -> Result<Option<Package>> {
    let fetch = || -> anyhow::Result<Release> {
        let response = github_client()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()?
            .get(format!("{RELEASE_API}/latest"))
            .header("Accept", "application/vnd.github+json")
            .send()?
            .error_for_status()?;
        anyhow::ensure!(
            response.status().is_success(),
            "non-successful release response"
        );
        let mut payload = Vec::new();
        response.take(MAX_METADATA + 1).read_to_end(&mut payload)?;
        anyhow::ensure!(
            payload.len() as u64 <= MAX_METADATA,
            "release response too large"
        );
        Ok(serde_json::from_slice(&payload)?)
    };
    select_release(
        fetch().map_err(|error| {
            tracing::warn!(%error, "在线更新：读取 GitHub 发布信息失败");
            AppError::Validation("未能从 GitHub 核对正式发布；本次不会安装，请稍后检查。".into())
        })?,
        CURRENT,
    )
}

pub fn confirmed_package(identity: &Identity) -> Result<Package> {
    if version_tuple(&identity.version).is_none() || !valid_digest(&identity.sha256) {
        return Err(AppError::Validation(
            "更新版本或校验值无效，请重新检查".into(),
        ));
    }
    latest()?
        .filter(|package| package.identity == *identity)
        .ok_or_else(|| AppError::Conflict("正式版本或校验值已变化，请重新检查并确认".into()))
}

fn reparse(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub fn local_directory(path: &Path) -> io::Result<()> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| part == std::path::Component::ParentDir)
    {
        return Err(io::Error::other("expected an absolute local directory"));
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(part)) if matches!(part.kind(), std::path::Prefix::Disk(_)))
    {
        return Err(io::Error::other("expected a local drive letter"));
    }
    for ancestor in path.ancestors() {
        let metadata = fs::symlink_metadata(ancestor)?;
        if reparse(&metadata) || !metadata.is_dir() {
            return Err(io::Error::other("directory must not be a link"));
        }
    }
    Ok(())
}

fn plain_file(path: &Path) -> io::Result<File> {
    let metadata = fs::symlink_metadata(path)?;
    if reparse(&metadata) || !metadata.is_file() {
        return Err(io::Error::other("expected a regular file"));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000).share_mode(5);
    }
    let input = options.open(path)?;
    let metadata = input.metadata()?;
    if reparse(&metadata) || !metadata.is_file() {
        return Err(io::Error::other("expected an opened regular file"));
    }
    Ok(input)
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    match plain_file(path) {
        Ok(input) => {
            let mut text = Vec::new();
            input.take(4097).read_to_end(&mut text)?;
            if text.len() > 4096 {
                return Err(io::Error::other("update JSON exceeds size limit"));
            }
            Ok(Some(serde_json::from_slice(&text)?))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn matches_package(input: &File, package: &Package) -> io::Result<bool> {
    if input.metadata()?.len() != package.size {
        return Ok(false);
    }
    let mut digest = Sha256::new();
    let count = io::copy(&mut input.take(package.size + 1), &mut digest)?;
    Ok(count == package.size && format!("{:x}", digest.finalize()) == package.identity.sha256)
}

pub fn has_verified_package(root: &Path, package: &Package) -> bool {
    let directory = root.join("verified");
    local_directory(&directory)
        .and_then(|()| plain_file(&directory.join(package_name(&package.identity.version))))
        .and_then(|input| matches_package(&input, package))
        .unwrap_or(false)
}

pub fn request_path(root: &Path) -> PathBuf {
    root.join("online-update/requests/request.json")
}

pub fn status_path(root: &Path) -> PathBuf {
    root.join("online-update/state/status.json")
}

pub fn publish_request(root: &Path, request: &Request) -> io::Result<()> {
    let final_path = request_path(root);
    let directory = final_path.parent().expect("request directory");
    local_directory(directory)?;
    let temp_path = directory.join(format!(".{}.tmp", request.id));
    let mut temp = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp_path)?;
    let result = (|| {
        temp.write_all(&serde_json::to_vec(request)?)?;
        temp.sync_all()?;
        drop(temp);
        fs::hard_link(&temp_path, final_path)
    })();
    let _ = fs::remove_file(temp_path);
    result
}

#[cfg(windows)]
fn install_scope(cfg: &AppConfig, root: &Path) -> anyhow::Result<String> {
    let data = cfg.data_dir();
    local_directory(&data)?;
    let values = serde_json::to_vec(&(root, data, cfg.postgres_url()))?;
    Ok(format!("{:x}", Sha256::digest(values)))
}

#[cfg(windows)]
fn install_setup(config_path: &Path, action: &str, fallback: Option<&str>) -> anyhow::Result<()> {
    let text = fs::read_to_string(config_path)?;
    let mut cfg: AppConfig =
        toml::from_str(&text).map_err(|_| anyhow::anyhow!("服务器配置格式无效"))?;
    let root = cfg
        .online_update_root
        .clone()
        .or_else(|| fallback.map(PathBuf::from))
        .context("尚未设置更新目录")?;
    if action == "install-info" {
        println!(
            "{}",
            serde_json::json!({"root": root, "port": cfg.server_port})
        );
        return Ok(());
    }
    anyhow::ensure!(
        fallback.is_some_and(|value| Path::new(value) == root),
        "更新目录配置已变化"
    );
    let private = root.join("online-update/private");
    local_directory(&private)?;
    if cfg.online_update_root.is_none() {
        let setting =
            toml::to_string(&toml::toml! { online_update_root = (root.to_string_lossy()) })?;
        crate::config::write_config_text(config_path, &format!("{setting}{text}"))
            .map_err(anyhow::Error::msg)?;
        cfg.online_update_root = Some(root.clone());
    }
    crate::config::write_config_text(
        &private.join("install-scope.sha256"),
        &install_scope(&cfg, &root)?,
    )
    .map_err(anyhow::Error::msg)
}

#[cfg(windows)]
pub fn run_local(action: &str, argument: Option<&str>) -> anyhow::Result<()> {
    let config_path = AppConfig::config_path();
    plain_file(&config_path)?;
    if matches!(action, "install-info" | "install-enable") {
        return install_setup(&config_path, action, argument);
    }
    let cfg = AppConfig::load();
    let root = cfg
        .online_update_root
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("online update not configured"))?;
    local_directory(root)?;
    if let Some(bound_root) = crate::desktop::parent_event("--online-update-bound-root") {
        anyhow::ensure!(
            root.canonicalize()? == Path::new(&bound_root).canonicalize()?,
            "已配置的在线更新目录与安装器注册的目录不一致"
        );
        let mut bound = String::new();
        plain_file(&root.join("online-update/private/install-scope.sha256"))?
            .take(65)
            .read_to_string(&mut bound)?;
        anyhow::ensure!(
            bound == install_scope(&cfg, root)?,
            "服务器存储配置已变化，未执行在线更新"
        );
    }
    match action {
        "prepare" => {
            let directory = job_directory(root, argument)?;
            let request = read_json::<Request>(&directory.join("request.json"))?
                .context("找不到已确认的更新请求")?;
            let source = source_policy(&cfg)?;
            anyhow::ensure!(
                argument == Some(request.id.as_str()) && request.source == Some(source),
                "在线更新配置已变化或请求来自旧版，请重新确认；修改配置后需重启服务"
            );
            let package = confirmed_package(&Identity {
                version: request.version,
                sha256: request.sha256,
            })?;
            prepare_package(root, &package, source, || download(&package))?;
        }
        "verify" => {
            let version = argument.ok_or_else(|| anyhow::anyhow!("missing version"))?;
            let digest = crate::desktop::parent_event("--online-update-sha256").unwrap_or_default();
            let package = confirmed_package(&Identity {
                version: version.into(),
                sha256: digest,
            })?;
            anyhow::ensure!(
                has_verified_package(root, &package),
                "verified package invalid"
            );
            anyhow::ensure!(
                !crate::service::backup_service::has_pending_restore(&cfg)?,
                "存在待恢复备份，停止在线更新"
            );
        }
        "stage" => {
            let package = latest()?.ok_or_else(|| anyhow::anyhow!("no newer official release"))?;
            stage(root, &package)?;
        }
        "backup" => {
            let directory = job_directory(root, argument)?;
            crate::service::backup_service::create_update_backup(&cfg, &directory)
                .map_err(anyhow::Error::msg)?;
        }
        _ => anyhow::bail!("unknown local online update action"),
    }
    Ok(())
}

#[cfg(windows)]
fn job_directory(root: &Path, argument: Option<&str>) -> anyhow::Result<PathBuf> {
    let id = argument
        .filter(|id| id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .context("invalid job id")?;
    let directory = root.join("online-update/private/jobs").join(id);
    local_directory(&directory)?;
    Ok(directory)
}

#[cfg(windows)]
fn download(package: &Package) -> anyhow::Result<reqwest::blocking::Response> {
    let response = github_client()
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() <= 3
                && url.scheme() == "https"
                && url.port_or_known_default() == Some(443)
                && url.username().is_empty()
                && url.password().is_none()
                && matches!(
                    url.host_str(),
                    Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
                )
            {
                attempt.follow()
            } else {
                attempt.error("GitHub 更新包跳转目标无效")
            }
        }))
        .timeout(Duration::from_secs(300))
        .build()?
        .get(format!("{RELEASE_API}/assets/{}", package.asset_id))
        .header("Accept", "application/octet-stream")
        .send()
        .map_err(reqwest::Error::without_url)?;
    anyhow::ensure!(
        response.status() == reqwest::StatusCode::OK,
        "GitHub 更新包下载返回 HTTP {}",
        response.status()
    );
    anyhow::ensure!(
        response
            .content_length()
            .is_none_or(|size| size == package.size),
        "GitHub 响应长度与正式包不一致"
    );
    Ok(response)
}

#[cfg(any(windows, test))]
fn prepare_package<Download: Read>(
    root: &Path,
    package: &Package,
    source: SourcePolicy,
    github: impl FnOnce() -> anyhow::Result<Download>,
) -> anyhow::Result<()> {
    let from_github = || publish_package(root, package, github()?);
    match source {
        SourcePolicy::GithubOnly => from_github().context("GitHub 下载或校验失败"),
        SourcePolicy::LocalOnly => stage(root, package).context("本地预传包不可用"),
        SourcePolicy::LocalFirst => stage(root, package).or_else(|local_error| {
            from_github()
                .with_context(|| format!("本地预传包不可用 ({local_error:#})，GitHub 回退失败"))
        }),
    }
}

#[cfg(any(windows, test))]
fn stage(root: &Path, package: &Package) -> anyhow::Result<()> {
    if has_verified_package(root, package) {
        return Ok(());
    }
    let inbox = root.join("sftp/inbox");
    local_directory(&inbox).context("SFTP 收件目录不可用")?;
    let source = plain_file(&inbox.join(package_name(&package.identity.version)))
        .context("SFTP 收件目录无可读取的正式包")?;
    anyhow::ensure!(
        source.metadata()?.len() == package.size,
        "预传包大小与正式包不一致"
    );
    publish_package(root, package, source)
}

#[cfg(any(windows, test))]
fn publish_package(root: &Path, package: &Package, source: impl Read) -> anyhow::Result<()> {
    let destination = root.join("verified");
    local_directory(&destination)?;
    let temp_path = destination.join(format!(".{}.checking", uuid::Uuid::new_v4().simple()));
    let mut temp = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp_path)?;
    let result = (|| -> anyhow::Result<()> {
        io::copy(&mut source.take(package.size + 1), &mut temp)?;
        temp.sync_all()?;
        drop(temp);
        anyhow::ensure!(
            matches_package(&plain_file(&temp_path)?, package)?,
            "文件大小或 SHA-256 与正式包不一致"
        );
        fs::rename(
            &temp_path,
            destination.join(package_name(&package.identity.version)),
        )?;
        Ok(())
    })();
    let _ = fs::remove_file(temp_path);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, digest: Option<String>) -> Release {
        Release {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            assets: vec![Asset {
                id: 7,
                name: package_name(tag.trim_start_matches('v')),
                size: 123,
                state: "uploaded".into(),
                digest,
            }],
        }
    }

    #[test]
    fn selects_only_a_newer_official_hot_update_with_complete_metadata() {
        let digest = Some(format!("sha256:{}", "f".repeat(64)));
        assert!(
            select_release(release("v2.5.100", digest.clone()), "2.5.99")
                .unwrap()
                .is_some()
        );
        assert!(select_release(release("v2.5.26", digest.clone()), "2.5.27")
            .unwrap()
            .is_none());
        assert!(select_release(release("v2.5.27", digest.clone()), "2.5.27")
            .unwrap()
            .is_none());
        for invalid in ["2.6.0", "v2.06.0", "v2.6.0-rc.1", "v2.65536.0", "v2.6.0/x"] {
            assert!(select_release(release(invalid, digest.clone()), "2.5.27").is_err());
        }
        let mut beta = release("v2.6.0", digest);
        beta.prerelease = true;
        assert!(select_release(beta, "2.5.27").is_err());
        assert!(select_release(release("v2.6.0", None), "2.5.27").is_err());
    }

    fn test_package(bytes: &[u8]) -> Package {
        Package {
            identity: Identity {
                version: "2.6.0".into(),
                sha256: format!("{:x}", Sha256::digest(bytes)),
            },
            size: bytes.len() as u64,
            #[cfg(windows)]
            asset_id: 7,
        }
    }

    #[test]
    fn defaults_to_local_first_and_rejects_invalid_source_without_losing_config() {
        for (setting, expected) in [
            ("", Some(SourcePolicy::LocalFirst)),
            (
                "online_update_source = 'local_first'",
                Some(SourcePolicy::LocalFirst),
            ),
            (
                "online_update_source = 'local_only'",
                Some(SourcePolicy::LocalOnly),
            ),
            (
                "online_update_source = 'github_only'",
                Some(SourcePolicy::GithubOnly),
            ),
            ("online_update_source = 'other'", None),
            ("online_update_source = 1", None),
        ] {
            let config: AppConfig =
                toml::from_str(&format!("server_port = 8123\n{setting}")).unwrap();
            assert_eq!(source_policy(&config).ok(), expected);
            assert_eq!(config.server_port, 8123);
        }
    }

    #[test]
    fn prepares_only_verified_bytes_in_configured_source_order() {
        let root =
            std::env::temp_dir().join(format!("labflow-update-{}", uuid::Uuid::new_v4().simple()));
        let inbox = root.join("sftp/inbox");
        let verified = root.join("verified");
        fs::create_dir_all(&inbox).unwrap();
        fs::create_dir_all(&verified).unwrap();
        let bytes = b"test payload";
        let invalid = b"test payloax";
        let package = test_package(bytes);
        let name = package_name(&package.identity.version);
        let cached = verified.join(&name);
        let uploaded = inbox.join(&name);
        let no_download = || -> anyhow::Result<&[u8]> { panic!("unexpected download") };

        fs::write(inbox.join(format!("{name}.part")), bytes).unwrap();
        assert!(prepare_package(&root, &package, SourcePolicy::LocalOnly, no_download).is_err());
        assert!(!cached.exists());
        prepare_package(&root, &package, SourcePolicy::LocalFirst, || {
            Ok(bytes.as_slice())
        })
        .unwrap();
        prepare_package(&root, &package, SourcePolicy::LocalFirst, no_download).unwrap();
        fs::write(&cached, invalid).unwrap();
        fs::write(&uploaded, bytes).unwrap();
        prepare_package(&root, &package, SourcePolicy::LocalFirst, no_download).unwrap();
        assert!(has_verified_package(&root, &package));

        fs::write(&cached, invalid).unwrap();
        fs::write(&uploaded, invalid).unwrap();
        assert!(prepare_package(
            &root,
            &package,
            SourcePolicy::LocalFirst,
            || -> anyhow::Result<&[u8]> { anyhow::bail!("network unavailable") }
        )
        .is_err());
        assert!(
            prepare_package(&root, &package, SourcePolicy::LocalFirst, || Ok(
                invalid.as_slice()
            ))
            .is_err()
        );
        assert_eq!(fs::read(&cached).unwrap(), invalid);
        assert_eq!(fs::read_dir(&verified).unwrap().count(), 1);
        prepare_package(&root, &package, SourcePolicy::LocalFirst, || {
            Ok(bytes.as_slice())
        })
        .unwrap();
        assert!(has_verified_package(&root, &package));

        assert!(
            prepare_package(&root, &package, SourcePolicy::GithubOnly, || Ok(
                invalid.as_slice()
            ))
            .is_err()
        );
        assert!(has_verified_package(&root, &package));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn never_replaces_a_pending_request() {
        let root =
            std::env::temp_dir().join(format!("labflow-update-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(root.join("online-update/requests")).unwrap();
        let package = test_package(b"test payload");
        let request = Request {
            id: "first".into(),
            version: package.identity.version,
            sha256: package.identity.sha256,
            requested_at: 123,
            user_id: 7,
            source: Some(SourcePolicy::LocalFirst),
        };
        publish_request(&root, &request).unwrap();
        let other = Request {
            id: "second".into(),
            ..request.clone()
        };
        assert_eq!(
            publish_request(&root, &other).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(
            read_json::<Request>(&request_path(&root)).unwrap(),
            Some(request)
        );
        fs::remove_dir_all(root).unwrap();
    }
}
