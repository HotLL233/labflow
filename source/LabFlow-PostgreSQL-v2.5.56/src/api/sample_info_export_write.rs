use super::export_write::Fmt;
use super::sample_info_export_data::*;
use crate::error::{AppError, Result};
use crate::models::sample_info::SampleInfoEvaluation;
use crate::models::sample_info_column::SampleInfoColumn;
/// 样品信息登记导出 — Excel 写入层（独立模块，复用 export_write::Fmt 样式）
/// 根据列配置动态生成表头和数据行
use rust_xlsxwriter::*;
use std::borrow::Cow;
use std::collections::HashMap;

fn format_seq_value(row: &SampleInfoExportRow) -> String {
    if !row.display_seq.trim().is_empty() {
        row.display_seq.clone()
    } else {
        row.seq_no.to_string()
    }
}

fn format_eval_status(row: &SampleInfoExportRow) -> String {
    if !row.evaluation_enabled || row.status != "已检测" {
        "-".to_string()
    } else if row.eval_status.trim().is_empty() {
        "待评价".to_string()
    } else {
        row.eval_status.clone()
    }
}

fn format_eval_history(entries: &[SampleInfoEvaluation]) -> String {
    entries
        .iter()
        .map(|item| {
            let tag = if item.entry_type == "reply" {
                "回复".to_string()
            } else if item.eval_result.is_empty() {
                "评价".to_string()
            } else {
                format!("评价:{}", item.eval_result)
            };
            let att_suffix = if item.attachments.is_empty() {
                String::new()
            } else {
                let names = item
                    .attachments
                    .iter()
                    .map(|a| a.file_name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ");
                format!(" [附件: {names}]")
            };
            if item.content.is_empty() {
                format!(
                    "[{}] {}·{} [{}]{}",
                    item.created_at, item.author_role, item.author_name, tag, att_suffix
                )
            } else {
                format!(
                    "[{}] {}·{} [{}]: {}{}",
                    item.created_at,
                    item.author_role,
                    item.author_name,
                    tag,
                    item.content,
                    att_suffix
                )
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn detail_columns(columns: &[SampleInfoColumn]) -> Vec<(&str, Cow<'_, str>, f64)> {
    let mut output = Vec::new();
    output.push(("business_no", Cow::Borrowed("业务编号"), 22.0));
    for column in columns.iter().filter(|column| column.show_in_export) {
        output.push((
            column.field_key.as_str(),
            Cow::Borrowed(column.label.as_str()),
            (column.width as f64).max(8.0) / 10.0,
        ));
        let employee_key = match column.field_key.as_str() {
            "user_name" => "sender_employee_no",
            "sampled_by" => "sampler_employee_no",
            "detected_by" => "detected_by_employee_no",
            "returned_by" => "returned_by_employee_no",
            _ => continue,
        };
        output.push((
            employee_key,
            Cow::Owned(format!("{}工号", column.label)),
            16.0,
        ));
    }
    let existing_keys: std::collections::HashSet<&str> =
        output.iter().map(|(key, _, _)| *key).collect();
    let has_quantity = existing_keys.contains("quantity");
    let has_division =
        existing_keys.contains("division_name") || existing_keys.contains("division_id");
    let has_return_reason = existing_keys.contains("return_reason");
    let has_void_reason = existing_keys.contains("void_reason");
    let has_attachment_files = existing_keys.contains("attachment_files");
    if !has_quantity {
        output.push(("quantity", Cow::Borrowed("送样数量"), 10.0));
    }
    if !has_division {
        output.push(("division_name", Cow::Borrowed("所属部门"), 16.0));
    }
    if !has_return_reason {
        output.push(("return_reason", Cow::Borrowed("退回原因"), 24.0));
    }
    if !has_void_reason {
        output.push(("void_reason", Cow::Borrowed("作废原因"), 24.0));
    }
    if !has_attachment_files {
        output.push(("attachment_files", Cow::Borrowed("附件清单"), 28.0));
    }
    if !existing_keys.contains("eval_status") {
        output.push(("eval_status", Cow::Borrowed("最新检测评价"), 14.0));
    }
    output.push(("eval_reason", Cow::Borrowed("最新原因分析"), 28.0));
    output.push(("evaluated_by", Cow::Borrowed("最新评价人"), 14.0));
    output.push(("evaluated_at", Cow::Borrowed("最新评价时间"), 20.0));
    output.push(("eval_count", Cow::Borrowed("评价条数"), 10.0));
    output.push(("reply_count", Cow::Borrowed("回复条数"), 10.0));
    output.push(("__eval_history", Cow::Borrowed("全部评价与回复明细"), 46.0));
    output.push(("submitted_account", Cow::Borrowed("提交账号"), 16.0));
    output.push((
        "submitted_account_employee_no",
        Cow::Borrowed("提交账号工号"),
        16.0,
    ));
    output
}

/// Sheet 1: 全部记录明细（动态列配置）
pub fn write_sheet_detail(
    ws: &mut Worksheet,
    rows: &[SampleInfoExportRow],
    columns: &[(&str, Cow<'_, str>, f64)],
    evals_by_record: &HashMap<i64, Vec<SampleInfoEvaluation>>,
    fmt: &Fmt,
) -> Result<()> {
    ws.set_name("记录明细")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ws.set_tab_color(Color::RGB(0x2E7D32));

    for (i, (_, label, width)) in columns.iter().enumerate() {
        ws.set_column_width(i as u16, *width)?;
        ws.set_column_format(i as u16, &fmt.fd)?;
        ws.write_with_format(0u32, i as u16, label.as_ref(), &fmt.fh)?;
    }

    let mut r = 1u32;
    let has_custom_key = columns.iter().any(|(key, _, _)| {
        !matches!(
            *key,
            "seq_no"
                | "batch_no"
                | "user_name"
                | "sender_employee_no"
                | "submitted_account"
                | "submitted_account_employee_no"
                | "sampler_employee_no"
                | "detected_by_employee_no"
                | "returned_by_employee_no"
                | "lab_name"
                | "project_name"
                | "submitted_at"
                | "detection_date"
                | "sampled_by"
                | "sampled_at"
                | "detected_by"
                | "detection_type"
                | "status"
                | "main_components"
                | "notes"
        )
    });
    for row in rows {
        // Parse extra_fields once per row instead of once per custom column.
        let parsed_extra = if has_custom_key {
            row.extra_fields
                .as_deref()
                .and_then(|ef| serde_json::from_str::<serde_json::Value>(ef).ok())
        } else {
            None
        };
        for (i, (key, _, _)) in columns.iter().enumerate() {
            let val = if *key == "__eval_history" {
                evals_by_record
                    .get(&row.id)
                    .map(|entries| format_eval_history(entries))
                    .unwrap_or_default()
            } else {
                get_field_value(row, key, parsed_extra.as_ref())
            };
            ws.write_with_format(r, i as u16, &val, &fmt.fd)?;
        }
        r += 1;
    }
    Ok(())
}

/// 从 export row 中提取字段值（预置字段 + extra_fields 中的自定义字段）
fn get_field_value(
    row: &SampleInfoExportRow,
    field_key: &str,
    parsed_extra: Option<&serde_json::Value>,
) -> String {
    match field_key {
        "business_no" => row.business_no.clone(),
        "source_business_no" => row.source_business_no.clone(),
        "seq_no" => format_seq_value(row),
        "eval_status" => format_eval_status(row),
        "eval_reason" => row.eval_reason.clone(),
        "evaluated_by" => row.evaluated_by.clone(),
        "evaluated_at" => row.evaluated_at.clone(),
        "eval_count" => row.eval_count.to_string(),
        "reply_count" => row.reply_count.to_string(),
        "batch_no" => row.batch_no.clone(),
        "user_name" => row.user_name.clone(),
        "sender_employee_no" => row.sender_employee_no.clone(),
        "submitted_account" => row.submitted_by_name.clone(),
        "submitted_account_employee_no" => row.created_by_employee_no.clone(),
        "sampler_employee_no" | "detected_by_employee_no" | "returned_by_employee_no" => {
            String::new()
        }
        "lab_name" => row.lab_name.clone(),
        "project_name" => row.project_name.clone(),
        "submitted_at" => row.submitted_at.clone(),
        "detection_date" => row.detection_date.clone(),
        "sampled_by" => row.sampled_by.clone(),
        "sampled_at" => row.sampled_at.clone(),
        "detected_by" => row.detected_by.clone(),
        "detection_type" => row.detection_type.clone(),
        "status" => row.status.clone(),
        "main_components" => row.main_components.clone(),
        "notes" => row.notes.clone(),
        "quantity" => row.quantity.to_string(),
        "division_id" | "division_name" => row.division_name.clone(),
        "return_reason" => row.return_reason.clone(),
        "returned_by" => row.returned_by.clone(),
        "returned_at" => row.returned_at.clone(),
        "return_confirmed_by" => row.return_confirmed_by.clone(),
        "return_confirmed_at" => row.return_confirmed_at.clone(),
        "voided_at" => row.voided_at.clone(),
        "voided_by" => row.voided_by.clone(),
        "void_reason" => row.void_reason.clone(),
        "attachment_count" => row.attachment_count.to_string(),
        "attachment_files" => row.attachment_names.clone(),
        _ => {
            if let Some(v) = parsed_extra.and_then(|val| val.get(field_key)) {
                return match v {
                    serde_json::Value::String(s) => s.clone(),
                    serde_json::Value::Number(n) => n.to_string(),
                    serde_json::Value::Bool(b) => b.to_string(),
                    serde_json::Value::Null => String::new(),
                    other => other.to_string(),
                };
            }
            String::new()
        }
    }
}

/// 完整归档明细 Sheet：导出全部启用列 + 全部系统元数据 + 全部自定义字段 + 附件归档路径
pub fn write_sheet_archive_detail(
    ws: &mut Worksheet,
    rows: &[SampleInfoExportRow],
    all_columns: &[SampleInfoColumn],
    archive_dirs_by_id: &HashMap<i64, String>,
    evals_by_record: &HashMap<i64, Vec<SampleInfoEvaluation>>,
    fmt: &Fmt,
) -> Result<()> {
    ws.set_name("全量记录明细")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ws.set_tab_color(Color::RGB(0x1565C0));

    let mut cols: Vec<(String, String, f64)> = vec![
        ("business_no".into(), "业务编号".into(), 22.0),
        ("source_business_no".into(), "来源退回编号".into(), 22.0),
        ("seq_no".into(), "序号".into(), 10.0),
        ("status".into(), "状态".into(), 14.0),
        ("batch_no".into(), "批号".into(), 18.0),
        ("user_name".into(), "送样人".into(), 14.0),
        ("sender_employee_no".into(), "送样人工号".into(), 14.0),
        ("submitted_account".into(), "提交账号".into(), 14.0),
        (
            "submitted_account_employee_no".into(),
            "提交账号工号".into(),
            14.0,
        ),
        ("division_name".into(), "所属部门".into(), 16.0),
        ("lab_name".into(), "实验室/车间".into(), 18.0),
        ("project_name".into(), "所属项目".into(), 18.0),
        ("detection_type".into(), "检测类型".into(), 16.0),
        ("quantity".into(), "送样数量".into(), 10.0),
        ("main_components".into(), "主要成分".into(), 22.0),
        ("notes".into(), "备注/注意事项".into(), 24.0),
        ("submitted_at".into(), "送样时间".into(), 20.0),
        ("sampled_by".into(), "取样人".into(), 14.0),
        ("sampled_at".into(), "取样时间".into(), 20.0),
        ("detected_by".into(), "检测人".into(), 14.0),
        ("detection_date".into(), "检测时间".into(), 20.0),
        ("returned_by".into(), "退回人".into(), 14.0),
        ("returned_at".into(), "退回时间".into(), 20.0),
        ("return_reason".into(), "退回原因".into(), 24.0),
        ("return_confirmed_by".into(), "确认退回人".into(), 14.0),
        ("return_confirmed_at".into(), "确认退回时间".into(), 20.0),
        ("voided_by".into(), "作废人".into(), 14.0),
        ("voided_at".into(), "作废时间".into(), 20.0),
        ("void_reason".into(), "作废原因".into(), 24.0),
        ("attachment_count".into(), "附件数量".into(), 10.0),
        ("attachment_files".into(), "附件清单".into(), 32.0),
        ("__archive_dir".into(), "附件归档目录".into(), 34.0),
        ("eval_status".into(), "最新检测评价".into(), 14.0),
        ("eval_reason".into(), "最新原因分析".into(), 28.0),
        ("evaluated_by".into(), "最新评价人".into(), 14.0),
        ("evaluated_at".into(), "最新评价时间".into(), 20.0),
        ("eval_count".into(), "评价条数".into(), 10.0),
        ("reply_count".into(), "回复条数".into(), 10.0),
        ("__eval_history".into(), "全部评价与回复明细".into(), 46.0),
    ];
    let existing: std::collections::HashSet<String> =
        cols.iter().map(|(k, _, _)| k.clone()).collect();
    let mut seen_extra = std::collections::HashSet::new();
    for column in all_columns {
        if !column.is_active || column.is_predefined || column.data_type == "attachment" {
            continue;
        }
        if !existing.contains(&column.field_key) && seen_extra.insert(column.field_key.clone()) {
            cols.push((
                column.field_key.clone(),
                column.label.clone(),
                (column.width as f64).max(12.0) / 10.0,
            ));
        }
    }
    // Capture any orphan extra_fields keys present on rows so nothing is lost.
    for row in rows {
        if let Some(raw) = row.extra_fields.as_deref() {
            if let Ok(serde_json::Value::Object(map)) =
                serde_json::from_str::<serde_json::Value>(raw)
            {
                for key in map.keys() {
                    if !existing.contains(key) && seen_extra.insert(key.clone()) {
                        cols.push((key.clone(), key.clone(), 18.0));
                    }
                }
            }
        }
    }

    for (i, (_, label, width)) in cols.iter().enumerate() {
        ws.set_column_width(i as u16, *width)?;
        ws.set_column_format(i as u16, &fmt.fd)?;
        ws.write_with_format(0u32, i as u16, label.as_str(), &fmt.fh)?;
    }

    for (idx, row) in rows.iter().enumerate() {
        let r = idx as u32 + 1;
        let parsed_extra = row
            .extra_fields
            .as_deref()
            .and_then(|ef| serde_json::from_str::<serde_json::Value>(ef).ok());
        for (i, (key, _, _)) in cols.iter().enumerate() {
            let val = if key == "__archive_dir" {
                archive_dirs_by_id.get(&row.id).cloned().unwrap_or_default()
            } else if key == "__eval_history" {
                evals_by_record
                    .get(&row.id)
                    .map(|entries| format_eval_history(entries))
                    .unwrap_or_default()
            } else {
                get_field_value(row, key, parsed_extra.as_ref())
            };
            ws.write_with_format(r, i as u16, &val, &fmt.fd)?;
        }
    }
    Ok(())
}

/// 通用：写「名称-数量」型汇总 Sheet
fn write_name_count(
    ws: &mut Worksheet,
    title: &str,
    tab_color: u32,
    col_name: &str,
    rows: &[NameCountRow],
    fmt: &Fmt,
) -> Result<()> {
    ws.set_name(title)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ws.set_tab_color(Color::RGB(tab_color));
    ws.set_column_width(0, 24.0)?;
    ws.set_column_width(1, 12.0)?;
    ws.set_column_format(0, &fmt.fd)?;
    ws.set_column_format(1, &fmt.fd)?;
    ws.write_with_format(0u32, 0, col_name, &fmt.fh)?;
    ws.write_with_format(0u32, 1, "数量", &fmt.fh)?;
    let mut r = 1u32;
    for row in rows {
        ws.write_with_format(r, 0, row.name.as_str(), &fmt.fd)?;
        ws.write_with_format(r, 1, row.count as f64, &fmt.fd)?;
        r += 1;
    }
    Ok(())
}

/// Sheet 2: 按状态
pub fn write_sheet_by_status(ws: &mut Worksheet, rows: &[NameCountRow], fmt: &Fmt) -> Result<()> {
    write_name_count(ws, "按状态", 0xE65100, "状态", rows, fmt)
}

/// Sheet 3: 按检测类型
pub fn write_sheet_by_type(ws: &mut Worksheet, rows: &[TypeCountRow], fmt: &Fmt) -> Result<()> {
    ws.set_name("按检测类型")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ws.set_tab_color(Color::RGB(0x6A1B9A));
    ws.set_column_width(0, 24.0)?;
    ws.set_column_width(1, 18.0)?;
    ws.set_column_width(2, 12.0)?;
    ws.set_column_format(0, &fmt.fd)?;
    ws.set_column_format(1, &fmt.fd)?;
    ws.set_column_format(2, &fmt.fd)?;
    ws.write_with_format(0u32, 0, "检测类型", &fmt.fh)?;
    ws.write_with_format(0u32, 1, "类型标识", &fmt.fh)?;
    ws.write_with_format(0u32, 2, "数量", &fmt.fh)?;
    let mut r = 1u32;
    for row in rows {
        ws.write_with_format(r, 0, row.label.as_str(), &fmt.fd)?;
        ws.write_with_format(r, 1, row.type_key.as_str(), &fmt.fd)?;
        ws.write_with_format(r, 2, row.count as f64, &fmt.fd)?;
        r += 1;
    }
    Ok(())
}

/// Sheet 4: 按实验室
pub fn write_sheet_by_lab(ws: &mut Worksheet, rows: &[NameCountRow], fmt: &Fmt) -> Result<()> {
    write_name_count(ws, "按实验室", 0x0277BD, "实验室/车间", rows, fmt)
}

/// Sheet 5: 按项目
pub fn write_sheet_by_project(ws: &mut Worksheet, rows: &[NameCountRow], fmt: &Fmt) -> Result<()> {
    write_name_count(ws, "按项目", 0x00897B, "所属项目", rows, fmt)
}

/// Sheet 6: 按送样人
pub fn write_sheet_by_user(ws: &mut Worksheet, rows: &[PersonCountRow], fmt: &Fmt) -> Result<()> {
    ws.set_name("按送样人")?;
    ws.set_tab_color(Color::RGB(0x558B2F));
    for (index, (label, width)) in [("提交账号", 24.0), ("工号", 16.0), ("数量", 12.0)]
        .into_iter()
        .enumerate()
    {
        ws.set_column_width(index as u16, width)?;
        ws.write_with_format(0, index as u16, label, &fmt.fh)?;
    }
    for (index, row) in rows.iter().enumerate() {
        let excel_row = index as u32 + 1;
        ws.write_with_format(excel_row, 0, &row.name, &fmt.fd)?;
        ws.write_with_format(excel_row, 1, &row.employee_no, &fmt.fd)?;
        ws.write_with_format(excel_row, 2, row.count as f64, &fmt.fd)?;
    }
    Ok(())
}

/// Sheet 7: 按月份
pub fn write_sheet_by_month(ws: &mut Worksheet, rows: &[MonthCountRow], fmt: &Fmt) -> Result<()> {
    ws.set_name("按月份")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ws.set_tab_color(Color::RGB(0x5E35B1));
    ws.set_column_width(0, 16.0)?;
    ws.set_column_width(1, 12.0)?;
    ws.set_column_format(0, &fmt.fd)?;
    ws.set_column_format(1, &fmt.fd)?;
    ws.write_with_format(0u32, 0, "月份", &fmt.fh)?;
    ws.write_with_format(0u32, 1, "数量", &fmt.fh)?;
    let mut r = 1u32;
    for row in rows {
        ws.write_with_format(r, 0, row.month.as_str(), &fmt.fd)?;
        ws.write_with_format(r, 1, row.count as f64, &fmt.fd)?;
        r += 1;
    }
    Ok(())
}

/// 评价记录总表（仅检测评价导出模式首页）
pub fn write_sheet_eval_records(
    ws: &mut Worksheet,
    rows: &[SampleInfoExportRow],
    evals_by_record: &HashMap<i64, Vec<SampleInfoEvaluation>>,
    fmt: &Fmt,
) -> Result<()> {
    ws.set_name("评价记录总表")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ws.set_tab_color(Color::RGB(0x2E7D32));
    let headers = [
        ("序号", 13.0),
        ("业务编号", 22.0),
        ("检测类型", 14.0),
        ("状态", 12.0),
        ("批号", 18.0),
        ("实验室/车间", 16.0),
        ("所属项目", 16.0),
        ("送样人", 12.0),
        ("送样时间", 20.0),
        ("完成时间", 20.0),
        ("最新检测评价", 14.0),
        ("最新原因分析", 28.0),
        ("最新评价人", 14.0),
        ("最新评价时间", 20.0),
        ("评价条数", 10.0),
        ("回复条数", 10.0),
        ("全部评价与回复明细", 48.0),
    ];
    for (i, (label, width)) in headers.iter().enumerate() {
        ws.set_column_width(i as u16, *width)?;
        ws.set_column_format(i as u16, &fmt.fd)?;
        ws.write_with_format(0u32, i as u16, *label, &fmt.fh)?;
    }
    for (idx, row) in rows.iter().enumerate() {
        let r = idx as u32 + 1;
        let history = evals_by_record
            .get(&row.id)
            .map(|entries| format_eval_history(entries))
            .unwrap_or_default();
        let vals = [
            format_seq_value(row),
            row.business_no.clone(),
            row.detection_type.clone(),
            row.status.clone(),
            row.batch_no.clone(),
            row.lab_name.clone(),
            row.project_name.clone(),
            row.user_name.clone(),
            row.submitted_at.clone(),
            row.detection_date.clone(),
            format_eval_status(row),
            row.eval_reason.clone(),
            row.evaluated_by.clone(),
            row.evaluated_at.clone(),
            row.eval_count.to_string(),
            row.reply_count.to_string(),
            history,
        ];
        for (c, v) in vals.iter().enumerate() {
            ws.write_with_format(r, c as u16, v, &fmt.fd)?;
        }
    }
    Ok(())
}

/// 检测评价与回复明细（每条评价/回复一行）
pub fn write_sheet_evaluations(
    ws: &mut Worksheet,
    rows: &[SampleInfoExportRow],
    evals_by_record: &HashMap<i64, Vec<SampleInfoEvaluation>>,
    fmt: &Fmt,
) -> Result<()> {
    ws.set_name("检测评价与回复明细")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ws.set_tab_color(Color::RGB(0x00897B));
    let headers = [
        ("序号", 13.0),
        ("业务编号", 22.0),
        ("检测类型", 14.0),
        ("批号", 18.0),
        ("实验室/车间", 16.0),
        ("所属项目", 16.0),
        ("送样人", 12.0),
        ("条目类型", 12.0),
        ("评价结果", 12.0),
        ("原因分析/回复内容", 42.0),
        ("评价附件", 28.0),
        ("填写人", 14.0),
        ("填写角色", 12.0),
        ("登录账号", 14.0),
        ("填写时间", 20.0),
    ];
    for (i, (label, width)) in headers.iter().enumerate() {
        ws.set_column_width(i as u16, *width)?;
        ws.set_column_format(i as u16, &fmt.fd)?;
        ws.write_with_format(0u32, i as u16, *label, &fmt.fh)?;
    }
    let mut r = 1u32;
    for row in rows {
        let Some(entries) = evals_by_record.get(&row.id) else {
            continue;
        };
        let seq = format_seq_value(row);
        for item in entries {
            let entry_label = if item.entry_type == "reply" {
                "分析回复"
            } else {
                "检测评价"
            };
            let att_names = item
                .attachments
                .iter()
                .map(|a| a.file_name.as_str())
                .collect::<Vec<_>>()
                .join("；");
            let vals = [
                seq.as_str(),
                row.business_no.as_str(),
                row.detection_type.as_str(),
                row.batch_no.as_str(),
                row.lab_name.as_str(),
                row.project_name.as_str(),
                row.user_name.as_str(),
                entry_label,
                item.eval_result.as_str(),
                item.content.as_str(),
                att_names.as_str(),
                item.author_name.as_str(),
                item.author_role.as_str(),
                item.author_account.as_str(),
                item.created_at.as_str(),
            ];
            for (c, v) in vals.iter().enumerate() {
                ws.write_with_format(r, c as u16, *v, &fmt.fd)?;
            }
            r += 1;
        }
    }
    Ok(())
}

/// 评价汇总 Sheet（总计 + 按检测类型）
pub fn write_sheet_eval_summary(
    ws: &mut Worksheet,
    rows: &[SampleInfoExportRow],
    fmt: &Fmt,
) -> Result<()> {
    ws.set_name("评价汇总")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ws.set_tab_color(Color::RGB(0xD84315));
    let headers = [
        ("检测类型", 18.0),
        ("可评价已完成数", 15.0),
        ("已评价数", 12.0),
        ("评价率", 12.0),
        ("有效数", 10.0),
        ("有效率", 12.0),
        ("无效数", 10.0),
        ("待评价数", 12.0),
    ];
    for (i, (label, width)) in headers.iter().enumerate() {
        ws.set_column_width(i as u16, *width)?;
        ws.set_column_format(i as u16, &fmt.fd)?;
        ws.write_with_format(0u32, i as u16, *label, &fmt.fh)?;
    }

    #[derive(Default)]
    struct Bucket {
        eligible: i64,
        evaluated: i64,
        valid: i64,
        invalid: i64,
    }
    let mut total = Bucket::default();
    let mut by_type: std::collections::BTreeMap<String, Bucket> = std::collections::BTreeMap::new();
    for row in rows {
        if !row.evaluation_enabled || row.status != "已检测" {
            continue;
        }
        let b = by_type.entry(row.detection_type.clone()).or_default();
        b.eligible += 1;
        total.eligible += 1;
        if row.eval_status == "有效" {
            b.evaluated += 1;
            b.valid += 1;
            total.evaluated += 1;
            total.valid += 1;
        } else if row.eval_status == "无效" {
            b.evaluated += 1;
            b.invalid += 1;
            total.evaluated += 1;
            total.invalid += 1;
        }
    }
    let pct = |num: i64, den: i64| -> String {
        if den <= 0 {
            "-".into()
        } else {
            format!("{:.1}%", (num as f64 / den as f64) * 100.0)
        }
    };
    let write_row = |ws: &mut Worksheet, r: u32, label: &str, b: &Bucket| -> Result<()> {
        let pending = (b.eligible - b.evaluated).max(0);
        ws.write_with_format(r, 0, label, &fmt.fd)?;
        ws.write_with_format(r, 1, b.eligible as f64, &fmt.fd)?;
        ws.write_with_format(r, 2, b.evaluated as f64, &fmt.fd)?;
        ws.write_with_format(r, 3, &pct(b.evaluated, b.eligible), &fmt.fd)?;
        ws.write_with_format(r, 4, b.valid as f64, &fmt.fd)?;
        ws.write_with_format(r, 5, &pct(b.valid, b.evaluated), &fmt.fd)?;
        ws.write_with_format(r, 6, b.invalid as f64, &fmt.fd)?;
        ws.write_with_format(r, 7, pending as f64, &fmt.fd)?;
        Ok(())
    };
    write_row(ws, 1, "全部可评价类型", &total)?;
    let mut r = 2u32;
    for (label, bucket) in &by_type {
        write_row(ws, r, label, bucket)?;
        r += 1;
    }
    Ok(())
}
