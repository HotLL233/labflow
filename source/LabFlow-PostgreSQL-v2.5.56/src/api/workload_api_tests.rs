use super::*;
use crate::{repo::user_repo, service::auth_service};
use axum::body::{to_bytes, Body};
use serde_json::{json, Value};
use tower::Service;

const ADMIN_PATH: &str = "/api/admin/workload-api-links";
const FIRST_MONTH: &str = "2026-01";

fn fixture() -> (DbPool, String, String) {
    let pool = crate::db::init_pool("postgres-test");
    let conn = pool.get().unwrap();
    crate::db::test_migrations::run(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO divisions(id,name) VALUES(710001,'API scope A'),(710002,'API scope B');
         INSERT INTO roles(id,name) VALUES(710001,'API test wildcard');
         INSERT INTO role_permissions(role_id,permission_key) VALUES(710001,'*');
         INSERT INTO users(id,username,password,division_id,role_id,employee_no)
           VALUES(710001,'api-detector','unused',710001,710001,'000710A');",
    )
    .unwrap();
    drop(conn);
    let login = |name| {
        let user = user_repo::find_by_username(&pool, name).unwrap().unwrap();
        auth_service::create_login_response(&pool, user, false, None, None)
            .unwrap()
            .token
    };
    (pool.clone(), login("admin"), login("api-detector"))
}

fn config() -> Value {
    json!({
        "name": "公司运营测试", "kind": "both", "departments": {"mode":"selected", "ids":[710001]},
        "from_month": FIRST_MONTH, "through_month": "2026-03", "expires_on": null, "enabled": true
    })
}

async fn call(
    app: &mut Router,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: Value,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(token) = token {
        request = if path.starts_with("/api/lab/integration/v1/") {
            request.header(TOKEN_HEADER, token)
        } else {
            request.header(header::AUTHORIZATION, format!("Bearer {token}"))
        };
    }
    let response = app
        .call(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn data(response: (StatusCode, Value)) -> Value {
    assert_eq!(response.0, StatusCode::OK);
    assert_eq!(response.1["code"], 0, "{}", response.1["message"]);
    response.1["data"].clone()
}

fn integration_data(response: (StatusCode, Value)) -> Value {
    assert_eq!(response.0, StatusCode::OK, "{}", response.1);
    assert_eq!(response.1["code"], 200, "{}", response.1["message"]);
    response.1["data"].clone()
}

#[tokio::test]
async fn admin_only_credentials_are_hashed_and_disable_expiry_rotation_are_enforced() {
    let (pool, admin, wildcard_user) = fixture();
    let mut app = router(pool.clone());
    let manifest = integration_data(call(&mut app, "GET", MANIFEST, None, Value::Null).await);
    assert_eq!(
        manifest,
        json!({
            "appId": "labflow",
            "apiVersion": 1,
            "datasets": ["employee-workload", "testing-receivables", "sample-info-records"],
            "sampleInfoAttachmentEndpoint": SAMPLE_INFO_ATTACHMENT_FILE
        })
    );
    let read_path = format!("{ENDPOINT}?afterId=0&limit=3");
    for token in [None, Some(admin.as_str())] {
        assert_eq!(
            call(&mut app, "GET", &read_path, token, Value::Null)
                .await
                .0,
            StatusCode::UNAUTHORIZED
        );
    }
    let denied = call(&mut app, "POST", ADMIN_PATH, Some(&wildcard_user), config()).await;
    assert_eq!(denied.1["code"], 1003);
    for departments in [
        json!({"mode":"selected", "ids":[]}),
        json!({"mode":"selected", "ids":[719999]}),
    ] {
        let mut invalid = config();
        invalid["departments"] = departments;
        assert_eq!(
            call(&mut app, "POST", ADMIN_PATH, Some(&admin), invalid)
                .await
                .1["code"],
            1001
        );
    }
    let mut invalid = config();
    invalid["from_month"] = json!("2026-13");
    assert_eq!(
        call(&mut app, "POST", ADMIN_PATH, Some(&admin), invalid)
            .await
            .1["code"],
        1001
    );

    let issued = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), config()).await);
    let token = issued["token"].as_str().unwrap();
    let id = issued["link"]["id"].as_i64().unwrap();
    let detail = format!("{ADMIN_PATH}/{id}");
    let machine_on_management = call(&mut app, "GET", ADMIN_PATH, Some(token), Value::Null)
        .await
        .1;
    assert_ne!(machine_on_management["code"], 0);
    assert!(machine_on_management["data"].is_null());
    let list = data(call(&mut app, "GET", ADMIN_PATH, Some(&admin), Value::Null).await);
    assert_eq!(list["links"].as_array().unwrap().len(), 1);
    assert!(!list.to_string().contains(token) && list["links"][0].get("token").is_none());
    let conn = pool.get().unwrap();
    let stored: String = conn
        .query_row(
            "SELECT token_digest FROM workload_api_links WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(stored != token && stored == digest(token));
    assert!(token.starts_with(TOKEN_PREFIX));
    assert_eq!(issued["link"]["needs_rotation"], false);
    let bearer_only = app
        .call(
            Request::builder()
                .uri(&read_path)
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bearer_only.status(), StatusCode::UNAUTHORIZED);
    let page = integration_data(call(&mut app, "GET", &read_path, Some(token), Value::Null).await);
    assert_eq!(page["totalCount"], 0);
    assert_eq!(page["items"], json!([]));
    assert_eq!(page["totalAmountCents"], "0");
    assert_eq!(page["nextAfterId"], "0");
    assert_eq!(page["firstMonth"], FIRST_MONTH);
    assert_eq!(
        call(&mut app, "POST", &read_path, Some(token), Value::Null)
            .await
            .0,
        StatusCode::METHOD_NOT_ALLOWED
    );

    let rotated = data(
        call(
            &mut app,
            "POST",
            &format!("{detail}/rotate"),
            Some(&admin),
            json!({"revision": issued["link"]["revision"]}),
        )
        .await,
    );
    let new_token = rotated["token"].as_str().unwrap();
    assert!(new_token != token);
    assert_eq!(
        call(&mut app, "GET", &read_path, Some(token), Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let revision = rotated["link"]["revision"].clone();
    let mut disabled = config();
    disabled["enabled"] = json!(false);
    assert_eq!(
        call(
            &mut app,
            "PUT",
            &detail,
            Some(&admin),
            json!({"revision":1,"config":disabled})
        )
        .await
        .1["code"],
        1001
    );
    let disabled = data(
        call(
            &mut app,
            "PUT",
            &detail,
            Some(&admin),
            json!({"revision":revision,"config":disabled}),
        )
        .await,
    );
    assert_eq!(
        call(&mut app, "GET", &read_path, Some(new_token), Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );

    let mut expired = disabled["config"].clone();
    expired["enabled"] = json!(true);
    expired["expires_on"] = json!("2020-01-01");
    conn.execute(
        "UPDATE workload_api_links SET config=?1 WHERE id=?2",
        postgres_compat::params![expired.to_string(), id],
    )
    .unwrap();
    assert_eq!(
        call(&mut app, "GET", &read_path, Some(new_token), Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let audited: String = conn.query_row("SELECT string_agg(coalesce(before_json,'')||coalesce(after_json,''),' ') FROM audit_log WHERE table_name='workload_api_links'", [], |row| row.get(0)).unwrap();
    assert!(!audited.contains(token) && !audited.contains(new_token));
}

fn january_access(workload: bool, receivables: bool, statistics: bool) -> Value {
    let mut scope = config();
    scope["through_month"] = json!(FIRST_MONTH);
    scope["access"] = json!({"employee_workload":workload,"testing_receivables":receivables,"analysis_statistics":statistics});
    scope
}

fn receivable_fixture(conn: &Connection) {
    conn.execute_batch(
        "INSERT INTO project_groups(id,name,division_id) VALUES(710001,'API lab',710001);
         INSERT INTO projects(id,group_id,name) VALUES(710001,710001,'API project');
         INSERT INTO methods(id,name,coefficient,amount) VALUES(710001,'Frozen price',99,12.50),(710002,'Legacy price',7,10.05);
         INSERT INTO work_records(id,business_no,project_id,group_id,method_id,user_name,subject_user_id,
             quantity,coefficient_snapshot,unit_price_snapshot,multiplier,recorded_at,detection_division_id,ownership_status,high_item)
           SELECT ids,'billing-'||ids,710001,710001,method,'fixture',710001,qty,2,price,factor,stamp,department,ownership,'fixture high item'
             FROM (VALUES
              (711201,710001,2,12.50,2,'2025-12-31T16:00:00Z',710001,'confirmed'),
              (711202,710002,1,NULL,1,'2026-01-06T12:00:00',710001,'confirmed'),
              (711203,710001,1,0.005,1,'2026-01-06T12:00:00',710001,'confirmed'),
              (711204,710001,4,12.50,50,'2026-01-30T12:00:00',710001,'confirmed'),
              (711205,710001,100,12.50,1,'2026-01-30T12:00:00',710001,'confirmed'),
              (711206,710001,100,12.50,1,'2026-01-30T12:00:00',710002,'confirmed'),
              (711207,710001,100,12.50,1,'2026-01-30T12:00:00',NULL,'confirmed'),
              (711208,710001,100,12.50,1,'2026-01-30T12:00:00',710001,'pending_confirmation'),
              (711209,710001,100,12.50,1,'2026-01-30T12:00:00',710001,'confirmed'),
              (711210,710001,100,12.50,1,'2026-01-31T16:00:00Z',710001,'confirmed'),
              (711211,710001,1,12.50,0,'2026-01-06T12:00:00',710001,'confirmed')
           ) AS fixture(ids,method,qty,price,factor,stamp,department,ownership);
         UPDATE methods SET amount=900 WHERE id=710001;
         UPDATE work_records SET unit_price_snapshot=NULL WHERE id=711202;
         UPDATE work_records SET detection_type_snapshot='辅助工作' WHERE id=711205;
         UPDATE work_records SET deleted_at='2026-02-01T13:00:00+08' WHERE id=711209;
         INSERT INTO step_detections(id,method_id,quantity,unit_price,multiplier,created_by_user_id,project_id,group_id,accounting_scope)
           VALUES(712001,710001,10,3.5,50,710001,710001,710001,jsonb_build_object('id',711204,'detection_division_id',710001,'detection_type_snapshot','test type','high_item','fixture high item')),
                 (712002,710001,10,3.5,50,710001,710001,710001,jsonb_build_object('detection_division_id',710002));
         INSERT INTO detection_steps(id,detection_id,name_snapshot,coefficient_snapshot,sort_order) VALUES(712001,712001,'step A',2,0);
         INSERT INTO detection_quantity_groups(id,detection_id,name,quantity) VALUES(712001,712001,'four',4);
         INSERT INTO step_work_entries(work_record_id,detection_id,group_id,step_id,rework) VALUES(711204,712001,712001,712001,FALSE);
         INSERT INTO step_detection_charges(id,detection_id,quantity,unit_price,multiplier,charged_at,voided_at) VALUES
           (713001,712001,4,3.5,50,'2026-01-31T15:59:59.999999Z',NULL),
           (713002,712001,6,3.5,100,'2026-01-31T15:59:59.999999Z',NULL),
           (713003,712001,10,3.5,70,'2026-01-31T15:59:59.999999Z','2026-02-01T13:00:00+08'),
           (713004,712001,10,3.5,200,'2026-01-31T16:00:00Z',NULL),
           (713005,712002,10,3.5,50,'2026-01-29T12:00:00+08',NULL);
         INSERT INTO auxiliary_work_records(id,user_id,user_name_snapshot,auxiliary_work_name_snapshot,quantity,coefficient_snapshot,recorded_at,detection_division_id,status)
           VALUES(711205,710001,'old name','linked auxiliary',100,2,'2026-01-30T12:00:00',710001,'有效'),
                 (711220,710001,'old name','independent auxiliary',3,2,'2026-01-30T12:00:00',710001,'有效');
         UPDATE work_records SET source_type='auxiliary_work',source_record_id=711205 WHERE id=711205;",
    ).unwrap();
}

#[tokio::test]
async fn receivables_use_effective_billing_and_keep_integer_totals_between_pages() {
    let (pool, admin, _) = fixture();
    let conn = pool.get().unwrap();
    receivable_fixture(&conn);
    let mut app = router(pool.clone());
    let missing_token = call(&mut app, "GET", RECEIVABLES, None, Value::Null).await;
    assert_eq!(missing_token.0, StatusCode::UNAUTHORIZED);
    let legacy = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), config()).await);
    assert_eq!(
        call(
            &mut app,
            "GET",
            RECEIVABLES,
            legacy["token"].as_str(),
            Value::Null
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );

    let issued = data(
        call(
            &mut app,
            "POST",
            ADMIN_PATH,
            Some(&admin),
            january_access(true, true, false),
        )
        .await,
    );
    let token = issued["token"].as_str();
    let first = integration_data(
        call(
            &mut app,
            "GET",
            &format!("{RECEIVABLES}?limit=1"),
            token,
            Value::Null,
        )
        .await,
    );
    assert_eq!(first["totalCount"], 6);
    assert_eq!(first["totalAmountCents"], "286006");
    assert_eq!(first["firstMonth"], "2026-01");
    assert_eq!(first["throughMonth"], "2026-01");
    assert_eq!(first["items"][0]["businessDate"], "2026-01-01");
    assert_eq!(first["items"][0]["amountCents"], "5000");
    assert_eq!(first["items"][0]["state"], "accrued");
    assert_eq!(first["items"][0]["quantity"], "0");
    assert_eq!(first["items"][0]["billedQuantity"], 2);
    assert_eq!(first["items"][0]["employeeCode"], "000710A");
    assert_eq!(first["items"][0]["documentNo"], "billing-711201");
    let resume = |endpoint: &str| {
        format!(
            "{endpoint}?snapshot={}&afterId={}",
            first["snapshot"].as_str().unwrap(),
            first["nextAfterId"].as_str().unwrap()
        )
    };
    let workload = integration_data(
        call(
            &mut app,
            "GET",
            &format!("{ENDPOINT}?limit=1"),
            token,
            Value::Null,
        )
        .await,
    );
    assert_eq!(workload["totalAmountCents"], "0");
    assert_eq!(
        call(&mut app, "GET", &resume(ENDPOINT), token, Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );

    conn.execute(
        "UPDATE step_detection_charges SET voided_at=CURRENT_TIMESTAMP WHERE id=713001",
        [],
    )
    .unwrap();
    let rest =
        integration_data(call(&mut app, "GET", &resume(RECEIVABLES), token, Value::Null).await);
    let amounts = rest["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["amountCents"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(amounts, ["1005", "1", "0", "70000", "210000"]);
    assert_eq!(rest["totalAmountCents"], first["totalAmountCents"]);
    assert_eq!(rest["hasMore"], false);
    let fresh = integration_data(call(&mut app, "GET", RECEIVABLES, token, Value::Null).await);
    assert_eq!(fresh["totalAmountCents"], "216006");

    conn.execute(
        "UPDATE work_records SET method_id=NULL,unit_price_snapshot=NULL WHERE id=711202",
        [],
    )
    .unwrap();
    let unpriced = call(&mut app, "GET", RECEIVABLES, token, Value::Null).await;
    assert_eq!(unpriced.0, StatusCode::BAD_REQUEST);
    assert!(unpriced.1["message"]
        .as_str()
        .unwrap()
        .contains("缺少有效单价"));
    assert!(unpriced.1["data"].is_null());

    let mut old_shape = config();
    old_shape["through_month"] = json!(FIRST_MONTH);
    let path = format!("{ADMIN_PATH}/{}", issued["link"]["id"]);
    let revision = issued["link"]["revision"].clone();
    let unchanged = data(
        call(
            &mut app,
            "PUT",
            &path,
            Some(&admin),
            json!({"config":old_shape,"revision":revision}),
        )
        .await,
    );
    assert_eq!(unchanged["config"]["access"]["testing_receivables"], true);
    data(
        call(
            &mut app,
            "PUT",
            &path,
            Some(&admin),
            json!({
                "config":january_access(true, false, false), "revision": unchanged["revision"]
            }),
        )
        .await,
    );
    assert_eq!(
        call(&mut app, "GET", &resume(RECEIVABLES), token, Value::Null)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn step_receivables_only_link_a_confirmed_worker_per_charge() {
    let (pool, admin, _) = fixture();
    let conn = pool.get().unwrap();
    receivable_fixture(&conn);
    conn.execute_batch(
        "INSERT INTO users(id,username,password,division_id,role_id,employee_no)
           VALUES(710002,'api-second-detector','unused',710001,710001,'000710B');
         UPDATE step_detections SET created_by_user_id=710002 WHERE id=712001;
         UPDATE work_records SET subject_user_id=710002 WHERE id=711209;
         INSERT INTO detection_quantity_groups(id,detection_id,name,quantity,billing_multiplier)
           VALUES(712003,712001,'six',6,100);
         INSERT INTO work_records(id,business_no,project_id,group_id,method_id,user_name,subject_user_id,
             quantity,recorded_at,detection_division_id,ownership_status)
           SELECT ids,'billing-'||ids,710001,710001,710001,'fixture',worker,qty,'2026-01-30T12:00:00',710001,'confirmed'
           FROM (VALUES(711230,710001,3),(711231,710002,3),(711232,710002,1)) AS fixture(ids,worker,qty);
         INSERT INTO step_work_entries(work_record_id,detection_id,group_id,step_id,rework) VALUES
           (711209,712001,712001,712001,FALSE),(711230,712001,712003,712001,FALSE),
           (711231,712001,712003,712001,FALSE),(711232,712001,712001,712001,TRUE);
         INSERT INTO step_detection_charges(id,detection_id,rework_record_id,quantity,unit_price,multiplier,charged_at)
           VALUES(713006,712001,711232,1,3.5,75,'2026-01-31T15:59:59Z');",
    ).unwrap();
    let mut app = router(pool);
    let issued = data(
        call(
            &mut app,
            "POST",
            ADMIN_PATH,
            Some(&admin),
            january_access(false, true, false),
        )
        .await,
    );
    for (update, expected_code, expected_name, rework_code) in [
        ("", "", "", "000710B"),
        ("UPDATE work_records SET subject_user_id=710002 WHERE id=711230", "000710B", "api-second-detector", "000710B"),
        ("UPDATE work_records SET detection_division_id=710002 WHERE id=711230", "", "", "000710B"),
        ("UPDATE work_records SET detection_division_id=710001, ownership_status='pending_confirmation' WHERE id=711230", "", "", "000710B"),
        ("UPDATE work_records SET ownership_status='confirmed' WHERE id=711230; UPDATE users SET employee_no=NULL WHERE id=710002", "", "", ""),
    ] {
        if !update.is_empty() {
            conn.execute_batch(update).unwrap();
        }
        let snapshot = integration_data(
            call(&mut app, "GET", RECEIVABLES, issued["token"].as_str(), Value::Null).await,
        );
        assert_eq!(snapshot["totalCount"], 7);
        assert_eq!(snapshot["totalAmountCents"], "312256");
        let charge = |id: &str| {
            snapshot["items"].as_array().unwrap().iter().find(|row| row["id"] == id).unwrap()
        };
        assert_eq!(charge("1426002")["employeeCode"], "000710A");
        assert_eq!(charge("1426002")["employeeName"], "api-detector");
        assert_eq!(charge("1426004")["employeeCode"], expected_code);
        assert_eq!(charge("1426004")["employeeName"], expected_name);
        assert_eq!(charge("1426012")["employeeCode"], rework_code);
        assert_eq!(charge("1426012")["documentNo"], "billing-711232");
        assert_eq!(charge("1426012")["quantity"], "0");
    }
}

#[tokio::test]
async fn external_reports_follow_existing_statistics_and_require_separate_grants() {
    let (pool, admin, _) = fixture();
    let conn = pool.get().unwrap();
    receivable_fixture(&conn);
    let mut app = router(pool);
    let summary_path = format!("{STATISTICS}/summary?groupBy=month");
    let amount_path = format!("{STATISTICS}/sheet3");
    let legacy = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), config()).await);
    assert_eq!(
        call(
            &mut app,
            "GET",
            &summary_path,
            legacy["token"].as_str(),
            Value::Null
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );

    let scoped = data(
        call(
            &mut app,
            "POST",
            ADMIN_PATH,
            Some(&admin),
            january_access(false, false, true),
        )
        .await,
    );
    let stats_only = scoped["token"].as_str();
    for denied in [
        ENDPOINT,
        RECEIVABLES,
        &amount_path,
        &format!("{STATISTICS}/summary?start=2026-01-01&end=2026-02-01"),
    ] {
        assert_eq!(
            call(&mut app, "GET", denied, stats_only, Value::Null)
                .await
                .0,
            StatusCode::FORBIDDEN,
            "{denied}"
        );
    }
    let summary =
        integration_data(call(&mut app, "GET", &summary_path, stats_only, Value::Null).await);
    assert_eq!(summary["start"], "2026-01-01");
    assert_eq!(summary["end"], "2026-01-31");
    assert_eq!(summary["result"]["details"][0]["period"], "2026-01");
    assert_eq!(summary["result"]["total_quantity"], 112);

    let access = january_access(false, true, true);
    let issued = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), access.clone()).await);
    let token = issued["token"].as_str();
    for report in [
        "by-user",
        "by-project",
        "by-type",
        "by-instrument",
        "by-division",
        "sheet1",
        "sheet2",
        "sheet3",
        "sheet4",
        "sheet5",
        "sheet6",
        "sheet7",
        "sheet8",
        "sheet9",
        "sheet10",
        "sheet11",
        "sheet12",
        "sheet13",
        "workload-report",
    ] {
        let response = call(
            &mut app,
            "GET",
            &format!("{STATISTICS}/{report}"),
            token,
            Value::Null,
        )
        .await;
        assert_eq!(response.0, StatusCode::OK, "{report}: {}", response.1);
        let result = integration_data(response);
        assert_eq!(result["report"], report);
        let rows = &result["result"];
        match report {
            "sheet3" | "sheet4" | "sheet7" | "sheet8" => {
                let amount: f64 = rows
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|row| row["total_amount"].as_f64().unwrap())
                    .sum();
                assert!((amount - 2860.055).abs() < 1e-9, "{report}: {amount}");
            }
            "by-user" | "sheet6" | "sheet13" => assert_eq!(rows[0]["employee_no"], "000710A"),
            "workload-report" => {
                assert_eq!(rows["summary"]["auxiliary_quantity"], 103);
                assert_eq!(rows["summary"]["record_count"], 7);
                assert_eq!(rows["people"][0]["employee_no"], "000710A");
                assert_eq!(rows["details"]["items"][0]["employee_no"], "000710A");
            }
            _ => {}
        }
    }
    let sheet5 = |page| format!("{STATISTICS}/sheet5?page={page}&pageSize=1");
    let first = integration_data(call(&mut app, "GET", &sheet5(1), token, Value::Null).await);
    assert_eq!(first["result"]["hasMore"], true);
    assert_eq!(first["result"]["items"].as_array().unwrap().len(), 1);
    let second = integration_data(call(&mut app, "GET", &sheet5(2), token, Value::Null).await);
    assert_ne!(first["result"]["items"], second["result"]["items"]);

    let mut auxiliary_only = january_access(false, false, true);
    auxiliary_only["kind"] = json!("auxiliary");
    let auxiliary = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), auxiliary_only).await);
    let token = auxiliary["token"].as_str();
    assert_eq!(
        call(
            &mut app,
            "GET",
            &format!("{STATISTICS}/sheet2"),
            token,
            Value::Null
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    let summary = integration_data(call(&mut app, "GET", &summary_path, token, Value::Null).await);
    assert_eq!(summary["result"]["total_quantity"], 103);

    let mut invalid = access;
    invalid["kind"] = json!("auxiliary");
    assert_eq!(
        call(&mut app, "POST", ADMIN_PATH, Some(&admin), invalid)
            .await
            .1["code"],
        1001
    );
}

#[tokio::test]
async fn legacy_digest_requires_rotation_without_changing_its_scope() {
    let (pool, admin, _) = fixture();
    let legacy = format!("lfw_{}", "a".repeat(64));
    let conn = pool.get().unwrap();
    let id: i64 = conn
        .query_row(
            "INSERT INTO workload_api_links(token_digest,config) VALUES(?1,?2) RETURNING id",
            postgres_compat::params![
                format!("{:x}", Sha256::digest(legacy.as_bytes())),
                config().to_string()
            ],
            |row| row.get(0),
        )
        .unwrap();
    let mut app = router(pool);
    assert_eq!(
        call(&mut app, "GET", ENDPOINT, Some(&legacy), Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let list = data(call(&mut app, "GET", ADMIN_PATH, Some(&admin), Value::Null).await);
    assert_eq!(list["endpoint"], ENDPOINT);
    assert_eq!(list["links"][0]["needs_rotation"], true);
    let issued = data(
        call(
            &mut app,
            "POST",
            &format!("{ADMIN_PATH}/{id}/rotate"),
            Some(&admin),
            json!({"revision":1}),
        )
        .await,
    );
    assert_eq!(issued["link"]["config"], config());
    assert_eq!(issued["link"]["needs_rotation"], false);
    integration_data(
        call(
            &mut app,
            "GET",
            ENDPOINT,
            issued["token"].as_str(),
            Value::Null,
        )
        .await,
    );
}

#[tokio::test]
async fn delete_requires_admin_and_current_revision_and_revokes_only_that_link() {
    let (pool, admin, wildcard_user) = fixture();
    let conn = pool.get().unwrap();
    conn.execute_batch(
        "INSERT INTO auxiliary_work_records(user_id,user_name_snapshot,auxiliary_work_name_snapshot,quantity,coefficient_snapshot,recorded_at,detection_division_id,status)
           VALUES(710001,'api-detector','first',2,1,'2026-01-05T12:00:00',710001,'有效'),
                 (710001,'api-detector','second',3,1,'2026-01-06T12:00:00',710001,'有效');",
    )
    .unwrap();
    let mut app = router(pool.clone());
    let issued = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), config()).await);
    let token = issued["token"].as_str().unwrap();
    let id = issued["link"]["id"].as_i64().unwrap();
    let revision = issued["link"]["revision"].as_i64().unwrap();
    let detail = format!("{ADMIN_PATH}/{id}");
    let original_delete = format!("{detail}?revision={revision}");
    let denied = call(
        &mut app,
        "DELETE",
        &original_delete,
        Some(&wildcard_user),
        Value::Null,
    )
    .await;
    assert_eq!(denied.1["code"], 1003);

    let mut renamed = config();
    renamed["name"] = json!("已调整名称的接入");
    let current = data(
        call(
            &mut app,
            "PUT",
            &detail,
            Some(&admin),
            json!({"revision": revision, "config": renamed}),
        )
        .await,
    );
    let stale = call(
        &mut app,
        "DELETE",
        &original_delete,
        Some(&admin),
        Value::Null,
    )
    .await;
    assert_eq!(stale.1["code"], 1001);
    let other = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), config()).await);
    let other_token = other["token"].as_str().unwrap();
    let first_path = format!("{ENDPOINT}?afterId=0&limit=1");
    let continuation = |page: Value| {
        assert_eq!(page["totalCount"], 2);
        assert_eq!(page["hasMore"], true);
        format!(
            "{ENDPOINT}?limit=1&snapshot={}&afterId={}",
            page["snapshot"].as_str().unwrap(),
            page["nextAfterId"].as_str().unwrap()
        )
    };
    let next_path = continuation(integration_data(
        call(&mut app, "GET", &first_path, Some(token), Value::Null).await,
    ));
    let other_next = continuation(integration_data(
        call(&mut app, "GET", &first_path, Some(other_token), Value::Null).await,
    ));
    let delete_path = format!("{detail}?revision={}", current["revision"]);
    data(call(&mut app, "DELETE", &delete_path, Some(&admin), Value::Null).await);
    let list = data(call(&mut app, "GET", ADMIN_PATH, Some(&admin), Value::Null).await);
    assert_eq!(list["links"], json!([other["link"]]));
    for path in [&first_path, &next_path] {
        assert_eq!(
            call(&mut app, "GET", path, Some(token), Value::Null)
                .await
                .0,
            StatusCode::UNAUTHORIZED
        );
    }
    let remaining =
        integration_data(call(&mut app, "GET", &other_next, Some(other_token), Value::Null).await);
    assert_eq!(remaining["totalCount"], 2);
    assert_eq!(remaining["items"][0]["quantity"], "3");
    let fresh =
        integration_data(call(&mut app, "GET", &first_path, Some(other_token), Value::Null).await);
    assert_eq!(fresh["totalCount"], 2);

    let (actor, detail, before, after): (String, String, String, Option<String>) = conn
        .query_row(
            "SELECT operator_username_snapshot,detail,before_json,after_json FROM audit_log
             WHERE table_name='workload_api_links' AND action='delete' AND record_id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(actor, "admin");
    assert!(detail.contains("已调整名称的接入"));
    assert!(!detail.contains(token) && !detail.contains(&digest(token)));
    assert_eq!(
        serde_json::from_str::<Value>(&before).unwrap(),
        current["config"]
    );
    assert_eq!(after, None);
}

#[tokio::test]
async fn scoped_snapshot_pages_use_employee_codes_and_deduplicated_workload() {
    let (pool, admin, _) = fixture();
    let conn = pool.get().unwrap();
    conn.execute_batch(
        "INSERT INTO project_groups(id,name,division_id) VALUES(710001,'Integration lab',710001);
         INSERT INTO projects(id,group_id,name) VALUES(710001,710001,'Integration project');
         INSERT INTO methods(id,name,method_code,coefficient,amount) VALUES(710001,'Integration method','TEST-WORKLOAD-API',99,123);
         INSERT INTO step_detections(id,method_id,quantity,unit_price,multiplier,created_by_user_id) VALUES(710001,710001,6,123,1,710001);
         INSERT INTO detection_steps(id,detection_id,name_snapshot,coefficient_snapshot,sort_order)
           VALUES(710001,710001,'first',1,0),(710002,710001,'second',2,1),(710003,710001,'third',3,2);
         INSERT INTO detection_quantity_groups(id,detection_id,name,quantity) VALUES(710001,710001,'All samples',6);
         INSERT INTO work_records(id,business_no,project_id,group_id,method_id,user_name,subject_user_id,created_by_user_id,
             quantity,coefficient_snapshot,recorded_at,detection_division_id,ownership_status)
           SELECT ids,'fixture-'||ids,710001,710001,710001,'legacy name',710001,(SELECT id FROM users WHERE username='admin'),
              quantity,coefficient,recorded_at,department,ownership FROM (VALUES
              (711001,6,1,'2026-01-02T12:00:00',710001,'confirmed'),(711002,6,2,'2026-01-03T12:00:00',710001,'confirmed'),
              (711003,6,3,'2026-01-31T23:59:59.500',710001,'confirmed'),(711004,2,3,'2026-01-31T23:59:59.900',710001,'confirmed'),
              (711005,4,2,'2026-01-15T12:00:00',710001,'confirmed'),(711006,99,1,'2026-01-15T12:00:00',710002,'confirmed'),
              (711007,99,1,'2026-01-15T12:00:00',NULL,'confirmed'),(711008,99,1,'2026-01-15T12:00:00',710001,'pending_confirmation'),
              (711009,99,1,'2026-02-01T00:00:00',710001,'confirmed')
           ) AS fixture(ids,quantity,coefficient,recorded_at,department,ownership);
         INSERT INTO step_work_entries(work_record_id,detection_id,group_id,step_id,rework)
           VALUES(711001,710001,710001,710001,FALSE),(711002,710001,710001,710002,FALSE),
                 (711003,710001,710001,710003,FALSE),(711004,710001,710001,710003,TRUE);
         INSERT INTO auxiliary_work_records(id,user_id,user_name_snapshot,auxiliary_work_name_snapshot,quantity,coefficient_snapshot,recorded_at,detection_division_id,status)
           VALUES(711001,710001,'old name','independent zero',2,0,'2026-01-16T12:00:00',710001,'有效'),
                 (711005,710001,'old name','linked mirror',4,2,'2026-01-15T12:00:00',710001,'有效'),
                 (711010,710001,'old name','voided',100,1,'2026-01-15T12:00:00',710001,'作废');
         UPDATE work_records SET source_type='auxiliary_work',source_record_id=711005 WHERE id=711005;",
    ).unwrap();
    let mut app = router(pool.clone());
    let mut scope = config();
    scope["through_month"] = json!(FIRST_MONTH);
    let issued = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), scope.clone()).await);
    let token = issued["token"].as_str().unwrap();
    let first = integration_data(
        call(
            &mut app,
            "GET",
            &format!("{ENDPOINT}?limit=1"),
            Some(token),
            Value::Null,
        )
        .await,
    );
    assert_eq!(first["totalCount"], 6);
    assert_eq!(first["firstMonth"], FIRST_MONTH);
    assert_eq!(first["throughMonth"], FIRST_MONTH);
    assert_eq!(first["totalAmountCents"], "0");
    assert_eq!(first["items"][0]["id"], "1422001");
    assert_eq!(first["items"][0]["quantity"], "6");
    assert_eq!(first["items"][0]["employeeCode"], "000710A");
    assert_eq!(first["items"][0]["amountCents"], "0");
    let next_path = format!(
        "{ENDPOINT}?snapshot={}&afterId={}",
        first["snapshot"].as_str().unwrap(),
        first["nextAfterId"].as_str().unwrap()
    );
    let mut outside = scope.clone();
    outside["departments"] = json!({"mode":"selected","ids":[710002]});
    let other = data(call(&mut app, "POST", ADMIN_PATH, Some(&admin), outside).await);
    assert_eq!(
        call(
            &mut app,
            "GET",
            &next_path,
            other["token"].as_str(),
            Value::Null
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        call(
            &mut app,
            "GET",
            &format!("{ENDPOINT}?month=2026-01"),
            Some(token),
            Value::Null
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        call(
            &mut app,
            "GET",
            &format!("{ENDPOINT}?kind=auxiliary"),
            Some(token),
            Value::Null
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );

    conn.execute(
        "UPDATE work_records SET deleted_at='2026-02-01T13:00:00' WHERE id IN(711003,711005)",
        [],
    )
    .unwrap();
    let rest = integration_data(call(&mut app, "GET", &next_path, Some(token), Value::Null).await);
    assert_eq!(rest["snapshot"], first["snapshot"]);
    assert_eq!(rest["totalCount"], first["totalCount"]);
    assert_eq!(rest["hasMore"], false);
    let rows = rest["items"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[0]["id"], "1422002");
    assert_eq!(rows[0]["quantity"], "0");
    assert_eq!(rows[0]["project"], "");
    assert_eq!(rows[2]["quantity"], "18");
    assert_eq!(rows[2]["businessDate"], "2026-01-31");
    assert_eq!(rows[3]["quantity"], "6");
    assert_eq!(rows[3]["employeeCode"], "000710A");
    assert_eq!(rows[3]["employeeName"], "api-detector");
    assert!(rows[3].get("employeeId").is_none() && rows[3].get("createdBy").is_none());
    assert_eq!(rest["nextAfterId"], rows[4]["id"]);
    let fresh = integration_data(
        call(
            &mut app,
            "GET",
            &format!("{ENDPOINT}?limit=1"),
            Some(token),
            Value::Null,
        )
        .await,
    );
    assert_eq!(fresh["totalCount"], 4);
    let old_page = format!(
        "{ENDPOINT}?snapshot={}&afterId={}",
        fresh["snapshot"].as_str().unwrap(),
        fresh["nextAfterId"].as_str().unwrap()
    );
    let mut auxiliary_only = scope;
    auxiliary_only["kind"] = json!("auxiliary");
    let path = format!("{ADMIN_PATH}/{}", issued["link"]["id"]);
    data(
        call(
            &mut app,
            "PUT",
            &path,
            Some(&admin),
            json!({"config":auxiliary_only,"revision":issued["link"]["revision"]}),
        )
        .await,
    );
    assert_eq!(
        call(&mut app, "GET", &old_page, Some(token), Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let fresh = integration_data(call(&mut app, "GET", ENDPOINT, Some(token), Value::Null).await);
    assert_eq!(fresh["totalCount"], 1);
    assert_eq!(fresh["items"][0]["id"], "1422002");
    conn.execute("UPDATE users SET employee_no=NULL WHERE id=710001", [])
        .unwrap();
    let missing = call(&mut app, "GET", ENDPOINT, Some(token), Value::Null).await;
    assert_eq!(missing.0, StatusCode::BAD_REQUEST);
    assert!(missing.1["message"]
        .as_str()
        .unwrap()
        .contains("未绑定人员工号"));
}
