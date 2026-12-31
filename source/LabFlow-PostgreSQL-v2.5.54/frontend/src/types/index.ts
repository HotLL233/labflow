export interface ProjectGroup {
  id: number;
  name: string;
  sort_order: number;
  description?: string;
  created_at: string;
  project_count?: number;
  project_names?: string;
  rd_record_count?: number;
  returned_sender_names?: string | null;
  show_in_work?: boolean;
  show_in_rd?: boolean;
  show_in_sample_info?: boolean;
  division_id?: number | null;
  division_name?: string | null;
}

// ========== v0.4.24: 事业部 ==========
export interface Division {
  id: number;
  name: string;
  sort_order: number;
  lab_count?: number;
  color?: string;
  is_active?: boolean;
  show_in_work?: boolean;
  show_in_rd?: boolean;
  show_in_sample_info?: boolean;
  code?: string;
  manager_user_id?: number | null;
  manager_username?: string;
}

// v0.2.17: 卡片独立 — Project 简化
export interface Project {
  id: number;
  name: string;
  full_name?: string;
  notes: string;
  sort_order?: number;
  is_active?: boolean;
  show_in_work?: boolean;
  show_in_rd?: boolean;
  show_in_sample_info?: boolean;
  lab_ids: number[];
  lab_names: string[];
  method_ids: number[];
  method_names: string[];
  created_at: string;
  group_name?: string;
  coefficient?: number;
  method_type?: string;
  high_item?: string | null;
  project_status?: 'ongoing' | 'archived';
  project_division_id?: number | null;
  project_division_name?: string;
  collaboration_division_ids?: number[];
  collaboration_division_names?: string[];
  archived_at?: string | null;
  archived_by?: string | null;
}

// v0.2.17: 新增 Method 类型
export interface Method {
  id: number;
  method_code: string;
  name: string;
  full_name: string;
  duration_minutes?: number | null;
  coefficient: number;
  method_config_revision?: string;
  multiplier: number;
  amount?: number;
  notes: string;
  is_active: boolean;
  show_in_work?: boolean;
  show_in_rd?: boolean;
  show_in_sample_info?: boolean;
  is_common?: boolean;
  common_division_ids?: number[];
  type_ids: number[];
  type_names: string[];
  instrument_id?: number | null;
  instrument_code: string;
  instrument_name: string;
  instrument_type: string;
  created_at: string;
}

export interface Instrument {
  id: number;
  code: string;
  name: string;
  instrument_type: string;
  is_active: boolean;
  daily_capacity_minutes?: number;
  notes: string;
  created_at: string;
}

// v0.2.8: 方法类型
export interface MethodType {
  id: number;
  name: string;
  sort_order: number;
}

export interface WorkRecord {
  id: number;
  business_no: string;
  project_id: number;
  method_id?: number;
  source_method_id?: number | null;
  source_method_name?: string | null;
  multiplier_source?: string | null;
  method_default_multiplier_snapshot?: number | null;
  project_name?: string;
  group_name?: string;
  /// v2.3.19: 记录实验室，列表按实验室筛选/展示时使用
  group_id?: number | null;
  user_name: string;
  quantity: number;
  recorded_at: string;
  last_activity_at?: string;
  batch_no?: string;
  extra_info?: string;
  instrument?: string;
  instrument_code?: string;
  instrument_type?: string;
  method_name?: string;
  step_name?: string | null;
  step_rework?: boolean | null;
  method_type?: string;
  multiplier?: number;
  division_id?: number | null;
  created_at: string;
  status?: string;
  return_reason?: string;
  returned_by?: string;
  returned_at?: string | null;
  return_confirmed_at?: string | null;
  return_confirmed_by?: string;
  voided_at?: string | null;
  voided_by?: string;
  void_reason?: string;
  source_record_id?: number | null;
  source_business_no?: string | null;
  sampler?: string;
  sampled_at?: string;
  detected_by?: string;
  detected_at?: string;
  subject_user_id?: number | null;
  created_by_user_id?: number | null;
  business_user_id?: number | null;
  notes?: string;
  high_item?: string | null;
  coefficient_snapshot: number;
  extra_fields?: Record<string, any>;
  sequence_no?: number;
  display_seq?: string;
  workload_recorded?: boolean;
  recorded_quantity?: number;
  workload_recorders?: Array<{ user_id: number; username: string; quantity: number; entry_count: number }>;
  workload_unknown_recorder_entries?: number;
  workload_unknown_recorder_quantity?: number;
}

export interface MethodTypeVisibility {
  group_id: number;
  group_name: string;
  portal: 'work' | 'rd' | 'sample_info';
  is_visible: boolean;
}

export interface SampleRecord {
  id: number;
  group_id: number;
  group_name?: string;
  sample_name: string;
  sample_type?: string;
  quantity: number;
  sample_count?: number;
  unit?: string;
  batch_no?: string;
  user_name: string;
  recorded_at: string;
  submitted_at?: string;
  project_id?: number;
  notes?: string;
  extra_info?: string;
  created_at: string;
}

export interface AuditLog {
  id: number;
  user_id?: number | null;
  action: string;
  table_name: string;
  record_id: number | null;
  user_name: string;
  detail?: string;
  module: string;
  business_no: string;
  before_data?: Record<string, unknown> | null;
  after_data?: Record<string, unknown> | null;
  source: string;
  operator_user_id?: number | null;
  operator_username_snapshot?: string;
  business_user_id?: number | null;
  business_username_snapshot?: string;
  business_division_id?: number | null;
  business_division_name_snapshot?: string;
  created_at: string;
}

export interface RecordEvent {
  id: number;
  module: string;
  table_name: string;
  record_id: number;
  business_no: string;
  event_type: string;
  from_status?: string | null;
  to_status?: string | null;
  operator: string;
  operated_at: string;
  reason: string;
  before_data?: Record<string, unknown> | null;
  after_data?: Record<string, unknown> | null;
}

export interface TraceChainNode {
  id: number;
  business_no: string;
  display_seq?: string;
  sequence_no: number;
  status: string;
  created_at: string;
  source_record_id?: number | null;
  is_current: boolean;
}

export interface TraceWorkloadEntry {
  id: number;
  business_no: string;
  source_record_id: number;
  user_name: string;
  quantity: number;
  method_name: string;
  recorded_at: string;
  created_at: string;
  deleted_at?: string | null;
}

export interface TraceChainResponse {
  module: string;
  current_id: number;
  chain: TraceChainNode[];
  events: RecordEvent[];
  workloads: TraceWorkloadEntry[];
}

export interface StatsDetail {
  period: string;
  total_quantity: number;
  record_count: number;
  coefficient_score: number;
}

export interface StatsSummary {
  total_quantity: number;
  total_records: number;
  user_count: number;
  project_count: number;
  coefficient_score: number;
  details: StatsDetail[];
}

export interface UserStats {
  user_id?: number | null;
  user_name: string;
  total_quantity: number;
  record_count: number;
  coefficient_score: number;
}

export interface ProjectStats {
  project_id: number;
  project_name: string;
  group_name: string;
  total_quantity: number;
  record_count: number;
  coefficient_score: number;
}

export interface TypeStats {
  instrument_type: string;
  total_quantity: number;
  record_count: number;
  coefficient_score: number;
}

export interface InstrumentStats {
  instrument: string;
  instrument_type: string;
  total_quantity: number;
  record_count: number;
  user_count: number;
  coefficient_score: number;
  total_duration_minutes?: number;
  daily_capacity_minutes?: number;
  available_minutes?: number;
  saturation_rate?: number;
  saturation_status?: string;
  duration_record_count?: number;
}

// --- Record Update (user correction) ---
export interface RecordUpdate {
  user_name?: string;
  quantity?: number;
  recorded_at?: string;
  multiplier?: number;
}

// --- API Response ---
export interface ApiResponse<T> {
  code: number;
  message: string;
  data: T | null;
}

// --- Sample Stats ---
export interface GroupSampleStats {
  group_name: string;
  count: number;
  total_samples: number;
}

export interface ProjectSampleStats {
  project_name: string;
  group_name: string;
  count: number;
  total_samples: number;
}

export interface UserSampleStats {
  user_name: string;
  count: number;
  total_samples: number;
}

export interface SampleStats {
  total_count?: number;
  total_samples?: number;
  by_group?: GroupSampleStats[];
  by_project?: ProjectSampleStats[];
  by_user?: UserSampleStats[];
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

// --- Import Result (Excel导入返回结果) ---
export interface ImportResult {
  success: boolean;
  total_rows_read: number;
  inserted: number;
  updated: number;
  skipped: number;
  sheet_name: string;
  columns_found: string[];
  errors: string[];
  warnings: string[];
}

// v0.2.17: Method import summary
export interface ImportSummary {
  total_methods: number;
  total_projects: number;
  total_groups: number;
  by_type: { method_type: string; count: number }[];
}

export interface BackupStatus {
  auto_enabled: boolean;
  auto_interval_hours: number;
  max_backup_count: number;
  backup_mode?: 'database' | 'full';
  backup_sync_dir?: string | null;
  last_backup: string | null;
  backup_count: number;
  backup_files: { name: string; size: number; time: string; kind?: 'database' | 'full'; version?: string | null }[];
  db_size: number;
  tables: { table: string; rows: number; label?: string }[];
  backups_dir: string;
  pending_restore?: boolean;
  pending_restore_error?: string | null;
}

// v0.3.0: 导入映射配置
export interface ImportMapping {
  id: number;
  header_pattern: string;
  match_mode: string;
  target_table: string;
  default_type: string;
  priority: number;
  is_active: boolean;
}

// ========== v0.3.7: 导出预览数据类型 ==========

// Sheet 1 预览数据（后端 FlatRow = (实验室, 项目, 仪器, 方法, 倍率, 数量, 检测类型, 系数, 高项)）
// JSON 序列化后为含数字索引的 object
export interface Sheet1Row {
  0: string; // 实验室
  1: string; // 项目代号
  2: string; // 仪器
  3: string; // 检测方法
  4: number; // 单价倍率
  5: number; // 检测数量
  6: string; // 实际检测类型
  7: number; // 系数
  8: string | null; // 高项
}
export type Sheet1Data = [string, string, string, string, number, number, string, number, string | null][];

// Sheet 2: 仪器-汇总
export interface Sheet2Row {
  date: string;
  instrument: string;
  lab: string;
  project: string;
  method: string;
  quantity: number;
}

// Sheet 3: 项目-汇总
export interface Sheet3Row {
  project: string;
  lab: string;
  instrument: string;
  method: string;
  quantity: number;
  unit_price: number;  // 单价（原 amount）
  multiplier?: number;
}

// Sheet 4: 实验室-汇总
export interface Sheet4Row {
  lab: string;
  project: string;
  instrument: string;
  method: string;
  quantity: number;
  unit_price: number;  // 单价（原 amount）
  multiplier?: number;
}

// Sheet 5: 人员-汇总（原始记录）
export interface Sheet5Row {
  recorded_at: string;
  lab: string;
  project: string;
  method: string;
  method_type: string;
  quantity: number;
  user_name: string;
  high_item: string | null;
  instrument: string;
}

export interface AnalysisSheet5Row extends Sheet5Row {
  detection_department: string;
  sending_department: string;
  multiplier: number | null;
  coefficient: number | null;
  workload: number | null;
}

// Sheet 6: 人员汇总表
export interface Sheet6Row {
  user_name: string;
  project: string;
  instrument: string;
  method_type: string;
  method: string;
  coefficient: number;
  multiplier?: number;
  quantity: number;
  workload: number;
}

// Sheet 13: 人员工作量汇总（按检测类型逐行）
export interface Sheet13Row {
  user_id: number | null;
  user_name: string;
  method_type: string;
  coefficient: number;
  multiplier?: number;
  quantity: number;
  workload: number;
}

// Sheet 7: 实验室总表
export interface Sheet7Row {
  lab: string;
  project: string;
  method_type: string;
  unit_price: number;  // 单价（原 amount）
  quantity: number;
  multiplier?: number;
}

// Sheet 8: 项目总表
export interface Sheet8Row {
  project: string;
  method_type: string;
  unit_price: number;  // 单价（原 amount）
  quantity: number;
  multiplier?: number;
}

// Sheet 9: 仪器汇总表
export interface Sheet9Row {
  instrument: string;
  quantity: number;
  instrument_type: string;
}

// ========== v0.4.11: 帮助文档 ==========
export interface HelpDocument {
  id: number;
  title: string;
  filename: string;
  file_path: string;
  file_type: string;
  file_size: number;
  is_visible: boolean;
  sort_order: number;
  page_count: number;
  created_at: string;
  updated_at: string;
}

export interface TocItem {
  id: string;
  text: string;
  level: number;
  children: TocItem[];
}

export interface HelpArticle {
  id: number;
  title: string;
  content_html: string;
  toc_json: string | null;
  source_file: string | null;
  is_visible: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

// Sheet 10: 理化汇总表
export interface Sheet10Row {
  method: string;
  quantity: number;
}

// ========== v0.4.22: 样品信息登记 ==========
export interface SampleInfoRecord {
  id: number;
  business_no: string;
  display_seq?: string;
  status: string;
  seq_no: number;
  batch_no: string;
  user_name: string;
  lab_name: string;
  project_name: string;
  submitted_at: string;
  detection_date: string;
  sampled_by: string;
  sampled_at?: string | null;
  detected_by: string;
  main_components: string;
  detection_type: string;
  type_key: string;
  division_id?: number | null;
  division_name?: string | null;
  quantity: number;
  notes: string;
  extra_fields?: Record<string, any>;
  created_at: string;
  updated_at?: string;
  deleted_at?: string | null;
  group_id?: number | null;
  created_by_user_id?: number | null;
  business_user_id?: number | null;
  return_reason?: string;
  returned_by?: string;
  returned_at?: string | null;
  return_confirmed_by?: string;
  return_confirmed_at?: string | null;
  source_record_id?: number | null;
  source_business_no?: string | null;
  voided_at?: string | null;
  voided_by?: string;
  void_reason?: string;
  eval_status?: string;
  eval_reason?: string;
  evaluated_by?: string;
  evaluated_at?: string | null;
  eval_count?: number;
  reply_count?: number;
  evaluation_enabled?: boolean;
  workload_recorded?: boolean;
  recorded_quantity?: number;
}

export interface SampleInfoEvaluationAttachment {
  id: number;
  evaluation_id: number;
  record_id: number;
  file_name: string;
  file_size: number;
  mime_type: string;
  is_image: boolean;
  uploaded_by: string;
  created_at: string;
}

export interface SampleInfoEvaluation {
  id: number;
  record_id: number;
  entry_type: 'evaluation' | 'reply' | string;
  eval_result: string;
  content: string;
  author_name: string;
  author_user_id?: number | null;
  author_account: string;
  author_role: string;
  created_at: string;
  attachments?: SampleInfoEvaluationAttachment[];
}

export interface SampleInfoEvaluationList {
  record: SampleInfoRecord;
  items: SampleInfoEvaluation[];
  can_evaluate: boolean;
  can_reply: boolean;
  quick_reasons?: string[];
}
export interface HelpAttachment {
  id: number; title: string; filename: string; file_path: string; file_type: string;
  file_size: number; is_visible: boolean; sort_order: number; created_at: string; updated_at: string;
}

// ========== v0.4.26: 列自定义 ==========
export interface SampleInfoColumn {
  id: number;
  field_key: string;
  label: string;
  data_type: 'text' | 'number' | 'select' | 'date' | 'attachment' | 'action';
  is_predefined: boolean;
  is_required: boolean;
  is_active: boolean;
  width: number;
  /** v2.3.20：auto 由前端按内容测量，custom 使用 width 作为固定宽度 */
  width_mode?: 'auto' | 'custom';
  /** v2.3.20：0 表示沿用系统默认区间 */
  min_width?: number;
  max_width?: number;
  /** v2.3.25：表体显示模式。 */
  display_mode?: 'single' | 'wrap' | 'clamp2';
  /** v2.3.25：表头显示模式。 */
  header_display_mode?: 'single' | 'wrap';
  sort_order: number;
  options: string | null;
  show_in_list: boolean;
  show_in_export: boolean;
  show_in_form: boolean;
  type_key?: string | null;
  visible_types?: string[];
  required_types?: string[];
  is_visible_in_type?: boolean;
  type_rules?: SampleInfoColumnVisibility[];
  created_at: string;
  updated_at: string | null;
}

// ========== v0.4.27-A: 列可见性 ==========
export interface SampleInfoColumnVisibility {
  id: number;
  type_key: string;
  column_id: number;
  is_visible: boolean;
  is_required: boolean;
  show_in_form: boolean;
  show_in_list: boolean;
  show_in_export: boolean;
  sort_order: number;
}

// ========== v0.4.27-A: 附件 ==========
export interface SampleInfoAttachment {
  id: number;
  record_id: number;
  file_name: string;
  stored_name: string;
  file_size: number;
  file_type: string;
  created_at: string;
}

// ========== v0.4.27-A: 用户 ==========
export interface User {
  id: number;
  username: string;
  employee_no?: string | null;
  pending_employee_no?: string;
  division_id?: number | null;
  division_name?: string | null;
  primary_division_id?: number | null;
  primary_division_name?: string | null;
  division_ids?: number[];
  division_names?: string[];
  business_division_ids?: number[];
  business_division_names?: string[];
  group_id?: number | null;
  group_name?: string | null;
  group_ids?: number[];
  group_names?: string[];
  is_admin: boolean;
  is_system_admin?: boolean;
  is_active: boolean;
  /** 关联角色 id（NULL 表示未分配角色） */
  role_id?: number | null;
  role_name?: string | null;
  /** 多角色 id 集合 */
  role_ids?: number[];
  role_names?: string[];
  /** 由角色来源模板计算的模板名称，用于兼容旧页面能力显示。 */
  role_template_names?: string[];
  /** 服务端根据稳定模板身份计算，模板改名或停用不改变业务身份。 */
  role_identity_keys?: string[];
  /** 兼容旧客户端的研发送样公共账号标识。 */
  is_public_account?: boolean;
  /** 是否为研发送样公共账号。 */
  is_rd_public_account?: boolean;
  /** 是否为分析检测公共账号。 */
  is_analysis_public_account?: boolean;
  require_actual_submitter?: boolean;
  /** 由角色自动计算的用户归属组，不是业务实验室。 */
  affiliation_groups?: string[];
  /** 角色对应的权限点集合 */
  permissions?: string[];
  created_at: string;
  updated_at?: string | null;
}

// ========== v0.4.32: 用户分级（角色） ==========
export interface Role {
  id: number;
  name: string;
  description: string;
  is_system: number; // 1=系统内置角色
  sort_order: number;
  template_id?: number | null;
}

export type RolePurpose = 'personal' | 'public_rd' | 'public_analysis';

export interface RoleTemplate {
  id: number;
  name: string;
  description: string;
  is_system: number;
  sort_order: number;
  permissions: string[];
  identity_key?: string;
  is_active?: boolean;
  configuration_revision?: string;
  reference_count?: number;
}

export interface RoleWithPermissions {
  id: number;
  name: string;
  description: string;
  is_system: number;
  sort_order: number;
  template_id?: number | null;
  template_name?: string | null;
  permissions: string[];
  division_scope_ids: number[];
  work_division_scope_ids: number[];
  sample_info_type_scope_keys: string[];
  configuration_revision?: string;
  required_permissions?: string[];
  is_public_account?: boolean;
  member_count?: number;
  role_purpose?: RolePurpose;
  purpose_locked?: boolean;
  identity_key?: string;
  template_identity_key?: string;
  system_key?: string | null;
}

export interface RoleMemberSummary {
  id: number;
  username: string;
  is_active: boolean;
  role_names: string[];
}

export type UserRoleOption = Pick<RoleWithPermissions,
  'id' | 'name' | 'is_system' | 'template_id' | 'role_purpose' | 'purpose_locked' | 'identity_key' | 'is_public_account'>;

export interface RoleTemplateCreate {
  name: string;
  description?: string;
  sort_order?: number;
  permissions?: string[];
  base_template_id?: number;
  base_revision?: string;
  source_role_id?: number;
  source_revision?: string;
}

export interface RoleTemplateUpdate {
  expected_revision: string;
  name?: string;
  description?: string;
  sort_order?: number;
  permissions?: string[];
  is_active?: boolean;
}

export interface EffectivePermissions {
  user_id: number;
  username: string;
  is_active: boolean;
  identities: string[];
  roles: RoleWithPermissions[];
  scope_names: Record<string, string>;
  permissions: { key: string; label: string; granted: boolean; usable: boolean; sources: string[]; explanation: string }[];
  rules: string[];
}

export interface CurrentRoleDataScopeSummary {
  has_configured_scope: boolean;
  has_division_scope: boolean;
  has_work_division_scope: boolean;
  has_sample_info_type_scope: boolean;
  division_ids: number[];
  work_division_ids: number[];
  sample_info_type_keys: string[];
}

export interface LoginRequest {
  username: string;
  password: string;
  keep_signed_in?: boolean;
  device_id?: string;
  device_name?: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

export interface UserUpdate {
  username?: string;
  employee_no?: string | null;
  password?: string;
  division_id?: number | null;
  primary_division_id?: number | null;
  group_id?: number | null;
  division_ids?: number[];
  business_division_ids?: number[];
  group_ids?: number[];
  is_admin?: boolean;
  is_active?: boolean;
  role_ids?: number[];
  require_actual_submitter?: boolean;
}

export interface PermissionDef {
  key: string;
  label: string;
  group: string;
  full_label?: string;
  fullLabel?: string;
  portal?: string;
  actor?: string;
}

export interface SampleInfoDraft {
  id: number;
  user_id: number;
  username_snapshot: string;
  type_key: string;
  title: string;
  payload: Record<string, any>;
  status: string;
  created_at: string;
  updated_at: string;
  submitted_at?: string | null;
}

export interface SampleInfoDraftAttachment {
  id: number;
  draft_id: number;
  row_index: number;
  file_name: string;
  stored_name: string;
  file_size: number;
  file_type: string;
  created_at: string;
}

export interface UserSession {
  id: number;
  user_id: number;
  username: string;
  created_at: string;
  expires_at: string;
  device_id: string;
  device_name: string;
  is_expired: boolean;
}

// v0.4.28: 事业部统计
export interface DivisionStats {
  division_id: number | null;
  division_name: string;
  total_quantity: number;
  record_count: number;
  coefficient_score: number;
  lab_count: number;
}

// v0.4.28: 事业部导出预览（研发送样兼容）
export interface Sheet11Row {
  division_name: string;
  lab_count: number;
  total_quantity: number;
  record_count: number;
  coefficient_score: number;
}

// v1.2.0-alpha.5: 分析检测导出预览
export interface AnalysisSheet11Row {
  detection_department: string;
  sending_department: string;
  lab_count: number;
  total_quantity: number;
  record_count: number;
  coefficient_score: number;
}

export interface ColumnVisibilityItem {
  column_id: number;
  is_visible: boolean;
  is_required?: boolean;
  show_in_form?: boolean;
  show_in_list?: boolean;
  show_in_export?: boolean;
  sort_order?: number;
}

// ========== v0.4.33: 研发送样列配置 ==========
export interface RdRecordColumn {
  id: number;
  name: string;
  label: string;
  data_type: 'text' | 'textarea' | 'number' | 'date' | 'datetime' | 'select' | 'select_other';
  width: number;
  /** v2.3.20：auto 由前端按内容测量，custom 使用 width 作为固定宽度 */
  width_mode?: 'auto' | 'custom';
  /** v2.3.20：0 表示沿用系统默认区间 */
  min_width?: number;
  max_width?: number;
  /** v2.3.25：表体显示模式。 */
  display_mode?: 'single' | 'wrap' | 'clamp2';
  /** v2.3.25：表头显示模式。 */
  header_display_mode?: 'single' | 'wrap';
  sort_order: number;
  template_id?: number | null;
  template_name?: string | null;
  is_predefined: boolean;
  is_required: boolean;
  is_active: boolean;
  show_in_list: boolean;
  show_in_form: boolean;
  show_in_export: boolean;
  options: string;
  option_detail_rules: string;
  default_value: string;
  placeholder: string;
  applicable_types: string;
  entry_row: number;
  created_at: string;
  updated_at: string | null;
}
export interface SampleInfoType {
  id: number;
  type_key: string;
  label: string;
  description: string;
  color: string;
  sort_order: number;
  is_active: number;
  evaluation_enabled?: boolean;
  eval_quick_reasons?: string[];
  created_at: string;
}

// ========== v0.4.35: 全 UI 自定义系统 ==========
export interface SystemSetting {
  key: string;
  value: string; // JSON string
  updated_at: string | null;
}

export interface ThemeSettings {
  primaryColor: string;
  secondaryColor: string;
  bgColor: string;
  cardRadius: number;
  loginBg: string;
  loginButtonColor: string;
  logoText: string;
}

export interface HomeCard {
  key: string;
  title: string;
  subtitle: string;
  path: string;
  perm: string;
  icon: string;
  /**
   * v2.3.64：业务分类，决定卡片配色，取值 analysis / sample / info。
   * 配色由 constants/designTokens.ts 统一给出。
   * v2.3.65：业务分类降级为「预设」——切换时把预设色值填入下列三个字段，
   * 之后以下方自由色值为准；business 仅在三个字段缺失时兜底。
   */
  business?: string;
  /** 自由配色：优先于 business 预设生效；留空时回落业务预设。 */
  gradient?: string;
  border?: string;
  titleColor?: string;
}

export interface PortalStyle {
  sampleColor: string;
  workloadColor: string;
  brandName: string;
}

export interface ManageTab {
  key: string;
  label: string;
  icon: string;
  perm: string;
  enabled: boolean;
}

export interface StatCard {
  key: string;
  label: string;
  color: string;
  gradient: string;
}

export interface RdRecordColumnInput {
  name: string;
  label: string;
  data_type: RdRecordColumn['data_type'];
  width?: number;
  /** v2.3.20：auto 按内容测量，custom 使用 width 作为固定宽度 */
  width_mode?: 'auto' | 'custom';
  /** v2.3.20：0 表示沿用系统默认区间 */
  min_width?: number;
  max_width?: number;
  /** v2.3.25：表体显示模式。 */
  display_mode?: 'single' | 'wrap' | 'clamp2';
  /** v2.3.25：表头显示模式。 */
  header_display_mode?: 'single' | 'wrap';
  is_required?: boolean;
  is_active?: boolean;
  show_in_list?: boolean;
  show_in_form?: boolean;
  show_in_export?: boolean;
  options?: string;
  option_detail_rules?: string;
  default_value?: string;
  placeholder?: string;
  applicable_types?: string;
  entry_row?: number;
  sort_order?: number;
}

export interface MasterImportIssue {
  sheet: string;
  row: number;
  entity_type: string;
  name: string;
  action: string;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export interface MasterImportCounts {
  total_rows: number;
  departments: number;
  labs: number;
  method_types: number;
  instruments: number;
  methods: number;
  projects: number;
  auxiliary_areas?: number;
  auxiliary_items: number;
  relations: number;
  creates: number;
  updates: number;
  deletes: number;
  skips: number;
  errors: number;
  warnings: number;
}

export type MasterImportMode = 'merge' | 'upsert' | 'skip';

export interface MasterImportPreview {
  valid: boolean;
  mode: MasterImportMode;
  counts: MasterImportCounts;
  issues: MasterImportIssue[];
}

export interface MasterImportResult {
  success: boolean;
  created: number;
  updated: number;
  deleted: number;
  skipped: number;
  relation_sets: number;
  message: string;
}

export interface MasterDataPreviewSheet {
  name: string;
  headers: string[];
  rows: string[][];
  total_rows: number;
}

export interface MasterDataPreview {
  generated_at: string;
  sheets: MasterDataPreviewSheet[];
}

export type GovernanceModule = 'work' | 'rd' | 'sample-info';

export interface GovernanceModuleSummary {
  module: 'work' | 'rd' | 'sample_info';
  label: string;
  total: number;
  active: number;
  deleted: number;
  earliest: string | null;
  latest: string | null;
  attachment_count: number;
  attachment_bytes: number;
}

export interface GovernanceSummary {
  db_size: number;
  attachment_bytes: number;
  modules: GovernanceModuleSummary[];
  can_correct_workload_coefficients?: boolean;
}

export interface GovernanceImportPreview {
  module: string;
  file_sha256: string;
  total_rows: number;
  new_rows: number;
  duplicate_rows: number;
  invalid_rows: number;
  issues: string[];
}

export interface GovernancePurgePreview {
  module: string;
  start: string;
  end: string;
  active_count: number;
  deleted_count: number;
  attachment_count: number;
  attachment_bytes: number;
  confirmation_token: string;
  expires_at: string;
}

export interface GovernancePurgeResult {
  module: string;
  moved_count: number;
  preserved_attachment_count: number;
  export_file: string;
  export_sha256: string;
}

export interface WorkloadCoefficientDifference {
  id: number;
  business_no: string;
  project_name: string;
  lab_name: string;
  user_name: string;
  recorded_at: string;
  method_id: number;
  method_name: string;
  instrument_name: string;
  quantity: number;
  multiplier: number;
  coefficient_snapshot: number;
  method_coefficient: number;
  before_workload: number;
  after_workload: number;
  difference: number;
}

export interface WorkloadCoefficientPreview {
  rows: WorkloadCoefficientDifference[];
  total: number;
  page: number;
  page_size: number;
  confirmation_token: string;
  expires_at: string;
}

export interface WorkloadCoefficientCorrectionResult {
  updated_count: number;
  before_workload: number;
  after_workload: number;
  difference: number;
}

export interface HighItemSyncRow {
  origin: 'work_record' | 'rd_work_record' | 'step_detection';
  id: number;
  business_no: string;
  user_name: string;
  recorded_at: string;
  project_id: number;
  project_name: string;
  lab_name: string;
  current_high_item: string;
  target_high_item: string;
}

export interface HighItemSyncPreview {
  rows: HighItemSyncRow[];
  total: number;
  work_count: number;
  rd_count: number;
  step_count: number;
  page: number;
  page_size: number;
  confirmation_token: string;
  expires_at: string;
}

export interface HighItemSyncTarget {
  origin: 'work_record' | 'rd_work_record' | 'step_detection';
  id: number;
}

export interface HighItemSyncResult {
  updated_count: number;
  work_updated: number;
  rd_updated: number;
  step_updated: number;
}

export interface TrashEntry {
  id: number;
  entity_type: string;
  table_name: string;
  record_id: number;
  category: 'records' | 'master' | 'config' | 'access' | 'files' | string;
  module: 'work' | 'rd' | 'sample_info' | 'shared' | string;
  display_name: string;
  business_no: string;
  snapshot: Record<string, unknown> | null;
  delete_reason: string;
  deleted_by_user_id: number | null;
  deleted_by_username: string;
  owner_user_id: number | null;
  owner_group_id: number | null;
  deleted_at: string;
  dependency_summary: string;
  can_purge: boolean;
}

export interface TrashPrecheck {
  entity_type: string;
  table_name: string;
  record_id: number;
  display_name: string;
  dependency_summary: string;
  can_purge: boolean;
}

export interface LogMaintenancePolicy {
  session_retention_days: number;
  runtime_log_online_retention_days: number;
  runtime_log_archive_retention_days: number;
  audit_auto_archive_enabled: boolean;
  audit_online_retention_days: number;
  audit_archive_retention_days: number;
  archive_time: string;
  database_maintenance_enabled: boolean;
  maintenance_day: number;
  maintenance_time: string;
}

export interface LogMaintenancePolicyView {
  policy: LogMaintenancePolicy;
  runtime_log_enabled: boolean;
  runtime_log_max_size_mb: number;
}

export interface LogArchiveBatch {
  id: number;
  archive_type: string;
  start_at: string | null;
  end_at: string | null;
  file_path: string;
  sha256: string;
  record_count: number;
  file_size: number;
  status: string;
  created_at: string;
  verified_at: string | null;
}

export interface MaintenanceJob {
  id: number;
  job_type: string;
  status: string;
  detail: string;
  started_at: string;
  completed_at: string | null;
}

export interface MaintenanceJobResult {
  detail: string;
  affected: number;
}

export interface LogMaintenanceStatus {
  policy: LogMaintenancePolicy;
  db_size: number;
  audit_online_count: number;
  expired_session_count: number;
  runtime_log_bytes: number;
  archive_count: number;
  archives: LogArchiveBatch[];
  recent_jobs: MaintenanceJob[];
  runtime_log_enabled: boolean;
  runtime_log_max_size_mb: number;
  data_dir: string;
}

export interface NotificationChannel { id: number; name: string; channel_type: string; webhook_url_masked: string; has_secret: boolean; is_active: boolean; created_at: string; updated_at: string; }
export interface NotificationRuleTarget { target_kind: 'rd_work_record' | 'rd_work_record_rejected' | 'rd_work_record_resubmitted' | 'sample_info' | 'sample_info_rejected' | 'sample_info_evaluated' | 'personnel_change_feedback' | 'personnel_change_feedback_rejected' | 'personnel_change_feedback_approved'; sample_info_type_key: string; }
export interface NotificationRule { id: number; name: string; event_type: string; group_id: number | null; group_name: string | null; group_ids: number[]; group_names: string[]; project_name: string; detection_type: string; sample_info_type_key: string; targets: NotificationRuleTarget[]; channel_id: number | null; channel_name: string | null; recipient_user_ids: number[]; dingtalk_mention_user_ids: number[]; dingtalk_follow_recipients: boolean; is_default: boolean; is_active: boolean; created_at: string; }
export interface NotificationDelivery { id: number; event_id: number; channel_name: string; status: string; attempts: number; response_summary: string; last_error: string; sent_at: string | null; created_at: string; }
export interface NotificationSummary { pending_count: number; failed_count: number; partial_count: number; sent_today_count: number; skipped_count: number; public_base_url: string; legacy_webhook_configured: boolean; }
export interface NotificationEventStatus { id: number; event_type: string; business_no: string; status: string; reason: string; created_at: string; updated_at: string; }
export interface DingTalkContact { user_id: number; username: string; is_active: boolean; mobile: string; }
export interface NotificationRecipient { id: number; username: string; analysis: boolean; personnel: boolean; }
export interface InAppNotification { id: number; title: string; body: string; target_url: string; analysis_group_id?: number | null; is_read: boolean; created_at: string; }
export interface NotificationInboxPage extends PaginatedResponse<InAppNotification> { unread_count: number; }
export interface NotificationTemplateField { key: string; label: string; visible: boolean; bold: boolean; sort_order: number; source_label?: string; follow_source_label?: boolean; }
export interface NotificationTemplate { key: string; name: string; title: string; fields: NotificationTemplateField[]; available_fields: NotificationTemplateField[]; footer: string; }
export type NotificationTemplateInput = Pick<NotificationTemplate, 'title' | 'fields' | 'footer'>;
export interface NotificationTemplatePreview { title: string; markdown: string; }
