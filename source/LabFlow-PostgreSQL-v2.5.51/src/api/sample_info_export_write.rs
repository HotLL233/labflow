use super::export_write::Fmt;
use super::sample_info_export_data::*;
use crate::error::{AppError, Result};
use crate::models::sample_info_column::SampleInfoColumn;
/// 样品信息登记导出 — Excel 写入层（独立模块，复用 export_write::Fmt 样式）
/// 根据列配置动态生成表头和数据行
use rust_xlsxwriter::*;
use std::borrow::Cow;

pub fn detail_columns(columns: &[SampleInfoColumn]) -> Vec<(&str, Cow<'_, str>, f64)> {
    let mut output = Vec::new();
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
            let val = get_field_value(row, key, parsed_extra.as_ref());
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
        "seq_no" => row.seq_no.to_string(),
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
