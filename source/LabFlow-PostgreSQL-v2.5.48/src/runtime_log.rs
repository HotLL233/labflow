use chrono::{Datelike, Local};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tracing_subscriber::fmt::MakeWriter;

#[derive(Clone)]
pub struct SizeRollingWriter {
    state: Arc<Mutex<LogState>>,
}

struct LogState {
    dir: PathBuf,
    max_bytes: u64,
    date_ymd: (i32, u32, u32),
    day: String,
    part: u32,
    current_bytes: u64,
    file: Option<BufWriter<File>>,
}

impl SizeRollingWriter {
    pub fn new(dir: PathBuf, max_size_mb: u64) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self {
            state: Arc::new(Mutex::new(LogState {
                dir,
                max_bytes: max_size_mb.max(1) * 1024 * 1024,
                date_ymd: (0, 0, 0),
                day: String::new(),
                part: 0,
                current_bytes: 0,
                file: None,
            })),
        }
    }
}

impl LogState {
    fn path(&self) -> PathBuf {
        let suffix = if self.part == 0 {
            String::new()
        } else {
            format!(".{:02}", self.part)
        };
        self.dir.join(format!("app-{}{}.log", self.day, suffix))
    }

    fn open_current(&mut self) -> io::Result<u64> {
        let path = self.path();
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        let size = file.metadata().map(|m| m.len()).unwrap_or(0);
        self.current_bytes = size;
        self.file = Some(BufWriter::with_capacity(64 * 1024, file));
        Ok(size)
    }

    fn ensure_file(&mut self, incoming: usize) -> io::Result<()> {
        let today = Local::now().date_naive();
        let ymd = (today.year(), today.month(), today.day());
        if self.date_ymd != ymd {
            self.date_ymd = ymd;
            self.day = format!("{:04}-{:02}-{:02}", ymd.0, ymd.1, ymd.2);
            self.part = 0;
            self.current_bytes = 0;
            if let Some(mut old) = self.file.take() {
                let _ = old.flush();
            }
        }
        if self.file.is_none() {
            let mut part = 0;
            loop {
                self.part = part;
                let size = fs::metadata(self.path())
                    .map(|item| item.len())
                    .unwrap_or(0);
                if size < self.max_bytes || part >= 999 {
                    self.open_current()?;
                    break;
                }
                part += 1;
            }
        }
        if self.current_bytes > 0
            && self.current_bytes.saturating_add(incoming as u64) > self.max_bytes
        {
            if let Some(mut old) = self.file.take() {
                let _ = old.flush();
            }
            self.part += 1;
            self.open_current()?;
        }
        Ok(())
    }
}

impl Write for SizeRollingWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("runtime log lock poisoned"))?;
        state.ensure_file(buf.len())?;
        let written = state
            .file
            .as_mut()
            .expect("runtime log file initialized")
            .write(buf)?;
        state.current_bytes = state.current_bytes.saturating_add(written as u64);
        Ok(written)
    }
    fn flush(&mut self) -> io::Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("runtime log lock poisoned"))?;
        if let Some(file) = state.file.as_mut() {
            file.flush()
        } else {
            Ok(())
        }
    }
}

impl<'a> MakeWriter<'a> for SizeRollingWriter {
    type Writer = Self;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}
