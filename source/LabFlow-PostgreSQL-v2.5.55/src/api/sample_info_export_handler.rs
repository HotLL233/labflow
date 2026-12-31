use super::{export_write, sample_info_export_data, sample_info_export_write};
use crate::db::DbPool;
use crate::models::sample_info::SampleInfoQuery;
use crate::repo::sample_info_column_repo;
use crate::repo::settings_repo;
use crate::service::authz_service;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::Response;
/// 样品信息登记导出处理器（独立接口，不接 /stats）
use axum::{
    extract::{Query, State},
    routing::get,
    Router,
};

fn template_sheet_enabled(template: &Option<serde_json::Value>, sheet_id: &str) -> bool {
    template
        .as_ref()
        .and_then(|value| value.get("sheets"))
        .and_then(|sheets| sheets.get(sheet_id))
        .and_then(|sheet| sheet.get("enabled"))
        .and_then(|value| value.as_bool())
        .unwrap_or(true)
}

fn apply_template_sheet(
    worksheet: &mut rust_xlsxwriter::Worksheet,
    template: &Option<serde_json::Value>,
    sheet_id: &str,
    column_keys: &[&str],
    fmt: &export_write::Fmt,
) -> std::result::Result<(), String> {
    let Some(sheet) = template
        .as_ref()
        .and_then(|value| value.get("sheets"))
        .and_then(|sheets| sheets.get(sheet_id))
    else {
        return Ok(());
    };

    if let Some(title) = sheet
        .get("title")
        .and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty())
    {
        worksheet
            .set_name(title)
            .map_err(|error| format!("{}名称: {}", sheet_id, error))?;
    }
    if let Some(color) = sheet.get("color").and_then(|value| value.as_str()) {
        let raw = color.trim_start_matches('#');
        if let Ok(rgb) = u32::from_str_radix(raw, 16) {
            worksheet.set_tab_color(rust_xlsxwriter::Color::RGB(rgb));
        }
    }
    let Some(columns) = sheet.get("columns").and_then(|value| value.as_object()) else {
        return Ok(());
    };
    for (index, key) in column_keys.iter().enumerate() {
        let Some(column) = columns.get(*key) else {
            continue;
        };
        let index = index as u16;
        if let Some(width) = column.get("width").and_then(|value| value.as_f64()) {
            worksheet.set_column_width(index, width).ok();
        }
        if column.get("visible").and_then(|value| value.as_bool()) == Some(false) {
            worksheet.set_column_hidden(index).ok();
        }
        if let Some(label) = column
            .get("label")
            .and_then(|value| value.as_str())
            .filter(|value| !value.trim().is_empty())
        {
            worksheet
                .write_with_format(0, index, label, &fmt.fh)
                .map_err(|error| format!("{}列标题: {}", sheet_id, error))?;
        }
    }
    Ok(())
}

pub type SampleInfoExportQuery = SampleInfoQuery;

pub fn router(pool: DbPool) -> Router {
    Router::new()
        .route("/api/sample-info/export", get(export_excel))
        .route("/api/sample-info/export-archive", get(export_archive_zip))
        .with_state(pool)
}

async fn export_excel(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(q): Query<SampleInfoExportQuery>,
) -> Response {
    let Ok(_permit) = super::heavy_io_semaphore().acquire().await else {
        return error_response(StatusCode::SERVICE_UNAVAILABLE, "导出队列繁忙，请稍后重试");
    };
    tokio::task::spawn_blocking(move || export_excel_blocking(pool, headers, q))
        .await
        .unwrap_or_else(|error| {
            error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("导出任务异常: {error}"),
            )
        })
}

fn export_excel_blocking(pool: DbPool, headers: HeaderMap, q: SampleInfoExportQuery) -> Response {
    use std::io::Cursor;

    let mut q = q;
    let ctx = match authz_service::authenticate(&pool, &headers).and_then(|ctx| {
        super::sample_info_handler::apply_query_scope(&pool, &ctx, &mut q)?;
        Ok(ctx)
    }) {
        Ok(ctx) => ctx,
        Err(error) => return error_response(StatusCode::FORBIDDEN, &error.to_string()),
    };
    let filter_columns = match sample_info_column_repo::list_all(&pool) {
        Ok(columns) => columns,
        Err(error) => return error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    };
    if let Err(error) = crate::repo::sample_info_repo::filtered_where(&q, &filter_columns, None) {
        return error_response(StatusCode::BAD_REQUEST, &error.to_string());
    }
    // Empty dates intentionally mean an unbounded range, matching the list.
    let start = q
        .start
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("不限");
    let end = q
        .end
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("不限");
    let result: std::result::Result<Vec<u8>, String> = (|| {
        let template = settings_repo::get(&pool, "export_template_sample_info")
            .ok()
            .flatten()
            .and_then(|setting| serde_json::from_str::<serde_json::Value>(&setting.value).ok());
        let type_key = q
            .type_key
            .as_deref()
            .filter(|value| !value.trim().is_empty());

        // 指定类型时采用该类型的导出列；全部类型仅保留各类型公共列。
        let columns = if let Some(type_key) = type_key {
            sample_info_column_repo::list_active_by_type(&pool, type_key)
        } else {
            sample_info_column_repo::list_active_common_for_export(&pool)
        }
        .map_err(|e| format!("列配置加载: {}", e))?;

        let conn = pool.get().map_err(|e| format!("数据库连接失败: {}", e))?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("export transaction begin failed: {e}"))?;
        let fmt = export_write::Fmt::new();
        let mut wb = rust_xlsxwriter::Workbook::new();

        let eval_only = q.export_mode.as_deref() == Some("evaluation_only");
        let need_detail = eval_only || template_sheet_enabled(&template, "detail");
        let need_status = !eval_only && template_sheet_enabled(&template, "by_status");
        let need_type = !eval_only && template_sheet_enabled(&template, "by_type");
        let need_lab = !eval_only && template_sheet_enabled(&template, "by_lab");
        let need_project = !eval_only && template_sheet_enabled(&template, "by_project");
        let need_user = !eval_only && template_sheet_enabled(&template, "by_user");
        let need_month = !eval_only && template_sheet_enabled(&template, "by_month");
        let mut detail = if need_detail
            || need_status
            || need_type
            || need_lab
            || need_project
            || need_user
            || need_month
        {
            sample_info_export_data::query_detail_filtered(&conn, &q, &filter_columns)
                .map_err(|e| format!("明细查询: {e}"))?
        } else {
            Vec::new()
        };
        if eval_only {
            detail.retain(|row| row.evaluation_enabled);
        }
        let ids: Vec<i64> = detail.iter().map(|r| r.id).collect();
        let evals_by_record = crate::repo::sample_info_eval_repo::list_by_record_ids(&tx, &ids)
            .map_err(|e| format!("评价明细查询: {e}"))?;
        if eval_only {
            let ws_sum = wb.add_worksheet();
            sample_info_export_write::write_sheet_eval_summary(ws_sum, &detail, &fmt)
                .map_err(|e| format!("评价汇总: {e}"))?;
            let ws_ev = wb.add_worksheet();
            sample_info_export_write::write_sheet_evaluations(
                ws_ev,
                &detail,
                &evals_by_record,
                &fmt,
            )
            .map_err(|e| format!("评价与回复明细: {e}"))?;
            let ws_rec = wb.add_worksheet();
            sample_info_export_write::write_sheet_eval_records(
                ws_rec,
                &detail,
                &evals_by_record,
                &fmt,
            )
            .map_err(|e| format!("评价记录总表: {e}"))?;
        } else if need_detail {
            let detail_columns = sample_info_export_write::detail_columns(&columns);
            let detail_keys = detail_columns
                .iter()
                .map(|(key, _, _)| *key)
                .collect::<Vec<_>>();
            let ws1 = wb.add_worksheet();
            sample_info_export_write::write_sheet_detail(
                ws1,
                &detail,
                &detail_columns,
                &evals_by_record,
                &fmt,
            )
            .map_err(|e| format!("Sheet1: {}", e))?;
            apply_template_sheet(ws1, &template, "detail", &detail_keys, &fmt)?;
        }

        if need_status {
            let by_status = sample_info_export_data::summarize_by_status(&detail);
            let ws2 = wb.add_worksheet();
            sample_info_export_write::write_sheet_by_status(ws2, &by_status, &fmt)
                .map_err(|e| format!("Sheet2: {}", e))?;
            apply_template_sheet(ws2, &template, "by_status", &["status", "count"], &fmt)?;
        }

        if need_type {
            let by_type = sample_info_export_data::summarize_by_type(&detail);
            let ws3 = wb.add_worksheet();
            sample_info_export_write::write_sheet_by_type(ws3, &by_type, &fmt)
                .map_err(|e| format!("Sheet3: {}", e))?;
            apply_template_sheet(
                ws3,
                &template,
                "by_type",
                &["type_name", "type_key", "count"],
                &fmt,
            )?;
        }

        if need_lab {
            let by_lab = sample_info_export_data::summarize_by_lab(&detail);
            let ws4 = wb.add_worksheet();
            sample_info_export_write::write_sheet_by_lab(ws4, &by_lab, &fmt)
                .map_err(|e| format!("Sheet4: {}", e))?;
            apply_template_sheet(ws4, &template, "by_lab", &["lab_name", "count"], &fmt)?;
        }

        if need_project {
            let by_project = sample_info_export_data::summarize_by_project(&detail);
            let ws5 = wb.add_worksheet();
            sample_info_export_write::write_sheet_by_project(ws5, &by_project, &fmt)
                .map_err(|e| format!("Sheet5: {}", e))?;
            apply_template_sheet(
                ws5,
                &template,
                "by_project",
                &["project_name", "count"],
                &fmt,
            )?;
        }

        if need_user {
            let by_user = sample_info_export_data::summarize_by_user(&detail);
            let ws6 = wb.add_worksheet();
            sample_info_export_write::write_sheet_by_user(ws6, &by_user, &fmt)
                .map_err(|e| format!("Sheet6: {}", e))?;
            apply_template_sheet(
                ws6,
                &template,
                "by_user",
                &["user_name", "employee_no", "count"],
                &fmt,
            )?;
        }

        if need_month {
            let by_month = sample_info_export_data::summarize_by_month(&detail);
            let ws7 = wb.add_worksheet();
            sample_info_export_write::write_sheet_by_month(ws7, &by_month, &fmt)
                .map_err(|e| format!("Sheet7: {}", e))?;
            apply_template_sheet(ws7, &template, "by_month", &["month", "count"], &fmt)?;
        }
        if !eval_only {
            let ws_ev = wb.add_worksheet();
            sample_info_export_write::write_sheet_evaluations(
                ws_ev,
                &detail,
                &evals_by_record,
                &fmt,
            )
            .map_err(|e| format!("评价与回复明细: {e}"))?;
            let ws_sum = wb.add_worksheet();
            sample_info_export_write::write_sheet_eval_summary(ws_sum, &detail, &fmt)
                .map_err(|e| format!("评价汇总: {e}"))?;
        }

        tx.commit()
            .map_err(|e| format!("export transaction commit failed: {e}"))?;
        let mut buf = Cursor::new(Vec::new());
        wb.save_to_writer(&mut buf)
            .map_err(|e| format!("保存Excel: {}", e))?;
        Ok(buf.into_inner())
    })();

    match result {
        Ok(data) => {
            let desc = format!("导出样品信息登记，时间范围 {} ~ {}", start, end);
            crate::repo::audit_repo::log_actor(
                &pool,
                "export",
                "sample_info_records",
                None,
                ctx.user.id,
                &ctx.user.username,
                &desc,
                "sample_info",
            )
            .ok();
            let file_prefix = if q.export_mode.as_deref() == Some("evaluation_only") {
                "样品检测评价表"
            } else {
                "样品信息登记"
            };
            let filename = format!(
                "{}_{}_{}.xlsx",
                file_prefix,
                start.chars().take(10).collect::<String>(),
                end.chars().take(10).collect::<String>()
            );
            let encoded_filename = format!(
                "attachment; filename*=UTF-8''{}",
                url_escape::encode_component(&filename)
            );
            Response::builder()
                .header(
                    header::CONTENT_TYPE,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
                .header(header::CONTENT_DISPOSITION, encoded_filename)
                .body(axum::body::Body::from(data))
                .unwrap()
        }
        Err(msg) => {
            tracing::error!("样品信息导出失败: {}", msg);
            let error_json =
                serde_json::json!({"code": 5000, "message": format!("导出失败: {}", msg)});
            Response::builder()
                .status(StatusCode::INTERNAL_SERVER_ERROR)
                .header(header::CONTENT_TYPE, "application/json")
                .body(axum::body::Body::from(error_json.to_string()))
                .unwrap()
        }
    }
}

fn sanitize_zip_segment(raw: &str, fallback: &str) -> String {
    let filtered: String = raw
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(*c, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*')
        })
        .collect();
    let trimmed = filtered.trim().trim_matches('.');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

async fn export_archive_zip(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(q): Query<SampleInfoExportQuery>,
) -> Response {
    let Ok(_permit) = super::heavy_io_semaphore().acquire().await else {
        return error_response(StatusCode::SERVICE_UNAVAILABLE, "导出队列繁忙，请稍后重试");
    };
    tokio::task::spawn_blocking(move || export_archive_blocking(pool, headers, q))
        .await
        .unwrap_or_else(|error| {
            error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("打包导出异常: {error}"),
            )
        })
}

fn export_archive_blocking(pool: DbPool, headers: HeaderMap, q: SampleInfoExportQuery) -> Response {
    use std::collections::{HashMap, HashSet};
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    const MAX_ARCHIVE_RECORDS: usize = 2000;
    const MAX_ARCHIVE_BYTES: u64 = 500 * 1024 * 1024;

    let mut q = q;
    let ctx = match authz_service::authenticate(&pool, &headers).and_then(|ctx| {
        super::sample_info_handler::apply_query_scope(&pool, &ctx, &mut q)?;
        Ok(ctx)
    }) {
        Ok(ctx) => ctx,
        Err(error) => return error_response(StatusCode::FORBIDDEN, &error.to_string()),
    };
    let all_columns = match sample_info_column_repo::list_all(&pool) {
        Ok(columns) => columns,
        Err(error) => return error_response(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    };
    if let Err(error) = crate::repo::sample_info_repo::filtered_where(&q, &all_columns, None) {
        return error_response(StatusCode::BAD_REQUEST, &error.to_string());
    }
    let start = q
        .start
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("不限");
    let end = q
        .end
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("不限");

    let build_result: std::result::Result<(Vec<u8>, usize, usize), (StatusCode, String)> = (|| {
        let conn = pool.get().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("数据库连接失败: {e}"),
            )
        })?;
        let tx = conn.unchecked_transaction().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("开启事务失败: {e}"),
            )
        })?;
        let eval_only = q.export_mode.as_deref() == Some("evaluation_only");
        let mut detail = sample_info_export_data::query_detail_filtered(&tx, &q, &all_columns)
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("明细查询失败: {e}"),
                )
            })?;
        if eval_only {
            detail.retain(|row| row.evaluation_enabled);
        }
        if detail.len() > MAX_ARCHIVE_RECORDS {
            return Err((
                StatusCode::BAD_REQUEST,
                format!(
                    "当前筛选共 {} 条记录，超过完整包导出上限 {} 条，请缩小时间或条件范围后重试",
                    detail.len(),
                    MAX_ARCHIVE_RECORDS
                ),
            ));
        }

        let mut attachments_by_record: HashMap<i64, Vec<(String, String, i64)>> = HashMap::new();
        let mut total_attachment_bytes: u64 = 0;
        let mut total_attachment_count: usize = 0;
        if !detail.is_empty() {
            let ids: Vec<i64> = detail.iter().map(|r| r.id).collect();
            let placeholders = (1..=ids.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "SELECT record_id, file_name, stored_name, file_size
                 FROM sample_info_attachments
                 WHERE deleted_at IS NULL AND record_id IN ({placeholders})
                 ORDER BY record_id ASC, id ASC"
            );
            let mut stmt = tx.prepare(&sql).map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("查询附件失败: {e}"),
                )
            })?;
            let rows = stmt
                .query_map(postgres_compat::params_from_iter(ids.iter()), |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3).unwrap_or(0),
                    ))
                })
                .map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("读取附件失败: {e}"),
                    )
                })?;
            for row in rows {
                let (rec_id, fname, stored, fsize) = row.map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("解析附件失败: {e}"),
                    )
                })?;
                total_attachment_bytes = total_attachment_bytes.saturating_add(fsize.max(0) as u64);
                total_attachment_count += 1;
                attachments_by_record
                    .entry(rec_id)
                    .or_default()
                    .push((fname, stored, fsize));
            }
        }
        let eval_attachments_by_record = if detail.is_empty() {
            HashMap::new()
        } else {
            let ids: Vec<i64> = detail.iter().map(|r| r.id).collect();
            let map = crate::repo::sample_info_eval_repo::list_attachments_by_record_ids(&tx, &ids)
                .map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("查询评价附件失败: {e}"),
                    )
                })?;
            for items in map.values() {
                for (_, _, fsize) in items {
                    total_attachment_bytes =
                        total_attachment_bytes.saturating_add((*fsize).max(0) as u64);
                    total_attachment_count += 1;
                }
            }
            map
        };
        if total_attachment_bytes > MAX_ARCHIVE_BYTES {
            return Err((
                StatusCode::BAD_REQUEST,
                format!(
                    "当前筛选关联附件总大小约 {:.1} MB，超过完整包上限 500 MB，请缩小时间或条件范围后重试",
                    total_attachment_bytes as f64 / (1024.0 * 1024.0)
                ),
            ));
        }

        let mut archive_dirs: HashMap<i64, String> = HashMap::new();
        for row in &detail {
            if attachments_by_record.contains_key(&row.id)
                || eval_attachments_by_record.contains_key(&row.id)
            {
                let bno = sanitize_zip_segment(&row.business_no, &format!("ID{}", row.id));
                let dir = format!("attachments/{}_{}", row.seq_no, bno);
                archive_dirs.insert(row.id, dir);
            }
        }

        let ids_for_eval: Vec<i64> = detail.iter().map(|r| r.id).collect();
        let evals_by_record =
            crate::repo::sample_info_eval_repo::list_by_record_ids(&tx, &ids_for_eval).map_err(
                |e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("评价明细查询失败: {e}"),
                    )
                },
            )?;
        let fmt = export_write::Fmt::new();
        let mut wb = rust_xlsxwriter::Workbook::new();
        if eval_only {
            let ws_sum = wb.add_worksheet();
            sample_info_export_write::write_sheet_eval_summary(ws_sum, &detail, &fmt).map_err(
                |e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("评价汇总失败: {e}"),
                    )
                },
            )?;
            let ws_ev = wb.add_worksheet();
            sample_info_export_write::write_sheet_evaluations(
                ws_ev,
                &detail,
                &evals_by_record,
                &fmt,
            )
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("评价与回复明细失败: {e}"),
                )
            })?;
            let ws_rec = wb.add_worksheet();
            sample_info_export_write::write_sheet_eval_records(
                ws_rec,
                &detail,
                &evals_by_record,
                &fmt,
            )
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("评价记录总表失败: {e}"),
                )
            })?;
        } else {
            let ws1 = wb.add_worksheet();
            sample_info_export_write::write_sheet_archive_detail(
                ws1,
                &detail,
                &all_columns,
                &archive_dirs,
                &evals_by_record,
                &fmt,
            )
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("明细表生成失败: {e}"),
                )
            })?;
            let ws2 = wb.add_worksheet();
            let by_status = sample_info_export_data::summarize_by_status(&detail);
            sample_info_export_write::write_sheet_by_status(ws2, &by_status, &fmt).map_err(
                |e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("按状态汇总失败: {e}"),
                    )
                },
            )?;
            let ws3 = wb.add_worksheet();
            let by_type = sample_info_export_data::summarize_by_type(&detail);
            sample_info_export_write::write_sheet_by_type(ws3, &by_type, &fmt).map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("按类型汇总失败: {e}"),
                )
            })?;
            let ws4 = wb.add_worksheet();
            let by_lab = sample_info_export_data::summarize_by_lab(&detail);
            sample_info_export_write::write_sheet_by_lab(ws4, &by_lab, &fmt).map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("按实验室汇总失败: {e}"),
                )
            })?;
            let ws5 = wb.add_worksheet();
            let by_project = sample_info_export_data::summarize_by_project(&detail);
            sample_info_export_write::write_sheet_by_project(ws5, &by_project, &fmt).map_err(
                |e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("按项目汇总失败: {e}"),
                    )
                },
            )?;
            let ws6 = wb.add_worksheet();
            let by_user = sample_info_export_data::summarize_by_user(&detail);
            sample_info_export_write::write_sheet_by_user(ws6, &by_user, &fmt).map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("按送样人汇总失败: {e}"),
                )
            })?;
            let ws7 = wb.add_worksheet();
            let by_month = sample_info_export_data::summarize_by_month(&detail);
            sample_info_export_write::write_sheet_by_month(ws7, &by_month, &fmt).map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("按月份汇总失败: {e}"),
                )
            })?;
            let ws_ev = wb.add_worksheet();
            sample_info_export_write::write_sheet_evaluations(
                ws_ev,
                &detail,
                &evals_by_record,
                &fmt,
            )
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("评价与回复明细失败: {e}"),
                )
            })?;
            let ws_sum = wb.add_worksheet();
            sample_info_export_write::write_sheet_eval_summary(ws_sum, &detail, &fmt).map_err(
                |e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("评价汇总失败: {e}"),
                    )
                },
            )?;
        }
        tx.commit().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("事务提交失败: {e}"),
            )
        })?;

        let mut xlsx_buf = Cursor::new(Vec::new());
        wb.save_to_writer(&mut xlsx_buf).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("保存Excel失败: {e}"),
            )
        })?;
        let xlsx_bytes = xlsx_buf.into_inner();

        let attachments_dir = crate::config::AppConfig::load().attachments_dir();
        let mut zip_buf = Cursor::new(Vec::new());
        let mut missing_notes: Vec<String> = Vec::new();
        {
            let mut zip = ZipWriter::new(&mut zip_buf);
            let deflate_opts =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            let store_opts =
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            zip.start_file("样品信息登记全量明细.xlsx", deflate_opts)
                .map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("写入ZIP失败: {e}"),
                    )
                })?;
            zip.write_all(&xlsx_bytes).map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("写入Excel失败: {e}"),
                )
            })?;

            let mut used_paths: HashSet<String> = HashSet::new();
            for row in &detail {
                let Some(items) = attachments_by_record.get(&row.id) else {
                    continue;
                };
                let Some(dir) = archive_dirs.get(&row.id) else {
                    continue;
                };
                for (fname, stored, _) in items {
                    let safe_fname = sanitize_zip_segment(fname, "attachment");
                    let mut entry_path = format!("{dir}/{safe_fname}");
                    if !used_paths.insert(entry_path.clone()) {
                        let mut suffix = 2usize;
                        let (stem, ext) = match safe_fname.rsplit_once('.') {
                            Some((s, e)) => (s, format!(".{e}")),
                            None => (safe_fname.as_str(), String::new()),
                        };
                        loop {
                            let candidate = format!("{dir}/{stem}_{suffix}{ext}");
                            if used_paths.insert(candidate.clone()) {
                                entry_path = candidate;
                                break;
                            }
                            suffix += 1;
                        }
                    }
                    let disk_path = attachments_dir.join(stored);
                    match std::fs::read(&disk_path) {
                        Ok(bytes) => {
                            let lower = safe_fname.to_ascii_lowercase();
                            let opts = if lower.ends_with(".pdf")
                                || lower.ends_with(".docx")
                                || lower.ends_with(".doc")
                            {
                                store_opts
                            } else {
                                deflate_opts
                            };
                            zip.start_file(&entry_path, opts).map_err(|e| {
                                (
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    format!("创建附件条目失败: {e}"),
                                )
                            })?;
                            zip.write_all(&bytes).map_err(|e| {
                                (
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    format!("写入附件数据失败: {e}"),
                                )
                            })?;
                        }
                        Err(_) => {
                            missing_notes.push(format!(
                                "#{} ({}) 缺失附件：{}（存储名：{}）",
                                row.seq_no, row.business_no, fname, stored
                            ));
                        }
                    }
                }
            }
            let eval_attachments_dir = attachments_dir.join("eval");
            for row in &detail {
                let Some(items) = eval_attachments_by_record.get(&row.id) else {
                    continue;
                };
                let Some(dir) = archive_dirs.get(&row.id) else {
                    continue;
                };
                for (fname, stored, _) in items {
                    let safe_fname = sanitize_zip_segment(fname, "eval_attachment");
                    let mut entry_path = format!("{dir}/评价附件/{safe_fname}");
                    if !used_paths.insert(entry_path.clone()) {
                        let mut suffix = 2usize;
                        let (stem, ext) = match safe_fname.rsplit_once('.') {
                            Some((s, e)) => (s, format!(".{e}")),
                            None => (safe_fname.as_str(), String::new()),
                        };
                        loop {
                            let candidate = format!("{dir}/评价附件/{stem}_{suffix}{ext}");
                            if used_paths.insert(candidate.clone()) {
                                entry_path = candidate;
                                break;
                            }
                            suffix += 1;
                        }
                    }
                    let disk_path = eval_attachments_dir.join(stored);
                    match std::fs::read(&disk_path) {
                        Ok(bytes) => {
                            let lower = safe_fname.to_ascii_lowercase();
                            let opts = if lower.ends_with(".pdf")
                                || lower.ends_with(".docx")
                                || lower.ends_with(".doc")
                                || lower.ends_with(".png")
                                || lower.ends_with(".jpg")
                                || lower.ends_with(".jpeg")
                                || lower.ends_with(".webp")
                            {
                                store_opts
                            } else {
                                deflate_opts
                            };
                            zip.start_file(&entry_path, opts).map_err(|e| {
                                (
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    format!("创建评价附件条目失败: {e}"),
                                )
                            })?;
                            zip.write_all(&bytes).map_err(|e| {
                                (
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    format!("写入评价附件数据失败: {e}"),
                                )
                            })?;
                        }
                        Err(_) => {
                            missing_notes.push(format!(
                                "#{} ({}) 缺失评价附件：{}（存储名：{}）",
                                row.seq_no, row.business_no, fname, stored
                            ));
                        }
                    }
                }
            }
            if !missing_notes.is_empty() {
                zip.start_file("缺失附件说明.txt", deflate_opts)
                    .map_err(|e| {
                        (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            format!("写入缺失说明失败: {e}"),
                        )
                    })?;
                zip.write_all(missing_notes.join("\n").as_bytes())
                    .map_err(|e| {
                        (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            format!("写入缺失说明失败: {e}"),
                        )
                    })?;
            }
            zip.finish().map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("完成ZIP失败: {e}"),
                )
            })?;
        }
        Ok((zip_buf.into_inner(), detail.len(), total_attachment_count))
    })();

    match build_result {
        Ok((data, record_count, att_count)) => {
            let desc = format!(
                "一键导出样品信息完整包（{} 条记录，{} 个附件），时间范围 {} ~ {}",
                record_count, att_count, start, end
            );
            crate::repo::audit_repo::log_actor(
                &pool,
                "export",
                "sample_info_records",
                None,
                ctx.user.id,
                &ctx.user.username,
                &desc,
                "sample_info",
            )
            .ok();
            let file_prefix = if q.export_mode.as_deref() == Some("evaluation_only") {
                "样品检测评价完整包"
            } else {
                "样品信息登记完整包"
            };
            let filename = format!(
                "{}_{}_{}.zip",
                file_prefix,
                start.chars().take(10).collect::<String>(),
                end.chars().take(10).collect::<String>()
            );
            let encoded_filename = format!(
                "attachment; filename*=UTF-8''{}",
                url_escape::encode_component(&filename)
            );
            Response::builder()
                .header(header::CONTENT_TYPE, "application/zip")
                .header(header::CONTENT_DISPOSITION, encoded_filename)
                .body(axum::body::Body::from(data))
                .unwrap()
        }
        Err((status, msg)) => {
            if status == StatusCode::INTERNAL_SERVER_ERROR {
                tracing::error!("样品信息完整包导出失败: {}", msg);
            }
            error_response(status, &msg)
        }
    }
}

fn error_response(status: StatusCode, message: &str) -> Response {
    let error_json = serde_json::json!({"code": status.as_u16(), "message": message});
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(axum::body::Body::from(error_json.to_string()))
        .unwrap()
}

#[cfg(test)]
mod permission_regression_tests {
    use super::*;
    use crate::repo::user_repo;
    use crate::service::auth_service;
    use calamine::Reader;

    #[tokio::test]
    async fn statistics_permission_uses_same_business_owner_scope_for_list_and_export() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute(
            "INSERT INTO roles(name,is_system) VALUES('statistics_only',0)",
            [],
        )
        .unwrap();
        let role = conn.last_insert_rowid();
        conn.execute("INSERT INTO role_permissions(role_id,permission_key) VALUES(?1,'stats:portal:sample-info')", [role]).unwrap();
        conn.execute("INSERT INTO users(username,password,is_admin,is_active) VALUES('statistics_viewer','hash',0,1)", []).unwrap();
        let viewer = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO user_roles(user_id,role_id) VALUES(?1,?2)",
            postgres_compat::params![viewer, role],
        )
        .unwrap();
        let admin = user_repo::find_by_username(&pool, "admin")
            .unwrap()
            .unwrap();
        for (seq, batch, creator, business) in [
            (1, "STAT_CREATED", viewer, admin.id),
            (2, "STAT_BUSINESS", admin.id, viewer),
            (3, "STAT_HIDDEN", admin.id, admin.id),
        ] {
            conn.execute("INSERT INTO sample_info_records(seq_no,batch_no,user_name,lab_name,project_name,submitted_at,detection_date,main_components,detection_type,type_key,created_by_user_id,business_user_id,ownership_status,business_no) VALUES(?1,?2,'sender','lab','project','2026-07-17T09:00:00','','','ICP','icp',?3,?4,'confirmed',?2)",postgres_compat::params![seq,batch,creator,business]).unwrap();
        }
        let user = user_repo::find_by_id(&pool, viewer).unwrap().unwrap();
        let ctx = authz_service::AuthContext {
            role_names: user.role_names.clone(),
            user: user.clone(),
        };
        let mut query = crate::models::sample_info::SampleInfoQuery::default();
        super::super::sample_info_handler::apply_statistics_scope(&pool, &ctx, &mut query).unwrap();
        let (records, count) = crate::repo::sample_info_repo::list(&pool, &query).unwrap();
        assert_eq!(count, 2);
        assert!(records.iter().any(|row| row.batch_no == "STAT_BUSINESS"));
        assert!(!records.iter().any(|row| row.batch_no == "STAT_HIDDEN"));
        let token = auth_service::create_login_response(&pool, user, false, None, None)
            .unwrap()
            .token;
        let mut headers = HeaderMap::new();
        headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
        drop(conn);
        let response = export_excel(
            State(pool),
            headers,
            Query(SampleInfoExportQuery {
                scope: Some("statistics".into()),
                start: Some("2026-07-17".into()),
                end: Some("2026-07-17".into()),
                type_key: None,
                status: None,
                division_id: None,
                ownership_basis: None,
                include_pending_ownership: None,
                ..Default::default()
            }),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), 16 * 1024 * 1024)
            .await
            .unwrap();
        let mut workbook: calamine::Xlsx<_> =
            calamine::open_workbook_from_rs(std::io::Cursor::new(bytes.to_vec())).unwrap();
        let sheet = workbook.worksheet_range("记录明细").unwrap();
        let text = sheet
            .rows()
            .flat_map(|row| row.iter().map(ToString::to_string))
            .collect::<Vec<_>>()
            .join("|");
        assert!(text.contains("STAT_CREATED"));
        assert!(text.contains("STAT_BUSINESS"));
        assert!(!text.contains("STAT_HIDDEN"));
    }

    #[tokio::test]
    async fn rd_view_all_does_not_expand_legacy_sample_export() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute(
            "INSERT INTO roles(name,is_system) VALUES('sample_export_boundary',0)",
            [],
        )
        .unwrap();
        let role = conn.last_insert_rowid();
        for permission in ["entry:sample-info", "records:rd:view-all"] {
            conn.execute(
                "INSERT INTO role_permissions(role_id,permission_key) VALUES(?1,?2)",
                postgres_compat::params![role, permission],
            )
            .unwrap();
        }
        conn.execute("INSERT INTO users(username,password,is_admin,is_active) VALUES('export_viewer','hash',0,1)", []).unwrap();
        let viewer = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO user_roles(user_id,role_id) VALUES(?1,?2)",
            postgres_compat::params![viewer, role],
        )
        .unwrap();
        let admin = user_repo::find_by_username(&pool, "admin")
            .unwrap()
            .unwrap();
        for (seq, batch, creator, business) in [
            (1, "VISIBLE_CREATED", viewer, admin.id),
            (2, "VISIBLE_BUSINESS", admin.id, viewer),
            (3, "HIDDEN_OTHER", admin.id, admin.id),
        ] {
            conn.execute("INSERT INTO sample_info_records(seq_no,batch_no,user_name,lab_name,project_name,submitted_at,detection_date,main_components,detection_type,type_key,created_by_user_id,business_user_id,ownership_status,business_no) VALUES(?1,?2,'sender','lab','project','2026-07-17T09:00:00','','','ICP','icp',?3,?4,'confirmed',?2)",postgres_compat::params![seq,batch,creator,business]).unwrap();
        }
        let user = user_repo::find_by_id(&pool, viewer).unwrap().unwrap();
        let token = auth_service::create_login_response(&pool, user, false, None, None)
            .unwrap()
            .token;
        let mut headers = HeaderMap::new();
        headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
        drop(conn);
        let response = export_excel(
            State(pool),
            headers,
            Query(SampleInfoExportQuery {
                scope: None,
                start: Some("2026-07-17".into()),
                end: Some("2026-07-17".into()),
                type_key: Some("icp".into()),
                status: None,
                division_id: None,
                ownership_basis: None,
                include_pending_ownership: None,
                ..Default::default()
            }),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), 16 * 1024 * 1024)
            .await
            .unwrap();
        let mut workbook: calamine::Xlsx<_> =
            calamine::open_workbook_from_rs(std::io::Cursor::new(bytes.to_vec())).unwrap();
        let sheet = workbook.worksheet_range("记录明细").unwrap();
        let text = sheet
            .rows()
            .flat_map(|row| row.iter().map(ToString::to_string))
            .collect::<Vec<_>>()
            .join("|");
        assert!(text.contains("VISIBLE_CREATED"));
        assert!(text.contains("VISIBLE_BUSINESS"));
        assert!(!text.contains("HIDDEN_OTHER"));
    }
}
