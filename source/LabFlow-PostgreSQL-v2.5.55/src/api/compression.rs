use axum::{
    body::{to_bytes, Body},
    extract::Request,
    http::{header, HeaderValue, StatusCode},
    middleware::Next,
    response::Response,
};
use flate2::{write::GzEncoder, Compression};
use std::io::Write;

const MIN_COMPRESS_BYTES: usize = 1024;
const BLOCKING_COMPRESS_THRESHOLD: usize = 32 * 1024;

fn accepts_gzip(request: &Request) -> bool {
    let Some(header_val) = request.headers().get(header::ACCEPT_ENCODING) else {
        return false;
    };
    let Ok(raw) = header_val.to_str() else {
        return false;
    };
    for part in raw.split(',') {
        let mut segments = part.trim().split(';');
        let Some(encoding) = segments.next().map(|s| s.trim()) else {
            continue;
        };
        if encoding.eq_ignore_ascii_case("gzip") {
            let disabled = segments.any(|param| {
                let mut kv = param.trim().splitn(2, '=');
                matches!(kv.next().map(str::trim), Some("q"))
                    && matches!(
                        kv.next().map(str::trim),
                        Some("0" | "0.0" | "0.00" | "0.000")
                    )
            });
            return !disabled;
        }
    }
    false
}

fn should_compress_content_type(content_type: Option<&HeaderValue>) -> bool {
    let Some(ct) = content_type.and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let mime = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if mime == "text/event-stream" {
        return false;
    }
    mime == "application/json"
        || mime.ends_with("+json")
        || mime.starts_with("text/")
        || mime == "application/javascript"
        || mime == "image/svg+xml"
}

fn append_vary_accept_encoding(headers: &mut axum::http::HeaderMap) {
    match headers.get(header::VARY).and_then(|v| v.to_str().ok()) {
        Some(existing)
            if existing
                .split(',')
                .any(|item| item.trim().eq_ignore_ascii_case("accept-encoding")) => {}
        Some(existing) => {
            let merged = format!("{existing}, Accept-Encoding");
            if let Ok(val) = HeaderValue::from_str(&merged) {
                headers.insert(header::VARY, val);
            }
        }
        None => {
            headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
        }
    }
}

fn gzip_compress(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::with_capacity(bytes.len() / 4), Compression::fast());
    encoder.write_all(bytes).ok()?;
    encoder.finish().ok()
}

pub async fn gzip_middleware(request: Request, next: Next) -> Response {
    let want_gzip = accepts_gzip(&request);
    let response = next.run(request).await;
    if !want_gzip {
        return response;
    }
    let status = response.status();
    if !status.is_success()
        || status == StatusCode::NO_CONTENT
        || status == StatusCode::PARTIAL_CONTENT
    {
        return response;
    }
    if response.headers().contains_key(header::CONTENT_ENCODING) {
        return response;
    }
    if !should_compress_content_type(response.headers().get(header::CONTENT_TYPE)) {
        return response;
    }
    if let Some(len) = response
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok())
    {
        if len < MIN_COMPRESS_BYTES {
            return response;
        }
    }

    let (mut parts, body) = response.into_parts();
    let Ok(raw_bytes) = to_bytes(body, 64 * 1024 * 1024).await else {
        return Response::from_parts(parts, Body::empty());
    };
    if raw_bytes.len() < MIN_COMPRESS_BYTES {
        append_vary_accept_encoding(&mut parts.headers);
        return Response::from_parts(parts, Body::from(raw_bytes));
    }

    let compressed = if raw_bytes.len() >= BLOCKING_COMPRESS_THRESHOLD {
        let input = raw_bytes.clone();
        tokio::task::spawn_blocking(move || gzip_compress(&input))
            .await
            .ok()
            .flatten()
    } else {
        gzip_compress(&raw_bytes)
    };

    append_vary_accept_encoding(&mut parts.headers);
    match compressed {
        Some(gz) if gz.len() < raw_bytes.len() => {
            parts
                .headers
                .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
            parts
                .headers
                .insert(header::CONTENT_LENGTH, HeaderValue::from(gz.len()));
            Response::from_parts(parts, Body::from(gz))
        }
        _ => Response::from_parts(parts, Body::from(raw_bytes)),
    }
}
