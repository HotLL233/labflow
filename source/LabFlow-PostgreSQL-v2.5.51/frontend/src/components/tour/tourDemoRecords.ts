import type { Division, Method, Project, ProjectGroup, SampleInfoColumn, SampleInfoRecord, WorkRecord } from '../../types';
import type { SampleWorkloadPreview } from '../SampleWorkloadDialog';

export const DEMO_RD_RECORD_ID = -999001;
export const DEMO_SI_RECORD_ID = -999002;

export function isDemoRecordId(id?: number | null): boolean {
  return id === DEMO_RD_RECORD_ID || id === DEMO_SI_RECORD_ID;
}

function nowBeijingStr(): string {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

export function createDemoRdRecord(params: {
  template?: WorkRecord;
  user?: { id?: number; username?: string; division_id?: number | null; group_id?: number | null } | null;
  divs: Division[];
  groups: ProjectGroup[];
  projects: Project[];
  methods: Method[];
}): WorkRecord {
  const { template, user, divs, groups, projects, methods } = params;
  const tpl = template as any;
  const group = groups.find(g => g.id === tpl?.group_id) || groups[0];
  const project = projects.find(p => p.id === template?.project_id) || projects[0];
  const method = methods.find(m => m.id === template?.method_id) || methods[0];
  const div = divs.find(d => d.id === (template?.division_id ?? user?.division_id)) || divs[0];
  const now = nowBeijingStr();

  return {
    ...(template || {}),
    id: DEMO_RD_RECORD_ID,
    sequence_no: 0,
    business_no: 'DEMO-TOUR-001',
    user_name: user?.username || template?.user_name || '示例送样人',
    created_by_user_id: user?.id,
    subject_user_id: user?.id,
    division_id: div?.id ?? template?.division_id ?? 0,
    division_name: div?.name || tpl?.division_name || '示例部门',
    group_id: group?.id ?? tpl?.group_id ?? 0,
    group_name: group?.name || template?.group_name || '示例实验室',
    project_id: project?.id ?? template?.project_id ?? 0,
    project_name: project?.name || template?.project_name || '示例研发项目',
    method_id: method?.id ?? template?.method_id ?? undefined,
    method_name: method?.name || template?.method_name || '示例检测方法',
    detection_type: (method as any)?.detection_type || tpl?.detection_type || '示例类型',
    instrument_name: (method as any)?.instrument_name || tpl?.instrument_name || '示例仪器-01',
    quantity: 1,
    batch_no: 'DEMO-01',
    notes: '向导练习示例（仅前端模拟，不写入数据库）',
    submitted_at: now,
    recorded_at: now,
    status: '待取样',
    sampled_at: undefined,
    sampler: undefined,
    sampling_time: undefined,
    return_reason: undefined,
    returned_by: undefined,
    workload_recorded: false,
    recorded_quantity: 0,
    workload_recorders: [],
    extra_fields: {},
  } as unknown as WorkRecord;
}

export function createDemoRdWorkloadPreview(
  rec: WorkRecord,
  operatorName?: string,
): SampleWorkloadPreview {
  const anyRec = rec as any;
  const qty = Math.max(1, Number(rec.quantity) || 1);
  const recorded = Math.max(0, Number(rec.recorded_quantity) || 0);
  const methodId = rec.method_id || -1;
  const methodName = rec.method_name || '示例检测方法';
  const instrument = anyRec.instrument_name || '示例仪器-01';
  const lab = rec.group_name || '示例实验室';
  const project = rec.project_name || '示例研发项目';
  const dept = anyRec.division_name || '示例部门';
  const detType = anyRec.detection_type || '示例类型';

  return {
    source_record_id: DEMO_RD_RECORD_ID,
    operator_username: operatorName || '示例操作人',
    department: dept,
    laboratory: lab,
    project,
    quantity: qty,
    recorded: Boolean(rec.workload_recorded),
    recorded_quantity: recorded,
    remaining_quantity: Math.max(0, qty - recorded),
    business_no: rec.business_no || 'DEMO-TOUR-001',
    coefficient: 1,
    multiplier: 1,
    method_id: methodId,
    source_method_id: methodId,
    source_method_name: methodName,
    method: methodName,
    instrument,
    detection_type: detType,
    allow_custom: true,
    instruments: [
      {
        method_id: methodId,
        instrument_id: -1,
        instrument,
        instrument_name: instrument,
        method_name: methodName,
        multiplier: 1,
        coefficient: 1,
        match_source: 'record',
      },
    ],
    source_summary: {
      business_no: rec.business_no || 'DEMO-TOUR-001',
      department: dept,
      laboratory: lab,
      project,
      detection_type: detType,
      type_key: 'demo',
      quantity: qty,
      project_id: rec.project_id ?? null,
      group_id: (rec as any).group_id ?? null,
    },
    selected_project_id: rec.project_id ?? null,
    selected_group_id: (rec as any).group_id ?? null,
  };
}

export function createDemoSiRecord(params: {
  template?: SampleInfoRecord;
  columns: SampleInfoColumn[];
  typeFilter?: string;
  currentUserId?: number;
  currentUserName?: string;
}): SampleInfoRecord {
  const { template, columns, typeFilter, currentUserId, currentUserName } = params;
  const tpl = template as any;
  const now = nowBeijingStr();
  const extra: Record<string, any> = {};
  if (tpl?.extra_fields && typeof tpl.extra_fields === 'object') {
    Object.assign(extra, tpl.extra_fields);
  }
  const fields: Record<string, any> = {};
  for (const col of columns) {
    const existing = tpl?.[col.field_key] ?? extra[col.field_key];
    if (existing != null && String(existing).trim() !== '') {
      fields[col.field_key] = existing;
      extra[col.field_key] = existing;
      continue;
    }
    if (col.data_type === 'attachment' || col.data_type === 'action') continue;
    const sampleVal = col.field_key.includes('date') || col.field_key.includes('time') ? now : `示例${col.label}`;
    fields[col.field_key] = sampleVal;
    extra[col.field_key] = sampleVal;
  }
  return {
    ...(template || {}),
    ...fields,
    id: DEMO_SI_RECORD_ID,
    seq_no: 0,
    business_no: 'DEMO-TOUR-SI-001',
    type_key: typeFilter || template?.type_key || 'demo',
    status: '待取样',
    batch_no: 'DEMO-01',
    quantity: 1,
    submitted_at: now,
    sampled_at: '',
    sampled_by: '',
    detection_date: '',
    return_reason: undefined,
    notes: '向导练习示例（仅前端模拟，不写入数据库）',
    created_by_user_id: currentUserId,
    business_user_id: currentUserId,
    user_name: currentUserName || template?.user_name || '示例送样人',
    recorded_quantity: 0,
    workload_recorded: false,
    workload_recorders: [],
    attachment_count: 0,
    extra_fields: extra,
  } as unknown as SampleInfoRecord;
}

export { nowBeijingStr };
