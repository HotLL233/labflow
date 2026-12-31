import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  Box, Typography, TextField, CircularProgress, Snackbar, Alert, Chip,
  Button, Checkbox, Autocomplete, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, MenuItem, Tooltip, useMediaQuery, useTheme,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Paper, TablePagination,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import RefreshIcon from '@mui/icons-material/Refresh';
import SendIcon from '@mui/icons-material/Send';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { useParams, useNavigate } from 'react-router-dom';
import type { Project, Method, MethodType, WorkRecord, ProjectGroup, Division, User, RdRecordColumn } from '../types';
import type { FieldDef, TableConfig } from '../types/layout';
import { DEFAULT_TABLE_CONFIG } from '../types/layout';
import { getProjects, getMethods, createRdRecord, updateRdRecord, deleteRdRecord, voidRdRecord, getMethodTypes, getGroups, getRdRecords, sampleRdRecord, withdrawRdRecordSample, confirmRdRecordReturn, getDivisions, getRdRecordColumns, getRdSenders, getRdSampleWorkloadPreview, createRdSampleWorkload, requireApiSuccess } from '../api/client';
import ConfirmDialog from '../components/ConfirmDialog';
import VoidRecordDialog from '../components/VoidRecordDialog';
import { useUser } from '../UserContext';
import { adaptiveCellSx, adaptiveTableSx, getAdaptiveColumnWidths } from '../utils/adaptiveColumns';
import { compactRecordHeaderLabel, formatCompactRecordTime } from '../utils/recordTableLayout';
import { formatRdOptionValue, getRdOptionSelection, parseRdOptionDetailRules, rdOptionDetailKey } from '../utils/rdOptionDetails';
import SampleWorkloadDialog, { type SampleWorkloadPreview, type SampleWorkloadSubmit } from '../components/SampleWorkloadDialog';
import { beijingRecordToday } from '../utils/recordDateRange';
import { readRecordSort } from '../utils/recordSortState';
import { FONT } from '../constants/designTokens';
import { createSubmissionId, submissionId, submissionResultUncertain, SUBMISSION_STORAGE_PREFIX, readPendingSubmissionRows, storePendingSubmissionRows } from '../utils/sampleSubmission';


const R = '8px';
const rdRecordCellSx = {
  fontSize: FONT.sm,
  lineHeight: 1.4,
  minWidth: 0,
  boxSizing: 'border-box',
  borderBottom: '1px solid #eef2f6',
  overflowX: 'hidden',
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
  verticalAlign: 'middle',
  px: 0.75,
  py: 0.65,
};

/** v2.3.33：历史桌面录入表长期隐藏，置为 false 后不再渲染，避免每次刷新重复构建整张表。 */
const LEGACY_ENTRY_TABLE_ENABLED = false;

const entryInputSx = {
  width: '100%',
  '& .MuiInputBase-root': {
    minHeight: 32,
    borderRadius: R,
    fontSize: 13,
    alignItems: 'center',
    bgcolor: '#fff',
  },
  '& input': { padding: '5px 8px' },
  '& .MuiSelect-select': { padding: '5px 28px 5px 8px !important', minHeight: '20px !important', lineHeight: '20px', display: 'flex', alignItems: 'center' },
};

const COMPACT_SINGLE_ROW_WIDTHS: Record<string, [number, number]> = {
  user_name: [118, 1.2],
  division_id: [96, 1.0],
  lab_name: [96, 1.0],
  project_name: [106, 1.15],
  detection_type: [90, 0.9],
  method_name: [155, 1.85],
  batch_no: [105, 1.1],
  quantity: [70, 0.65],
  notes: [125, 1.35],
};

const compactSingleRowGridTemplate = (fields: FieldDef[], prefix = '') => {
  const columns = fields.length > 0
    ? fields.map(field => {
      const pair = COMPACT_SINGLE_ROW_WIDTHS[field.key];
      if (pair) return `minmax(${pair[0]}px, ${pair[1]}fr)`;
      const width = getEntryFieldWidth(field.key, field.width);
      return `minmax(${Math.min(width, 110)}px, 1fr)`;
    }).join(' ')
    : 'minmax(0, 1fr)';
  return `${prefix}${columns}`;
};

const getEntryFieldWidth = (key: string, fallback?: number) => {
  const defaults: Record<string, number> = {
    user_name: 120,
    division_id: 140,
    lab_name: 130,
    project_name: 170,
    detection_type: 130,
    method_name: 260,
    quantity: 78,
    batch_no: 120,
    notes: 210,
  };
  const configured = Number(fallback);
  return Number.isFinite(configured) && configured > 0
    ? Math.max(48, Math.min(500, configured))
    : defaults[key] || 120;
};

const entryGridTemplate = (fields: FieldDef[], prefix = '') => {
  const columns = fields.length > 0
    ? fields.map(field => {
      const width = getEntryFieldWidth(field.key, field.width);
      return `minmax(${width}px, ${width}fr)`;
    }).join(' ')
    : 'minmax(0, 1fr)';
  return `${prefix}${columns}`;
};

const defaultEntryRow = (key: string): 1 | 2 =>
  ['method_name', 'quantity', 'batch_no', 'notes'].includes(key) ? 2 : 1;

const parseFieldOptions = (source?: string): string[] => {
  const raw = (source || '').trim();
  if (!raw) return [];
  try {
    const json = JSON.parse(raw);
    if (Array.isArray(json)) return json.map(value => String(value).trim()).filter(Boolean);
  } catch {}
  return raw.split(/[,，\n]/).map(value => value.trim()).filter(Boolean);
};

const getRecordFieldWidth = (key: string, fallback?: number) => {
  const fixed: Record<string, number> = {
    user_name: 74,
    division_id: 82,
    lab_name: 72,
    project_name: 82,
    detection_type: 78,
    method_name: 210,
    quantity: 56,
    batch_no: 82,
    notes: 120,
    submitted_at: 108,
    sampling_person: 78,
    sampling_time: 108,
    status: 76,
  };
  return fixed[key] || Math.max(fallback || 88, 76);
};

const getRecordFieldBounds = (key: string, configuredWidth?: number) => {
  const bounds: Record<string, { min?: number; max?: number; fixed?: number }> = {
    quantity: { fixed: 56 },
    submitted_at: { fixed: 108 },
    sampling_time: { fixed: 108 },
    method_name: { min: 140, max: 220 },
    notes: { min: 80, max: 150 },
    batch_no: { min: 64, max: 120 },
    user_name: { min: 60, max: 96 },
    division_id: { min: 64, max: 110 },
    lab_name: { min: 58, max: 90 },
    project_name: { min: 64, max: 120 },
    detection_type: { min: 64, max: 100 },
    sampling_person: { min: 88, max: 112 },
    status: { min: 64, max: 82 },
  };
  const defaultWidth = bounds[key]?.fixed
    || bounds[key]?.max
    || bounds[key]?.min
    || 88;
  const width = Number(configuredWidth);
  return { fixed: Number.isFinite(width) && width > 0 ? Math.max(48, Math.min(500, width)) : defaultWidth };
};

interface RowState {
  id: number; // local row id
  _submissionId: string;
  _submissionPayload?: Parameters<typeof createRdRecord>[0];
  _submissionUncertain?: boolean;
  checked: boolean;
  user_name: string;
  sender_user_id: number | null;
  project_id: number | null;
  project_name: string;
  division_id: number | null;
  group_id: number | null;  // v0.4.53: 实验室，每行可选
  method_id: number | null;
  method_name: string;
  method_type: string;  // v0.4.28: 改为可编辑，级联过滤
  quantity: number;
  batch_no: string;
  notes: string;
  extra_fields: Record<string, any>;
}

let rowIdCounter = 1;

const formatBeijingDateTime = () => {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const value = (type: string) => parts.find(part => part.type === type)?.value || '';
  return `${value('year')}-${value('month')}-${value('day')} ${value('hour')}:${value('minute')}:${value('second')}`;
};

function BeijingSubmissionClock() {
  const [dateTime, setDateTime] = useState(formatBeijingDateTime);
  useEffect(() => {
    const timer = window.setInterval(() => setDateTime(formatBeijingDateTime()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <Tooltip title="送样时间（北京时间，提交时自动生成）" arrow>
      <Box
        component="span"
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.6,
          height: 28,
          px: 1,
          borderRadius: '8px',
          bgcolor: '#f8fafc',
          border: '1px solid #e2e8f0',
          fontSize: 12,
          color: '#334155',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
        }}
      >
        <Box component="span" sx={{ color: '#64748b', fontSize: 11.5 }}>北京时间</Box>
        {dateTime}
      </Box>
    </Tooltip>
  );
}

const createEmptyRow = (defaultUser: string, defaultSenderUserId: number | null | undefined, defaultDivisionId: number | null | undefined, defaultGroupId?: number | null): RowState => ({
  id: rowIdCounter++,
  _submissionId: createSubmissionId(),
  checked: false,
  user_name: defaultUser,
  sender_user_id: defaultSenderUserId ?? null,
  project_id: null,
  project_name: '',
  division_id: defaultDivisionId ?? null,
  group_id: defaultGroupId ?? null,
  method_id: null,
  method_name: '',
  method_type: '',
  quantity: 1,
  batch_no: '',
  notes: '',
  extra_fields: {},
});

// v0.4.36: 默认布局字段（API 加载失败时 fallback）
const DEFAULT_LAYOUT_FIELDS: FieldDef[] = [
  { key: 'user_name', type: 'text', label: '送样人', width: 120, required: false, visible: true, sort_order: 1, placeholder: '' },
  { key: 'division_id', type: 'select', label: '部门', width: 140, required: false, visible: true, sort_order: 2, options: '从用户分组读取' },
  { key: 'lab_name', type: 'text', label: '实验室', width: 150, required: false, visible: true, sort_order: 3, placeholder: '' },
  { key: 'project_name', type: 'text', label: '项目', width: 160, required: false, visible: true, sort_order: 4, placeholder: '' },
  { key: 'detection_type', type: 'select', label: '检测类型', width: 120, required: false, visible: true, sort_order: 5, options: '从检测类型表读取' },
  { key: 'method_name', type: 'text', label: '方法', width: 200, required: false, visible: true, sort_order: 6, placeholder: '' },
  { key: 'quantity', type: 'number', label: '数量', width: 80, required: false, visible: true, sort_order: 7 },
  { key: 'batch_no', type: 'text', label: '批号', width: 100, required: false, visible: true, sort_order: 8, placeholder: '' },
  { key: 'notes', type: 'text', label: '注意事项', width: 150, required: false, visible: true, sort_order: 9, placeholder: '' },
];

const SampleEntryPage: React.FC = () => {
  const { groupId } = useParams<{ groupId: string }>();
  const gid = Number(groupId) || 0;
  const navigate = useNavigate();
  const { user, hasPermission } = useUser();
  const theme = useTheme();
  const isWideDesktop = useMediaQuery(theme.breakpoints.up('lg'));

  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [allMethods, setAllMethods] = useState<Method[]>([]);
  const [mts, setMts] = useState<MethodType[]>([]);
  const [divs, setDivs] = useState<Division[]>([]);
  const [senders, setSenders] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);

  // v0.4.36: 页面布局字段
  const [layoutFields, setLayoutFields] = useState<FieldDef[]>(DEFAULT_LAYOUT_FIELDS);
  const [tableConfig, setTableConfig] = useState<TableConfig>({ ...DEFAULT_TABLE_CONFIG });

  const [rows, setRows] = useState<RowState[]>([]);
  const submissionLock = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [pendingReadError, setPendingReadError] = useState('');
  const submissionStorageKey = `${SUBMISSION_STORAGE_PREFIX}rd:${user?.id}:${gid}`;
  const initializedSubmissionKey = useRef('');
  const currentSubmissionKey = useRef(submissionStorageKey);
  currentSubmissionKey.current = submissionStorageKey;
  const [snackMsg, setSnackMsg] = useState('');
  const [snackErr, setSnackErr] = useState(false);
  const [withdrawingRecord, setWithdrawingRecord] = useState<WorkRecord | null>(null);
  const [withdrawReason, setWithdrawReason] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [sampleWorkloadPreview, setSampleWorkloadPreview] = useState<SampleWorkloadPreview | null>(null);
  const [editingRecord, setEditingRecord] = useState<WorkRecord | null>(null);
  const [editForm, setEditForm] = useState<Record<string, any>>({});
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [deletingRecord, setDeletingRecord] = useState<WorkRecord | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  // 今日记录
  const [todayRecords, setTodayRecords] = useState<WorkRecord[]>([]);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsPage, setRecordsPage] = useState(0);
  const [recordsTotal, setRecordsTotal] = useState(0);
  // 本实验室被退回 / 待修改记录（不限日期）
  const [returnedRecords, setReturnedRecords] = useState<WorkRecord[]>([]);
  const [returnedLoading, setReturnedLoading] = useState(false);
  const [confirmingReturnRecord, setConfirmingReturnRecord] = useState<WorkRecord | null>(null);
  const [confirmingReturnBusy, setConfirmingReturnBusy] = useState(false);
  const [voidingRecord, setVoidingRecord] = useState<WorkRecord | null>(null);
  const [voidingBusy, setVoidingBusy] = useState(false);
  const returnedRequest = useRef(0);
  // v0.4.34: 选中记录（用于右上角动态状态）
  const [selectedRecordId, setSelectedRecordId] = useState<number | null>(null);
  const sortStorageKey = user?.id ? `labflow.sample-entry-rd-sort:${user.id}:${gid}` : '';
  const [recordSort, setRecordSort] = useState(() => readRecordSort(sortStorageKey));
  const pageSize = 20;
  const todayRecordRequest = useRef(0);
  const pageMounted = useRef(true);
  const samplingLock = useRef(false);
  const [samplingId, setSamplingId] = useState<number | null>(null);
  const viewKey = JSON.stringify([gid, user?.id, recordsPage, recordSort]);
  const currentView = useRef(viewKey);
  currentView.current = viewKey;
  useEffect(() => {
    pageMounted.current = true;
    return () => { pageMounted.current = false; todayRecordRequest.current += 1; };
  }, []);

  useEffect(() => {
    const saved = readRecordSort(sortStorageKey);
    setRecordSort(previous => previous.field === saved.field && previous.direction === saved.direction ? previous : saved);
  }, [sortStorageKey]);

  const labName = groups.find(g => g.id === gid)?.name || '';
  const labDivisionId = groups.find(g => g.id === gid)?.division_id;
  const dt = 'rd';
  const isPublicAccount = Boolean(user?.is_rd_public_account ?? user?.is_public_account);
  const canSelectSender = Boolean(user && (isPublicAccount || hasPermission('records:rd:select-sender')));
  const defaultSenderName = isPublicAccount ? '' : (user?.username || '');
  const defaultSenderId = isPublicAccount ? null : (user?.id ?? null);

  // v0.4.27-A: auto-fill user info
  useEffect(() => {
    if (submissionLock.current || initializedSubmissionKey.current === submissionStorageKey) return;
    initializedSubmissionKey.current = submissionStorageKey;
    const defaultUser = isPublicAccount ? '' : (user?.username || '');
    const defaultUserId = isPublicAccount ? null : (user?.id ?? null);
    const defaultDiv = user?.division_id ?? labDivisionId ?? null;
    try {
      const pending = readPendingSubmissionRows(submissionStorageKey);
      setRows(pending ? pending.map(row => ({ ...row, id: rowIdCounter++ })) : [createEmptyRow(defaultUser, defaultUserId, defaultDiv, gid)]);
      setPendingReadError('');
      if (pending) { setSnackErr(true); setSnackMsg('已恢复待核对的提交，请原样重试确认结果；已保存的记录不会重复新增。'); }
    } catch (error: any) { setRows([]); setPendingReadError(error.message); setSnackErr(true); setSnackMsg(error.message); }
  // The session heartbeat refreshes the User object. Depend on stable identity
  // fields so a permissions refresh never discards rows currently being entered.
  }, [user?.id, user?.username, user?.division_id, labDivisionId, gid, isPublicAccount, submissionStorageKey]);

  const getTodayStr = useCallback(() => beijingRecordToday(), []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [gr, pr, mr, mtr, dr] = await Promise.all([
        getGroups({ portal: 'rd' }), getProjects({ group_id: gid, active_only: true, portal: 'rd' }),
        getMethods({ portal: 'rd', group_id: gid }), getMethodTypes({ portal: 'rd', group_id: gid }), getDivisions({ portal: 'rd' }),
      ]);
      if (gr.code === 0 && gr.data) {
        if (!gr.data.some(group => group.id === gid)) {
          setSnackErr(true);
          setSnackMsg('当前角色无权访问该实验室，已返回送样门户');
          navigate('/sample', { replace: true });
          return;
        }
        setGroups(gr.data);
      }
      if (pr.code === 0 && pr.data) setProjects(pr.data);
      if (mr.code === 0 && mr.data) setAllMethods(mr.data);
      if (mtr.code === 0 && mtr.data) setMts(mtr.data);
      if (dr.code === 0 && dr.data) setDivs(dr.data);
    } catch {} finally { setLoading(false); }
  }, [gid, navigate]);

  const loadTodayRecords = useCallback(async (page?: number, background = false) => {
    if (!pageMounted.current || viewKey !== currentView.current) return;
    const requestId = ++todayRecordRequest.current;
    const view = viewKey;
    if (!gid) return;
    if (!background) setRecordsLoading(true);
    try {
      const today = getTodayStr();
      const r = await getRdRecords({ group_id: gid, start: today, end: today, page: (page ?? recordsPage) + 1, page_size: pageSize, sort_by: recordSort.field, sort_dir: recordSort.direction });
      if (requestId !== todayRecordRequest.current || view !== currentView.current) return;
      if (r.code === 0 && r.data) {
        setTodayRecords(r.data.items);
        setRecordsTotal(r.data.total);
      } else if (background) throw new Error(r.message || '记录更新失败');
    } catch (error: any) {
      if (background && requestId === todayRecordRequest.current && view === currentView.current) {
        setSnackMsg(error?.message || '取样已保存，记录更新失败，请刷新查看'); setSnackErr(true);
      }
    } finally { if (requestId === todayRecordRequest.current && view === currentView.current) setRecordsLoading(false); }
  }, [gid, user?.id, recordsPage, getTodayStr, recordSort, viewKey]);

  const loadReturnedRecords = useCallback(async () => {
    if (!gid || !pageMounted.current) return;
    const reqId = ++returnedRequest.current;
    setReturnedLoading(true);
    try {
      const r = await getRdRecords({
        group_id: gid,
        operation_states: 'returned,return_pending_edit',
        page: 1,
        page_size: 50,
        sort_by: 'submitted_at',
        sort_dir: 'desc',
      });
      if (reqId !== returnedRequest.current || !pageMounted.current) return;
      if (r.code === 0 && r.data) setReturnedRecords(r.data.items);
    } catch {
      // 独立区块加载失败不阻塞主录入表单与今日记录。
    } finally {
      if (reqId === returnedRequest.current && pageMounted.current) setReturnedLoading(false);
    }
  }, [gid, user?.id]);

  const handleConfirmReturnedRecord = async (rec: WorkRecord) => {
    setConfirmingReturnBusy(true);
    try {
      const result = await confirmRdRecordReturn(rec.id);
      if (result.code !== 0) throw new Error(result.message || '确认退回失败');
      setConfirmingReturnRecord(null);
      setSnackMsg('已确认退回并生成修改草稿');
      setSnackErr(false);
      void loadReturnedRecords();
      void loadTodayRecords();
      const draftId = result.data?.id;
      if (draftId) navigate(`/sample-records?record_id=${draftId}`);
    } catch (error: any) {
      setSnackMsg(error?.message || '确认退回失败');
      setSnackErr(true);
    } finally {
      setConfirmingReturnBusy(false);
    }
  };

  useEffect(() => { loadData(); }, [loadData]);
  useEffect(() => { void loadTodayRecords(); return () => { todayRecordRequest.current += 1; }; }, [loadTodayRecords]);
  useEffect(() => { void loadReturnedRecords(); return () => { returnedRequest.current += 1; }; }, [loadReturnedRecords]);
  useEffect(() => {
    if (!gid || !user) return;
    getRdSenders(gid)
      .then(response => { if (response.code === 0 && response.data) setSenders(response.data); })
      .catch(() => setSenders([]));
  }, [gid, user?.id]);
  // 表单和列表统一使用管理员维护的研发送样列配置。
  useEffect(() => {
    const loadFields = async () => {
      const response = await getRdRecordColumns();
      if (response.code !== 0 || !response.data?.length) return;
      setLayoutFields(response.data
        .filter((column: RdRecordColumn) => column.is_active)
        .map((column: RdRecordColumn): FieldDef => ({
          key: column.name,
          type: column.data_type,
          label: column.label,
          width: column.width,
          required: column.is_required,
          visible: column.is_active,
          sort_order: column.sort_order,
          placeholder: column.placeholder,
          options: column.options,
          option_detail_rules: column.option_detail_rules,
          default_value: column.default_value,
          show_in_form: column.show_in_form,
          show_in_list: column.show_in_list,
          show_in_export: column.show_in_export,
          entry_row: column.entry_row === 2 ? 2 : 1,
          applicable_types: column.applicable_types,
        })));
    };
    loadFields().catch(() => {});
  }, []);

  // 该实验室的研发项目所关联的方法
  const linkedMethods = useMemo(() => {
    if (!projects.length || !allMethods.length) return [] as Method[];
    const linkedIds = new Set<number>();
    projects.forEach(p => (p.method_ids || []).forEach(id => linkedIds.add(id)));
    return allMethods.filter(m => linkedIds.has(m.id));
  }, [projects, allMethods]);

  // v0.4.28: 级联过滤辅助函数
  const getAvailableTypes = (projectId: number | null): string[] => {
    if (!projectId) return [];
    const proj = projects.find(p => p.id === projectId);
    if (!proj) return [];
    const types = new Set<string>();
    linkedMethods
      .filter(m => (proj.method_ids || []).includes(m.id))
      .forEach(m => (m.type_names || []).forEach(t => types.add(t)));
    return Array.from(types);
  };

  const getAvailableMethods = (projectId: number | null, typeFilter: string): Method[] => {
    if (!projectId) return [];
    const proj = projects.find(p => p.id === projectId);
    if (!proj) return [];
    let methods = linkedMethods.filter(m => (proj.method_ids || []).includes(m.id));
    if (typeFilter) {
      methods = methods.filter(m => (m.type_names || []).includes(typeFilter));
    }
    return methods;
  };

  const refreshRecords = useCallback(() => {
    if (!pageMounted.current || viewKey !== currentView.current) return;
    setSelectedRecordId(null);
    if (recordsPage !== 0) setRecordsPage(0);
    else void loadTodayRecords(0);
  }, [recordsPage, loadTodayRecords, viewKey]);

  const addRow = () => {
    if (submissionLock.current) return;
    const defaultUser = defaultSenderName;
    const defaultDiv = user?.division_id ?? labDivisionId ?? null;
    setRows(prev => [...prev, createEmptyRow(defaultUser, defaultSenderId, defaultDiv, gid)]);
  };

  const deleteChecked = () => {
    if (submissionLock.current) return;
    if (rows.some(row => row.checked && row._submissionUncertain)
      && !window.confirm('选中行可能已经送样成功。请先核对记录；确定仅移除本页草稿吗？此操作不会删除已保存记录。')) return;
    const remaining = rows.filter(row => !row.checked);
    try { storePendingSubmissionRows(submissionStorageKey, remaining.some(row => row._submissionUncertain) ? remaining : []); }
    catch { setSnackMsg('未能更新待核对草稿，已保留选中行，请稍后重试'); setSnackErr(true); return; }
    setRows(remaining);
  };

  const reset = () => {
    if (submissionLock.current) return;
    if ((pendingReadError || rows.some(row => row._submissionUncertain))
      && !window.confirm('当前存在结果待核对的提交。请先核对记录；确定放弃本页草稿并开始新的一批吗？已保存记录不会删除。')) return;
    try { storePendingSubmissionRows(submissionStorageKey, []); } catch { setSnackMsg('未能清理待核对草稿，请稍后重试'); setSnackErr(true); return; }
    setPendingReadError('');
    const defaultUser = defaultSenderName;
    const defaultDiv = user?.division_id ?? labDivisionId ?? null;
    setRows([createEmptyRow(defaultUser, defaultSenderId, defaultDiv, gid)]);
  };

  const toggleCheck = (rowId: number) => {
    if (submissionLock.current) return;
    setRows(prev => prev.map(r => r.id === rowId ? { ...r, checked: !r.checked } : r));
  };

  const updateRow = (rowId: number, patch: Partial<RowState>) => {
    if (submissionLock.current) return;
    setRows(prev => prev.map(r => r.id === rowId && !r._submissionUncertain ? { ...r, ...patch } : r));
  };

  const fieldAppliesToRow = (field: FieldDef, row: RowState) => {
    const types = parseFieldOptions(field.applicable_types);
    return types.length === 0 || (!!row.method_type && types.includes(row.method_type));
  };

  const getRowFieldValue = (field: FieldDef, row: RowState) => {
    switch (field.key) {
      case 'user_name': return row.user_name;
      case 'division_id': return row.division_id;
      case 'lab_name': return row.group_id ?? gid;
      case 'project_name': return row.project_name;
      case 'detection_type': return row.method_type;
      case 'method_name': return row.method_name;
      case 'quantity': return row.quantity;
      case 'batch_no': return row.batch_no;
      case 'notes': return row.notes;
      default: return row.extra_fields[field.key] ?? field.default_value ?? '';
    }
  };

  const getRowFieldDetail = (field: FieldDef, row: RowState) =>
    String(row.extra_fields[rdOptionDetailKey(field.key)]
      ?? getRdOptionSelection(getRowFieldValue(field, row), parseRdOptionDetailRules(field.option_detail_rules)).legacyDetail);

  const missingFieldsForRow = (row: RowState) => {
    const missing: string[] = [];
    if (!row.user_name.trim() || !row.sender_user_id) missing.push('送样人');
    if (!row.project_id) missing.push('项目');
    if (!row.method_type.trim()) missing.push('检测类型');
    if (!row.method_id) missing.push('方法');
    if (row.quantity < 1) missing.push('数量');
    layoutFields
      .filter(field => field.visible !== false && field.show_in_form !== false && fieldAppliesToRow(field, row))
      .forEach(field => {
        if (!['user_name', 'project_name', 'detection_type', 'method_name', 'quantity'].includes(field.key)
          && field.required
          && String(getRowFieldValue(field, row) ?? '').trim() === '') {
          missing.push(field.label);
        }
        const rules = parseRdOptionDetailRules(field.option_detail_rules);
        const { selected } = getRdOptionSelection(getRowFieldValue(field, row), rules);
        const rule = rules.find(item => item.trigger_value === selected);
        if (rule?.required && !getRowFieldDetail(field, row).trim()) missing.push(rule.label);
      });
    return missing;
  };

  const handleSubmit = async () => {
    if (submissionLock.current || pendingReadError || rows.length === 0) return;
    submissionLock.current = true;
    setSubmitting(true);
    const storageKey = submissionStorageKey;
    try {
    const invalidRows = rows
      .map((row, index) => {
        const missing = row._submissionPayload ? [] : missingFieldsForRow(row);
        return missing.length > 0 ? `第 ${index + 1} 行缺少：${missing.join('、')}` : null;
      })
      .filter((message): message is string => Boolean(message));
    if (invalidRows.length > 0) {
      setSnackMsg(invalidRows.join('；'));
      setSnackErr(true);
      return;
    }

    let successCount = 0;
    let failCount = 0;
    const failures: string[] = [];
    const submittedAt = formatBeijingDateTime();
    const batch = rows.map(row => {
      if (row._submissionPayload) return { ...row, _submissionId: submissionId(row), _submissionUncertain: true };
        const extraFields = { ...row.extra_fields };
        for (const field of layoutFields) {
          if (field.visible === false || field.show_in_form === false || !fieldAppliesToRow(field, row)
            || !field.default_value || extraFields[field.key] != null
            || ['user_name', 'division_id', 'lab_name', 'project_name', 'detection_type', 'method_name', 'quantity', 'batch_no', 'notes'].includes(field.key)) continue;
          const value = getRowFieldValue(field, row);
          extraFields[field.key] = field.type === 'number' && String(value).trim() !== '' && Number.isFinite(Number(value))
            ? Number(value) : value;
        }
        const body: any = {
          project_id: row.project_id!,
          method_id: row.method_id!,
          detection_type: row.method_type,
          user_name: row.user_name,
          sender_user_id: row.sender_user_id!,
          quantity: row.quantity,
          recorded_at: submittedAt,
          group_id: row.group_id ?? gid,
          division_id: row.division_id ?? labDivisionId ?? null,
          batch_no: row.batch_no || undefined,
          notes: row.notes.trim() || undefined,
          extra_fields: Object.keys(extraFields).length ? extraFields : undefined,
        };
      return { ...row, _submissionId: submissionId(row), _submissionPayload: JSON.parse(JSON.stringify(body)), _submissionUncertain: true };
    });
    if (new Set(batch.map(row => row._submissionId)).size !== batch.length) throw new Error('提交标识重复，请恢复原草稿并核对后再提交。');
    storePendingSubmissionRows(storageKey, batch);
    setRows(batch);
    const remaining: RowState[] = [];
    for (const [index, row] of batch.entries()) {
      if (!pageMounted.current || currentSubmissionKey.current !== storageKey) return;
      try {
        const created = requireApiSuccess(await createRdRecord(row._submissionPayload!, row._submissionId), `第 ${index + 1} 行提交失败`);
        if (!created?.id) {
          throw new Error(`第 ${index + 1} 行提交失败，服务器未返回有效记录`);
        }
        successCount++;
      } catch (error: any) {
        failCount++;
        const uncertain = submissionResultUncertain(error);
        remaining.push(uncertain ? row : { ...row, _submissionPayload: undefined, _submissionUncertain: false });
        failures.push(`第 ${index + 1} 行：${error?.message || '未知错误'}${uncertain ? '；结果待核对，请原样重试确认，系统不会重复新增' : ''}`);
      }
    }
    if (!pageMounted.current || currentSubmissionKey.current !== storageKey) return;
    let storageWarning = '';
    try { storePendingSubmissionRows(storageKey, remaining); }
    catch { storageWarning = '；待核对草稿更新失败，恢复旧草稿后原样重试仍不会重复新增'; }
    setRows(remaining.length > 0 ? remaining : [createEmptyRow(defaultSenderName, defaultSenderId, user?.division_id ?? labDivisionId ?? null, gid)]);
    if (failCount === 0) {
      setSnackMsg(`成功提交 ${successCount} 条记录${storageWarning}`);
      setSnackErr(Boolean(storageWarning));
      refreshRecords();
    } else {
      if (successCount > 0) refreshRecords();
      setSnackMsg(`成功 ${successCount} 条，失败 ${failCount} 条。${failures.join('；')}${storageWarning}`);
      setSnackErr(true);
    }
    } catch (error: any) {
      setSnackMsg(error?.message || '提交准备失败，请确认浏览器允许保存本页待核对草稿后重试'); setSnackErr(true);
    } finally { submissionLock.current = false; setSubmitting(false); }
  };

  // v2.3.19: 翻页只更新页码，列表由 loadTodayRecords 统一加载。
  // 原先这里额外发一次请求，既重复又会丢掉排序参数，翻页后排序会跳回默认。
  const handleRecordsPageChange = (_e: unknown, newPage: number) => {
    setRecordsPage(newPage);
  };

  const handleSample = useCallback(async (rec: WorkRecord) => {
    if (recordsLoading || samplingLock.current) return;
    const view = currentView.current;
    const initialRequest = todayRecordRequest.current;
    samplingLock.current = true;
    setSamplingId(rec.id);
    try {
      const updated = requireApiSuccess(await sampleRdRecord(rec.id), '取样失败');
      if (!pageMounted.current || view !== currentView.current) return;
      const listChanged = initialRequest !== todayRecordRequest.current;
      todayRecordRequest.current += 1;
      setRecordsLoading(false);
      // 单条接口的 sequence_no 是中性值，列表编号仍由当前查询决定。
      if (updated) setTodayRecords(previous => previous.map(record => record.id === rec.id ? { ...record, ...updated, sequence_no: record.sequence_no } : record));
      setSnackMsg('取样成功'); setSnackErr(false);
      if (listChanged || !updated || ['status', 'sampling_person', 'sampling_time'].includes(recordSort.field)) {
        await loadTodayRecords(recordsPage, true);
      }
    } catch (error: any) {
      if (pageMounted.current && view === currentView.current) { setSnackMsg(error?.message || '取样失败'); setSnackErr(true); }
    } finally { samplingLock.current = false; if (pageMounted.current) setSamplingId(null); }
  }, [loadTodayRecords, recordsPage, recordSort.field, recordsLoading]);

  // v0.4.34: 选中的今日记录
  const selectedRecord = todayRecords.find(r => r.id === selectedRecordId);
  const headerStatus = selectedRecord ? (selectedRecord.status || '待取样') : '待取样';

  // v0.4.41: 录入表格列改用 layoutFields（EditablePageShell 编辑生效）
  // v0.4.36: 获取可见的布局字段（按 sort_order 排序）
  const visibleLayoutFields = useMemo(() => {
    return [...layoutFields]
      .filter(f => f.visible !== false && f.show_in_form !== false)
      .sort((a, b) => a.sort_order - b.sort_order);
  }, [layoutFields]);

  const recordLayoutFields = useMemo(() => {
    return [...layoutFields]
      .filter(f => f.visible !== false && f.show_in_list !== false && f.key !== 'seq_no')
      .sort((a, b) => a.sort_order - b.sort_order);
  }, [layoutFields]);

  const recordAdaptiveWidths = useMemo(() => {
    return getAdaptiveColumnWidths(todayRecords, [
      { key: '_seq', header: '序号', fixed: tableConfig.seq_column_width || 44, getValue: () => '' },
      ...recordLayoutFields.map(field => ({
      key: field.key,
      header: field.label,
      ...getRecordFieldBounds(field.key, field.width),
      getValue: (rec: WorkRecord) => {
        switch (field.key) {
          case 'submitted_at': return rec.recorded_at || '';
          case 'sampling_time': return rec.sampled_at || '';
          case 'lab_name': return (rec as any).group_name || rec.group_name || labName || '-';
          case 'division_id': return rec.division_id ? (divs.find(d => d.id === rec.division_id)?.name || '-') : '-';
          case 'project_name': return rec.project_name || '-';
          case 'method_name': return rec.method_name || '-';
          case 'detection_type': return rec.method_type || '-';
          case 'quantity': return rec.quantity;
          case 'batch_no': return rec.batch_no || '-';
          case 'sampling_person': return rec.sampler || '取样';
          case 'status': return rec.status || '待取样';
          case 'notes': return rec.notes || '-';
          default: return (rec as any)[field.key] || '-';
        }
      },
      })),
      { key: '_high_item', header: '高项', min: 52, max: 82, getValue: (rec: WorkRecord) => rec.high_item || '-' },
      { key: '_action', header: '操作', fixed: 76, getValue: () => '' },
    ]);
  }, [todayRecords, recordLayoutFields, labName, divs, tableConfig.seq_column_width]);

  const topEntryFields = useMemo(() => {
    return visibleLayoutFields.filter(field => (field.entry_row || defaultEntryRow(field.key)) === 1);
  }, [visibleLayoutFields]);

  const detailEntryFields = useMemo(() => {
    return visibleLayoutFields.filter(field => (field.entry_row || defaultEntryRow(field.key)) === 2);
  }, [visibleLayoutFields]);

  const entryTableMinWidth = useMemo(() => {
    return (tableConfig.checkbox_column_width || 36)
      + (tableConfig.seq_column_width || 50)
      + visibleLayoutFields.reduce((sum, field) => sum + getEntryFieldWidth(field.key, field.width), 0);
  }, [tableConfig.checkbox_column_width, tableConfig.seq_column_width, visibleLayoutFields]);

  const renderEntryInput = (
    field: FieldDef,
    row: RowState,
    availableTypes: string[],
    availableMethods: Method[],
  ) => {
    if (field.key === 'lab_name') {
      return (
        <TextField size="small" select value={row.group_id ?? ''}
          onChange={e => updateRow(row.id, { group_id: e.target.value ? Number(e.target.value) : null })}
          sx={entryInputSx}
          SelectProps={{ displayEmpty: true }} disabled>
          <MenuItem value={gid}>{labName || '-'}</MenuItem>
        </TextField>
      );
    }
    if (field.key === 'user_name') {
      if (canSelectSender) {
        const selected = senders.find(sender => sender.id === row.sender_user_id) || null;
        return (
          <Autocomplete
            size="small"
            options={senders}
            value={selected}
            getOptionLabel={option => option.username}
            isOptionEqualToValue={(option, value) => option.id === value.id}
            onChange={(_event, value) => updateRow(row.id, {
              sender_user_id: value?.id ?? null,
              user_name: value?.username || '',
              division_id: value?.division_id ?? labDivisionId ?? null,
            })}
            renderInput={params => <TextField {...params} placeholder={isPublicAccount ? '选择该实验室送样人' : '选择送样人'} sx={entryInputSx} />}
          />
        );
      }
      return (
        <TextField size="small" value={row.user_name} sx={entryInputSx} disabled />
      );
    }
    if (field.key === 'division_id') {
      return (
        <TextField size="small" select value={row.division_id ?? ''}
          onChange={e => updateRow(row.id, { division_id: e.target.value ? Number(e.target.value) : null })}
          sx={entryInputSx}
          SelectProps={{ displayEmpty: true }}>
          <MenuItem value="">-</MenuItem>
          {divs.map(d => <MenuItem key={d.id} value={d.id}>{d.name}</MenuItem>)}
        </TextField>
      );
    }
    if (field.key === 'project_name') {
      return (
        <TextField size="small" select value={row.project_id ?? ''}
          onChange={e => {
            const pid = e.target.value ? Number(e.target.value) : null;
            const proj = projects.find(p => p.id === pid);
            updateRow(row.id, {
              project_id: pid,
              project_name: proj?.name || '',
              method_type: '',
              method_id: null,
              method_name: '',
            });
          }}
          sx={entryInputSx}
          SelectProps={{ displayEmpty: true }}>
          <MenuItem value="">-</MenuItem>
          {projects.map(p => <MenuItem key={p.id} value={p.id}>{p.name}</MenuItem>)}
        </TextField>
      );
    }
    if (field.key === 'detection_type') {
      return (
        <TextField size="small" select value={row.method_type}
          onChange={e => {
            const mt = e.target.value;
            updateRow(row.id, { method_type: mt, method_id: null, method_name: '' });
          }}
          sx={entryInputSx}
          SelectProps={{ displayEmpty: true }}
          disabled={!row.project_id}>
          <MenuItem value="">-</MenuItem>
          {availableTypes.map(t => <MenuItem key={t} value={t}>{t}</MenuItem>)}
        </TextField>
      );
    }
    if (field.key === 'method_name') {
      return (
        <TextField size="small" select value={row.method_id ?? ''}
          onChange={e => {
            const mid = e.target.value ? Number(e.target.value) : null;
            const meth = availableMethods.find(m => m.id === mid);
            updateRow(row.id, { method_id: mid, method_name: meth?.name || '' });
          }}
          sx={entryInputSx}
          SelectProps={{ displayEmpty: true }}
          disabled={!row.project_id || !row.method_type}>
          <MenuItem value="">-</MenuItem>
          {availableMethods.map(m => <MenuItem key={m.id} value={m.id}>{m.name}{m.instrument_code ? ` · ${m.instrument_code}` : ''}</MenuItem>)}
        </TextField>
      );
    }
    if (field.key === 'quantity') {
      return (
        <TextField type="number" size="small" value={row.quantity}
          onChange={e => updateRow(row.id, { quantity: Math.max(1, Number(e.target.value) || 1) })}
          sx={entryInputSx}
          inputProps={{ min: 1, style: { textAlign: 'center' } }} />
      );
    }
    if (field.key === 'batch_no') {
      return (
        <TextField size="small" value={row.batch_no}
          onChange={e => updateRow(row.id, { batch_no: e.target.value })}
          sx={entryInputSx} />
      );
    }
    if (field.key === 'notes' && parseFieldOptions(field.options).length === 0) {
      return (
        <TextField size="small" value={row.notes}
          onChange={e => updateRow(row.id, { notes: e.target.value })}
          sx={entryInputSx} />
      );
    }
    const currentValue = getRowFieldValue(field, row);
    const setValue = (value: any) => field.key === 'notes'
      ? updateRow(row.id, { notes: String(value) })
      : updateRow(row.id, { extra_fields: { ...row.extra_fields, [field.key]: value } });
    if (field.type === 'select' || field.type === 'select_other') {
      const options = parseFieldOptions(field.options);
      const rules = parseRdOptionDetailRules(field.option_detail_rules);
      const { selected, legacyDetail } = getRdOptionSelection(currentValue, rules);
      const rule = rules.find(item => item.trigger_value === selected);
      const detailKey = rdOptionDetailKey(field.key);
      const detailValue = String(row.extra_fields[detailKey] ?? legacyDetail);
      const setDetail = (value: string) => updateRow(row.id, { extra_fields: { ...row.extra_fields, [detailKey]: value } });
      return <Box sx={{ display: 'grid', gap: 0.65 }}>
        <TextField size="small" select value={selected} onChange={e => setValue(e.target.value)} sx={entryInputSx} SelectProps={{ displayEmpty: true }}>
          <MenuItem value="">-</MenuItem>{options.map(option => <MenuItem key={option} value={option}>{option}</MenuItem>)}
        </TextField>
        {rule && <TextField size="small" required={Boolean(rule.required)} label={rule.label} value={detailValue} placeholder={rule.placeholder || `请填写${rule.label}`} onChange={e => setDetail(e.target.value)} sx={entryInputSx} />}
      </Box>;
    }
    if (field.type === 'number') return <TextField size="small" type="number" value={currentValue} onChange={e => setValue(e.target.value === '' ? '' : Number(e.target.value))} sx={entryInputSx} />;
    if (field.type === 'date' || field.type === 'datetime') return <TextField size="small" type={field.type === 'date' ? 'date' : 'datetime-local'} value={currentValue} onChange={e => setValue(e.target.value)} sx={entryInputSx} InputLabelProps={{ shrink: true }} />;
    return <TextField size="small" multiline={field.type === 'textarea'} minRows={field.type === 'textarea' ? 2 : undefined} value={currentValue} onChange={e => setValue(e.target.value)} sx={entryInputSx} />;
  };

  const canWithdrawSample = useCallback((rec: WorkRecord) => Boolean(
    hasPermission('sample:withdraw')
    && rec.status === '已取样'
    && !rec.workload_recorded
    && !((rec.recorded_quantity ?? 0) > 0)
    && (user?.is_admin || rec.sampler === user?.username || hasPermission('stats:workload:view-all'))
  ), [hasPermission, user?.is_admin, user?.username]);

  const canEditTodayRecord = useCallback((rec: WorkRecord) => {
    const status = rec.status || '待取样';
    if (rec.sampled_at || ['已取样', '已退回', '已退回已确认', '已作废'].includes(status)) return false;
    if (rec.workload_recorded || (rec.recorded_quantity ?? 0) > 0) return false;
    const isCreator = rec.created_by_user_id === user?.id;
    const isActualSender = rec.subject_user_id === user?.id;
    return Boolean(
      user?.is_admin
      || (isCreator && hasPermission('records:rd:edit-created'))
      || (isActualSender && hasPermission('records:rd:edit-subject'))
      || (status === '退回待修改' && hasPermission('records:rd:return-delegate'))
    );
  }, [hasPermission, user?.is_admin, user?.id]);

  const canDeleteTodayRecord = useCallback((rec: WorkRecord) => {
    if (!hasPermission('entry:sample')) return false;
    if (rec.workload_recorded || (rec.recorded_quantity ?? 0) > 0) return false;
    if (user?.is_admin) return true;
    const status = rec.status || '待取样';
    if (rec.sampled_at || ['已取样', '已退回', '已退回已确认', '已作废'].includes(status)) return false;
    return rec.created_by_user_id === user?.id;
  }, [hasPermission, user?.is_admin, user?.id]);

  const openEditTodayRecord = useCallback((rec: WorkRecord) => {
    setEditingRecord(rec);
    setEditError('');
    setEditForm({
      sender_user_id: rec.subject_user_id ?? null,
      user_name: rec.user_name || '',
      division_id: rec.division_id ?? null,
      project_id: rec.project_id ?? null,
      method_type: rec.method_type || '',
      method_id: rec.method_id ?? null,
      quantity: rec.quantity,
      batch_no: rec.batch_no || '',
      notes: rec.notes || '',
      extra_fields: { ...(rec.extra_fields || {}) },
    });
  }, []);

  const handleSaveTodayEdit = async () => {
    if (!editingRecord) return;
    setEditSaving(true);
    setEditError('');
    try {
      for (const field of visibleLayoutFields) {
        const rules = parseRdOptionDetailRules(field.option_detail_rules);
        if (!rules.length) continue;
        const types = parseFieldOptions(field.applicable_types);
        if (types.length > 0 && (!editForm.method_type || !types.includes(editForm.method_type))) continue;
        const raw = field.key === 'notes' ? editForm.notes || '' : (editForm.extra_fields || {})[field.key] ?? '';
        const { selected } = getRdOptionSelection(raw, rules);
        const rule = rules.find(item => item.trigger_value === selected);
        if (rule?.required && !String((editForm.extra_fields || {})[rdOptionDetailKey(field.key)] ?? '').trim()) {
          throw new Error(`请填写${rule.label}`);
        }
      }
      const minQty = editingRecord.status === '退回待修改' ? 0 : 1;
      const qtyNum = Number(editForm.quantity);
      if (!Number.isFinite(qtyNum) || qtyNum < minQty) {
        throw new Error(minQty === 0 ? '数量不能小于 0' : '数量必须大于 0');
      }
      const data: Record<string, any> = {};
      if (canSelectSender && editForm.sender_user_id && editForm.sender_user_id !== editingRecord.subject_user_id) {
        data.sender_user_id = editForm.sender_user_id;
        data.user_name = editForm.user_name;
      } else if ((editForm.user_name || '').trim() !== (editingRecord.user_name || '').trim()) {
        data.user_name = (editForm.user_name || '').trim();
      }
      if (qtyNum !== editingRecord.quantity) data.quantity = qtyNum;
      if (editForm.project_id && Number(editForm.project_id) !== editingRecord.project_id) data.project_id = Number(editForm.project_id);
      if (editForm.method_id && Number(editForm.method_id) !== (editingRecord.method_id ?? 0)) data.method_id = Number(editForm.method_id);
      if (editForm.division_id !== null && editForm.division_id !== '' && Number(editForm.division_id) !== (editingRecord.division_id ?? 0)) {
        data.division_id = Number(editForm.division_id);
      }
      if ((editForm.batch_no || '') !== (editingRecord.batch_no || '')) data.batch_no = editForm.batch_no || '';
      if ((editForm.notes || '') !== (editingRecord.notes || '')) data.notes = editForm.notes || '';
      if (JSON.stringify(editForm.extra_fields || {}) !== JSON.stringify(editingRecord.extra_fields || {})) {
        data.extra_fields = editForm.extra_fields || {};
      }
      if (Object.keys(data).length === 0) {
        setEditError('没有需要修改的字段');
        setEditSaving(false);
        return;
      }
      if (editingRecord.status === '退回待修改' && data.quantity === 0
        && !window.confirm('数量设置为 0 后，本条退回修改记录将标记为“已作废”，并不参与统计。是否确认作废？')) {
        setEditSaving(false);
        return;
      }
      const res = await updateRdRecord(editingRecord.id, data);
      if (res.code !== 0) throw new Error(res.message || '保存失败');
      setEditingRecord(null);
      setSnackMsg('修改已保存');
      setSnackErr(false);
      void loadTodayRecords(recordsPage, true);
      void loadReturnedRecords();
    } catch (error: any) {
      setEditError(error?.message || '保存失败');
    } finally {
      setEditSaving(false);
    }
  };

  const handleConfirmDeleteToday = async (reason?: string) => {
    if (!deletingRecord) return;
    setDeletingBusy(true);
    try {
      const res = await deleteRdRecord(deletingRecord.id, reason);
      if (res.code !== 0) throw new Error(res.message || '删除失败');
      setDeletingRecord(null);
      setSnackMsg('已移入回收站');
      setSnackErr(false);
      void loadTodayRecords(recordsPage, true);
      void loadReturnedRecords();
    } catch (error: any) {
      setSnackMsg(error?.message || '删除失败');
      setSnackErr(true);
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleVoidRecord = async (reason: string) => {
    if (!voidingRecord || voidingBusy) return;
    setVoidingBusy(true);
    try {
      const res = await voidRdRecord(voidingRecord.id, reason);
      if (res.code !== 0) throw new Error(res.message || '作废失败');
      setVoidingRecord(null);
      setSnackMsg('记录已作废');
      setSnackErr(false);
      void loadTodayRecords(recordsPage, true);
      void loadReturnedRecords();
    } catch (error: any) {
      setSnackMsg(error?.message || '作废失败');
      setSnackErr(true);
    } finally {
      setVoidingBusy(false);
    }
  };

  const handleWithdrawSample = async () => {
    if (!withdrawingRecord || !withdrawReason.trim()) return;
    setWithdrawing(true);
    try {
      requireApiSuccess(await withdrawRdRecordSample(withdrawingRecord.id, withdrawReason.trim()), '撤回取样失败');
      setWithdrawingRecord(null);
      setWithdrawReason('');
      setSnackMsg('已撤回取样，记录恢复为待取样');
      setSnackErr(false);
      refreshRecords();
    } catch (error: any) {
      setSnackMsg(error?.message || '撤回取样失败');
      setSnackErr(true);
    } finally {
      setWithdrawing(false);
    }
  };

  const openSampleWorkload = async (record: WorkRecord) => {
    try {
      setSampleWorkloadPreview(requireApiSuccess(await getRdSampleWorkloadPreview(record.id), '获取工作量信息失败'));
    } catch (error: any) { setSnackMsg(error?.message || '获取工作量信息失败'); setSnackErr(true); }
  };

  const confirmSampleWorkload = async (data: SampleWorkloadSubmit) => {
    if (!sampleWorkloadPreview) return;
    try {
      requireApiSuccess(await createRdSampleWorkload(sampleWorkloadPreview.source_record_id, data), '录入工作量失败');
      setSampleWorkloadPreview(null);
      setSnackMsg('工作量录入成功'); setSnackErr(false); refreshRecords();
    } catch (error: any) { setSnackMsg(error?.message || '录入工作量失败'); setSnackErr(true); throw error; }
  };

  const reloadSampleWorkload = async () => {
    const id = sampleWorkloadPreview?.source_record_id;
    if (!id) throw new Error('录入窗口已关闭，请重新打开。');
    const result = requireApiSuccess(await getRdSampleWorkloadPreview(id), '方法配置加载失败');
    setSampleWorkloadPreview(current => current?.source_record_id === id ? result : current);
  };

  // v0.4.36: 渲染今日记录表格的单元格内容
  const renderRecordCell = useCallback((rec: WorkRecord, field: FieldDef, idx: number): React.ReactNode => {
    const status = rec.status || '待取样';
    const isSampled = status === '已取样';
    const isReturned = status === '已退回' || status === '已退回已确认';
    const isReturnDraft = status === '退回待修改';
    const isVoided = status === '已作废';
    const statusLabel = status === '已退回'
      ? '已退回'
      : status === '已退回已确认'
        ? '已退回已确认'
        : status;

    switch (field.key) {
      case 'seq_no':
        return <TableCell key={field.key} sx={{ ...rdRecordCellSx, textAlign: 'center', whiteSpace: 'nowrap' }}>{rec.sequence_no || 0}</TableCell>;
      case 'status':
        return (
          <TableCell key={field.key} sx={{ ...rdRecordCellSx, textAlign: 'center', whiteSpace: 'nowrap' }}>
            <Typography variant="body2" sx={{
              display: 'inline-block', px: 1, py: 0.3, borderRadius: R, fontSize: FONT.xs, fontWeight: 600,
              bgcolor: isSampled ? '#c8e6c9' : isReturned ? '#ffcdd2' : isReturnDraft ? '#fff3cd' : isVoided ? '#eceff1' : '#fff9c4',
              color: isSampled ? '#2e7d32' : isReturned ? '#c62828' : isReturnDraft ? '#8a5a00' : isVoided ? '#546e7a' : '#f57f17',
            }}>{statusLabel}</Typography>
            {isReturned && rec.return_reason && (
              <Typography component="div" variant="caption" sx={{ mt: 0.5, color: '#c62828', lineHeight: 1.35, overflowWrap: 'anywhere' }}>
                退回原因：{rec.return_reason}
              </Typography>
            )}
            {isVoided && <Typography component="div" variant="caption" sx={{ mt: 0.5, color: '#546e7a', lineHeight: 1.35 }}>
              {(rec as any).void_reason || '退回后数量调整为 0'}
            </Typography>}
          </TableCell>
        );
      case 'submitted_at':
        const submittedText = rec.recorded_at ? rec.recorded_at.replace('T', ' ').substring(0, 19) : '';
        const [submittedDate, submittedTime] = submittedText.split(' ');
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>
            {submittedText ? <>{submittedDate}<br />{submittedTime}</> : '-'}
          </TableCell>
        );
      case 'lab_name':
        // v0.4.53: 使用记录的实验室名称（group_name），回退到页面级 labName
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>
            {(rec as any).group_name || rec.group_name || labName || '-'}
          </TableCell>
        );
      case 'project_name':
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>
            {rec.project_name || '-'}
          </TableCell>
        );
      case 'user_name':
        return (
          <TableCell key={field.key} sx={{ ...rdRecordCellSx, whiteSpace: 'nowrap' }}>
            {rec.user_name || '-'}
          </TableCell>
        );
      case 'division_id':
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>
            {rec.division_id ? (divs.find(d => d.id === rec.division_id)?.name || '-') : '-'}
          </TableCell>
        );
      case 'method_name':
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>
            {rec.method_name || '-'}
          </TableCell>
        );
      case 'detection_type':
        return (
          <TableCell key={field.key} sx={{ ...rdRecordCellSx, whiteSpace: 'nowrap' }}>
            {rec.method_type || '-'}
          </TableCell>
        );
      case 'quantity':
        return (
          <TableCell key={field.key} sx={{ ...rdRecordCellSx, textAlign: 'center', fontWeight: 600, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            {rec.quantity}
          </TableCell>
        );
      case 'batch_no':
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>
            {rec.batch_no || '-'}
          </TableCell>
        );
      case 'sampling_person':
        return (
          <TableCell key={field.key} sx={{ ...rdRecordCellSx, whiteSpace: 'nowrap' }}>
            {isVoided ? (
              <Typography variant="body2" sx={{ color: '#546e7a', fontWeight: 600 }}>已作废</Typography>
            ) : isReturned ? (
              <Typography variant="body2" sx={{ color: '#c62828', fontWeight: 600 }}>已退回</Typography>
            ) : isReturnDraft ? (
              <Typography variant="body2" sx={{ color: '#8a5a00', fontWeight: 600 }}>待修改</Typography>
            ) : isSampled ? (
              <Box sx={{ display: 'grid', gap: 0.5, justifyItems: 'start' }}>
                <Typography variant="body2" sx={{ color: '#2e7d32', fontWeight: 600 }}>{rec.sampler || '-'}</Typography>
                {hasPermission('sample:record-workload') && <Button size="small" variant="outlined" onClick={(e) => { e.stopPropagation(); openSampleWorkload(rec); }} sx={{ minWidth: 0, px: 0.75, py: 0, fontSize: FONT.xs, borderRadius: R, whiteSpace: 'nowrap' }}>录入工作量</Button>}
                {canWithdrawSample(rec) && <Button size="small" color="warning" variant="outlined" onClick={(e) => { e.stopPropagation(); setWithdrawingRecord(rec); setWithdrawReason(''); }} sx={{ minWidth: 0, px: 0.75, py: 0, fontSize: FONT.xs, borderRadius: R, whiteSpace: 'nowrap' }}>撤回取样</Button>}
              </Box>
            ) : hasPermission('sample:collect') ? (
              <Button variant="contained" size="small" sx={{ borderRadius: R, bgcolor: '#2e7d32', '&:hover': { bgcolor: '#1b5e20' }, fontSize: FONT.xs, minWidth: 0, px: 1.5, py: 0 }}
                disabled={recordsLoading || samplingId !== null}
                onClick={(e) => { e.stopPropagation(); handleSample(rec); }}>
                {samplingId === rec.id ? '取样中…' : '取样'}
              </Button>
            ) : (
              <Typography variant="body2" sx={{ color: '#757575' }}>待取样</Typography>
            )}
          </TableCell>
        );
      case 'sampling_time':
        const sampledText = rec.sampled_at ? rec.sampled_at.replace('T', ' ').substring(0, 19) : '';
        const [sampledDate, sampledTime] = sampledText.split(' ');
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>
            {sampledText ? <>{sampledDate}<br />{sampledTime}</> : '-'}
          </TableCell>
        );
      case 'notes':
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>
            {formatRdOptionValue(rec.notes, (rec.extra_fields || {})[rdOptionDetailKey(field.key)], parseRdOptionDetailRules(field.option_detail_rules))}
          </TableCell>
        );
      default:
        return (
          <TableCell key={field.key} sx={rdRecordCellSx}>{formatRdOptionValue((rec.extra_fields || {})[field.key], (rec.extra_fields || {})[rdOptionDetailKey(field.key)], parseRdOptionDetailRules(field.option_detail_rules))}</TableCell>
        );
    }
  }, [recordsPage, pageSize, labName, divs, hasPermission, handleSample, canWithdrawSample, samplingId]);

  if (loading) return <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}><CircularProgress /></Box>;

  const useSingleRowEntry = isWideDesktop && visibleLayoutFields.length <= 9;

  const pageContent = (
    <Box sx={{ p: { xs: 0.75, sm: 1.5 } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0 }}>
          <Button className="labflow-back-button" size="small" startIcon={<ArrowBackIcon />} onClick={() => navigate('/sample')}>
            返回研发送样
          </Button>
          <Typography variant="h5" fontWeight={700} sx={{ fontSize: { xs: 18, sm: 20 } }}>研发送样录入</Typography>
          <Chip label={`实验室: ${labName || '未选实验室'}`} size="small" color="primary" variant="outlined" sx={{ height: 22, fontSize: 11.5 }} />
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: 12 }}>序号: 自动生成</Typography>
        </Box>
      </Box>

      {/* === 卡片式白色容器，绿色边框 — 保留原版柔和渐变配色 === */}
      <Paper component="fieldset" disabled={submitting} elevation={0} sx={{ p: { xs: 1, sm: 1.25 }, m: 0, mb: 1.5, minWidth: 0, borderRadius: '10px', border: '2px solid #2e7d32', background: 'linear-gradient(145deg,#ffffff,#f1f8e9)' }}>

        {/* 单行合并工具栏 */}
        {pendingReadError && <Alert severity="error" sx={{ mb: 1, borderRadius: R }}>{pendingReadError}</Alert>}
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 0.75, mb: 1 }}>
          <Box data-tour="rd-row-actions" sx={{ display: 'flex', gap: 0.65, flexWrap: 'nowrap', '& .MuiButton-root': { minWidth: 0, px: { xs: 0.85, sm: 1.25 }, height: 30, minHeight: 30, fontSize: 12.5, borderRadius: '8px' } }}>
            <Button variant="outlined" size="small" startIcon={<AddIcon />} onClick={addRow}>
              添加行
            </Button>
            <Button variant="outlined" size="small" startIcon={<DeleteIcon />} color="error" onClick={deleteChecked}
              disabled={!rows.some(r => r.checked)}>
              删除选中
            </Button>
            <Button variant="outlined" size="small" startIcon={<RefreshIcon />} onClick={reset}>
              重置
            </Button>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap', width: { xs: '100%', sm: 'auto' }, justifyContent: { xs: 'space-between', sm: 'flex-end' } }}>
            <Box data-tour="rd-clock" sx={{ display: 'inline-flex', alignItems: 'center' }}><BeijingSubmissionClock /></Box>
            <Button data-tour="rd-submit" variant="contained" size="small" startIcon={submitting ? <CircularProgress size={15} color="inherit" /> : <SendIcon />} onClick={handleSubmit}
              sx={{ width: { xs: '100%', sm: 'auto' }, borderRadius: '8px', bgcolor: '#2e7d32', '&:hover': { bgcolor: '#1b5e20' }, height: 32, minHeight: 32, px: 1.5, fontSize: 12.5, fontWeight: 600 }}
              disabled={submitting || Boolean(pendingReadError) || rows.length === 0 || rows.some(row => !row._submissionPayload && missingFieldsForRow(row).length > 0)}>
              {submitting ? '提交中…' : `提交登记（${rows.length} 行）`}
            </Button>
          </Box>
        </Box>

        {/* 多行录入 — 宽屏单行高密度，窄屏两行自适应 */}
        {rows.length > 0 && (
        <>
        {useSingleRowEntry ? (
          <Box sx={{ border: '1px solid #dfe5dc', borderRadius: '8px', overflow: 'hidden', mb: 0.25 }}>
            <Box sx={{
              display: 'grid',
              gridTemplateColumns: compactSingleRowGridTemplate(visibleLayoutFields, '36px 44px '),
              alignItems: 'stretch',
              bgcolor: 'rgba(230,81,0,0.06)',
              borderBottom: '1px solid #dfe5dc',
              fontSize: 12,
              fontWeight: 700,
              color: '#334155',
              '& > *': {
                px: 0.65,
                py: 0.55,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                minWidth: 0,
              },
              '& > *:not(:last-of-type)': { borderRight: '1px solid #e3e8de' },
            }}>
              <Box>
                <Checkbox size="small" sx={{ p: 0.25 }} checked={rows.length > 0 && rows.every(r => r.checked)}
                  indeterminate={rows.some(r => r.checked) && !rows.every(r => r.checked)}
                  onChange={() => {
                    if (submissionLock.current) return;
                    const allChecked = rows.every(r => r.checked);
                    setRows(prev => prev.map(r => ({ ...r, checked: !allChecked })));
                  }} />
              </Box>
              <Box>序号</Box>
              {visibleLayoutFields.map(field => (
                <Tooltip key={field.key} title={field.label} arrow enterDelay={400} placement="top">
                  <Box sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {field.label.replace(/\s*[（(【][^）)】]{4,}[）)】]/g, '').trim() || field.label}
                    {field.required && <Box component="span" sx={{ color: '#dc2626', ml: 0.25 }}>*</Box>}
                  </Box>
                </Tooltip>
              ))}
            </Box>
            {rows.map((row, idx) => {
              const availableTypes = getAvailableTypes(row.project_id);
              const availableMethods = getAvailableMethods(row.project_id, row.method_type);
              const missing = row._submissionUncertain ? [] : missingFieldsForRow(row);
              return (
                <Box key={row.id} sx={{ borderBottom: idx === rows.length - 1 ? 0 : '1px solid #edf2f7', bgcolor: row.checked ? '#f1f8f2' : '#fff' }}>
                  <Box sx={{
                    display: 'grid',
                    gridTemplateColumns: compactSingleRowGridTemplate(visibleLayoutFields, '36px 44px '),
                    alignItems: 'stretch',
                    '& > *': { px: 0.65, py: 0.55, display: 'flex', alignItems: 'center', minWidth: 0 },
                    '& > *:not(:last-of-type)': { borderRight: '1px solid #e3e8de' },
                  }}>
                    <Box sx={{ justifyContent: 'center' }}>
                      <Checkbox size="small" sx={{ p: 0.25 }} checked={row.checked} onChange={() => toggleCheck(row.id)} />
                    </Box>
                    <Box sx={{ fontSize: 12.5, justifyContent: 'center', fontWeight: 600, color: '#475569' }}>{idx + 1}</Box>
                    {visibleLayoutFields.map(field => (
                      <Box key={field.key} data-tour={idx === 0 ? `rd-field-${field.key}` : undefined} sx={{ minWidth: 0 }}>
                        <Box component="fieldset" disabled={Boolean(row._submissionUncertain)} sx={{ border: 0, p: 0, m: 0, minWidth: 0, width: '100%' }}>{renderEntryInput(field, row, availableTypes, availableMethods)}</Box>
                      </Box>
                    ))}
                  </Box>
                  {row._submissionUncertain && <Alert severity="warning" sx={{ mx: 0.75, mb: 0.5, py: 0 }}>结果待核对，请保留原内容重试确认；已保存记录不会重复新增。</Alert>}
                  {missing.length > 0 && <Typography variant="caption" color="text.secondary" role="status" sx={{ display: 'block', px: 0.75, pb: 0.45, fontSize: 11.5 }}>
                    待填写：{missing.join('、')}
                  </Typography>}
                </Box>
              );
            })}
          </Box>
        ) : (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, mb: 0.5 }}>
          <Box sx={{
            display: { xs: 'none', md: 'grid' },
            gridTemplateColumns: entryGridTemplate(topEntryFields, '36px 44px '),
            alignItems: 'stretch',
            border: '1px solid #dfe5dc',
            borderRadius: R,
            bgcolor: 'rgba(230,81,0,0.06)',
            fontSize: 12,
            fontWeight: 700,
            '& > *': { px: 0.65, py: 0.5, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', minWidth: 0 },
            '& > *:not(:last-of-type)': { borderRight: '1px solid #e3e8de' },
          }}>
            <Box>
              <Checkbox size="small" sx={{ p: 0.25 }} checked={rows.length > 0 && rows.every(r => r.checked)}
                indeterminate={rows.some(r => r.checked) && !rows.every(r => r.checked)}
                onChange={() => {
                  if (submissionLock.current) return;
                  const allChecked = rows.every(r => r.checked);
                  setRows(prev => prev.map(r => ({ ...r, checked: !allChecked })));
                }} />
            </Box>
            <Box>序号</Box>
            {topEntryFields.map(field => <Box key={field.key}>{field.label}{field.required && <Box component="span" sx={{ color: '#dc2626', ml: 0.25 }}>*</Box>}</Box>)}
          </Box>
          {rows.map((row, idx) => {
            const availableTypes = getAvailableTypes(row.project_id);
            const availableMethods = getAvailableMethods(row.project_id, row.method_type);
            return (
              <Paper key={row.id} variant="outlined" sx={{ borderRadius: R, boxShadow: 'none', overflow: 'hidden', borderColor: '#dfe5dc' }}>
                <Box sx={{
                  display: { xs: 'flex', md: 'none' },
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  px: 0.85,
                  py: 0.45,
                  bgcolor: 'rgba(230,81,0,0.06)',
                  borderBottom: '1px solid #edf1ea',
                }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                    <Checkbox size="small" sx={{ p: 0.2 }} checked={row.checked} onChange={() => toggleCheck(row.id)} />
                    <Typography variant="subtitle2" fontWeight={700} sx={{ fontSize: 13 }}>第 {idx + 1} 行</Typography>
                  </Box>
                  <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11.5 }}>必填标有 *</Typography>
                </Box>
                <Box sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(2, minmax(0, 1fr))', md: entryGridTemplate(topEntryFields, '36px 44px ') },
                  alignItems: 'center',
                  gap: 0.65,
                  px: 0.75,
                  py: 0.5,
                  borderBottom: '1px solid #edf1ea',
                }}>
                  <Box sx={{ display: { xs: 'none', md: 'block' }, textAlign: 'center' }}>
                    <Checkbox size="small" sx={{ p: 0.25 }} checked={row.checked} onChange={() => toggleCheck(row.id)} />
                  </Box>
                  <Box sx={{ display: { xs: 'none', md: 'block' }, fontSize: FONT.base, textAlign: 'center', fontWeight: 600 }}>{idx + 1}</Box>
                  {topEntryFields.map(field => (
                    <Box key={field.key} data-tour={idx === 0 ? `rd-field-${field.key}` : undefined} sx={{
                      minWidth: 0,
                      gridColumn: {
                        xs: ['user_name', 'division_id'].includes(field.key) ? 'auto' : '1 / -1',
                        md: 'auto',
                      },
                    }}>
                      <Typography variant="caption" color="text.secondary" sx={{ display: { xs: 'block', md: 'none' }, mb: 0.2, fontWeight: 700 }}>{field.label}{field.required ? ' *' : ''}</Typography>
                      <Box component="fieldset" disabled={Boolean(row._submissionUncertain)} sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}>{renderEntryInput(field, row, availableTypes, availableMethods)}</Box>
                    </Box>
                  ))}
                </Box>
                <Box sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: entryGridTemplate(detailEntryFields) },
                  gap: 0.65,
                  px: 0.75,
                  py: 0.5,
                  bgcolor: '#fff',
                }}>
                  {detailEntryFields.map(field => (
                    <Box key={field.key} data-tour={idx === 0 ? `rd-field-${field.key}` : undefined} sx={{ minWidth: 0, gridColumn: { xs: ['method_name', 'notes'].includes(field.key) ? '1 / -1' : 'auto', md: 'auto' } }}>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.2, fontWeight: 700 }}>{field.label}{field.required ? ' *' : ''}</Typography>
                      <Box component="fieldset" disabled={Boolean(row._submissionUncertain)} sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}>{renderEntryInput(field, row, availableTypes, availableMethods)}</Box>
                    </Box>
                  ))}
                </Box>
                {row._submissionUncertain && <Alert severity="warning" sx={{ mx: 0.75, mb: 0.5, py: 0 }}>结果待核对，请保留原内容重试确认；已保存记录不会重复新增。</Alert>}
                {!row._submissionUncertain && missingFieldsForRow(row).length > 0 && <Typography variant="caption" color="text.secondary" role="status" sx={{ display: 'block', px: 0.75, pb: 0.5 }}>
                  待填写：{missingFieldsForRow(row).join('、')}
                </Typography>}
              </Paper>
            );
          })}
        </Box>
        )}
        {LEGACY_ENTRY_TABLE_ENABLED && (
        <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: R, boxShadow: 'none', mb: 1.25, overflowX: 'auto' }}>
          <Table size="small" sx={{ width: 'max-content', minWidth: Math.max(entryTableMinWidth, 1120), tableLayout: 'fixed' }} stickyHeader>
            <TableHead>
              <TableRow sx={{ bgcolor: 'rgba(230,81,0,0.06)' }}>
                <TableCell padding="checkbox" sx={{ width: tableConfig.checkbox_column_width, fontWeight: 700, fontSize: FONT.sm }}>
                  <Checkbox size="small" checked={rows.length > 0 && rows.every(r => r.checked)}
                    indeterminate={rows.some(r => r.checked) && !rows.every(r => r.checked)}
                    onChange={() => {
                      if (submissionLock.current) return;
                      const allChecked = rows.every(r => r.checked);
                      setRows(prev => prev.map(r => ({ ...r, checked: !allChecked })));
                    }} />
                </TableCell>
                <TableCell sx={{ fontWeight: 700, fontSize: FONT.sm, whiteSpace: 'nowrap', width: tableConfig.seq_column_width, textAlign: 'center' }}>序号</TableCell>
                {visibleLayoutFields.map(field => (
                  <TableCell key={field.key} sx={{ fontWeight: 700, fontSize: FONT.sm, whiteSpace: 'nowrap', width: getEntryFieldWidth(field.key, field.width) }}>
                    {field.label}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row, idx) => {
                const availableTypes = getAvailableTypes(row.project_id);
                const availableMethods = getAvailableMethods(row.project_id, row.method_type);
                return (
                <TableRow key={row.id} hover sx={{ '&:last-child td': { borderBottom: 0 }, height: tableConfig.row_height }}>
                  <TableCell padding="checkbox" sx={{ width: tableConfig.checkbox_column_width }}>
                    <Checkbox size="small" checked={row.checked} onChange={() => toggleCheck(row.id)} />
                  </TableCell>
                  <TableCell sx={{ fontSize: FONT.sm, textAlign: 'center', width: tableConfig.seq_column_width }}>{idx + 1}</TableCell>
                  {visibleLayoutFields.map(field => {
                    if (field.key === 'lab_name') {
                      // v0.4.53: 改为可选下拉（自动填入当前实验室）
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField size="small" select value={row.group_id ?? ''}
                            onChange={e => updateRow(row.id, { group_id: e.target.value ? Number(e.target.value) : null })}
                            sx={entryInputSx}
                            SelectProps={{ native: true }}>
                            <option value="">-</option>
                            {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                          </TextField>
                        </TableCell>
                      );
                    }
                    if (field.key === 'user_name') {
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField size="small" value={row.user_name} onChange={e => updateRow(row.id, { user_name: e.target.value })}
                            sx={entryInputSx} />
                        </TableCell>
                      );
                    }
                    if (field.key === 'division_id') {
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField size="small" select value={row.division_id ?? ''}
                            onChange={e => updateRow(row.id, { division_id: e.target.value ? Number(e.target.value) : null })}
                            sx={entryInputSx}
                            SelectProps={{ native: true }}>
                            <option value="">-</option>
                            {divs.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                          </TextField>
                        </TableCell>
                      );
                    }
                    if (field.key === 'project_name') {
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField size="small" select value={row.project_id ?? ''}
                            onChange={e => {
                              const pid = e.target.value ? Number(e.target.value) : null;
                              const proj = projects.find(p => p.id === pid);
                              updateRow(row.id, {
                                project_id: pid,
                                project_name: proj?.name || '',
                                method_type: '',
                                method_id: null,
                                method_name: '',
                              });
                            }}
                            sx={entryInputSx}
                            SelectProps={{ native: true }}>
                            <option value="">-</option>
                            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                          </TextField>
                        </TableCell>
                      );
                    }
                    if (field.key === 'detection_type') {
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField size="small" select value={row.method_type}
                            onChange={e => {
                              const mt = e.target.value;
                              updateRow(row.id, { method_type: mt, method_id: null, method_name: '' });
                            }}
                            sx={entryInputSx}
                            SelectProps={{ native: true }}
                          disabled={!row.project_id}>
                            <option value="">-</option>
                            {availableTypes.map(t => <option key={t} value={t}>{t}</option>)}
                          </TextField>
                        </TableCell>
                      );
                    }
                    if (field.key === 'method_name') {
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField size="small" select value={row.method_id ?? ''}
                            onChange={e => {
                              const mid = e.target.value ? Number(e.target.value) : null;
                              const meth = availableMethods.find(m => m.id === mid);
                              updateRow(row.id, { method_id: mid, method_name: meth?.name || '' });
                            }}
                            sx={entryInputSx}
                            SelectProps={{ native: true }}
                            disabled={!row.project_id || !row.method_type}>
                            <option value="">-</option>
                            {availableMethods.map(m => <option key={m.id} value={m.id}>{m.name}{m.instrument_code ? ` · ${m.instrument_code}` : ''}</option>)}
                          </TextField>
                        </TableCell>
                      );
                    }
                    if (field.key === 'quantity') {
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField type="number" size="small" value={row.quantity}
                            onChange={e => updateRow(row.id, { quantity: Math.max(1, Number(e.target.value) || 1) })}
                            sx={entryInputSx}
                            inputProps={{ min: 1, style: { textAlign: 'center' } }} />
                        </TableCell>
                      );
                    }
                    if (field.key === 'batch_no') {
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField size="small" value={row.batch_no} onChange={e => updateRow(row.id, { batch_no: e.target.value })}
                            sx={entryInputSx} />
                        </TableCell>
                      );
                    }
                    if (field.key === 'notes') {
                      return (
                        <TableCell key={field.key} sx={{ p: 0.5 }}>
                          <TextField size="small" value={row.notes} onChange={e => updateRow(row.id, { notes: e.target.value })}
                            sx={entryInputSx} />
                        </TableCell>
                      );
                    }
                    // 其他动态列（占位）
                    return <TableCell key={field.key} sx={{ p: 0.5, fontSize: FONT.sm }}>-</TableCell>;
                  })}
                </TableRow>
              );
              })}
            </TableBody>
          </Table>
        </TableContainer>
        )}
        </>
        )}
        
      </Paper>

      {/* 本实验室被退回 / 待修改记录（不限日期） */}
      {(returnedLoading || returnedRecords.length > 0) && (
        <Paper variant="outlined" sx={{ mt: 3, p: 1.5, borderRadius: R, borderColor: '#ffcc80', bgcolor: '#fffbf2' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: returnedRecords.length ? 1 : 0 }}>
            <Typography variant="subtitle1" fontWeight={700} color="#e65100">
              被退回 / 待修改记录（共 {returnedRecords.length} 条，不限日期）
            </Typography>
            <Button size="small" variant="outlined" color="warning" onClick={() => navigate('/sample-records')}>
              查看全部送样记录
            </Button>
          </Box>
          {returnedLoading && returnedRecords.length === 0 ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }}>
              <CircularProgress size={18} />
              <Typography variant="caption" color="text.secondary">正在加载退回记录…</Typography>
            </Box>
          ) : (
            <Box sx={{ display: 'grid', gap: 1 }}>
              {returnedRecords.map(rec => {
                const isPendingEdit = rec.status === '退回待修改';
                const isCreator = user?.is_admin || rec.created_by_user_id === user?.id;
                const isActualSender = user?.is_admin || rec.subject_user_id === user?.id;
                const canConfirm = rec.status === '已退回' && (hasPermission('records:rd:return-delegate') || ((isCreator || isActualSender) && hasPermission('records:rd:return-confirm')));
                const canVoid = (rec.status === '已退回' || rec.status === '退回待修改') && (Boolean(user?.is_admin) || hasPermission('records:rd:return-delegate') || ((isCreator || isActualSender) && (hasPermission('records:rd:return-confirm') || hasPermission('records:rd:edit-created') || hasPermission('records:rd:edit-subject'))));
                const retTime = rec.returned_at ? formatCompactRecordTime(rec.returned_at) : null;
                const confTime = rec.return_confirmed_at ? formatCompactRecordTime(rec.return_confirmed_at) : null;
                return (
                  <Paper key={rec.id} variant="outlined" sx={{ p: 1, borderRadius: R, bgcolor: '#fff', borderColor: isPendingEdit ? '#ffe082' : '#ef9a9a' }}>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                      <Box sx={{ minWidth: 0, flex: '1 1 260px', display: 'grid', gap: 0.35 }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                          <Typography variant="body2" fontWeight={700}>#{rec.sequence_no || rec.id}</Typography>
                          <Chip
                            size="small"
                            label={isPendingEdit ? '待修改（退回）' : '已退回'}
                            sx={{
                              height: 20,
                              fontSize: FONT.xs,
                              fontWeight: 600,
                              borderRadius: R,
                              bgcolor: isPendingEdit ? '#fff3cd' : '#ffcdd2',
                              color: isPendingEdit ? '#8a5a00' : '#c62828',
                            }}
                          />
                          <Typography variant="body2" sx={{ fontSize: FONT.sm }}>
                            {rec.user_name || '-'} · {rec.project_name || '-'} · {rec.method_name || '-'} · {rec.quantity}个
                          </Typography>
                          {rec.batch_no && <Typography variant="caption" color="text.secondary">批号：{rec.batch_no}</Typography>}
                        </Box>
                        <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', fontSize: FONT.xs, color: 'text.secondary' }}>
                          <span>送样：{formatCompactRecordTime(rec.recorded_at).compact}</span>
                          {retTime && <span>退回：{rec.returned_by ? `${rec.returned_by} · ` : ''}{retTime.compact}</span>}
                          {confTime && <span>确认：{confTime.compact}</span>}
                        </Box>
                        {rec.return_reason && (
                          <Typography variant="caption" sx={{ color: isPendingEdit ? '#8a5a00' : '#c62828', overflowWrap: 'anywhere' }}>
                            退回原因：{rec.return_reason}
                          </Typography>
                        )}
                      </Box>
                      <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
                        {canConfirm && (
                          <Button size="small" variant="contained" color="warning" onClick={() => setConfirmingReturnRecord(rec)}>
                            确认退回并修改
                          </Button>
                        )}
                        {isPendingEdit && (
                          <Button size="small" variant="contained" color="primary" onClick={() => navigate(`/sample-records?record_id=${rec.id}`)}>
                            前往修改提交
                          </Button>
                        )}
                        {canVoid && (
                          <Button size="small" variant="outlined" color="error" onClick={() => setVoidingRecord(rec)}>
                            作废
                          </Button>
                        )}
                      </Box>
                    </Box>
                  </Paper>
                );
              })}
            </Box>
          )}
        </Paper>
      )}

      {/* 今日记录 — v0.4.36: 布局字段驱动 */}
      
      <Box sx={{ mt: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1 }}>
          <Typography variant="h6" fontWeight={700} sx={{ fontSize: 16 }}>
            今日记录
            {recordsTotal > 0 && <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>（共 {recordsTotal} 条）</Typography>}
          </Typography>
        </Box>
        {recordsLoading && todayRecords.length === 0 ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}><CircularProgress size={28} /></Box>
        ) : todayRecords.length === 0 ? (
          <Paper variant="outlined" sx={{ borderRadius: '10px', borderColor: '#e2e8f0', py: 2.5, textAlign: 'center', color: 'text.secondary', fontSize: FONT.base }}>
            今天暂无录入记录
          </Paper>
        ) : (
          <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: '10px', borderColor: '#e2e8f0', boxShadow: 'none', overflowX: 'auto' }}>
            <Table size="small" sx={{
              ...adaptiveTableSx,
              '& th:not(:last-of-type), & td:not(:last-of-type)': { borderRight: '1px solid #edf1ea' },
              '& tbody tr:nth-of-type(even)': { bgcolor: '#fafcfb' },
            }}>
              <TableHead>
                <TableRow sx={{ bgcolor: 'rgba(230,81,0,0.06)' }}>
                  <TableCell sx={{ fontWeight: 700, fontSize: FONT.sm, ...adaptiveCellSx(recordAdaptiveWidths._seq), textAlign: 'center' }}>
                    序号
                  </TableCell>
                  {recordLayoutFields.map(field => (
                    <TableCell
                      key={field.key}
                      align={['quantity', 'status'].includes(field.key) ? 'center' : 'left'}
                      sx={{
                        fontWeight: 700,
                        fontSize: FONT.sm,
                        ...adaptiveCellSx(recordAdaptiveWidths[field.key]),
                        px: 0.75,
                      }}
                    >
                      <Tooltip title={field.label} arrow placement="top">
                        <span>{compactRecordHeaderLabel(field.label)}</span>
                      </Tooltip>
                    </TableCell>
                  ))}
                  <TableCell sx={{ fontWeight: 700, fontSize: FONT.sm, ...adaptiveCellSx(recordAdaptiveWidths._high_item), px: 0.75 }}>
                    高项
                  </TableCell>
                  <TableCell sx={{ fontWeight: 700, fontSize: FONT.sm, ...adaptiveCellSx(recordAdaptiveWidths._action), textAlign: 'center', px: 0.5 }}>
                    操作
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {todayRecords.map((rec, idx) => {
                  const canEditRec = canEditTodayRecord(rec);
                  const canDeleteRec = canDeleteTodayRecord(rec);
                  return (
                  <TableRow key={rec.id} hover
                    onClick={() => setSelectedRecordId(rec.id)}
                    selected={selectedRecordId === rec.id}
                    sx={{ '&:last-child td': { borderBottom: 0 }, cursor: 'pointer', '&.Mui-selected': { bgcolor: 'rgba(46,125,50,0.08)' } }}>
                    <TableCell sx={{ ...rdRecordCellSx, fontSize: FONT.sm, textAlign: 'center', fontVariantNumeric: 'tabular-nums', ...adaptiveCellSx(recordAdaptiveWidths._seq) }}>
                      <Tooltip title={rec.business_no ? `业务编号：${rec.business_no}` : ''} arrow placement="top">
                        <span>{rec.display_seq || rec.sequence_no || 0}</span>
                      </Tooltip>
                    </TableCell>
                    {recordLayoutFields.map(field => renderRecordCell(rec, field, idx))}
                    <TableCell sx={{ ...rdRecordCellSx, ...adaptiveCellSx(recordAdaptiveWidths._high_item) }}>{rec.high_item || '-'}</TableCell>
                    <TableCell sx={{ ...rdRecordCellSx, textAlign: 'center', px: 0.25, ...adaptiveCellSx(recordAdaptiveWidths._action), whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                      <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25 }}>
                        {canEditRec && (
                          <Tooltip title="编辑" arrow>
                            <IconButton size="small" aria-label="编辑记录" onClick={() => openEditTodayRecord(rec)} sx={{ color: '#ea580c', p: 0.5 }}>
                              <EditIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                        {canDeleteRec && (
                          <Tooltip title="删除本条记录" arrow>
                            <IconButton size="small" color="error" aria-label="删除记录" onClick={() => setDeletingRecord(rec)} sx={{ p: 0.5 }}>
                              <DeleteIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                      </Box>
                    </TableCell>
                  </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {recordsTotal > pageSize && (
              <TablePagination
                component="div"
                count={recordsTotal}
                page={recordsPage}
                onPageChange={handleRecordsPageChange}
                rowsPerPage={pageSize}
                rowsPerPageOptions={[pageSize]}
                labelDisplayedRows={({ from, to, count }) => `${from}-${to} / ${count}`}
                sx={{ '& .MuiTablePagination-toolbar': { minHeight: 40 }, '& .MuiTablePagination-selectLabel': { fontSize: FONT.xs }, '& .MuiTablePagination-displayedRows': { fontSize: FONT.xs } }}
              />
            )}
          </TableContainer>
        )}
      </Box>
      

      <Dialog open={!!editingRecord} onClose={() => !editSaving && setEditingRecord(null)} fullWidth maxWidth="sm">
        <DialogTitle sx={{ fontWeight: 700 }}>编辑今日记录{editingRecord ? ` #${editingRecord.sequence_no || editingRecord.id}` : ''}</DialogTitle>
        <DialogContent dividers>
          {editError && <Alert severity="error" sx={{ mb: 1.5, borderRadius: R }}>{editError}</Alert>}
          {editingRecord && (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.25, pt: 0.5 }}>
              {canSelectSender && (
                <Autocomplete
                  size="small"
                  options={senders}
                  value={senders.find(s => s.id === editForm.sender_user_id) || null}
                  getOptionLabel={option => option.username}
                  isOptionEqualToValue={(option, value) => option.id === value.id}
                  onChange={(_e, value) => setEditForm((prev: Record<string, any>) => ({
                    ...prev,
                    sender_user_id: value?.id ?? null,
                    user_name: value?.username || '',
                    division_id: value?.division_id ?? prev.division_id,
                  }))}
                  renderInput={params => <TextField {...params} label="送样人" sx={entryInputSx} />}
                />
              )}
              <TextField
                size="small"
                select
                label="部门"
                value={editForm.division_id ?? ''}
                onChange={e => setEditForm((prev: Record<string, any>) => ({ ...prev, division_id: e.target.value ? Number(e.target.value) : null }))}
                SelectProps={{ displayEmpty: true }}
                InputLabelProps={{ shrink: true }}
                sx={entryInputSx}
              >
                <MenuItem value="">-</MenuItem>
                {divs.map(d => <MenuItem key={d.id} value={d.id}>{d.name}</MenuItem>)}
              </TextField>
              <TextField
                size="small"
                select
                label="项目"
                value={editForm.project_id ?? ''}
                onChange={e => {
                  const pid = e.target.value ? Number(e.target.value) : null;
                  setEditForm((prev: Record<string, any>) => ({
                    ...prev,
                    project_id: pid,
                    method_type: '',
                    method_id: null,
                  }));
                }}
                SelectProps={{ displayEmpty: true }}
                InputLabelProps={{ shrink: true }}
                sx={entryInputSx}
              >
                <MenuItem value="">-</MenuItem>
                {projects.map(p => <MenuItem key={p.id} value={p.id}>{p.name}</MenuItem>)}
              </TextField>
              <TextField
                size="small"
                select
                label="检测类型"
                value={editForm.method_type || ''}
                onChange={e => setEditForm((prev: Record<string, any>) => ({ ...prev, method_type: e.target.value, method_id: null }))}
                SelectProps={{ displayEmpty: true }}
                InputLabelProps={{ shrink: true }}
                disabled={!editForm.project_id}
                sx={entryInputSx}
              >
                <MenuItem value="">-</MenuItem>
                {getAvailableTypes(editForm.project_id).map(t => <MenuItem key={t} value={t}>{t}</MenuItem>)}
              </TextField>
              <TextField
                size="small"
                select
                label="方法"
                value={editForm.method_id ?? ''}
                onChange={e => setEditForm((prev: Record<string, any>) => ({ ...prev, method_id: e.target.value ? Number(e.target.value) : null }))}
                SelectProps={{ displayEmpty: true }}
                InputLabelProps={{ shrink: true }}
                disabled={!editForm.project_id || !editForm.method_type}
                sx={{ ...entryInputSx, gridColumn: { sm: '1 / -1' } }}
              >
                <MenuItem value="">-</MenuItem>
                {getAvailableMethods(editForm.project_id, editForm.method_type).map(m => (
                  <MenuItem key={m.id} value={m.id}>{m.name}{m.instrument_code ? ` · ${m.instrument_code}` : ''}</MenuItem>
                ))}
              </TextField>
              <TextField
                size="small"
                type="number"
                label="数量"
                value={editForm.quantity ?? 1}
                onChange={e => setEditForm((prev: Record<string, any>) => ({ ...prev, quantity: e.target.value === '' ? '' : Number(e.target.value) }))}
                inputProps={{ min: editingRecord.status === '退回待修改' ? 0 : 1 }}
                sx={entryInputSx}
              />
              <TextField
                size="small"
                label="批号"
                value={editForm.batch_no || ''}
                onChange={e => setEditForm((prev: Record<string, any>) => ({ ...prev, batch_no: e.target.value }))}
                sx={entryInputSx}
              />
              {(() => {
                const notesField = visibleLayoutFields.find(f => f.key === 'notes');
                const notesOptions = parseFieldOptions(notesField?.options);
                const notesRules = parseRdOptionDetailRules(notesField?.option_detail_rules);
                if (notesOptions.length > 0) {
                  const { selected, legacyDetail } = getRdOptionSelection(editForm.notes || '', notesRules);
                  const rule = notesRules.find(item => item.trigger_value === selected);
                  const detailKey = rdOptionDetailKey('notes');
                  const detailVal = String((editForm.extra_fields || {})[detailKey] ?? legacyDetail);
                  return (
                    <Box sx={{ gridColumn: { sm: '1 / -1' }, display: 'grid', gap: 1 }}>
                      <TextField
                        size="small"
                        select
                        label={notesField?.label || '注意事项'}
                        value={selected}
                        onChange={e => setEditForm((prev: Record<string, any>) => ({ ...prev, notes: e.target.value }))}
                        SelectProps={{ displayEmpty: true }}
                        InputLabelProps={{ shrink: true }}
                        sx={entryInputSx}
                      >
                        <MenuItem value="">-</MenuItem>
                        {notesOptions.map(opt => <MenuItem key={opt} value={opt}>{opt}</MenuItem>)}
                      </TextField>
                      {rule && (
                        <TextField
                          size="small"
                          required={Boolean(rule.required)}
                          label={rule.label}
                          value={detailVal}
                          onChange={e => setEditForm((prev: Record<string, any>) => ({
                            ...prev,
                            extra_fields: { ...(prev.extra_fields || {}), [detailKey]: e.target.value },
                          }))}
                          sx={entryInputSx}
                        />
                      )}
                    </Box>
                  );
                }
                return (
                  <TextField
                    size="small"
                    label={notesField?.label || '注意事项'}
                    value={editForm.notes || ''}
                    onChange={e => setEditForm((prev: Record<string, any>) => ({ ...prev, notes: e.target.value }))}
                    sx={{ ...entryInputSx, gridColumn: { sm: '1 / -1' } }}
                  />
                );
              })()}
              {visibleLayoutFields
                .filter(f => !['user_name', 'division_id', 'lab_name', 'project_name', 'detection_type', 'method_name', 'quantity', 'batch_no', 'notes', 'seq_no', 'status', 'submitted_at', 'sampling_person', 'sampling_time'].includes(f.key))
                .map(field => {
                  const types = parseFieldOptions(field.applicable_types);
                  if (types.length > 0 && (!editForm.method_type || !types.includes(editForm.method_type))) return null;
                  const val = (editForm.extra_fields || {})[field.key] ?? '';
                  const setVal = (nextVal: any) => setEditForm((prev: Record<string, any>) => ({
                    ...prev,
                    extra_fields: { ...(prev.extra_fields || {}), [field.key]: nextVal },
                  }));
                  if (field.type === 'select' || field.type === 'select_other') {
                    const options = parseFieldOptions(field.options);
                    const rules = parseRdOptionDetailRules(field.option_detail_rules);
                    const { selected, legacyDetail } = getRdOptionSelection(val, rules);
                    const rule = rules.find(item => item.trigger_value === selected);
                    const detailKey = rdOptionDetailKey(field.key);
                    const detailVal = String((editForm.extra_fields || {})[detailKey] ?? legacyDetail);
                    return (
                      <Box key={field.key} sx={{ display: 'grid', gap: 0.75 }}>
                        <TextField size="small" select label={field.label} value={selected} onChange={e => setVal(e.target.value)} SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }} sx={entryInputSx}>
                          <MenuItem value="">-</MenuItem>
                          {options.map(opt => <MenuItem key={opt} value={opt}>{opt}</MenuItem>)}
                        </TextField>
                        {rule && (
                          <TextField size="small" required={Boolean(rule.required)} label={rule.label} value={detailVal} onChange={e => setEditForm((prev: Record<string, any>) => ({
                            ...prev,
                            extra_fields: { ...(prev.extra_fields || {}), [detailKey]: e.target.value },
                          }))} sx={entryInputSx} />
                        )}
                      </Box>
                    );
                  }
                  if (field.type === 'number') return <TextField key={field.key} size="small" type="number" label={field.label} value={val} onChange={e => setVal(e.target.value === '' ? '' : Number(e.target.value))} sx={entryInputSx} />;
                  if (field.type === 'date' || field.type === 'datetime') return <TextField key={field.key} size="small" type={field.type === 'date' ? 'date' : 'datetime-local'} label={field.label} value={val} onChange={e => setVal(e.target.value)} InputLabelProps={{ shrink: true }} sx={entryInputSx} />;
                  return <TextField key={field.key} size="small" label={field.label} multiline={field.type === 'textarea'} minRows={field.type === 'textarea' ? 2 : undefined} value={val} onChange={e => setVal(e.target.value)} sx={entryInputSx} />;
                })}
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditingRecord(null)} disabled={editSaving}>取消</Button>
          <Button variant="contained" onClick={() => void handleSaveTodayEdit()} disabled={editSaving}>
            {editSaving ? '保存中…' : '保存修改'}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={!!deletingRecord}
        title="删除今日记录"
        message={`确定要删除「${deletingRecord?.user_name || ''}」的这条记录吗？（数量: ${deletingRecord?.quantity ?? 0}）`}
        confirmText="移入回收站"
        cancelText="取消"
        collectReason
        loading={deletingBusy}
        onConfirm={(reason) => void handleConfirmDeleteToday(reason)}
        onCancel={() => !deletingBusy && setDeletingRecord(null)}
      />
      

      <Dialog open={!!confirmingReturnRecord} onClose={() => !confirmingReturnBusy && setConfirmingReturnRecord(null)} fullWidth maxWidth="xs">
        <DialogTitle>确认退回并修改</DialogTitle>
        <DialogContent dividers>
          {confirmingReturnRecord && (
            <Box sx={{ display: 'grid', gap: 0.75, fontSize: FONT.sm }}>
              <Box><strong>记录编号：</strong>{confirmingReturnRecord.business_no || `#${confirmingReturnRecord.sequence_no || confirmingReturnRecord.id}`}</Box>
              <Box><strong>样品批号：</strong>{confirmingReturnRecord.batch_no || '-'}</Box>
              <Box><strong>原送样时间：</strong>{formatCompactRecordTime(confirmingReturnRecord.recorded_at).full || '-'}</Box>
              <Box><strong>退回人：</strong>{confirmingReturnRecord.returned_by || '-'}</Box>
              <Box><strong>退回时间：</strong>{formatCompactRecordTime(confirmingReturnRecord.returned_at).full || '未记录'}</Box>
              <Box sx={{ p: 0.75, bgcolor: '#fff8e1', border: '1px solid #ffe082', borderRadius: R, overflowWrap: 'anywhere' }}>
                <strong>退回原因：</strong>{confirmingReturnRecord.return_reason || '-'}
              </Box>
              <Typography variant="caption" color="text.secondary">
                确认后原退回记录保留只读留痕，系统将生成一条「退回待修改」草稿并跳转至修改页面（保留退回与确认时间）。
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmingReturnRecord(null)} disabled={confirmingReturnBusy}>取消</Button>
          <Button
            variant="contained"
            color="warning"
            disabled={confirmingReturnBusy}
            onClick={() => confirmingReturnRecord && void handleConfirmReturnedRecord(confirmingReturnRecord)}
          >
            {confirmingReturnBusy ? '处理中…' : '确认并去修改'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!withdrawingRecord} onClose={() => !withdrawing && setWithdrawingRecord(null)} fullWidth maxWidth="xs">
        <DialogTitle>撤回取样</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {withdrawingRecord?.business_no || '当前记录'} 将恢复为待取样，原取样操作会保留在审计记录中。
          </Typography>
          <TextField autoFocus label="撤回原因" value={withdrawReason} onChange={event => setWithdrawReason(event.target.value)} required multiline minRows={3} fullWidth inputProps={{ maxLength: 500 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setWithdrawingRecord(null)} disabled={withdrawing}>取消</Button>
          <Button variant="contained" color="warning" onClick={handleWithdrawSample} disabled={withdrawing || !withdrawReason.trim()}>确认撤回</Button>
        </DialogActions>
      </Dialog>
      <SampleWorkloadDialog preview={sampleWorkloadPreview} onClose={() => setSampleWorkloadPreview(null)} onConfirm={confirmSampleWorkload} onRefresh={reloadSampleWorkload} draftOwnerId={user?.id} />

      <VoidRecordDialog
        open={Boolean(voidingRecord)}
        recordLabel={voidingRecord ? (voidingRecord.business_no || `#${voidingRecord.sequence_no || voidingRecord.id}`) : ''}
        summary={voidingRecord ? [voidingRecord.user_name, voidingRecord.project_name, voidingRecord.method_name, `${voidingRecord.quantity ?? 1}个`].filter(Boolean).join(' · ') : undefined}
        returnReason={voidingRecord?.return_reason}
        busy={voidingBusy}
        onCancel={() => !voidingBusy && setVoidingRecord(null)}
        onConfirm={reason => void handleVoidRecord(reason)}
      />

      <Snackbar open={!!snackMsg} autoHideDuration={3000} onClose={() => setSnackMsg('')} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={snackErr ? 'error' : 'success'} sx={{ borderRadius: R }} onClose={() => setSnackMsg('')}>{snackMsg}</Alert>
      </Snackbar>
    </Box>
    
  );

  return (
    <>
      {pageContent}
    </>
  );
};

export default SampleEntryPage;
