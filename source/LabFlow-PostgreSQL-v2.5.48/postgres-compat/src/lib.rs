use bytes::BytesMut;
use postgres::{Client, Config, NoTls};
use postgres_types::{IsNull, Type};
use regex::Regex;
use std::cell::Cell;
use std::collections::HashMap;
use std::fmt;
use std::marker::PhantomData;
use std::ops::Deref;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};

const STMT_CACHE_CAPACITY: usize = 256;
const SERIAL_ID_CACHE_CAPACITY: usize = 512;
const SQL_CONVERT_CACHE_CAPACITY: usize = 512;
const MAX_CACHED_SQL_LEN: usize = 8192;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("query returned no rows")]
    QueryReturnedNoRows,
    #[error("PostgreSQL error: {0}")]
    Database(String),
    #[error("parameter conversion error: {0}")]
    Parameter(String),
    #[error("unsupported compatibility operation: {0}")]
    Unsupported(String),
    #[error("SQL conversion error: {0}")]
    ToSqlConversionFailure(Box<dyn std::error::Error + Send + Sync>),
}

impl From<postgres::Error> for Error {
    fn from(value: postgres::Error) -> Self {
        let detail = value
            .as_db_error()
            .map(|db| {
                let mut message = db.message().to_string();
                if let Some(detail) = db.detail() {
                    message.push_str(": ");
                    message.push_str(detail);
                }
                if let Some(hint) = db.hint() {
                    message.push_str("; hint: ");
                    message.push_str(hint);
                }
                message
            })
            .unwrap_or_else(|| value.to_string());
        Self::Database(detail)
    }
}

impl From<r2d2::Error> for Error {
    fn from(value: r2d2::Error) -> Self {
        Self::Database(value.to_string())
    }
}

#[derive(Clone, Debug)]
pub enum ParamValue {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
    Int8Array(Vec<i64>),
    TextArray(Vec<String>),
}

#[derive(Clone, Debug)]
pub struct Int8Array(pub Vec<i64>);

#[derive(Clone, Debug)]
pub struct TextArray(pub Vec<String>);

impl postgres_types::ToSql for ParamValue {
    fn to_sql(
        &self,
        ty: &Type,
        out: &mut BytesMut,
    ) -> std::result::Result<IsNull, Box<dyn std::error::Error + Sync + Send>> {
        match self {
            Self::Null => Ok(IsNull::Yes),
            Self::Integer(value) => match *ty {
                Type::INT2 => i16::try_from(*value)?.to_sql(ty, out),
                Type::INT4 => i32::try_from(*value)?.to_sql(ty, out),
                Type::TEXT | Type::VARCHAR | Type::BPCHAR => value.to_string().to_sql(ty, out),
                Type::FLOAT4 => (*value as f32).to_sql(ty, out),
                Type::FLOAT8 => (*value as f64).to_sql(ty, out),
                Type::BOOL => (*value != 0).to_sql(ty, out),
                _ => value.to_sql(ty, out),
            },
            Self::Real(value) => match *ty {
                Type::FLOAT4 => (*value as f32).to_sql(ty, out),
                Type::INT8 => (*value as i64).to_sql(ty, out),
                _ => value.to_sql(ty, out),
            },
            Self::Text(value) => match *ty {
                Type::INT2 => value.parse::<i16>()?.to_sql(ty, out),
                Type::INT4 => value.parse::<i32>()?.to_sql(ty, out),
                Type::INT8 => value.parse::<i64>()?.to_sql(ty, out),
                Type::FLOAT4 => value.parse::<f32>()?.to_sql(ty, out),
                Type::FLOAT8 => value.parse::<f64>()?.to_sql(ty, out),
                Type::BOOL => matches!(value.as_str(), "1" | "true" | "TRUE").to_sql(ty, out),
                _ => value.to_sql(ty, out),
            },
            Self::Blob(value) => value.to_sql(ty, out),
            Self::Int8Array(values) => values.to_sql(ty, out),
            Self::TextArray(values) => values.to_sql(ty, out),
        }
    }

    fn accepts(_ty: &Type) -> bool {
        true
    }
    postgres_types::to_sql_checked!();
}

pub mod types {
    pub use crate::{ToSql, ValueRef};
}

pub trait ToSql: Send + Sync {
    fn to_param(&self) -> ParamValue;
}

macro_rules! integer_param {
    ($($ty:ty),+ $(,)?) => {$(
        impl ToSql for $ty {
            fn to_param(&self) -> ParamValue { ParamValue::Integer(*self as i64) }
        }
    )+};
}
integer_param!(i8, i16, i32, i64, isize, u8, u16, u32, usize);

impl ToSql for u64 {
    fn to_param(&self) -> ParamValue {
        ParamValue::Integer((*self).min(i64::MAX as u64) as i64)
    }
}
impl ToSql for f32 {
    fn to_param(&self) -> ParamValue {
        ParamValue::Real(*self as f64)
    }
}
impl ToSql for f64 {
    fn to_param(&self) -> ParamValue {
        ParamValue::Real(*self)
    }
}
impl ToSql for bool {
    fn to_param(&self) -> ParamValue {
        ParamValue::Integer(i64::from(*self))
    }
}
impl ToSql for String {
    fn to_param(&self) -> ParamValue {
        ParamValue::Text(self.clone())
    }
}
impl ToSql for str {
    fn to_param(&self) -> ParamValue {
        ParamValue::Text(self.to_owned())
    }
}
impl ToSql for Vec<u8> {
    fn to_param(&self) -> ParamValue {
        ParamValue::Blob(self.clone())
    }
}
impl ToSql for [u8] {
    fn to_param(&self) -> ParamValue {
        ParamValue::Blob(self.to_vec())
    }
}
impl ToSql for Int8Array {
    fn to_param(&self) -> ParamValue {
        ParamValue::Int8Array(self.0.clone())
    }
}
impl ToSql for TextArray {
    fn to_param(&self) -> ParamValue {
        ParamValue::TextArray(self.0.clone())
    }
}
impl ToSql for std::borrow::Cow<'_, str> {
    fn to_param(&self) -> ParamValue {
        ParamValue::Text(self.to_string())
    }
}
impl ToSql for () {
    fn to_param(&self) -> ParamValue {
        ParamValue::Null
    }
}
impl<T: ToSql + ?Sized> ToSql for &T {
    fn to_param(&self) -> ParamValue {
        (*self).to_param()
    }
}
impl<T: ToSql> ToSql for Option<T> {
    fn to_param(&self) -> ParamValue {
        self.as_ref()
            .map(ToSql::to_param)
            .unwrap_or(ParamValue::Null)
    }
}
impl<T: ToSql + ?Sized> ToSql for Box<T> {
    fn to_param(&self) -> ParamValue {
        (**self).to_param()
    }
}

#[derive(Clone, Debug, Default)]
pub struct ParamsList(pub Vec<ParamValue>);

pub trait Params {
    fn into_values(self) -> Vec<ParamValue>;
}
impl Params for ParamsList {
    fn into_values(self) -> Vec<ParamValue> {
        self.0
    }
}
impl Params for &ParamsList {
    fn into_values(self) -> Vec<ParamValue> {
        self.0.clone()
    }
}
impl Params for [(); 0] {
    fn into_values(self) -> Vec<ParamValue> {
        Vec::new()
    }
}
macro_rules! array_params {
    ($($size:expr),+ $(,)?) => {$(
        impl<T: ToSql> Params for [T; $size] {
            fn into_values(self) -> Vec<ParamValue> { self.iter().map(ToSql::to_param).collect() }
        }
    )+};
}
array_params!(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16);
impl<T: ToSql> Params for Vec<T> {
    fn into_values(self) -> Vec<ParamValue> {
        self.iter().map(ToSql::to_param).collect()
    }
}
impl<T: ToSql> Params for &[T] {
    fn into_values(self) -> Vec<ParamValue> {
        self.iter().map(ToSql::to_param).collect()
    }
}
macro_rules! tuple_params {
    ($($name:ident),+ $(,)?) => {
        impl<$($name: ToSql),+> Params for ($($name,)+) {
            #[allow(non_snake_case)]
            fn into_values(self) -> Vec<ParamValue> {
                let ($($name,)+) = self;
                vec![$($name.to_param(),)+]
            }
        }
    };
}
tuple_params!(A);
tuple_params!(A, B);
tuple_params!(A, B, C);
tuple_params!(A, B, C, D);
tuple_params!(A, B, C, D, E);
tuple_params!(A, B, C, D, E, F);
tuple_params!(A, B, C, D, E, F, G);
tuple_params!(A, B, C, D, E, F, G, H);
tuple_params!(A, B, C, D, E, F, G, H, I);
tuple_params!(A, B, C, D, E, F, G, H, I, J);
tuple_params!(A, B, C, D, E, F, G, H, I, J, K);
tuple_params!(A, B, C, D, E, F, G, H, I, J, K, L);
tuple_params!(A, B, C, D, E, F, G, H, I, J, K, L, M);
tuple_params!(A, B, C, D, E, F, G, H, I, J, K, L, M, N);
tuple_params!(A, B, C, D, E, F, G, H, I, J, K, L, M, N, O);
tuple_params!(A, B, C, D, E, F, G, H, I, J, K, L, M, N, O, P);

pub fn params_from_iter<I>(iter: I) -> ParamsList
where
    I: IntoIterator,
    I::Item: ToSql,
{
    ParamsList(iter.into_iter().map(|value| value.to_param()).collect())
}

#[macro_export]
macro_rules! params {
    () => { $crate::ParamsList::default() };
    ($($value:expr),+ $(,)?) => {{
        let mut values = Vec::new();
        $(values.push($crate::ToSql::to_param(&$value));)+
        $crate::ParamsList(values)
    }};
}

#[derive(Clone, Debug)]
pub enum OwnedValue {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

#[derive(Clone, Copy, Debug)]
pub enum ValueRef<'a> {
    Null,
    Integer(i64),
    Real(f64),
    Text(&'a [u8]),
    Blob(&'a [u8]),
}

pub trait RowIndex {
    fn index(&self, row: &Row<'_>) -> Result<usize>;
}
impl RowIndex for usize {
    fn index(&self, _row: &Row<'_>) -> Result<usize> {
        Ok(*self)
    }
}
impl RowIndex for i32 {
    fn index(&self, _row: &Row<'_>) -> Result<usize> {
        Ok(*self as usize)
    }
}
impl RowIndex for &str {
    fn index(&self, row: &Row<'_>) -> Result<usize> {
        row.names
            .iter()
            .position(|value| value == self)
            .ok_or_else(|| Error::Database(format!("unknown column {self}")))
    }
}

pub trait FromValue: Sized {
    fn from_value(value: &OwnedValue) -> Result<Self>;
}
impl FromValue for i64 {
    fn from_value(value: &OwnedValue) -> Result<Self> {
        match value {
            OwnedValue::Integer(v) => Ok(*v),
            OwnedValue::Real(v) => Ok(*v as i64),
            OwnedValue::Text(v) => v.parse().map_err(|e| Error::Parameter(format!("{e}"))),
            _ => Err(Error::Parameter("expected integer".into())),
        }
    }
}
impl FromValue for i32 {
    fn from_value(value: &OwnedValue) -> Result<Self> {
        Ok(i64::from_value(value)? as i32)
    }
}
impl FromValue for usize {
    fn from_value(value: &OwnedValue) -> Result<Self> {
        Ok(i64::from_value(value)? as usize)
    }
}
impl FromValue for f64 {
    fn from_value(value: &OwnedValue) -> Result<Self> {
        match value {
            OwnedValue::Real(v) => Ok(*v),
            OwnedValue::Integer(v) => Ok(*v as f64),
            OwnedValue::Text(v) => v.parse().map_err(|e| Error::Parameter(format!("{e}"))),
            _ => Err(Error::Parameter("expected real".into())),
        }
    }
}
impl FromValue for bool {
    fn from_value(value: &OwnedValue) -> Result<Self> {
        Ok(i64::from_value(value)? != 0)
    }
}
impl FromValue for String {
    fn from_value(value: &OwnedValue) -> Result<Self> {
        match value {
            OwnedValue::Text(v) => Ok(v.clone()),
            OwnedValue::Integer(v) => Ok(v.to_string()),
            OwnedValue::Real(v) => Ok(v.to_string()),
            OwnedValue::Blob(v) => Ok(String::from_utf8_lossy(v).into_owned()),
            OwnedValue::Null => Err(Error::Parameter("expected text".into())),
        }
    }
}
impl FromValue for Vec<u8> {
    fn from_value(value: &OwnedValue) -> Result<Self> {
        match value {
            OwnedValue::Blob(v) => Ok(v.clone()),
            OwnedValue::Text(v) => Ok(v.as_bytes().to_vec()),
            _ => Err(Error::Parameter("expected bytes".into())),
        }
    }
}

macro_rules! optional_value {
    ($($ty:ty),+ $(,)?) => {$(
        impl FromValue for Option<$ty> {
            fn from_value(value: &OwnedValue) -> Result<Self> { match value { OwnedValue::Null => Ok(None), _ => <$ty>::from_value(value).map(Some) } }
        }
    )+};
}
optional_value!(i64, i32, usize, f64, bool, String, Vec<u8>);

pub struct Row<'row> {
    names: Arc<[String]>,
    values: Vec<OwnedValue>,
    marker: PhantomData<&'row ()>,
}
impl Row<'_> {
    fn from_pg_with_names(row: postgres::Row, names: Arc<[String]>) -> Result<Row<'static>> {
        let columns = row.columns();
        let mut values = Vec::with_capacity(columns.len());
        for (index, column) in columns.iter().enumerate() {
            let value = match *column.type_() {
                Type::INT2 => row
                    .try_get::<_, Option<i16>>(index)?
                    .map(|v| OwnedValue::Integer(v as i64))
                    .unwrap_or(OwnedValue::Null),
                Type::INT4 => row
                    .try_get::<_, Option<i32>>(index)?
                    .map(|v| OwnedValue::Integer(v as i64))
                    .unwrap_or(OwnedValue::Null),
                Type::INT8 => row
                    .try_get::<_, Option<i64>>(index)?
                    .map(OwnedValue::Integer)
                    .unwrap_or(OwnedValue::Null),
                Type::FLOAT4 => row
                    .try_get::<_, Option<f32>>(index)?
                    .map(|v| OwnedValue::Real(v as f64))
                    .unwrap_or(OwnedValue::Null),
                Type::FLOAT8 | Type::NUMERIC => row
                    .try_get::<_, Option<f64>>(index)?
                    .map(OwnedValue::Real)
                    .unwrap_or(OwnedValue::Null),
                Type::BOOL => row
                    .try_get::<_, Option<bool>>(index)?
                    .map(|v| OwnedValue::Integer(i64::from(v)))
                    .unwrap_or(OwnedValue::Null),
                Type::BYTEA => row
                    .try_get::<_, Option<Vec<u8>>>(index)?
                    .map(OwnedValue::Blob)
                    .unwrap_or(OwnedValue::Null),
                _ => row
                    .try_get::<_, Option<String>>(index)?
                    .map(OwnedValue::Text)
                    .unwrap_or(OwnedValue::Null),
            };
            values.push(value);
        }
        Ok(Row {
            names,
            values,
            marker: PhantomData,
        })
    }

    pub fn get<I: RowIndex, T: FromValue>(&self, index: I) -> Result<T> {
        let index = index.index(self)?;
        let value = self
            .values
            .get(index)
            .ok_or_else(|| Error::Database(format!("column index {index} out of range")))?;
        T::from_value(value)
    }

    pub fn get_ref<I: RowIndex>(&self, index: I) -> Result<ValueRef<'_>> {
        let index = index.index(self)?;
        Ok(
            match self
                .values
                .get(index)
                .ok_or_else(|| Error::Database(format!("column index {index} out of range")))?
            {
                OwnedValue::Null => ValueRef::Null,
                OwnedValue::Integer(v) => ValueRef::Integer(*v),
                OwnedValue::Real(v) => ValueRef::Real(*v),
                OwnedValue::Text(v) => ValueRef::Text(v.as_bytes()),
                OwnedValue::Blob(v) => ValueRef::Blob(v),
            },
        )
    }
}

struct SqlConvertCache {
    map: HashMap<String, (Arc<str>, u64)>,
    clock: u64,
}

impl SqlConvertCache {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
            clock: 0,
        }
    }

    fn get_or_convert(&mut self, input: &str) -> Arc<str> {
        if input.len() <= MAX_CACHED_SQL_LEN {
            if let Some((converted, tick)) = self.map.get_mut(input) {
                self.clock = self.clock.wrapping_add(1);
                *tick = self.clock;
                return Arc::clone(converted);
            }
        }
        let converted: Arc<str> = Arc::from(convert_sql_uncached(input));
        if input.len() <= MAX_CACHED_SQL_LEN {
            if self.map.len() >= SQL_CONVERT_CACHE_CAPACITY {
                if let Some(evict_key) = self
                    .map
                    .iter()
                    .min_by_key(|(_, (_, tick))| *tick)
                    .map(|(k, _)| k.clone())
                {
                    self.map.remove(&evict_key);
                }
            }
            self.clock = self.clock.wrapping_add(1);
            self.map
                .insert(input.to_owned(), (Arc::clone(&converted), self.clock));
        }
        converted
    }
}

fn convert_sql(input: &str) -> Arc<str> {
    if sql_needs_no_conversion(input) {
        return Arc::from(input);
    }
    static CACHE: OnceLock<Mutex<SqlConvertCache>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(SqlConvertCache::new()));
    if let Ok(mut guard) = cache.lock() {
        return guard.get_or_convert(input);
    }
    Arc::from(convert_sql_uncached(input))
}

#[inline]
fn sql_needs_no_conversion(input: &str) -> bool {
    let bytes = input.as_bytes();
    if bytes.contains(&b'?') {
        return false;
    }
    // Quick ASCII checks before scanning case-insensitively.
    !(input.contains("INSERT OR IGNORE")
        || input.contains("COLLATE NOCASE")
        || input.contains("datetime(")
        || input.contains("date(")
        || input.contains("IFNULL(")
        || contains_ascii_case_insensitive(bytes, b"insert or ignore into")
        || contains_ascii_case_insensitive(bytes, b"char("))
}

#[inline]
fn contains_ascii_case_insensitive(haystack: &[u8], needle_lower: &[u8]) -> bool {
    if needle_lower.is_empty() || haystack.len() < needle_lower.len() {
        return false;
    }
    haystack
        .windows(needle_lower.len())
        .any(|window| window.eq_ignore_ascii_case(needle_lower))
}

fn convert_sql_uncached(input: &str) -> String {
    static DATETIME_VALUE: OnceLock<Regex> = OnceLock::new();
    static DATE_VALUE: OnceLock<Regex> = OnceLock::new();
    static CHAR_VALUE: OnceLock<Regex> = OnceLock::new();
    static NULL_ID: OnceLock<Regex> = OnceLock::new();
    let mut sql = input
        .replace("INSERT OR IGNORE INTO", "INSERT INTO")
        .replace("COLLATE NOCASE", "");
    sql = sql.replace(
        "datetime('now','localtime')",
        "to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS')",
    );
    sql = sql.replace(
        "datetime('now')",
        "to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS')",
    );
    sql = sql.replace("IFNULL(", "COALESCE(");
    sql = DATETIME_VALUE
        .get_or_init(|| Regex::new(r"datetime\(([A-Za-z_][A-Za-z0-9_.]*)\)").unwrap())
        .replace_all(&sql, "$1")
        .into_owned();
    sql = DATE_VALUE
        .get_or_init(|| Regex::new(r"date\(([A-Za-z_][A-Za-z0-9_.]*)\)").unwrap())
        .replace_all(&sql, "LEFT($1, 10)")
        .into_owned();
    sql = CHAR_VALUE
        .get_or_init(|| Regex::new(r"(?i)\bchar\(").unwrap())
        .replace_all(&sql, "chr(")
        .into_owned();
    sql = NULL_ID
        .get_or_init(|| Regex::new(r"\?(\d+) IS NULL").unwrap())
        .replace_all(&sql, "CAST(?$1 AS BIGINT) IS NULL")
        .into_owned();
    sql = convert_parameters(&sql);
    if input.to_ascii_uppercase().contains("INSERT OR IGNORE INTO")
        && !sql.to_ascii_uppercase().contains("ON CONFLICT")
    {
        let trimmed = sql.trim_end().trim_end_matches(';');
        sql = format!("{trimmed} ON CONFLICT DO NOTHING");
    }
    sql
}

fn inserted_table_name(sql: &str) -> Option<String> {
    static INSERT_TABLE: OnceLock<Regex> = OnceLock::new();
    let pattern = INSERT_TABLE.get_or_init(|| {
        Regex::new(
            r#"(?is)^\s*INSERT\s+INTO\s+(?:(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*))\s*\.\s*)?(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*))\b"#,
        )
        .expect("insert table expression is valid")
    });
    let captures = pattern.captures(sql)?;
    let schema = captures
        .get(1)
        .or_else(|| captures.get(2))
        .map(|value| value.as_str());
    let table = captures.get(3).or_else(|| captures.get(4))?.as_str();
    Some(match schema {
        Some(schema) => format!("{schema}.{table}"),
        None => table.to_owned(),
    })
}

fn has_returning_clause(sql: &str) -> bool {
    static RETURNING: OnceLock<Regex> = OnceLock::new();
    RETURNING
        .get_or_init(|| Regex::new(r"(?is)\bRETURNING\b").expect("returning expression is valid"))
        .is_match(sql)
}

fn convert_parameters(sql: &str) -> String {
    let bytes = sql.as_bytes();
    if !bytes.contains(&b'?') {
        return sql.to_owned();
    }
    let mut result = Vec::with_capacity(bytes.len() + 8);
    let mut index = 0usize;
    let mut next_parameter = 1usize;
    let mut quote: Option<u8> = None;

    while index < bytes.len() {
        let current = bytes[index];
        if let Some(active_quote) = quote {
            result.push(current);
            if current == active_quote {
                if index + 1 < bytes.len() && bytes[index + 1] == active_quote {
                    result.push(bytes[index + 1]);
                    index += 1;
                } else {
                    quote = None;
                }
            }
            index += 1;
            continue;
        }

        if current == b'\'' || current == b'"' {
            quote = Some(current);
            result.push(current);
            index += 1;
            continue;
        }

        if current == b'?' {
            let mut digit_index = index + 1;
            while digit_index < bytes.len() && bytes[digit_index].is_ascii_digit() {
                digit_index += 1;
            }
            if digit_index > index + 1 {
                let number = std::str::from_utf8(&bytes[index + 1..digit_index]).unwrap_or("");
                let position = number.parse::<usize>().unwrap_or(next_parameter);
                result.push(b'$');
                push_usize_ascii(&mut result, position);
                next_parameter = next_parameter.max(position + 1);
                index = digit_index;
            } else {
                result.push(b'$');
                push_usize_ascii(&mut result, next_parameter);
                next_parameter += 1;
                index += 1;
            }
            continue;
        }

        result.push(current);
        index += 1;
    }

    // SAFETY: input was valid UTF-8 and we only replaced ASCII '?' (+ digits) outside quotes with ASCII '$' + digits.
    unsafe { String::from_utf8_unchecked(result) }
}

#[inline]
fn push_usize_ascii(out: &mut Vec<u8>, mut value: usize) {
    let mut buf = [0u8; 20];
    let mut pos = buf.len();
    if value == 0 {
        out.push(b'0');
        return;
    }
    while value > 0 {
        pos -= 1;
        buf[pos] = b'0' + (value % 10) as u8;
        value /= 10;
    }
    out.extend_from_slice(&buf[pos..]);
}

#[inline]
fn is_insert_into(sql: &str) -> bool {
    let trimmed = sql.trim_start().as_bytes();
    trimmed.len() >= 11 && trimmed[..11].eq_ignore_ascii_case(b"INSERT INTO")
}

struct WorkerState {
    client: Client,
    stmt_cache: HashMap<String, (postgres::Statement, Arc<[String]>, u64)>,
    serial_id_cache: HashMap<String, bool>,
    cache_clock: u64,
}

impl WorkerState {
    fn new(client: Client) -> Self {
        Self {
            client,
            stmt_cache: HashMap::new(),
            serial_id_cache: HashMap::new(),
            cache_clock: 0,
        }
    }

    fn next_tick(&mut self) -> u64 {
        self.cache_clock = self.cache_clock.wrapping_add(1);
        self.cache_clock
    }

    fn clear_caches(&mut self) {
        self.stmt_cache.clear();
        self.serial_id_cache.clear();
    }

    fn has_serial_id(&mut self, table: &str) -> Result<bool> {
        if let Some(&cached) = self.serial_id_cache.get(table) {
            return Ok(cached);
        }
        let id_sequence: Option<String> = self
            .client
            .query_one(
                "SELECT CASE
                    WHEN EXISTS (
                        SELECT 1
                        FROM pg_attribute
                        WHERE attrelid = to_regclass($1)
                          AND attname = 'id'
                          AND NOT attisdropped
                          AND attnum > 0
                    ) THEN pg_get_serial_sequence($1, 'id')
                    ELSE NULL
                END",
                &[&table],
            )?
            .get(0);
        let has_serial = id_sequence.is_some();
        if self.serial_id_cache.len() < SERIAL_ID_CACHE_CAPACITY {
            self.serial_id_cache.insert(table.to_owned(), has_serial);
        }
        Ok(has_serial)
    }

    fn prepare_cached(&mut self, sql: &str) -> Result<(postgres::Statement, Arc<[String]>)> {
        if sql.len() <= MAX_CACHED_SQL_LEN {
            let tick = self.next_tick();
            if let Some((stmt, cols, entry_tick)) = self.stmt_cache.get_mut(sql) {
                *entry_tick = tick;
                return Ok((stmt.clone(), Arc::clone(cols)));
            }
        }
        let prepared = self.client.prepare(sql).map_err(|error| {
            if std::env::var("WORKLOAD_DEBUG_SQL").is_ok() {
                Error::Database(format!("{error}; SQL: {sql}"))
            } else {
                Error::from(error)
            }
        })?;
        let columns: Arc<[String]> = prepared
            .columns()
            .iter()
            .map(|column| column.name().to_owned())
            .collect();
        if sql.len() <= MAX_CACHED_SQL_LEN {
            if self.stmt_cache.len() >= STMT_CACHE_CAPACITY {
                if let Some(evict_key) = self
                    .stmt_cache
                    .iter()
                    .min_by_key(|(_, (_, _, tick))| *tick)
                    .map(|(k, _)| k.clone())
                {
                    self.stmt_cache.remove(&evict_key);
                }
            }
            let tick = self.next_tick();
            self.stmt_cache
                .insert(sql.to_owned(), (prepared.clone(), Arc::clone(&columns), tick));
        }
        Ok((prepared, columns))
    }

    fn evict_if_stale(&mut self, sql: &str, error: &postgres::Error) {
        if let Some(db) = error.as_db_error() {
            let code = db.code().code();
            if code == "0A000" || code == "26000" {
                self.stmt_cache.remove(sql);
            }
        }
    }
}

fn pg_params(values: &[ParamValue]) -> Vec<&(dyn postgres_types::ToSql + Sync)> {
    values
        .iter()
        .map(|value| value as &(dyn postgres_types::ToSql + Sync))
        .collect()
}

type DbTask = Box<dyn FnOnce(&mut WorkerState) + Send + 'static>;

pub struct Connection {
    sender: mpsc::Sender<DbTask>,
    last_insert_id: Cell<i64>,
    broken: Arc<AtomicBool>,
}

impl fmt::Debug for Connection {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PostgreSQLConnection").finish()
    }
}

impl Connection {
    pub fn connect(database_url: &str) -> Result<Self> {
        let database_url = database_url.to_owned();
        let (task_sender, task_receiver) = mpsc::channel::<DbTask>();
        let (ready_sender, ready_receiver) = mpsc::sync_channel(1);
        let broken = Arc::new(AtomicBool::new(false));
        let worker_broken = Arc::clone(&broken);
        std::thread::Builder::new()
            .name("workload-postgres-connection".into())
            .spawn(move || {
                let result = database_url
                    .parse::<Config>()
                    .map_err(|error| Error::Database(error.to_string()))
                    .and_then(|config| config.connect(NoTls).map_err(Error::from));
                match result {
                    Ok(client) => {
                        let mut state = WorkerState::new(client);
                        let _ = ready_sender.send(Ok(()));
                        while let Ok(task) = task_receiver.recv() {
                            task(&mut state);
                        }
                        worker_broken.store(true, Ordering::Release);
                    }
                    Err(error) => {
                        let _ = ready_sender.send(Err(error));
                    }
                }
            })
            .map_err(|error| Error::Database(error.to_string()))?;
        ready_receiver
            .recv()
            .map_err(|error| Error::Database(error.to_string()))??;
        Ok(Self {
            sender: task_sender,
            last_insert_id: Cell::new(0),
            broken,
        })
    }
    pub fn open_test_database() -> Result<Self> {
        r2d2::ManageConnection::connect(&ConnectionManager::test_database()?)
    }
    fn run<T, F>(&self, operation: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut WorkerState) -> Result<T> + Send + 'static,
    {
        let (sender, receiver) = mpsc::sync_channel(1);
        let broken = Arc::clone(&self.broken);
        self.sender
            .send(Box::new(move |state| {
                let result = operation(state);
                if state.client.is_closed() {
                    broken.store(true, Ordering::Release);
                }
                let _ = sender.send(result);
            }))
            .map_err(|error| {
                self.broken.store(true, Ordering::Release);
                Error::Database(error.to_string())
            })?;
        receiver.recv().map_err(|error| {
            self.broken.store(true, Ordering::Release);
            Error::Database(error.to_string())
        })?
    }
    pub fn execute<P: Params>(&self, sql: &str, params: P) -> Result<usize> {
        let sql = convert_sql(sql);
        let values = params.into_values();
        let insert_table = if is_insert_into(&sql) && !has_returning_clause(&sql) {
            inserted_table_name(&sql)
        } else {
            None
        };
        let (affected, last_id) = self.run(move |state| {
            let params = pg_params(&values);
            if let Some(table) = insert_table {
                if state.has_serial_id(&table)? {
                    let returning_sql =
                        format!("{} RETURNING id", sql.trim_end().trim_end_matches(';'));
                    let (prepared, _) = state.prepare_cached(&returning_sql)?;
                    let rows = state.client.query(&prepared, &params).map_err(|error| {
                        state.evict_if_stale(&returning_sql, &error);
                        Error::from(error)
                    })?;
                    let last_id = rows
                        .last()
                        .map(|row| row.try_get::<_, i64>(0))
                        .transpose()?;
                    return Ok((rows.len(), last_id));
                }
            }
            let (prepared, _) = state.prepare_cached(&sql)?;
            let affected = state.client.execute(&prepared, &params).map_err(|error| {
                state.evict_if_stale(&sql, &error);
                Error::from(error)
            })? as usize;
            Ok((affected, None))
        })?;
        if let Some(last_id) = last_id {
            self.last_insert_id.set(last_id);
        }
        Ok(affected)
    }
    pub fn execute_batch(&self, sql: &str) -> Result<()> {
        let executable_sql = strip_batch_line_comments(sql);
        let statements: Vec<Arc<str>> = executable_sql
            .split(';')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(convert_sql)
            .collect();
        self.run(move |state| {
            for statement in statements {
                state.client.batch_execute(&statement)?;
            }
            state.clear_caches();
            Ok(())
        })
    }
    pub fn prepare(&self, sql: &str) -> Result<Statement<'_>> {
        let sql = convert_sql(sql);
        let prepare_sql = Arc::clone(&sql);
        let insert_table = if is_insert_into(&sql) && !has_returning_clause(&sql) {
            inserted_table_name(&sql)
        } else {
            None
        };
        let (prepared, columns, returns_id, cache_sql) = self.run(move |state| {
            let returns_id = match insert_table {
                Some(ref table) => state.has_serial_id(table)?,
                None => false,
            };
            let target_sql = if returns_id {
                Arc::<str>::from(format!(
                    "{} RETURNING id",
                    prepare_sql.trim_end().trim_end_matches(';')
                ))
            } else {
                prepare_sql
            };
            let (prepared, columns) = state.prepare_cached(&target_sql)?;
            Ok((prepared, columns, returns_id, target_sql))
        })?;
        Ok(Statement {
            connection: self,
            sql,
            cache_sql,
            columns,
            prepared,
            returns_id,
        })
    }
    pub fn query_row<P, F, T>(&self, sql: &str, params: P, mapper: F) -> Result<T>
    where
        P: Params,
        F: FnOnce(&Row<'_>) -> Result<T>,
    {
        let sql = convert_sql(sql);
        let values = params.into_values();
        let row = self.run(move |state| {
            let (prepared, columns) = state.prepare_cached(&sql)?;
            let params = pg_params(&values);
            let rows = state.client.query(&prepared, &params).map_err(|error| {
                state.evict_if_stale(&sql, &error);
                if std::env::var("WORKLOAD_DEBUG_SQL").is_ok() {
                    Error::Database(format!("{error}; SQL: {sql}"))
                } else {
                    Error::from(error)
                }
            })?;
            match rows.into_iter().next() {
                Some(pg_row) => Ok(Some(Row::from_pg_with_names(pg_row, columns)?)),
                None => Ok(None),
            }
        })?;
        row.as_ref().ok_or(Error::QueryReturnedNoRows).and_then(mapper)
    }
    pub fn transaction(&mut self) -> Result<Transaction<'_>> {
        Transaction::begin(self)
    }
    pub fn unchecked_transaction(&self) -> Result<Transaction<'_>> {
        Transaction::begin(self)
    }
    pub fn last_insert_rowid(&self) -> i64 {
        self.last_insert_id.get()
    }
}

pub struct Transaction<'a> {
    connection: &'a Connection,
    complete: Cell<bool>,
}
impl<'a> Transaction<'a> {
    fn begin(connection: &'a Connection) -> Result<Self> {
        connection.run(|state| {
            state.client.batch_execute("BEGIN")?;
            Ok(())
        })?;
        Ok(Self {
            connection,
            complete: Cell::new(false),
        })
    }
    pub fn execute<P: Params>(&self, sql: &str, params: P) -> Result<usize> {
        self.connection.execute(sql, params)
    }
    pub fn execute_batch(&self, sql: &str) -> Result<()> {
        self.connection.execute_batch(sql)
    }
    pub fn prepare(&self, sql: &str) -> Result<Statement<'_>> {
        self.connection.prepare(sql)
    }
    pub fn query_row<P, F, T>(&self, sql: &str, params: P, mapper: F) -> Result<T>
    where
        P: Params,
        F: FnOnce(&Row<'_>) -> Result<T>,
    {
        self.connection.query_row(sql, params, mapper)
    }
    pub fn last_insert_rowid(&self) -> i64 {
        self.connection.last_insert_rowid()
    }
    pub fn commit(self) -> Result<()> {
        self.connection.run(|state| {
            state.client.batch_execute("COMMIT")?;
            Ok(())
        })?;
        self.complete.set(true);
        Ok(())
    }
    /// Explicitly roll back a failed operation so the connection is never
    /// returned to the pool while PostgreSQL still considers the transaction aborted.
    pub fn rollback(self) -> Result<()> {
        self.connection.run(|state| {
            state.client.batch_execute("ROLLBACK")?;
            Ok(())
        })?;
        self.complete.set(true);
        Ok(())
    }
}
impl Drop for Transaction<'_> {
    fn drop(&mut self) {
        if !self.complete.get() {
            let _ = self.connection.run(|state| {
                state.client.batch_execute("ROLLBACK")?;
                Ok(())
            });
        }
    }
}
impl Deref for Transaction<'_> {
    type Target = Connection;
    fn deref(&self) -> &Self::Target {
        self.connection
    }
}

pub struct Statement<'a> {
    connection: &'a Connection,
    sql: Arc<str>,
    cache_sql: Arc<str>,
    columns: Arc<[String]>,
    prepared: postgres::Statement,
    returns_id: bool,
}
impl<'a> Statement<'a> {
    fn fetch<P: Params>(&mut self, params: P) -> Result<Vec<Row<'static>>> {
        let values = params.into_values();
        let sql = Arc::clone(&self.sql);
        let cache_sql = Arc::clone(&self.cache_sql);
        let columns = Arc::clone(&self.columns);
        let prepared = self.prepared.clone();
        self.connection.run(move |state| {
            let params = pg_params(&values);
            let rows = state.client.query(&prepared, &params).map_err(|error| {
                state.evict_if_stale(&cache_sql, &error);
                if std::env::var("WORKLOAD_DEBUG_SQL").is_ok() {
                    Error::Database(format!("{error}; SQL: {sql}"))
                } else {
                    Error::from(error)
                }
            })?;
            rows.into_iter()
                .map(|row| Row::from_pg_with_names(row, Arc::clone(&columns)))
                .collect()
        })
    }
    pub fn query_map<P, F, T>(&mut self, params: P, mapper: F) -> Result<MappedRows<T>>
    where
        P: Params,
        F: FnMut(&Row<'_>) -> Result<T>,
    {
        let mut mapper = mapper;
        let rows: Vec<Result<T>> = self
            .fetch(params)?
            .into_iter()
            .map(|row| mapper(&row))
            .collect();
        Ok(MappedRows {
            inner: rows.into_iter(),
        })
    }
    pub fn query_row<P, F, T>(&mut self, params: P, mapper: F) -> Result<T>
    where
        P: Params,
        F: FnOnce(&Row<'_>) -> Result<T>,
    {
        let rows = self.fetch(params)?;
        rows.first()
            .ok_or(Error::QueryReturnedNoRows)
            .and_then(mapper)
    }
    pub fn query<P: Params>(&mut self, params: P) -> Result<Rows> {
        Ok(Rows {
            rows: self.fetch(params)?,
            index: 0,
        })
    }
    pub fn execute<P: Params>(&mut self, params: P) -> Result<usize> {
        let values = params.into_values();
        let prepared = self.prepared.clone();
        let cache_sql = Arc::clone(&self.cache_sql);
        if self.returns_id {
            let (affected, last_id) = self.connection.run(move |state| {
                let rows = state
                    .client
                    .query(&prepared, &pg_params(&values))
                    .map_err(|error| {
                        state.evict_if_stale(&cache_sql, &error);
                        Error::from(error)
                    })?;
                let last_id = rows
                    .last()
                    .map(|row| row.try_get::<_, i64>(0))
                    .transpose()?;
                Ok((rows.len(), last_id))
            })?;
            if let Some(last_id) = last_id {
                self.connection.last_insert_id.set(last_id);
            }
            return Ok(affected);
        }
        self.connection.run(move |state| {
            state
                .client
                .execute(&prepared, &pg_params(&values))
                .map_err(|error| {
                    state.evict_if_stale(&cache_sql, &error);
                    Error::from(error)
                })
                .map(|n| n as usize)
        })
    }
    pub fn column_count(&self) -> usize {
        self.columns.len()
    }
    pub fn column_name(&self, index: usize) -> Result<&str> {
        self.columns
            .get(index)
            .map(String::as_str)
            .ok_or_else(|| Error::Database(format!("column index {index} out of range")))
    }
}

pub struct MappedRows<T> {
    inner: std::vec::IntoIter<Result<T>>,
}
impl<T> Iterator for MappedRows<T> {
    type Item = Result<T>;
    fn next(&mut self) -> Option<Self::Item> {
        self.inner.next()
    }
}

pub struct Rows {
    rows: Vec<Row<'static>>,
    index: usize,
}
impl Rows {
    pub fn next(&mut self) -> Result<Option<&Row<'_>>> {
        if self.index >= self.rows.len() {
            return Ok(None);
        }
        let row = &self.rows[self.index];
        self.index += 1;
        Ok(Some(row))
    }
}

pub trait OptionalExtension<T> {
    fn optional(self) -> Result<Option<T>>;
}
impl<T> OptionalExtension<T> for Result<T> {
    fn optional(self) -> Result<Option<T>> {
        match self {
            Ok(value) => Ok(Some(value)),
            Err(Error::QueryReturnedNoRows) => Ok(None),
            Err(error) => Err(error),
        }
    }
}

#[derive(Clone, Debug)]
pub struct ConnectionManager {
    database_url: String,
    search_path: Option<String>,
}
impl ConnectionManager {
    pub fn new(database_url: impl Into<String>) -> Self {
        Self {
            database_url: database_url.into(),
            search_path: None,
        }
    }

    pub fn test_database() -> Result<Self> {
        static NEXT_SCHEMA: AtomicU64 = AtomicU64::new(1);
        let database_url = std::env::var("WORKLOAD_TEST_DATABASE_URL").map_err(|_| {
            Error::Unsupported(
                "WORKLOAD_TEST_DATABASE_URL is required for PostgreSQL integration tests".into(),
            )
        })?;
        let sequence = NEXT_SCHEMA.fetch_add(1, Ordering::Relaxed);
        let schema = format!("workload_test_{}_{}", std::process::id(), sequence);
        let bootstrap = Connection::connect(&database_url)?;
        bootstrap.execute_batch(&format!("CREATE SCHEMA \"{schema}\""))?;
        Ok(Self {
            database_url,
            search_path: Some(schema),
        })
    }
}
impl r2d2::ManageConnection for ConnectionManager {
    type Connection = Connection;
    type Error = Error;
    fn connect(&self) -> Result<Connection> {
        let connection = Connection::connect(&self.database_url)?;
        if let Some(schema) = &self.search_path {
            connection.execute_batch(&format!("SET search_path TO \"{schema}\""))?;
        }
        Ok(connection)
    }
    fn is_valid(&self, connection: &mut Connection) -> Result<()> {
        connection.run(|state| state.client.batch_execute("").map_err(Error::from))
    }
    fn has_broken(&self, connection: &mut Connection) -> bool {
        // Checkout still probes the connection; returning it must not add a network query.
        connection.broken.load(Ordering::Acquire)
    }
}

fn strip_batch_line_comments(sql: &str) -> String {
    sql.lines()
        .filter(|line| !line.trim_start().starts_with("--"))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::{convert_sql, strip_batch_line_comments, ParamValue};

    #[test]
    fn returning_connection_only_checks_known_broken_state() {
        use super::{Connection, ConnectionManager};
        use r2d2::ManageConnection;
        let (sender, receiver) = std::sync::mpsc::channel();
        let broken = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mut connection = Connection {
            sender,
            last_insert_id: std::cell::Cell::new(0),
            broken: broken.clone(),
        };
        let manager = ConnectionManager::new("unused");
        assert!(!manager.has_broken(&mut connection));
        assert!(matches!(
            receiver.try_recv(),
            Err(std::sync::mpsc::TryRecvError::Empty)
        ));
        broken.store(true, std::sync::atomic::Ordering::Release);
        assert!(manager.has_broken(&mut connection));
    }

    #[test]
    fn prepared_reads_reuse_the_same_server_statement() {
        let connection = super::Connection::open_test_database().unwrap();
        let mut statement = connection
            .prepare("SELECT ?1::BIGINT AS prepared_value")
            .unwrap();
        assert_eq!(statement.column_name(0).unwrap(), "prepared_value");
        for expected in [7_i64, 11, 19] {
            assert_eq!(
                statement
                    .query_row([expected], |row| row.get::<_, i64>(0))
                    .unwrap(),
                expected
            );
        }
        let sql = statement.sql.to_string();
        let (count, executions) = connection.run(move |state| {
            let row = state.client.query_one("SELECT COUNT(*),COALESCE(SUM(generic_plans+custom_plans),0)::BIGINT FROM pg_prepared_statements WHERE statement=$1", &[&sql])?;
            Ok((row.get::<_,i64>(0),row.get::<_,i64>(1)))
        }).unwrap();
        assert_eq!((count, executions), (1, 3));
        // A normal SQL error must not poison a live connection.
        assert!(connection.prepare("SELECT missing_column").is_err());
        assert!(!connection.broken.load(std::sync::atomic::Ordering::Acquire));
        assert_eq!(
            statement
                .query_row([23_i64], |row| row.get::<_, i64>(0))
                .unwrap(),
            23
        );
    }

    #[test]
    fn prepared_writes_preserve_affected_rows_and_insert_ids() {
        let connection = super::Connection::open_test_database().unwrap();
        connection
            .execute_batch("CREATE TABLE prepared_writes(id BIGSERIAL PRIMARY KEY,value BIGINT)")
            .unwrap();
        let mut insert = connection
            .prepare("INSERT INTO prepared_writes(value) VALUES(?1)")
            .unwrap();
        assert_eq!(insert.execute([7_i64]).unwrap(), 1);
        let id = connection.last_insert_rowid();
        assert!(id > 0);
        let mut update = connection
            .prepare("UPDATE prepared_writes SET value=?1 WHERE id=?2")
            .unwrap();
        assert_eq!(update.execute([11_i64, id]).unwrap(), 1);
        assert_eq!(update.execute([13_i64, 0]).unwrap(), 0);
        assert_eq!(
            connection
                .query_row(
                    "SELECT value FROM prepared_writes WHERE id=?1",
                    [id],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            11
        );
    }

    #[test]
    fn terminated_backend_is_discarded_and_pool_recovers() {
        use r2d2::ManageConnection;
        let manager = super::ConnectionManager::test_database().unwrap();
        let pool = r2d2::Pool::builder()
            .max_size(1)
            .min_idle(Some(1))
            .build(manager)
            .unwrap();
        let mut connection = pool.get().unwrap();
        let pid: i64 = connection
            .query_row("SELECT pg_backend_pid()", [], |row| row.get(0))
            .unwrap();
        let controller = super::Connection::open_test_database().unwrap();
        let terminated: bool = controller
            .query_row(
                "SELECT pg_terminate_backend(CAST(?1 AS INTEGER))",
                [pid],
                |row| row.get(0),
            )
            .unwrap();
        assert!(terminated);
        assert!(connection
            .query_row("SELECT 1", [], |row| row.get::<_, i64>(0))
            .is_err());
        assert!(super::ConnectionManager::new("unused").has_broken(&mut connection));
        drop(connection);
        let replacement = pool.get().unwrap();
        let replacement_pid: i64 = replacement
            .query_row("SELECT pg_backend_pid()", [], |row| row.get(0))
            .unwrap();
        assert_ne!(replacement_pid, pid);
        // An idle connection can close without an operation observing it. Checkout's
        // existing health probe must still replace it before returning it to a caller.
        drop(replacement);
        assert!(controller
            .query_row(
                "SELECT pg_terminate_backend(CAST(?1 AS INTEGER))",
                [replacement_pid],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
        let recovered_pid: i64 = pool
            .get()
            .unwrap()
            .query_row("SELECT pg_backend_pid()", [], |row| row.get(0))
            .unwrap();
        assert_ne!(recovered_pid, replacement_pid);
    }

    #[test]
    fn migration_comment_semicolons_do_not_become_statements() {
        let sql = include_str!(
            "../../src/db/postgres_v2_3_38_personnel_feedback_template_permissions.sql"
        );
        let cleaned = strip_batch_line_comments(sql);
        let statements: Vec<_> = cleaned
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        assert_eq!(statements.len(), 5);
        assert!(statements.iter().all(|s| s.starts_with("INSERT INTO")));
        assert_eq!(
            strip_batch_line_comments("  -- ignored; text\nSELECT '--literal';"),
            "SELECT '--literal';"
        );
    }
    use bytes::BytesMut;
    use postgres_types::{IsNull, ToSql, Type};

    #[test]
    fn integer_text_parameters_use_decimal_utf8() {
        for ty in [Type::TEXT, Type::VARCHAR, Type::BPCHAR] {
            for id in [1_i64, 42, i64::MAX] {
                let mut out = BytesMut::new();
                let result = ParamValue::Integer(id).to_sql(&ty, &mut out).unwrap();
                assert!(matches!(result, IsNull::No));
                assert_eq!(&out[..], id.to_string().as_bytes());
            }
        }
    }

    #[test]
    fn integer_parameters_preserve_bigint_and_reject_overflow() {
        let mut out = BytesMut::new();
        ParamValue::Integer(i64::MAX)
            .to_sql(&Type::INT8, &mut out)
            .unwrap();
        assert_eq!(&out[..], &i64::MAX.to_be_bytes());
        assert!(ParamValue::Integer(i64::MAX)
            .to_sql(&Type::INT4, &mut BytesMut::new())
            .is_err());
        assert!(matches!(
            ParamValue::Null
                .to_sql(&Type::TEXT, &mut BytesMut::new())
                .unwrap(),
            IsNull::Yes
        ));
    }

    #[test]
    fn converts_legacy_char_function_without_touching_to_char() {
        let sql = convert_sql("SELECT m.name || char(31) || i.code, to_char(CURRENT_TIMESTAMP, 'YYYY')");
        assert!(sql.contains("m.name || chr(31) || i.code"));
        assert!(sql.contains("to_char(CURRENT_TIMESTAMP, 'YYYY')"));
    }

    #[test]
    fn converts_anonymous_and_numbered_parameters() {
        let sql = convert_sql("SELECT * FROM projects WHERE group_id=? AND id=?2 AND name=?");
        assert_eq!(
            sql.as_ref(),
            "SELECT * FROM projects WHERE group_id=$1 AND id=$2 AND name=$3"
        );
    }

    #[test]
    fn leaves_question_marks_inside_quoted_values_unchanged() {
        let sql = convert_sql("SELECT '?' AS marker, \"question?column\" FROM projects WHERE id=?");
        assert_eq!(
            sql.as_ref(),
            "SELECT '?' AS marker, \"question?column\" FROM projects WHERE id=$1"
        );
    }
}
