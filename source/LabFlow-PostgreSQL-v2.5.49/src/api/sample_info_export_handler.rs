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

        let need_detail = template_sheet_enabled(&template, "detail");
        let need_status = template_sheet_enabled(&template, "by_status");
        let need_type = template_sheet_enabled(&template, "by_type");
        let need_lab = template_sheet_enabled(&template, "by_lab");
        let need_project = template_sheet_enabled(&template, "by_project");
        let need_user = template_sheet_enabled(&template, "by_user");
        let need_month = template_sheet_enabled(&template, "by_month");
        let detail = if need_detail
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
        if need_detail {
            let detail_columns = sample_info_export_write::detail_columns(&columns);
            let detail_keys = detail_columns
                .iter()
                .map(|(key, _, _)| *key)
                .collect::<Vec<_>>();
            let ws1 = wb.add_worksheet();
            sample_info_export_write::write_sheet_detail(ws1, &detail, &detail_columns, &fmt)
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
            let filename = format!(
                "样品信息登记_{}_{}.xlsx",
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
