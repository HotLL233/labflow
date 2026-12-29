use crate::api::run_blocking;
use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::ApiResponse;
use crate::repo::tour_repo::{
    self, TourChapterRecord, TourChapterRevisionRecord, TourChapterUpsertInput, UserTourState,
};
use crate::service::authz_service;
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Serialize)]
struct TourChaptersBundle {
    chapters: Vec<TourChapterRecord>,
    revision_counts: HashMap<String, i64>,
}

#[derive(Deserialize)]
struct RollbackRequest {
    revision_id: i64,
}

fn require_tour_admin(ctx: &authz_service::AuthContext) -> Result<()> {
    if ctx.is_system_admin() {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "仅系统管理员可录制、修改或管理操作向导".into(),
        ))
    }
}

pub fn router(pool: DbPool) -> Router {
    Router::new()
        .route(
            "/api/users/me/tour-state",
            get(get_my_tour_state).put(put_my_tour_state),
        )
        .route(
            "/api/tour/chapters",
            get(list_chapters).post(create_custom_chapter),
        )
        .route(
            "/api/tour/chapters/:chapter_id",
            put(upsert_chapter).delete(delete_custom_chapter),
        )
        .route(
            "/api/tour/chapters/:chapter_id/revisions",
            get(list_revisions),
        )
        .route(
            "/api/tour/chapters/:chapter_id/rollback",
            post(rollback_chapter),
        )
        .route(
            "/api/tour/chapters/:chapter_id/reset-builtin",
            post(reset_builtin_chapter),
        )
        .with_state(pool)
}

async fn get_my_tour_state(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<UserTourState>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        let state = tour_repo::get_user_state(&pool, ctx.user.id)?;
        Ok(Json(ApiResponse::ok(state)))
    })
    .await
}

async fn put_my_tour_state(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Json(body): Json<UserTourState>,
) -> Result<Json<ApiResponse<UserTourState>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        let saved = tour_repo::save_user_state(&pool, ctx.user.id, body)?;
        Ok(Json(ApiResponse::ok(saved)))
    })
    .await
}

async fn list_chapters(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<TourChaptersBundle>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        let chapters = tour_repo::list_chapters(&pool)?;
        let revision_counts = if ctx.is_system_admin() {
            tour_repo::list_revision_counts(&pool)?
        } else {
            HashMap::new()
        };
        Ok(Json(ApiResponse::ok(TourChaptersBundle {
            chapters,
            revision_counts,
        })))
    })
    .await
}

async fn create_custom_chapter(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Json(body): Json<TourChapterUpsertInput>,
) -> Result<Json<ApiResponse<TourChapterRecord>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        require_tour_admin(&ctx)?;
        let created = tour_repo::create_custom_chapter(&pool, body, &ctx.user.username)?;
        Ok(Json(ApiResponse::ok(created)))
    })
    .await
}

async fn upsert_chapter(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(chapter_id): Path<String>,
    Json(body): Json<TourChapterUpsertInput>,
) -> Result<Json<ApiResponse<TourChapterRecord>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        require_tour_admin(&ctx)?;
        let updated =
            tour_repo::upsert_chapter_with_backup(&pool, &chapter_id, body, &ctx.user.username)?;
        Ok(Json(ApiResponse::ok(updated)))
    })
    .await
}

async fn list_revisions(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(chapter_id): Path<String>,
) -> Result<Json<ApiResponse<Vec<TourChapterRevisionRecord>>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        require_tour_admin(&ctx)?;
        let revisions = tour_repo::list_revisions(&pool, &chapter_id)?;
        Ok(Json(ApiResponse::ok(revisions)))
    })
    .await
}

async fn rollback_chapter(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(chapter_id): Path<String>,
    Json(body): Json<RollbackRequest>,
) -> Result<Json<ApiResponse<TourChapterRecord>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        require_tour_admin(&ctx)?;
        let restored =
            tour_repo::rollback_chapter(&pool, &chapter_id, body.revision_id, &ctx.user.username)?;
        Ok(Json(ApiResponse::ok(restored)))
    })
    .await
}

async fn reset_builtin_chapter(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(chapter_id): Path<String>,
) -> Result<Json<ApiResponse<()>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        require_tour_admin(&ctx)?;
        tour_repo::reset_builtin_chapter(&pool, &chapter_id, &ctx.user.username)?;
        Ok(Json(ApiResponse::ok(())))
    })
    .await
}

async fn delete_custom_chapter(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(chapter_id): Path<String>,
) -> Result<Json<ApiResponse<()>>> {
    run_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        require_tour_admin(&ctx)?;
        tour_repo::delete_custom_chapter(&pool, &chapter_id, &ctx.user.username)?;
        Ok(Json(ApiResponse::ok(())))
    })
    .await
}
