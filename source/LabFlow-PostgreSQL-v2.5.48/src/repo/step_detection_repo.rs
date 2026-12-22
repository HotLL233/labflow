use crate::error::{AppError, Result};
use crate::service::step_workload::{self, StepEntry};
use postgres_compat::Connection;
use postgres_compat::OptionalExtension;
use std::collections::HashMap;

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct NewQuantityGroup {
    pub name: String,
    pub quantity: i32,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct StepSelection {
    pub template_id: i64,
    #[serde(default)]
    pub template_ids: Vec<i64>,
    #[serde(default)]
    pub detection_id: Option<i64>,
    #[serde(default)]
    pub detection_quantity: Option<i32>,
    #[serde(default)]
    pub group_id: Option<i64>,
    #[serde(default)]
    pub groups: Option<Vec<NewQuantityGroup>>,
    #[serde(default)]
    pub group_index: Option<usize>,
    #[serde(default)]
    pub rework: bool,
    #[serde(default)]
    pub extra_charge: bool,
    pub quick: Option<QuickSelection>,
    pub submission_id: Option<String>,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct QuickSelection {
    revision: Option<i64>,
    config_revision: Option<i64>,
    treatment_index: Option<usize>,
    same_samples: bool,
}

pub(crate) struct PreparedStep {
    pub detection_id: i64,
    pub group_id: i64,
    pub step_id: i64,
    pub coefficient: f64,
    pub multiplier: f64,
    pub rework: bool,
    pub extra_charge: bool,
    pub sample_start: Option<i32>,
}

fn group_billing(conn: &Connection, group_id: i64) -> Result<(f64, bool)> {
    Ok(conn.query_row(
        "SELECT COALESCE(g.billing_multiplier,d.multiplier),EXISTS(
            SELECT 1 FROM labflow_step_group_entries e
            WHERE e.group_id=g.id AND e.deleted_at IS NULL AND NOT e.rework)
         FROM detection_quantity_groups g JOIN step_detections d ON d.id=g.detection_id WHERE g.id=?1",
        [group_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?)
}

pub(crate) fn preview(
    conn: &Connection,
    kind: &str,
    source: i64,
    method: Option<i64>,
) -> Result<Option<serde_json::Value>> {
    let detection = conn.query_row(
        "SELECT id,method_id,multiplier,ordered,project_id,group_id,quantity,revision,unit_price,treatments::TEXT FROM step_detections WHERE NOT superseded AND ((source_type=?1 AND source_record_id=?2) OR (?1='manual' AND id=?2 AND source_type IS NULL))",
        postgres_compat::params![kind,source], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,f64>(2)?,row.get::<_,bool>(3)?,row.get::<_,Option<i64>>(4)?,row.get::<_,Option<i64>>(5)?,row.get::<_,i32>(6)?,row.get::<_,i64>(7)?,row.get::<_,f64>(8)?,row.get::<_,Option<String>>(9)?)),
    ).optional()?;
    if let Some((
        id,
        frozen_method,
        multiplier,
        ordered,
        project_id,
        group_id,
        quantity,
        revision,
        unit_price,
        treatments,
    )) = detection
    {
        let steps = conn.prepare("SELECT template_id,name_snapshot,coefficient_snapshot FROM detection_steps WHERE detection_id=?1 ORDER BY sort_order,id")?
            .query_map([id], |row| Ok(serde_json::json!({"id":row.get::<_,i64>(0)?,"name":row.get::<_,String>(1)?,"coefficient":row.get::<_,f64>(2)?})))?
            .collect::<postgres_compat::Result<Vec<_>>>()?;
        let groups = conn.prepare("SELECT id,name,quantity,sample_start,treatment_index FROM detection_quantity_groups WHERE detection_id=?1 ORDER BY sample_start,id")?
            .query_map([id], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,String>(1)?,row.get::<_,i32>(2)?,row.get::<_,Option<i32>>(3)?,row.get::<_,Option<i32>>(4)?)))?
            .collect::<postgres_compat::Result<Vec<_>>>()?;
        let mut allocated = 0_i64;
        let mut completed = 0_i64;
        let mut group_values = Vec::with_capacity(groups.len());
        for (group_id, name, quantity, sample_start, treatment_index) in groups {
            let (billing_multiplier, multiplier_locked) = group_billing(conn, group_id)?;
            let progress = conn.prepare("SELECT template_id,quantity FROM labflow_step_group_progress WHERE group_id=?1 ORDER BY sort_order,step_id")?
                .query_map([group_id], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?)))?
                .collect::<postgres_compat::Result<Vec<_>>>()?;
            allocated += i64::from(quantity);
            let group_completed = progress.iter().map(|item| item.1).min().unwrap_or(0);
            completed += group_completed;
            let progress: Vec<_> = progress.into_iter().map(|(step_id,quantity)| serde_json::json!({"step_id":step_id,"quantity":quantity})).collect();
            group_values.push(serde_json::json!({"id":group_id,"name":name,"quantity":quantity,"sample_start":sample_start,"treatment_index":treatment_index,"completed_quantity":group_completed,"multiplier":if multiplier_locked {Some(billing_multiplier)} else {None},"progress":progress}));
        }
        let quick = treatments.is_some();
        let treatments: Vec<crate::repo::step_config_repo::Treatment> =
            serde_json::from_str(treatments.as_deref().unwrap_or("[]"))
                .map_err(|e| AppError::Internal(e.to_string()))?;
        return Ok(Some(
            serde_json::json!({"started":true,"detection_id":id,"revision":revision,"quantity":quantity,"unit_price":unit_price,"method_id":frozen_method,"project_id":project_id,"group_id":group_id,"multiplier":multiplier,"ordered":ordered,"steps":steps,"groups":group_values,"quick":quick,"treatments":treatments,"completed_quantity":completed,"unallocated_quantity":(i64::from(quantity)-allocated).max(0)}),
        ));
    }
    let Some(method_id) = method else {
        return Ok(None);
    };
    let config = crate::repo::step_config_repo::get(conn, method_id)?;
    let steps: Vec<_> = config.steps.into_iter().filter(|s| s.enabled).collect();
    if steps.is_empty() {
        return Ok(None);
    }
    Ok(Some(
        serde_json::json!({"started":false,"method_id":method_id,"ordered":config.ordered,"steps":steps,"groups":[],"quick":true,"config_revision":config.revision,"treatments":config.treatments}),
    ))
}

pub(crate) fn preview_manual_batch(
    conn: &Connection,
    ids: &[i64],
) -> Result<Vec<serde_json::Value>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let id_param = postgres_compat::Int8Array(ids.to_vec());
    let mut det_map: HashMap<
        i64,
        (
            i64,
            f64,
            bool,
            Option<i64>,
            Option<i64>,
            i32,
            i64,
            f64,
            Option<String>,
        ),
    > = HashMap::with_capacity(ids.len());
    {
        let mut stmt = conn.prepare(
            "SELECT id,method_id,multiplier,ordered,project_id,group_id,quantity,revision,unit_price,treatments::TEXT
               FROM step_detections
              WHERE NOT superseded AND source_type IS NULL AND id = ANY(?1)",
        )?;
        for row in stmt.query_map([id_param.clone()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                (
                    row.get::<_, i64>(1)?,
                    row.get::<_, f64>(2)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, i32>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, f64>(8)?,
                    row.get::<_, Option<String>>(9)?,
                ),
            ))
        })? {
            let (id, info) = row?;
            det_map.insert(id, info);
        }
    }
    if det_map.is_empty() {
        return Ok(Vec::new());
    }
    let active_ids: Vec<i64> = ids
        .iter()
        .copied()
        .filter(|id| det_map.contains_key(id))
        .collect();
    let active_param = postgres_compat::Int8Array(active_ids.clone());
    let mut steps_by_det: HashMap<i64, Vec<serde_json::Value>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT detection_id,template_id,name_snapshot,coefficient_snapshot
               FROM detection_steps
              WHERE detection_id = ANY(?1)
              ORDER BY detection_id,sort_order,id",
        )?;
        for row in stmt.query_map([active_param.clone()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                serde_json::json!({
                    "id": row.get::<_, i64>(1)?,
                    "name": row.get::<_, String>(2)?,
                    "coefficient": row.get::<_, f64>(3)?
                }),
            ))
        })? {
            let (det_id, val) = row?;
            steps_by_det.entry(det_id).or_default().push(val);
        }
    }
    let mut groups_by_det: HashMap<
        i64,
        Vec<(i64, String, i32, Option<i32>, Option<i32>, f64, bool)>,
    > = HashMap::new();
    let mut all_group_ids: Vec<i64> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT g.detection_id,g.id,g.name,g.quantity,g.sample_start,g.treatment_index,
                    COALESCE(g.billing_multiplier,d.multiplier),
                    EXISTS(SELECT 1 FROM labflow_step_group_entries e WHERE e.group_id=g.id AND e.deleted_at IS NULL AND NOT e.rework)
               FROM detection_quantity_groups g
               JOIN step_detections d ON d.id=g.detection_id
              WHERE g.detection_id = ANY(?1)
              ORDER BY g.detection_id,g.sample_start,g.id",
        )?;
        for row in stmt.query_map([active_param], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                (
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i32>(3)?,
                    row.get::<_, Option<i32>>(4)?,
                    row.get::<_, Option<i32>>(5)?,
                    row.get::<_, f64>(6)?,
                    row.get::<_, bool>(7)?,
                ),
            ))
        })? {
            let (det_id, g) = row?;
            all_group_ids.push(g.0);
            groups_by_det.entry(det_id).or_default().push(g);
        }
    }
    let mut progress_by_group: HashMap<i64, Vec<(i64, i64)>> = HashMap::new();
    if !all_group_ids.is_empty() {
        let mut stmt = conn.prepare(
            "SELECT group_id,template_id,quantity
               FROM labflow_step_group_progress
              WHERE group_id = ANY(?1)
              ORDER BY group_id,sort_order,step_id",
        )?;
        for row in stmt.query_map([postgres_compat::Int8Array(all_group_ids)], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })? {
            let (group_id, step_id, quantity) = row?;
            progress_by_group
                .entry(group_id)
                .or_default()
                .push((step_id, quantity));
        }
    }
    let mut out = Vec::with_capacity(active_ids.len());
    for id in active_ids {
        let (
            frozen_method,
            multiplier,
            ordered,
            project_id,
            group_id,
            quantity,
            revision,
            unit_price,
            treatments,
        ) = det_map.remove(&id).unwrap();
        let steps = steps_by_det.remove(&id).unwrap_or_default();
        let groups = groups_by_det.remove(&id).unwrap_or_default();
        let mut allocated = 0_i64;
        let mut completed = 0_i64;
        let mut group_values = Vec::with_capacity(groups.len());
        for (
            gid,
            gqty_name,
            gqty,
            sample_start,
            treatment_index,
            billing_multiplier,
            multiplier_locked,
        ) in groups
        {
            let progress = progress_by_group.remove(&gid).unwrap_or_default();
            allocated += i64::from(gqty);
            let group_completed = progress.iter().map(|item| item.1).min().unwrap_or(0);
            completed += group_completed;
            let progress_json: Vec<_> = progress
                .into_iter()
                .map(|(step_id, qty)| serde_json::json!({"step_id":step_id,"quantity":qty}))
                .collect();
            group_values.push(serde_json::json!({
                "id": gid,
                "name": gqty_name,
                "quantity": gqty,
                "sample_start": sample_start,
                "treatment_index": treatment_index,
                "completed_quantity": group_completed,
                "multiplier": if multiplier_locked { Some(billing_multiplier) } else { None },
                "progress": progress_json
            }));
        }
        let quick = treatments.is_some();
        let treatments: Vec<crate::repo::step_config_repo::Treatment> =
            serde_json::from_str(treatments.as_deref().unwrap_or("[]"))
                .map_err(|e| AppError::Internal(e.to_string()))?;
        out.push(serde_json::json!({
            "started": true,
            "detection_id": id,
            "revision": revision,
            "quantity": quantity,
            "unit_price": unit_price,
            "method_id": frozen_method,
            "project_id": project_id,
            "group_id": group_id,
            "multiplier": multiplier,
            "ordered": ordered,
            "steps": steps,
            "groups": group_values,
            "quick": quick,
            "treatments": treatments,
            "completed_quantity": completed,
            "unallocated_quantity": (i64::from(quantity) - allocated).max(0)
        }));
    }
    Ok(out)
}

#[derive(Debug, serde::Deserialize)]
pub(crate) struct GroupChange {
    pub revision: i64,
    pub operation: String,
    pub group_id: i64,
    pub other_group_id: Option<i64>,
    pub quantity: Option<i32>,
    pub name: Option<String>,
    pub multiplier: Option<f64>,
    pub preview_token: Option<String>,
}

// Preview and apply use the same source-then-detection lock order as workload writes.
pub(crate) fn change_groups(
    pool: &crate::db::DbPool,
    detection_id: i64,
    request: &GroupChange,
    preview_only: bool,
    operator: &str,
    source_snapshot: Option<&str>,
) -> Result<serde_json::Value> {
    use sha2::{Digest, Sha256};
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let (source_type, source_id): (Option<String>, Option<i64>) = tx
        .query_row(
            "SELECT source_type,source_record_id FROM step_detections WHERE id=?1 AND NOT superseded",
            [detection_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("检测不存在".into()))?;
    if source_type.is_some()
        && crate::repo::record_repo::lock_source_capacity(&tx, source_type.as_deref(), source_id)?
            .is_none()
    {
        return Err(AppError::Validation("取样来源不存在".into()));
    }
    if let Some(expected) = source_snapshot {
        let table = match source_type.as_deref() {
            Some("rd_sample") => "rd_work_records",
            Some("sample_info_sample") => "sample_info_records",
            _ => return Err(AppError::Conflict("检测来源已变化，请重新预览".into())),
        };
        let actual: String = tx.query_row(
            &format!("SELECT to_jsonb(s)::text FROM {table} s WHERE id=?1"),
            [source_id],
            |r| r.get(0),
        )?;
        if actual != expected {
            return Err(AppError::Conflict("来源记录已变化，请重新预览".into()));
        }
    }
    let revision: i64 = tx.query_row(
        "SELECT revision FROM step_detections WHERE id=?1 AND NOT superseded FOR UPDATE",
        [detection_id],
        |r| r.get(0),
    )?;
    if revision != request.revision {
        return Err(AppError::Conflict(
            "检测进度已变化，请重新预览分组调整".into(),
        ));
    }
    let (kind, source) = match (source_type.as_deref(), source_id) {
        (Some("rd_sample"), Some(id)) => {
            let valid: bool = tx.query_row("SELECT deleted_at IS NULL AND status='已取样' AND sampled_at IS NOT NULL FROM rd_work_records WHERE id=?1", [id], |r| r.get(0))?;
            if !valid {
                return Err(AppError::Validation("研发送样来源不可调整".into()));
            }
            ("rd_sample", id)
        }
        (Some("sample_info_sample"), Some(id)) => {
            let valid: bool = tx.query_row("SELECT deleted_at IS NULL AND status IN ('待检测','已检测') AND sampled_at IS NOT NULL FROM sample_info_records WHERE id=?1", [id], |r| r.get(0))?;
            if !valid {
                return Err(AppError::Validation("样品来源不可调整".into()));
            }
            ("sample_info_sample", id)
        }
        (None, None) => ("manual", detection_id),
        _ => return Err(AppError::Validation("检测来源无效".into())),
    };
    let mut before =
        preview(&tx, kind, source, None)?.ok_or_else(|| AppError::NotFound("检测不存在".into()))?;
    let charge = |conn: &Connection| -> Result<f64> {
        Ok(conn.query_row("SELECT COALESCE(SUM(quantity * unit_price * multiplier),0)::DOUBLE PRECISION FROM step_detection_charges WHERE detection_id=?1 AND rework_record_id IS NULL AND voided_at IS NULL", [detection_id], |r| r.get(0))?)
    };
    let charge_before = charge(&tx)?;
    if request.operation == "multiplier" {
        before["affected_group_ids"] = serde_json::json!(tx
            .prepare("SELECT group_id FROM labflow_billing_groups(?1) ORDER BY group_id")?
            .query_map([request.group_id], |row| row.get::<_, i64>(0))?
            .collect::<postgres_compat::Result<Vec<_>>>()?);
    }
    if request.operation == "merge" {
        let ids = tx.prepare("SELECT work_record_id FROM step_work_entries WHERE detection_id=?1 AND group_id=?2 ORDER BY work_record_id")?
            .query_map(postgres_compat::params![detection_id,request.other_group_id], |r| r.get::<_,i64>(0))?
            .collect::<postgres_compat::Result<Vec<_>>>()?;
        before["moved_work_record_ids"] = serde_json::json!(ids);
    }
    let proposal = serde_json::json!({"detection_id":detection_id,"revision":request.revision,"operation":request.operation,"group_id":request.group_id,"other_group_id":request.other_group_id,"quantity":request.quantity,"name":request.name,"multiplier":request.multiplier});
    let digest = Sha256::digest(
        serde_json::to_vec(&serde_json::json!({"before":before,"proposal":proposal}))
            .map_err(|e| AppError::Internal(e.to_string()))?,
    );
    let token = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if !preview_only && request.preview_token.as_deref() != Some(token.as_str()) {
        return Err(AppError::Conflict("请先预览当前分组调整并确认".into()));
    }
    let (old_quantity, sample_start, treatment_index): (i32, Option<i32>, Option<i32>) = tx.query_row(
        "SELECT quantity,sample_start,treatment_index FROM detection_quantity_groups WHERE id=?1 AND detection_id=?2",
        postgres_compat::params![request.group_id, detection_id],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    )?;
    match request.operation.as_str() {
        "split" => {
            let quantity = request
                .quantity
                .filter(|value| *value > 0 && *value < old_quantity)
                .ok_or_else(|| AppError::Validation("拆出数量必须大于0且小于原分组数量".into()))?;
            let name = request.name.as_deref().unwrap_or("").trim();
            if name.is_empty() || name.chars().count() > 100 || name.contains('\0') {
                return Err(AppError::Validation("新分组名称无效".into()));
            }
            split_group(
                &tx,
                detection_id,
                request.group_id,
                old_quantity - quantity,
                Some(name),
            )?;
        }
        "merge" => {
            let other = request
                .other_group_id
                .filter(|id| *id != request.group_id)
                .ok_or_else(|| AppError::Validation("请选择不同的合并分组".into()))?;
            let (other_quantity, other_start, other_treatment): (i32, Option<i32>, Option<i32>) = tx.query_row(
                "SELECT quantity,sample_start,treatment_index FROM detection_quantity_groups WHERE id=?1 AND detection_id=?2",
                postgres_compat::params![other, detection_id],
                |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
            )?;
            let total = old_quantity
                .checked_add(other_quantity)
                .ok_or_else(|| AppError::Validation("合并数量超出范围".into()))?;
            let (target_multiplier, target_locked) = group_billing(&tx, request.group_id)?;
            let (other_multiplier, other_locked) = group_billing(&tx, other)?;
            if target_locked && other_locked && target_multiplier != other_multiplier {
                return Err(AppError::Validation(
                    "不能合并不同金额倍率的有效处理组".into(),
                ));
            }
            if let (Some(start), Some(other_start)) = (sample_start, other_start) {
                let boundary = start.max(other_start);
                let shared_progress: bool = tx.query_row(
                    "SELECT NOT EXISTS(SELECT 1 FROM step_work_entries e JOIN work_records w ON w.id=e.work_record_id
                        WHERE e.detection_id=?1 AND ((e.rework AND e.group_id IN (?2,?3))
                            OR e.sample_start=?4 OR e.sample_start::BIGINT+w.quantity=?4 OR e.sample_limit=?4))",
                    postgres_compat::params![detection_id,request.group_id,other,boundary], |row| row.get(0),
                )?;
                if treatment_index != other_treatment
                    || (start + old_quantity != other_start
                        && other_start + other_quantity != start)
                    || !shared_progress
                {
                    return Err(AppError::Validation(
                        "只可合并相邻、处理方式相同且没有独立录入历史的子组".into(),
                    ));
                }
            }
            let keep_multiplier = if !target_locked && other_locked {
                other_multiplier
            } else {
                target_multiplier
            };
            tx.execute(
                "UPDATE detection_quantity_groups SET quantity=?1,billing_multiplier=?3 WHERE id=?2",
                postgres_compat::params![total, request.group_id, keep_multiplier],
            )?;
            tx.execute(
                "UPDATE step_work_entries SET group_id=?1 WHERE detection_id=?2 AND group_id=?3",
                postgres_compat::params![request.group_id, detection_id, other],
            )?;
            tx.execute(
                "DELETE FROM detection_quantity_groups WHERE id=?1 AND detection_id=?2",
                postgres_compat::params![other, detection_id],
            )?;
            if let (Some(start), Some(other_start)) = (sample_start, other_start) {
                tx.execute(
                    "UPDATE detection_quantity_groups SET sample_start=?1 WHERE id=?2",
                    postgres_compat::params![start.min(other_start), request.group_id],
                )?;
            }
        }
        "multiplier" => {
            let multiplier = request
                .multiplier
                .filter(|value| value.is_finite() && *value >= 0.0)
                .ok_or_else(|| AppError::Validation("金额倍率必须为有限的非负数".into()))?;
            let (current, locked) = group_billing(&tx, request.group_id)?;
            if !locked || current == multiplier {
                return Err(AppError::Validation(
                    "处理组没有有效记录或倍率未变化".into(),
                ));
            }
            tx.execute(
                "UPDATE detection_quantity_groups SET billing_multiplier=?1 WHERE id IN (SELECT group_id FROM labflow_billing_groups(?2))",
                postgres_compat::params![multiplier, request.group_id],
            )?;
            let affected = "SELECT e.work_record_id FROM labflow_step_group_entries e JOIN labflow_billing_groups(?2) g ON g.group_id=e.group_id WHERE NOT e.rework AND e.deleted_at IS NULL";
            tx.execute(&format!("UPDATE step_work_entries SET billing_multiplier=?1 WHERE work_record_id IN ({affected})"), postgres_compat::params![multiplier,request.group_id])?;
            tx.execute(&format!("UPDATE work_records SET multiplier=?1,updated_at=datetime('now','localtime') WHERE id IN ({affected})"), postgres_compat::params![multiplier,request.group_id])?;
            let charged_at: Option<String> = tx.query_row("SELECT MIN(charged_at)::TEXT FROM step_detection_charges WHERE detection_id=?1 AND rework_record_id IS NULL AND voided_at IS NULL", [detection_id], |row| row.get(0))?;
            if let Some(charged_at) = charged_at {
                tx.execute("UPDATE step_detection_charges SET voided_at=CURRENT_TIMESTAMP,void_reason='group_multiplier_changed' WHERE detection_id=?1 AND rework_record_id IS NULL AND voided_at IS NULL", [detection_id])?;
                write_normal_charges(&tx, detection_id, Some(&charged_at))?;
            }
        }
        "reset_method" => {
            let has_effective_records: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM step_work_entries e JOIN work_records w ON w.id=e.work_record_id WHERE e.detection_id=?1 AND w.deleted_at IS NULL) OR EXISTS(SELECT 1 FROM step_detection_charges WHERE detection_id=?1 AND voided_at IS NULL)", [detection_id], |row| row.get(0))?;
            if has_effective_records {
                return Err(AppError::Validation(
                    "撤销全部有效步骤及返工后，才能解除方法锁定".into(),
                ));
            }
        }
        _ => return Err(AppError::Validation("分组调整类型无效".into())),
    }
    reconcile(&tx, detection_id)?;
    let after = if request.operation == "reset_method" {
        tx.execute(
            "UPDATE step_detections SET superseded=TRUE WHERE id=?1",
            [detection_id],
        )?;
        serde_json::json!({"started":false,"reset_method":true,"groups":[],"steps":[]})
    } else {
        preview(&tx, kind, source, None)?.ok_or_else(|| AppError::NotFound("检测不存在".into()))?
    };
    let charge_after = charge(&tx)?;
    if preview_only {
        tx.rollback()?;
    } else {
        crate::repo::audit_repo::log_structured_on_conn(
            &tx,
            "update",
            "detection_quantity_groups",
            Some(detection_id),
            operator,
            match request.operation.as_str() {
                "multiplier" => "确认更正处理组金额倍率",
                "reset_method" => "解除旧检测方法锁定",
                _ => "确认调整检测数量分组",
            },
            "work",
            "",
            Some(&before),
            Some(&after),
            "workload",
        )?;
        tx.commit()?;
    }
    Ok(
        serde_json::json!({"before":before,"after":after,"charge_before":charge_before,"charge_after":charge_after,"preview_token":token,"applied":!preview_only}),
    )
}

fn ensure_group_slot(conn: &Connection, detection_id: i64) -> Result<()> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM detection_quantity_groups WHERE detection_id=?1",
        [detection_id],
        |row| row.get(0),
    )?;
    if count >= 100 {
        return Err(AppError::Validation("最多允许100个处理组".into()));
    }
    Ok(())
}

fn split_group(
    conn: &Connection,
    detection_id: i64,
    group_id: i64,
    keep: i32,
    name: Option<&str>,
) -> Result<()> {
    ensure_group_slot(conn, detection_id)?;
    conn.execute(
        "INSERT INTO detection_quantity_groups(detection_id,name,quantity,sample_start,treatment_index,billing_multiplier)
         SELECT detection_id,COALESCE(?3,name),quantity-?2,sample_start+?2,treatment_index,
                CASE WHEN sample_start IS NOT NULL THEN billing_multiplier END
         FROM detection_quantity_groups WHERE id=?1",
        postgres_compat::params![group_id,keep,name],
    )?;
    conn.execute(
        "UPDATE detection_quantity_groups SET quantity=?2 WHERE id=?1",
        postgres_compat::params![group_id, keep],
    )?;
    Ok(())
}

fn prepare_quick_group(
    conn: &Connection,
    detection_id: i64,
    selection: &StepSelection,
    quick: &QuickSelection,
    quantity: i32,
) -> Result<(i64, Option<i32>)> {
    if selection.template_ids.len() > 1 && !quick.same_samples {
        return Err(AppError::Validation("请确认所选步骤对应同一组样品".into()));
    }
    if let Some(group_id) = selection.group_id {
        let (start, capacity): (i32,i32) = conn.query_row(
            "SELECT sample_start,quantity FROM detection_quantity_groups WHERE id=?1 AND detection_id=?2",
            postgres_compat::params![group_id,detection_id], |row| Ok((row.get(0)?,row.get(1)?)),
        ).optional()?.ok_or_else(|| AppError::Validation("处理组不存在，请重新加载".into()))?;
        if quick.treatment_index.is_some() || (!selection.rework && quantity > capacity) {
            return Err(AppError::Validation(
                "处理方式已冻结，且本次数量不能超过处理组数量".into(),
            ));
        }
        if !selection.rework && quantity < capacity {
            if !quick.same_samples {
                return Err(AppError::Validation("请先确认本次实际处理的子组".into()));
            }
            split_group(conn, detection_id, group_id, quantity, None)?;
        }
        return Ok((group_id, (!selection.rework).then_some(start)));
    }
    if selection.rework {
        return Err(AppError::Validation("返工须选择已有处理组".into()));
    }
    ensure_group_slot(conn, detection_id)?;
    let (total, treatments): (i32, String) = conn.query_row(
        "SELECT quantity,treatments::TEXT FROM step_detections WHERE id=?1",
        [detection_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let treatments: Vec<crate::repo::step_config_repo::Treatment> =
        serde_json::from_str(&treatments).map_err(|e| AppError::Internal(e.to_string()))?;
    let name = match quick.treatment_index {
        Some(index) => treatments
            .get(index)
            .ok_or_else(|| AppError::Validation("处理方式无效，请重新加载".into()))?
            .name
            .as_str(),
        None => "全部启用步骤",
    };
    let start: i32 = conn.query_row("SELECT COALESCE(SUM(quantity),0)::INTEGER FROM detection_quantity_groups WHERE detection_id=?1", [detection_id], |row| row.get(0))?;
    if quantity > total - start {
        return Err(AppError::Validation(
            "本次数量不能超过待分配的样品数量".into(),
        ));
    }
    conn.execute(
        "INSERT INTO detection_quantity_groups(detection_id,name,quantity,sample_start,treatment_index) VALUES(?1,?2,?3,?4,?5)",
        postgres_compat::params![detection_id,name,quantity,start,quick.treatment_index.map(|index| index as i32)],
    )?;
    Ok((conn.last_insert_rowid(), Some(start)))
}

/// The caller locks the source row before this function and inserts the work row in the same transaction.
pub(crate) fn prepare(
    conn: &Connection,
    source_type: Option<&str>,
    source_id: Option<i64>,
    source_capacity: Option<i64>,
    method_id: Option<i64>,
    project_id: i64,
    group_id: Option<i64>,
    requested_multiplier: Option<f64>,
    operator: &str,
    entry_quantity: i32,
    selection: Option<StepSelection>,
) -> Result<Option<PreparedStep>> {
    use postgres_compat::OptionalExtension;
    let canonical = match source_type {
        Some("rd_sample") => Some("rd_sample"),
        Some("sample_info" | "sample_info_sample") => Some("sample_info_sample"),
        _ => None,
    };
    let manual_id = if source_type.is_none() && source_id.is_none() {
        selection.as_ref().and_then(|s| s.detection_id)
    } else {
        None
    };
    let existing: Option<(i64, i64, i64, Option<i64>, Option<i64>, Option<String>)> = match (canonical, source_id, manual_id) {
        (Some(kind), Some(id), _) => conn.query_row(
            "SELECT id,method_id,revision,project_id,group_id,treatments::TEXT FROM step_detections WHERE source_type=?1 AND source_record_id=?2 AND NOT superseded FOR UPDATE",
            postgres_compat::params![kind,id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?)),
        ).optional()?,
        (None, None, Some(id)) => Some(conn.query_row(
            "SELECT id,method_id,revision,project_id,group_id,treatments::TEXT FROM step_detections WHERE id=?1 AND source_type IS NULL AND NOT superseded FOR UPDATE",
            [id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?)),
        ).optional()?.ok_or_else(|| AppError::Validation("手动检测不存在，请刷新后重新选择".into()))?),
        _ => None,
    };
    let enabled = if let Some(method) = method_id {
        // Serialize the step snapshot with configuration saves, which lock this method row.
        conn.query_row(
            "SELECT id FROM methods WHERE id=?1 FOR SHARE",
            [method],
            |row| row.get::<_, i64>(0),
        )?;
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM method_work_steps WHERE method_id=?1 AND enabled)",
            [method],
            |row| row.get::<_, bool>(0),
        )?
    } else {
        false
    };
    if existing.is_none() && !enabled {
        if let (Some(kind), Some(source)) = (canonical, source_id) {
            let has_step_history: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM step_detections WHERE source_type=?1 AND source_record_id=?2 AND superseded)", postgres_compat::params![kind,source], |row| row.get(0))?;
            if has_step_history {
                return Err(AppError::Validation(
                    "此送样已有分步计费历史，请选择配置了步骤的方法重新录入".into(),
                ));
            }
        }
        if selection.is_some() {
            return Err(AppError::Validation("所选方法没有可用步骤".into()));
        }
        return Ok(None);
    }
    let selection = selection.ok_or_else(|| {
        AppError::Validation("该方法需要选择检测步骤，请更新客户端并重新录入".into())
    })?;
    if selection.template_id <= 0
        || entry_quantity <= 0
        || (selection.quick.is_some()
            && (selection.groups.is_some()
                || selection.group_index.is_some()
                || selection.submission_id.is_none()))
        || (selection.extra_charge && !selection.rework)
        || (selection.group_id.is_some() && selection.group_index.is_some())
        || (source_type.is_some()
            && (selection.detection_id.is_some() || selection.detection_quantity.is_some()))
        || (manual_id.is_some() && selection.detection_quantity.is_some())
    {
        return Err(AppError::Validation("步骤或返工计费设置无效".into()));
    }
    let method = method_id.ok_or_else(|| AppError::Validation("请选择实际检测方法".into()))?;
    if (source_type.is_some() && canonical.is_none())
        || (canonical.is_some() && source_id.is_none())
        || (source_type.is_none() && source_id.is_some())
    {
        return Err(AppError::Validation("检测来源无效".into()));
    }
    let source = source_id.unwrap_or(0);
    let detection_id = if let Some((
        id,
        frozen_method,
        revision,
        frozen_project,
        frozen_group,
        treatments,
    )) = existing
    {
        if selection.groups.is_some() || selection.group_index.is_some() {
            return Err(AppError::Validation(
                "已开始检测的数量分组不能通过新建入口修改".into(),
            ));
        }
        if frozen_method != method {
            return Err(AppError::Validation(
                "该送样已开始多步骤检测，请沿用原计量方法".into(),
            ));
        }
        if frozen_project != Some(project_id) || frozen_group != group_id {
            return Err(AppError::Validation(
                "该检测的计量项目和实验室已锁定，请沿用原归属".into(),
            ));
        }
        if treatments.is_some() != selection.quick.is_some()
            || selection
                .quick
                .as_ref()
                .is_some_and(|quick| quick.revision != Some(revision))
        {
            return Err(AppError::Conflict(
                "检测进度已变化，请重新加载后录入".into(),
            ));
        }
        id
    } else {
        if let Some(quick) = &selection.quick {
            let revision: i64 = conn.query_row("SELECT COALESCE((SELECT revision FROM method_step_settings WHERE method_id=?1),0)::BIGINT", [method], |row| row.get(0))?;
            if quick.revision.is_some()
                || quick.config_revision != Some(revision)
                || selection.group_id.is_some()
                || selection.rework
            {
                return Err(AppError::Conflict(
                    "步骤配置或检测进度已变化，请重新加载后录入".into(),
                ));
            }
        }
        let quantity = i32::try_from(if canonical.is_some() {
            source_capacity.ok_or_else(|| AppError::Validation("取样来源不存在".into()))?
        } else {
            i64::from(
                selection
                    .detection_quantity
                    .ok_or_else(|| AppError::Validation("请填写手动检测总数量".into()))?,
            )
        })
        .map_err(|_| AppError::Validation("来源数量超出支持范围".into()))?;
        if quantity <= 0 {
            return Err(AppError::Validation("来源数量无效".into()));
        }
        if let Some(kind) = canonical {
            let old_exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM work_records w WHERE w.source_record_id=?1
                 AND (w.source_type=?2 OR (?2='sample_info_sample' AND w.source_type='sample_info'))
                 AND (w.deleted_at IS NULL OR NOT EXISTS (SELECT 1 FROM step_work_entries e
                       JOIN step_detections d ON d.id=e.detection_id WHERE e.work_record_id=w.id AND d.superseded)))",
                postgres_compat::params![source, kind], |row| row.get(0),
            )?;
            if old_exists {
                return Err(AppError::Validation(
                    "该来源已有历史工作量，不能自动转为多步骤检测".into(),
                ));
            }
        }
        let inserted = conn.execute(
            "INSERT INTO step_detections(source_type,source_record_id,method_id,quantity,ordered,unit_price,multiplier,created_by_user_id,project_id,group_id,treatments)
             SELECT ?1,?2,m.id,?3,COALESCE(s.ordered,FALSE),COALESCE(m.amount,0),COALESCE(?6,m.multiplier,1),u.id,?7,?8,
                CASE WHEN ?9 THEN COALESCE(s.treatments,'[]'::JSONB) ELSE NULL END
             FROM methods m JOIN users u ON u.username=?4 LEFT JOIN method_step_settings s ON s.method_id=m.id WHERE m.id=?5 AND m.deleted_at IS NULL",
            postgres_compat::params![canonical,source_id,quantity,operator,method,requested_multiplier.filter(|_| selection.quick.is_none()),project_id,group_id,selection.quick.is_some()],
        )?;
        if inserted != 1 {
            return Err(AppError::Validation("方法或操作账号不存在".into()));
        }
        let id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO detection_steps(detection_id,template_id,name_snapshot,coefficient_snapshot,sort_order)
             SELECT ?1,id,name,coefficient,sort_order FROM method_work_steps WHERE method_id=?2 AND enabled ORDER BY sort_order,id",
            postgres_compat::params![id,method],
        )?;
        if let Some(groups) = &selection.groups {
            if groups.is_empty() || groups.len() > 100 {
                return Err(AppError::Validation("数量分组必须为1至100组".into()));
            }
            let mut total = 0_i32;
            for group in groups {
                let name = group.name.trim();
                if name.is_empty()
                    || name.chars().count() > 100
                    || name.contains('\0')
                    || group.quantity <= 0
                {
                    return Err(AppError::Validation("分组名称或数量无效".into()));
                }
                total = total
                    .checked_add(group.quantity)
                    .ok_or_else(|| AppError::Validation("分组数量超出范围".into()))?;
                conn.execute("INSERT INTO detection_quantity_groups(detection_id,name,quantity) VALUES(?1,?2,?3)", postgres_compat::params![id,name,group.quantity])?;
            }
            if total != quantity {
                return Err(AppError::Validation("分组数量合计必须等于送样数量".into()));
            }
        } else if selection.quick.is_none() {
            conn.execute("INSERT INTO detection_quantity_groups(detection_id,name,quantity) VALUES(?1,'全部样品',?2)", postgres_compat::params![id,quantity])?;
        }
        id
    };
    let (step_id, coefficient): (i64,f64) = conn.query_row(
        "SELECT id,coefficient_snapshot FROM detection_steps WHERE detection_id=?1 AND template_id=?2",
        postgres_compat::params![detection_id,selection.template_id], |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional()?.ok_or_else(|| AppError::Validation("所选步骤不属于该检测，请刷新后重试".into()))?;
    let (group_id, sample_start) = if let Some(quick) = &selection.quick {
        prepare_quick_group(conn, detection_id, &selection, quick, entry_quantity)?
    } else if let Some(group_id) = selection.group_id {
        conn.query_row(
            "SELECT id FROM detection_quantity_groups WHERE id=?1 AND detection_id=?2",
            postgres_compat::params![group_id, detection_id],
            |row| row.get(0),
        )
        .optional()?
        .map(|id| (id, None))
        .ok_or_else(|| AppError::Validation("数量分组不存在，请刷新后重试".into()))?
    } else {
        let groups: Vec<i64> = conn
            .prepare("SELECT id FROM detection_quantity_groups WHERE detection_id=?1 ORDER BY id")?
            .query_map([detection_id], |row| row.get(0))?
            .collect::<postgres_compat::Result<_>>()?;
        let group_id = if let Some(index) = selection.group_index {
            *groups
                .get(index)
                .ok_or_else(|| AppError::Validation("请选择有效的数量分组".into()))?
        } else if groups.len() != 1 {
            return Err(AppError::Validation("请选择数量分组".into()));
        } else {
            groups[0]
        };
        (group_id, None)
    };
    let (saved_multiplier, locked) = group_billing(conn, group_id)?;
    let multiplier = if locked {
        if requested_multiplier.is_some_and(|value| value != saved_multiplier) {
            return Err(AppError::Conflict(
                "该处理组的金额倍率已锁定，请刷新或更正分组倍率".into(),
            ));
        }
        saved_multiplier
    } else {
        let multiplier = match requested_multiplier {
            Some(value) => value,
            None => conn.query_row(
                "SELECT COALESCE(multiplier,1.0) FROM methods WHERE id=?1",
                [method],
                |row| row.get(0),
            )?,
        };
        conn.execute(
            "UPDATE detection_quantity_groups SET billing_multiplier=?1 WHERE id=?2",
            postgres_compat::params![multiplier, group_id],
        )?;
        multiplier
    };
    Ok(Some(PreparedStep {
        detection_id,
        group_id,
        step_id,
        coefficient,
        multiplier,
        rework: selection.rework,
        extra_charge: selection.extra_charge,
        sample_start,
    }))
}

pub(crate) fn attach(
    conn: &Connection,
    work_record_id: i64,
    quantity: i32,
    step: &PreparedStep,
) -> Result<()> {
    conn.execute("INSERT INTO step_work_entries(work_record_id,detection_id,group_id,step_id,rework,billing_multiplier,sample_start,sample_limit) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        postgres_compat::params![work_record_id,step.detection_id,step.group_id,step.step_id,step.rework,step.multiplier,step.sample_start,step.sample_start.map(|start| start + quantity)])?;
    reconcile(conn, step.detection_id)?;
    if step.extra_charge {
        conn.execute("INSERT INTO step_detection_charges(detection_id,rework_record_id,quantity,unit_price,multiplier,charged_at) SELECT id,?2,?3,unit_price,?4,CURRENT_TIMESTAMP FROM step_detections WHERE id=?1",
            postgres_compat::params![step.detection_id,work_record_id,quantity,step.multiplier])?;
    }
    Ok(())
}

pub(crate) fn detection_for_record(conn: &Connection, work_record_id: i64) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT detection_id FROM step_work_entries WHERE work_record_id=?1",
            [work_record_id],
            |row| row.get(0),
        )
        .optional()?)
}

pub(crate) fn guard_restore_multiplier(conn: &Connection, work_record_id: i64) -> Result<()> {
    let entry: Option<(f64, bool, bool)> = conn.query_row(
        "SELECT COALESCE(e.billing_multiplier,d.multiplier),d.superseded,e.rework FROM step_work_entries e
         JOIN step_detections d ON d.id=e.detection_id WHERE e.work_record_id=?1 FOR UPDATE OF d",
        [work_record_id],
        |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).optional()?;
    if let Some((historical, superseded, rework)) = entry {
        if superseded {
            return Err(AppError::Conflict(
                "旧检测已解除方法锁定，不能恢复其历史步骤".into(),
            ));
        }
        if rework {
            return Ok(());
        }
        let groups = conn.prepare("SELECT group_id FROM labflow_step_group_entries WHERE work_record_id=?1 ORDER BY group_id")?
            .query_map([work_record_id], |row| row.get::<_,i64>(0))?
            .collect::<postgres_compat::Result<Vec<_>>>()?;
        for group_id in groups {
            let (current, locked) = group_billing(conn, group_id)?;
            if locked && current != historical {
                return Err(AppError::Conflict(
                    "历史记录的倍率与当前处理组不一致，不能直接恢复".into(),
                ));
            }
            if !locked {
                conn.execute(
                    "UPDATE detection_quantity_groups SET billing_multiplier=?1 WHERE id=?2",
                    postgres_compat::params![historical, group_id],
                )?;
            }
        }
    }
    Ok(())
}

pub(crate) fn guard_quantity_edit(
    conn: &Connection,
    work_record_id: i64,
    quantity: i32,
) -> Result<()> {
    let scope = conn.query_row(
        "SELECT e.detection_id,e.sample_start,e.sample_limit,COALESCE(e.billing_multiplier,d.multiplier)
         FROM step_work_entries e JOIN step_detections d ON d.id=e.detection_id
         WHERE e.work_record_id=?1 AND e.sample_start IS NOT NULL",
        [work_record_id], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i32>(1)?,row.get::<_,i32>(2)?,row.get::<_,f64>(3)?)),
    ).optional()?;
    let Some((detection_id, start, limit, historical)) = scope else {
        return Ok(());
    };
    let end = start
        .checked_add(quantity)
        .filter(|end| *end <= limit)
        .ok_or_else(|| {
            AppError::Validation("修改数量不能超过本次确认过的样品范围；其他样品请另行录入".into())
        })?;
    let groups = conn.prepare("SELECT id,quantity FROM detection_quantity_groups WHERE detection_id=?1 AND sample_start>=?2 AND sample_start::BIGINT+quantity<=?3 ORDER BY sample_start")?
        .query_map(postgres_compat::params![detection_id,start,end], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i32>(1)?)))?
        .collect::<postgres_compat::Result<Vec<_>>>()?;
    if groups.iter().map(|item| item.1).sum::<i32>() != quantity {
        return Err(AppError::Validation(
            "请先在原批次拆出需要保留的子组，再按组边界修改数量".into(),
        ));
    }
    for (group_id, _) in groups {
        let (multiplier, locked) = group_billing(conn, group_id)?;
        if locked && multiplier != historical {
            return Err(AppError::Conflict(
                "该子组已使用不同倍率，请按实际范围另行录入".into(),
            ));
        }
        if !locked {
            conn.execute(
                "UPDATE detection_quantity_groups SET billing_multiplier=?1 WHERE id=?2",
                postgres_compat::params![historical, group_id],
            )?;
        }
    }
    Ok(())
}

pub(crate) fn refresh_accounting_scope(conn: &Connection, detection_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE step_detections d SET accounting_scope=jsonb_build_object(
         'id',w.id,'project_id',w.project_id,'method_id',w.method_id,'group_id',w.group_id,
         'division_id',w.division_id,'execution_division_id',COALESCE(w.execution_division_id,w.division_id,(SELECT division_id FROM project_groups WHERE id=w.group_id),0),
         'detection_division_id',w.detection_division_id,'sending_division_id',COALESCE(w.sending_division_id,w.execution_division_id,w.division_id,(SELECT division_id FROM project_groups WHERE id=w.group_id),0),
         'ownership_status',w.ownership_status,'project_name_snapshot',w.project_name_snapshot,
         'lab_name_snapshot',w.lab_name_snapshot,'method_name_snapshot',w.method_name_snapshot,
         'instrument_code_snapshot',w.instrument_code_snapshot,'instrument_type_snapshot',w.instrument_type_snapshot,
         'detection_type_snapshot',w.detection_type_snapshot,'source_type',w.source_type,'high_item',w.high_item)
         FROM work_records w
         WHERE d.id=?1
           AND w.id=(SELECT e.work_record_id FROM step_work_entries e
                     JOIN work_records wr ON wr.id=e.work_record_id
                     WHERE e.detection_id=?1 AND wr.deleted_at IS NULL AND NOT e.rework
                     ORDER BY e.work_record_id DESC LIMIT 1)",
        [detection_id],
    )?;
    Ok(())
}

/// Called after a linked row is edited, deleted or restored while its detection is locked.
pub(crate) fn reconcile_record(
    conn: &Connection,
    work_record_id: i64,
    detection_id: i64,
) -> Result<()> {
    refresh_accounting_scope(conn, detection_id)?;
    let (quantity, deleted, rework): (i32, bool, bool) = conn.query_row(
        "SELECT w.quantity,w.deleted_at IS NOT NULL,e.rework FROM work_records w JOIN step_work_entries e ON e.work_record_id=w.id WHERE w.id=?1 AND e.detection_id=?2",
        postgres_compat::params![work_record_id,detection_id],
        |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    )?;
    if rework {
        if deleted {
            conn.execute("UPDATE step_detection_charges SET voided_at=CURRENT_TIMESTAMP,void_reason='record_deleted' WHERE rework_record_id=?1 AND voided_at IS NULL", [work_record_id])?;
        } else {
            let active: Option<(i64,i32)> = conn.query_row(
                "SELECT id,quantity FROM step_detection_charges WHERE rework_record_id=?1 AND voided_at IS NULL",
                [work_record_id], |row| Ok((row.get(0)?,row.get(1)?)),
            ).optional()?;
            if let Some((charge_id, old_quantity)) = active {
                if old_quantity != quantity {
                    conn.execute("UPDATE step_detection_charges SET voided_at=CURRENT_TIMESTAMP,void_reason='quantity_changed' WHERE id=?1", [charge_id])?;
                    conn.execute("INSERT INTO step_detection_charges(detection_id,rework_record_id,quantity,unit_price,multiplier,charged_at) SELECT detection_id,rework_record_id,?2,unit_price,multiplier,CURRENT_TIMESTAMP FROM step_detection_charges WHERE id=?1", postgres_compat::params![charge_id,quantity])?;
                }
            } else {
                conn.execute("INSERT INTO step_detection_charges(detection_id,rework_record_id,quantity,unit_price,multiplier,charged_at) SELECT detection_id,rework_record_id,?2,unit_price,multiplier,CURRENT_TIMESTAMP FROM step_detection_charges WHERE id=(SELECT id FROM step_detection_charges WHERE rework_record_id=?1 ORDER BY id DESC LIMIT 1) AND void_reason='record_deleted'", postgres_compat::params![work_record_id,quantity])?;
            }
        }
    }
    reconcile(conn, detection_id)?;
    Ok(())
}

/// Call inside the transaction that changes the detection or a linked work record.
pub(crate) fn reconcile(conn: &Connection, detection_id: i64) -> Result<bool> {
    let (total, ordered): (i32, bool) = conn.query_row(
        "SELECT quantity,ordered FROM step_detections WHERE id=?1 FOR UPDATE",
        [detection_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let groups: Vec<(i64, i32)> = conn
        .prepare(
            "SELECT id,quantity FROM detection_quantity_groups WHERE detection_id=?1 ORDER BY id",
        )?
        .query_map([detection_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<postgres_compat::Result<_>>()?;
    let mut steps: HashMap<i64, Vec<i64>> = HashMap::new();
    for item in conn.prepare("SELECT group_id,step_id FROM labflow_required_group_steps WHERE detection_id=?1 ORDER BY group_id,sort_order,step_id")?
        .query_map([detection_id], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?)))? {
        let (group, step) = item?;
        steps.entry(group).or_default().push(step);
    }
    let records: Vec<(i64, i64, i32, bool)> = conn
        .prepare("SELECT group_id,step_id,quantity::INTEGER,rework FROM labflow_step_group_entries WHERE detection_id=?1 AND deleted_at IS NULL")?
        .query_map([detection_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?
        .collect::<postgres_compat::Result<_>>()?;
    let grouped: i64 = groups.iter().map(|item| i64::from(item.1)).sum();
    if grouped > i64::from(total) {
        return Err(AppError::Validation("分组数量不能超过检测数量".into()));
    }
    let mut by_group: HashMap<i64, Vec<StepEntry>> = HashMap::new();
    for (group, step, quantity, rework) in records {
        let index = steps
            .get(&group)
            .and_then(|steps| steps.iter().position(|value| *value == step))
            .ok_or_else(|| AppError::Validation("所选步骤不适用该处理方式".into()))?;
        by_group.entry(group).or_default().push(StepEntry {
            group: 0,
            step: index,
            quantity,
            rework,
        });
    }
    let mut complete = grouped == i64::from(total);
    for (group, quantity) in groups {
        complete &= step_workload::progress(
            quantity,
            &[quantity],
            steps.get(&group).map_or(0, Vec::len),
            by_group.get(&group).map_or(&[], Vec::as_slice),
            ordered,
        )
        .map_err(|message| AppError::Validation(message.into()))?
        .complete;
    }
    if complete {
        write_normal_charges(conn, detection_id, None)?;
    } else {
        conn.execute(
            "UPDATE step_detection_charges SET voided_at=CURRENT_TIMESTAMP WHERE detection_id=?1 AND rework_record_id IS NULL AND voided_at IS NULL",
            [detection_id],
        )?;
    }
    conn.execute(
        "UPDATE step_detections SET revision=revision+1 WHERE id=?1",
        [detection_id],
    )?;
    conn.execute(
        "SELECT labflow_refresh_detection_cache(CAST(?1 AS BIGINT))",
        [detection_id],
    )?;
    Ok(complete)
}

fn write_normal_charges(
    conn: &Connection,
    detection_id: i64,
    charged_at: Option<&str>,
) -> Result<()> {
    conn.execute(
        "INSERT INTO step_detection_charges(detection_id,quantity,unit_price,multiplier,charged_at)
         SELECT d.id,SUM(g.quantity)::INTEGER,d.unit_price,COALESCE(g.billing_multiplier,d.multiplier),
           COALESCE(CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ),CURRENT_TIMESTAMP)
         FROM step_detections d JOIN detection_quantity_groups g ON g.detection_id=d.id
         WHERE d.id=?1 AND NOT EXISTS (SELECT 1 FROM step_detection_charges
           WHERE detection_id=?1 AND rework_record_id IS NULL AND voided_at IS NULL)
         GROUP BY d.id,d.unit_price,COALESCE(g.billing_multiplier,d.multiplier)",
        postgres_compat::params![detection_id, charged_at],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detection_quantity_counts_completed_samples_once() {
        if std::env::var("WORKLOAD_TEST_DATABASE_URL").is_err() {
            return;
        }
        let conn = Connection::open_test_database().expect("isolated test database");
        conn.execute_batch("CREATE TEMP TABLE schema_migrations(version TEXT PRIMARY KEY);
            CREATE TEMP TABLE work_records(id BIGINT PRIMARY KEY,quantity INTEGER,recorded_at TEXT,deleted_at TIMESTAMPTZ);
            CREATE TEMP TABLE detection_steps(id BIGINT,detection_id BIGINT);
            CREATE TEMP TABLE step_work_entries(work_record_id BIGINT,detection_id BIGINT,group_id BIGINT,step_id BIGINT,rework BOOLEAN);
            CREATE FUNCTION pg_temp.labflow_try_timestamptz(TEXT) RETURNS TIMESTAMPTZ LANGUAGE SQL STABLE AS 'SELECT $1::timestamptz';").unwrap();
        let migration = include_str!("../db/postgres_v2_5_9_detection_quantity.sql")
            .replace(
                "FUNCTION labflow_detection_quantity",
                "FUNCTION pg_temp.labflow_detection_quantity",
            )
            .replace(
                "labflow_try_timestamptz(",
                "pg_temp.labflow_try_timestamptz(",
            );
        conn.execute_batch(&migration).unwrap();
        conn.execute_batch("INSERT INTO detection_steps VALUES(1,1),(2,1),(3,1);
            INSERT INTO work_records VALUES(1,6,'2035-01-01 12:00+08',NULL),(2,6,'2035-01-02 12:00+08',NULL),(3,6,'2035-01-03 12:00+08',NULL),(4,6,'2035-01-04 12:00+08',NULL),(5,4,'2035-01-04 12:00+08',NULL);
            INSERT INTO step_work_entries VALUES(1,1,1,1,FALSE),(2,1,1,2,FALSE),(3,1,1,3,FALSE),(4,1,1,1,TRUE);").unwrap();
        let values: Vec<i64> = conn
            .prepare("SELECT pg_temp.labflow_detection_quantity(id) FROM work_records ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<postgres_compat::Result<_>>()
            .unwrap();
        assert_eq!(values, vec![0, 0, 6, 0, 4]);
    }

    #[test]
    fn completion_charge_is_single_and_reversible() {
        if std::env::var("WORKLOAD_TEST_DATABASE_URL").is_err() {
            return;
        }
        let conn = Connection::open_test_database().expect("isolated test database");
        conn.execute_batch(
            "CREATE TEMP TABLE step_detections(id BIGINT PRIMARY KEY,quantity INTEGER,ordered BOOLEAN,unit_price DOUBLE PRECISION,multiplier DOUBLE PRECISION,revision BIGINT NOT NULL DEFAULT 1);
             CREATE TEMP TABLE detection_quantity_groups(id BIGINT PRIMARY KEY,detection_id BIGINT,quantity INTEGER,billing_multiplier DOUBLE PRECISION);
             CREATE TEMP TABLE detection_steps(id BIGINT PRIMARY KEY,detection_id BIGINT,sort_order INTEGER);
             CREATE TEMP TABLE work_records(id BIGINT PRIMARY KEY,quantity BIGINT,deleted_at TEXT);
             CREATE TEMP TABLE step_work_entries(work_record_id BIGINT,detection_id BIGINT,group_id BIGINT,step_id BIGINT,rework BOOLEAN);
             CREATE TEMP TABLE step_detection_charges(id BIGSERIAL PRIMARY KEY,detection_id BIGINT,rework_record_id BIGINT,quantity INTEGER,unit_price DOUBLE PRECISION,multiplier DOUBLE PRECISION,charged_at TIMESTAMPTZ,voided_at TIMESTAMPTZ);
             CREATE TEMP VIEW labflow_required_group_steps AS SELECT g.detection_id,g.id AS group_id,s.id AS step_id,s.sort_order FROM detection_quantity_groups g JOIN detection_steps s USING(detection_id);
             CREATE TEMP VIEW labflow_step_group_entries AS SELECT e.*,w.quantity,w.deleted_at FROM step_work_entries e JOIN work_records w ON w.id=e.work_record_id;
             CREATE FUNCTION labflow_refresh_detection_cache(BIGINT) RETURNS VOID LANGUAGE SQL AS 'SELECT NULL::VOID';
             INSERT INTO step_detections(id,quantity,ordered,unit_price,multiplier) VALUES(1,10,TRUE,20,1.5);
             INSERT INTO detection_quantity_groups VALUES(1,1,5,1.0),(2,1,5,2.0);
             INSERT INTO detection_steps VALUES(1,1,0),(2,1,1),(3,1,2);
             INSERT INTO work_records VALUES(1,5,NULL),(2,5,NULL),(3,5,NULL),(4,5,NULL),(5,5,NULL),(6,5,NULL);
             INSERT INTO step_work_entries VALUES(1,1,1,1,FALSE),(2,1,1,2,FALSE),(3,1,1,3,FALSE),(4,1,2,1,FALSE),(5,1,2,2,FALSE);",
        ).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        assert!(!reconcile(&tx, 1).unwrap());
        tx.execute("INSERT INTO step_work_entries VALUES(6,1,2,3,FALSE)", [])
            .unwrap();
        assert!(reconcile(&tx, 1).unwrap());
        assert!(reconcile(&tx, 1).unwrap());
        let active = |db: &Connection| -> (i64, f64) {
            db.query_row("SELECT COUNT(*),COALESCE(SUM(quantity*unit_price*multiplier),0) FROM step_detection_charges WHERE voided_at IS NULL", [], |row| Ok((row.get(0)?,row.get(1)?))).unwrap()
        };
        assert_eq!(active(&tx), (2, 300.0));
        tx.execute(
            "UPDATE work_records SET deleted_at='deleted' WHERE id=6",
            [],
        )
        .unwrap();
        assert!(!reconcile(&tx, 1).unwrap());
        assert_eq!(active(&tx), (0, 0.0));
        tx.execute("UPDATE work_records SET deleted_at=NULL WHERE id=6", [])
            .unwrap();
        assert!(reconcile(&tx, 1).unwrap());
        assert_eq!(active(&tx), (2, 300.0));
        tx.rollback().unwrap();
    }
}
