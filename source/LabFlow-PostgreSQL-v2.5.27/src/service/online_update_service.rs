use crate::config::AppConfig;
use crate::error::{AppError, Result};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const CURRENT: &str = env!("CARGO_PKG_VERSION");
const RELEASE_URL: &str = "https://api.github.com/repos/HotLL233/labflow/releases/latest";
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
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Queued,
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
    }))
}

pub fn latest() -> Result<Option<Package>> {
    let fetch = || -> anyhow::Result<Release> {
        let response = reqwest::blocking::Client::builder()
            .no_proxy()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(10))
            .user_agent(concat!(
                "LabFlow/",
                env!("CARGO_PKG_VERSION"),
                " OnlineUpdate"
            ))
            .build()?
            .get(RELEASE_URL)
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

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PackageState {
    Waiting,
    Invalid,
    Ready,
}

fn matches_package(input: &File, package: &Package) -> io::Result<bool> {
    if input.metadata()?.len() != package.size {
        return Ok(false);
    }
    let mut digest = Sha256::new();
    let count = io::copy(&mut input.take(package.size + 1), &mut digest)?;
    Ok(count == package.size && format!("{:x}", digest.finalize()) == package.identity.sha256)
}

pub fn package_state(root: &Path, package: &Package) -> PackageState {
    let directory = root.join("verified");
    if local_directory(&directory).is_err() {
        return PackageState::Invalid;
    }
    match plain_file(&directory.join(package_name(&package.identity.version))) {
        Ok(input) if matches_package(&input, package).unwrap_or(false) => PackageState::Ready,
        Err(error) if error.kind() == io::ErrorKind::NotFound => PackageState::Waiting,
        _ => PackageState::Invalid,
    }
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
pub fn run_local(action: &str, argument: Option<&str>) -> anyhow::Result<()> {
    let config_path = AppConfig::config_path();
    plain_file(&config_path)?;
    let cfg = AppConfig::load();
    let root = cfg
        .online_update_root
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("online update not configured"))?;
    local_directory(root)?;
    match action {
        "verify" => {
            let version = argument.ok_or_else(|| anyhow::anyhow!("missing version"))?;
            let digest = crate::desktop::parent_event("--online-update-sha256").unwrap_or_default();
            let package = confirmed_package(&Identity {
                version: version.into(),
                sha256: digest,
            })?;
            anyhow::ensure!(
                package_state(root, &package) == PackageState::Ready,
                "verified package invalid"
            );
        }
        "stage" => {
            let package = latest()?.ok_or_else(|| anyhow::anyhow!("no newer official release"))?;
            stage(root, &package)?;
        }
        "backup" => {
            let id = argument
                .filter(|id| id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
                .ok_or_else(|| anyhow::anyhow!("invalid job id"))?;
            let directory = root.join("online-update/private/jobs").join(id);
            local_directory(&directory)?;
            crate::service::backup_service::create_update_backup(&cfg, &directory)
                .map_err(anyhow::Error::msg)?;
        }
        _ => anyhow::bail!("unknown local online update action"),
    }
    Ok(())
}

#[cfg(windows)]
fn stage(root: &Path, package: &Package) -> anyhow::Result<()> {
    if package_state(root, package) == PackageState::Ready {
        return Ok(());
    }
    let inbox = root.join("sftp/inbox");
    let destination = root.join("verified");
    local_directory(&inbox)?;
    local_directory(&destination)?;
    let name = package_name(&package.identity.version);
    let source = plain_file(&inbox.join(&name))?;
    anyhow::ensure!(
        source.metadata()?.len() == package.size,
        "uploaded file size differs"
    );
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
            "uploaded file SHA-256 differs"
        );
        fs::hard_link(&temp_path, destination.join(name))?;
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
        assert!(
            select_release(release("v2.5.26", digest.clone()), "2.5.27")
                .unwrap()
                .is_none()
        );
        assert!(
            select_release(release("v2.5.27", digest.clone()), "2.5.27")
                .unwrap()
                .is_none()
        );
        for invalid in ["2.6.0", "v2.06.0", "v2.6.0-rc.1", "v2.65536.0", "v2.6.0/x"] {
            assert!(select_release(release(invalid, digest.clone()), "2.5.27").is_err());
        }
        let mut beta = release("v2.6.0", digest);
        beta.prerelease = true;
        assert!(select_release(beta, "2.5.27").is_err());
        assert!(select_release(release("v2.6.0", None), "2.5.27").is_err());
    }

    #[test]
    fn validates_local_bytes_and_never_replaces_a_pending_request() {
        let root =
            std::env::temp_dir().join(format!("labflow-update-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(root.join("verified")).unwrap();
        fs::create_dir_all(root.join("online-update/requests")).unwrap();
        let bytes = b"test payload";
        let package = Package {
            identity: Identity {
                version: "2.6.0".into(),
                sha256: format!("{:x}", Sha256::digest(bytes)),
            },
            size: bytes.len() as u64,
        };
        assert_eq!(package_state(&root, &package), PackageState::Waiting);
        let file = root.join("verified/labflow-v2.6.0-hotupdate.exe");
        fs::write(&file, b"test payloax").unwrap();
        assert_eq!(package_state(&root, &package), PackageState::Invalid);
        fs::write(file, bytes).unwrap();
        assert_eq!(package_state(&root, &package), PackageState::Ready);
        let request = Request {
            id: "first".into(),
            version: package.identity.version,
            sha256: package.identity.sha256,
            requested_at: 123,
            user_id: 7,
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
