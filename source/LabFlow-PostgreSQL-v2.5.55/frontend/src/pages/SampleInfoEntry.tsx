import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { parseNotificationRecordId } from '../utils/notificationRecord';
import { defaultSubmitterName, isSubmitterPlaceholder, requiresActualSubmitter, submitterNeedsConfirmation } from '../utils/sampleSubmitter';
import { createSubmissionId, submissionId, submissionResultUncertain } from '../utils/sampleSubmission';
import { Navigate, useSearchParams, useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import {
  Box, Typography, Paper, TextField, Button, Grid, IconButton,
  Chip, Snackbar, Alert, Select, MenuItem, FormControl, InputLabel,
  TablePagination, Collapse, CircularProgress, Checkbox, Table,
  TableBody, TableCell, TableContainer, TableHead, TableRow,
  Switch, LinearProgress, Dialog, DialogContent, DialogTitle, Tooltip,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CloseIcon from '@mui/icons-material/Close';
import DescriptionIcon from '@mui/icons-material/Description';
import DownloadIcon from '@mui/icons-material/Download';
import ScienceIcon from '@mui/icons-material/Science';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import {
  getSampleInfoRecords, getSampleInfoFilterOptions, createSampleInfoWithAttachments, updateSampleInfo, sampleSampleInfo, withdrawSampleInfo, revertSampleInfoStatus, completeSampleInfo,
  returnSampleInfo, confirmSampleInfoReturn, voidSampleInfoRecord,
  getSampleInfoTypes, getCurrentRoleDataScopes, getDivisions, getGroups, getActiveSampleInfoColumns,
  getSampleInfoAttachments, uploadSampleInfoAttachment,
  downloadSampleInfoAttachment,
  getSampleInfoAttachmentImagePreview, getSampleInfoAttachmentPreviewPage,
  deleteSampleInfoAttachment, batchGetSampleInfoAttachments,
  getProjects, getSetting, getSampleInfoDrafts,
  createSampleInfoDraft, updateSampleInfoDraft, deleteSampleInfoDraft, getSampleInfoDraftAttachments,
  uploadSampleInfoDraftAttachment, downloadSampleInfoDraftAttachment, deleteSampleInfoDraftAttachment,
  getServerTime, requireApiSuccess, getSampleInfoWorkloadPreview, createSampleInfoWorkload, type SampleInfoAttachmentPreviewStatus, type SampleInfoRecordQuery,
} from '../api/client';
import TruncatedCell from '../components/TruncatedCell';
import SampleInfoRecordList from '../components/SampleInfoRecordList';
import SampleWorkloadDialog, { type SampleWorkloadPreview, type SampleWorkloadSubmit } from '../components/SampleWorkloadDialog';
import { actionColorSx, type ActionColorPalette } from '../utils/recordTableStyle';
import DateRangePicker from '../components/DateRangePicker';
import type { SampleInfoRecord, SampleInfoType, Division, ProjectGroup, Project, SampleInfoColumn, SampleInfoAttachment, SampleInfoDraft } from '../types';
import { useUser } from '../UserContext';
import { useUiDisplay } from '../UiDisplayContext';
import { adaptiveCellSx, adaptiveTableSx, getAdaptiveColumnWidths } from '../utils/adaptiveColumns';
import { computeActionColumnLayout, computeRecordColumnWidths } from '../utils/recordTableLayout';
import { useContainerWidth } from '../components/recordTable/columnLayoutHooks';
import { useTableConfig } from '../hooks/useTableConfig';
import { useRecordTableStyle } from '../components/recordTable/useRecordTableStyle';
import { beijingRecordToday, recordDatePreset } from '../utils/recordDateRange';
import { FONT } from '../constants/designTokens';

const R = '8px';
const PAGE_SIZE = 20;

/**
 * v2.3.33：页面底部那张历史「登记记录」表长期 `display:none`。
 * 隐藏只是不显示，React 仍会把每一条记录、每一个单元格完整构建一遍，
 * 记录页刷新时这是最大的一笔无谓开销。这里改为不渲染（代码保留，
 * 需要回看历史实现时把开关打开即可）。
 */
const LEGACY_RECORD_TABLE_ENABLED = false;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

const formatBeijingTime = (unixMs: number) =>
  new Date(unixMs + BEIJING_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');

// The live clock owns its state so one-second ticks do not render the form or record list.
const SampleSubmissionClock = () => {
  const [beijingTime, setBeijingTime] = useState('');
  useEffect(() => {
    let disposed = false;
    let serverOffsetMs = 0;
    const updateClock = () => {
      if (!disposed) setBeijingTime(formatBeijingTime(Date.now() + serverOffsetMs));
    };
    const syncClock = async () => {
      try {
        const response = await getServerTime();
        if (response.code === 0 && response.data) serverOffsetMs = response.data.unix_ms - Date.now();
      } catch {
        // Display may use the local clock; submission still uses server time.
      }
      updateClock();
    };
    void syncClock();
    const clockTimer = window.setInterval(updateClock, 1000);
    const syncTimer = window.setInterval(() => { void syncClock(); }, 60_000);
    return () => {
      disposed = true;
      window.clearInterval(clockTimer);
      window.clearInterval(syncTimer);
    };
  }, []);
  return (
    <Tooltip title="送样时间（整单公共）：提交时由服务器再次校准并写入，不可修改" arrow>
      <Box sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.6,
        height: 28,
        px: 1,
        border: '1px solid #d0d7e2',
        borderRadius: '8px',
        bgcolor: '#fafbfd',
        fontSize: 12,
        color: 'text.primary',
        whiteSpace: 'nowrap',
      }}>
        <Box component="span" sx={{ color: 'text.secondary', fontSize: 11.5 }}>送样时间</Box>
        <Box component="span" sx={{ fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
          {beijingTime || '同步中…'}
        </Box>
      </Box>
    </Tooltip>
  );
};

const getRecordValue = (rec: SampleInfoRecord, fieldKey: string) => {
  if (fieldKey === 'division_id') return rec.division_name || rec.division_id || '';
  if (PREDEFINED_FIELDS.has(fieldKey)) return (rec as any)[fieldKey];
  return rec.extra_fields?.[fieldKey] ?? '';
};
const fmtDate = (value: string) => value ? value.slice(0, 16).replace('T', ' ') : '';

const STATUS_OPTIONS = ['全部', '待取样', '待检测', '已检测', '已退回', '已退回已确认', '退回待修改', '已作废'] as const;
const STATUS_COLORS: Record<string, 'error' | 'warning' | 'success' | 'default'> = {
  '待取样': 'error', '待检测': 'warning', '已检测': 'success', '已退回': 'default', '已退回已确认': 'default', '退回待修改': 'default', '已作废': 'default',
};
const STATUS_CHIP_SX: Record<string, object> = {
  '待取样': { bgcolor: '#d32f2f', color: '#fff' },
  '待检测': { bgcolor: '#f9a825', color: '#1f1f1f' },
  '已检测': { bgcolor: '#2e7d32', color: '#fff' },
  '已退回': { bgcolor: '#7b1fa2', color: '#fff' },
  '已退回已确认': { bgcolor: '#512da8', color: '#fff' },
  '退回待修改': { bgcolor: '#0288d1', color: '#fff' },
  '已作废': { bgcolor: '#eceff1', color: '#546e7a' },
};

// 预置字段列表 — 在 extra_fields 中排除
const PREDEFINED_FIELDS = new Set([
  'seq_no', 'user_name', 'division_id', 'lab_name', 'project_name',
  'quantity', 'batch_no', 'main_components', 'notes', 'submitted_at',
  'detection_type', 'detection_date', 'type_key', 'status', 'eval_status',
  'sampled_by', 'sampled_at', 'detected_by',
]);

const ACTION_FIELDS = new Set(['action_edit', 'action_record_workload', 'action_return', 'action_collect', 'action_withdraw', 'action_complete']);

type RowData = Record<string, any>;

const emptyRow = (columns: SampleInfoColumn[], user?: any, defaultDivisionId?: number | null, defaultLabName = '', defaultProjectName = ''): RowData => {
  const row: RowData = { checked: false, _submissionId: createSubmissionId(), _extra: {}, user_name: defaultSubmitterName(user), _submitterConfirmed: false };
  for (const col of columns) {
    if (ACTION_FIELDS.has(col.field_key)) continue;
    if (PREDEFINED_FIELDS.has(col.field_key)) {
      if (col.field_key === 'quantity') row[col.field_key] = 1;
      else if (col.field_key === 'division_id') row[col.field_key] = user?.division_id ?? defaultDivisionId ?? '';
      else if (col.field_key === 'user_name') row[col.field_key] = defaultSubmitterName(user);
      else if (col.field_key === 'lab_name') row[col.field_key] = defaultLabName;
      else if (col.field_key === 'project_name') row[col.field_key] = defaultProjectName;
      else row[col.field_key] = '';
    } else {
      // 自定义字段 → 存到 _extra
      row._extra[col.field_key] = '';
    }
  }
  return row;
};

type AttachmentPreviewDialogState = SampleInfoAttachmentPreviewStatus & {
  attachmentId: number;
  fileName: string;
};

const PREVIEW_STATUS_LABEL: Record<AttachmentPreviewDialogState['status'], string> = {
  queued: '附件预览已进入后台队列',
  generating: '正在生成附件首页预览',
  first_page_ready: '首页已可查看，其他页面将在查看时生成',
  ready: '预览已生成完成',
  failed: '附件预览生成失败',
};

const AttachmentPreviewPage: React.FC<{ attachmentId: number; page: number; eager?: boolean }> = ({ attachmentId, page, eager = false }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | null = null;
    let observer: IntersectionObserver | null = null;
    const load = async () => {
      try {
        const blob = await getSampleInfoAttachmentPreviewPage(attachmentId, page);
        if (disposed) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      } catch {
        if (!disposed) setFailed(true);
      }
    };
    if (eager) {
      void load();
    } else if (typeof IntersectionObserver === 'undefined') {
      void load();
    } else {
      observer = new IntersectionObserver((entries) => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer?.disconnect();
          observer = null;
          void load();
        }
      }, { rootMargin: '640px 0px' });
      if (containerRef.current) observer.observe(containerRef.current);
    }
    return () => {
      disposed = true;
      observer?.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachmentId, page, eager]);

  return (
    <Box ref={containerRef} sx={{ minHeight: 180, bgcolor: '#fff', border: '1px solid #d9dfe7', boxShadow: 1 }}>
      {url ? (
        <Box component="img" src={url} alt={`第 ${page} 页`} sx={{ display: 'block', width: '100%', height: 'auto' }} />
      ) : (
        <Box sx={{ minHeight: 180, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1, color: failed ? 'error.main' : 'text.secondary' }}>
          {failed ? '页面加载失败，请关闭后重试' : <><CircularProgress size={20} /><Typography variant="body2">正在加载第 {page} 页</Typography></>}
        </Box>
      )}
    </Box>
  );
};

const SampleInfoEntry: React.FC = () => {
  const { user, hasPermission } = useUser();
  const requireActualSubmitter = requiresActualSubmitter(user);
  // v2.3.18: 业务编号显示 / 隐藏由管理后台统一控制。
  const { showBusinessNo } = useUiDisplay();
  const canCreate = hasPermission('sample-info:create');
  const [sp, setSp] = useSearchParams();
  const hasNotificationRecord = sp.has('record_id');
  const notificationRecordId = parseNotificationRecordId(sp.get('record_id'));
  const n = useNavigate();
  const dt = sp.get('type') || '';
  const selectedDetectorId = Number(sp.get('subject_user_id')) || 0;

  // 列配置
  const [columns, setColumns] = useState<SampleInfoColumn[]>([]);
  const [recordColumns, setRecordColumns] = useState<SampleInfoColumn[]>([]);
  const [recordColumnsScope, setRecordColumnsScope] = useState<string | null>(null);
  const tableConfig = useTableConfig('form_sample_entry');

  // 多行表格
  const [rows, setRows] = useState<RowData[]>(() => [emptyRow([], user)]);
  const [defaultDivisionId, setDefaultDivisionId] = useState<number | null>(user?.division_id ?? null);
  const [labs, setLabs] = useState<ProjectGroup[]>([]);
  const [availableProjects, setAvailableProjects] = useState<Project[]>([]);
  const [defaultLabName, setDefaultLabName] = useState('');
  const [defaultProjectName, setDefaultProjectName] = useState('');
  const [organizationLoading, setOrganizationLoading] = useState(true);
  const [organizationError, setOrganizationError] = useState('');
  // v0.4.58: useRef 存储待上传文件，彻底避开 React 闭包陈旧问题
  const pendingFilesRef = useRef<Map<number, File[]>>(new Map());
  const [drafts, setDrafts] = useState<SampleInfoDraft[]>([]);
  const [draftId, setDraftId] = useState<number | null>(null);
  const [snack, setSnack] = useState<{ open: boolean; msg: string; sev: 'success' | 'error' }>({ open: false, msg: '', sev: 'success' });
  // v2.3.19: 整批登记逐行请求，禁止重复提交
  const [submitting, setSubmitting] = useState(false);
  const formLock = useRef(false);
  const [draftBusy, setDraftBusy] = useState(false);
  const activeDraftId = useRef<number | null>(null);
  const formBusy = submitting || draftBusy;

  // 列表
  const [records, setRecords] = useState<SampleInfoRecord[]>([]);
  const [notificationRecordError, setNotificationRecordError] = useState('');
  const [sampleWorkloadPreview, setSampleWorkloadPreview] = useState<SampleWorkloadPreview | null>(null);
  const workloadPreviewRequest = useRef(0);
  const workloadPreviewController = useRef<AbortController | null>(null);
  const workloadSourceId = useRef<number | null>(null);
  const closeSampleWorkload = useCallback(() => {
    workloadPreviewRequest.current += 1;
    workloadPreviewController.current?.abort();
    workloadSourceId.current = null;
    setSampleWorkloadPreview(null);
  }, []);
  useEffect(() => {
    closeSampleWorkload();
    return () => { workloadPreviewRequest.current += 1; workloadPreviewController.current?.abort(); };
  }, [user?.id, closeSampleWorkload]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  // v2.3.32：每页条数可在「表格样式 → 分页」里配置，与记录列表共用同一份样式规格。
  const recordTableStyle = useRecordTableStyle('sample_info');
  const [recordActionColors, setRecordActionColors] = useState<ActionColorPalette>({});
  const [pageSizeOverride, setPageSizeOverride] = useState<number | null>(null);
  const recordPageSize = pageSizeOverride ?? (recordTableStyle.spec.paging.size || PAGE_SIZE);
  const [statusFilter, setStatusFilter] = useState('全部');
  const [evalStatusFilter, setEvalStatusFilter] = useState('');
  const [recordTypeFilter, setRecordTypeFilter] = useState(dt);
  const [recordColumnFilters, setRecordColumnFilters] = useState<Record<string, string[]>>({});
  const [recordKeyword, setRecordKeyword] = useState('');
  const attachmentFiltersActive = useRef(false);
  attachmentFiltersActive.current = !hasNotificationRecord && Object.entries(recordColumnFilters).some(([field, values]) => values.length > 0
    && (field === 'attachment_files' || recordColumns.some(column => column.field_key === field && column.data_type === 'attachment')));
  const recordColumnType = notificationRecordId && records[0]?.id === notificationRecordId
    ? records[0].type_key : recordTypeFilter;
  const [initialRecordRange] = useState(() => recordDatePreset('recent-30', beijingRecordToday()));
  const [recordStart, setRecordStart] = useState(initialRecordRange.start);
  const [recordEnd, setRecordEnd] = useState(initialRecordRange.end);
  // 排序仅保存在当前页面状态；刷新页面或换用户不会复用其他人的排序。
  const [recordSort, setRecordSort] = useState<{ field: string; direction: 'asc' | 'desc' }>({ field: 'submitted_at', direction: 'desc' });
  const recordQuery = useMemo<SampleInfoRecordQuery>(() => ({
    type_key: recordTypeFilter || undefined,
    status: statusFilter === '全部' ? undefined : statusFilter,
    eval_status: evalStatusFilter || undefined,
    start: recordStart || undefined,
    end: recordEnd || undefined,
    column_filters: Object.keys(recordColumnFilters).length ? JSON.stringify(recordColumnFilters) : undefined,
    keyword: recordKeyword || undefined,
  }), [recordTypeFilter, statusFilter, evalStatusFilter, recordStart, recordEnd, recordColumnFilters, recordKeyword]);
  const [ld, setLd] = useState(false);
  const [pendingRecordIds, setPendingRecordIds] = useState<ReadonlySet<number>>(() => new Set());
  const pendingRecordRef = useRef(new Set<number>());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const runRecordAction = useCallback(async (id: number, action: () => Promise<void>) => {
    if (pendingRecordRef.current.has(id)) return;
    pendingRecordRef.current.add(id);
    setPendingRecordIds(new Set(pendingRecordRef.current));
    try { await action(); }
    finally {
      pendingRecordRef.current.delete(id);
      if (mountedRef.current) setPendingRecordIds(new Set(pendingRecordRef.current));
    }
  }, []);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  // 编辑
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [returningRecord, setReturningRecord] = useState<SampleInfoRecord | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [revertingRecord, setRevertingRecord] = useState<SampleInfoRecord | null>(null);
  const [revertReason, setRevertReason] = useState('');
  const [actionCooldownUntil, setActionCooldownUntil] = useState<Record<number, number>>({});

  // v0.4.27-A: 附件
  const [attachments, setAttachments] = useState<Record<number, SampleInfoAttachment[]>>({});
  const [attLoading, setAttLoading] = useState<Record<number, boolean>>({});
  // v0.4.30: 列表批量附件计数
  const [attachmentsByRow, setAttachmentsByRow] = useState<Record<number, SampleInfoAttachment[]>>({});
  const [imagePreview, setImagePreview] = useState<AttachmentPreviewDialogState | null>(null);
  const [downloadingAttachment, setDownloadingAttachment] = useState<number | null>(null);
  const closeImagePreview = useCallback(() => setImagePreview(null), []);
  const recordIdsKey = useMemo(() => records.map(record => record.id).sort((a, b) => a - b).join(','), [records]);
  const [attachmentRevision, setAttachmentRevision] = useState(0);
  const attachmentRequests = useRef(new Map<number, number>());
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    const ids = recordIdsKey ? recordIdsKey.split(',').map(Number) : [];
    if (ids.length === 0) setAttachmentsByRow({});
    else {
      batchGetSampleInfoAttachments(ids, controller.signal).then(response => {
        if (!disposed && response.code === 0 && response.data) setAttachmentsByRow(response.data);
      }).catch(() => {});
    }
    return () => { disposed = true; controller.abort(); };
  }, [recordIdsKey, attachmentRevision, user?.id]);
  const invalidateRecordAttachments = useCallback((recordId: number) => {
    attachmentRequests.current.set(recordId, (attachmentRequests.current.get(recordId) || 0) + 1);
    setAttachments(previous => {
      const next = { ...previous };
      delete next[recordId];
      return next;
    });
    setAttachmentRevision(previous => previous + 1);
  }, []);
  const loadAttachments = useCallback(async (recordId: number) => {
    const request = (attachmentRequests.current.get(recordId) || 0) + 1;
    attachmentRequests.current.set(recordId, request);
    setAttLoading(previous => ({ ...previous, [recordId]: true }));
    const isCurrent = () => mountedRef.current && attachmentRequests.current.get(recordId) === request;
    try {
      const response = await getSampleInfoAttachments(recordId);
      if (isCurrent() && response.code === 0 && response.data) {
        setAttachments(previous => ({ ...previous, [recordId]: response.data! }));
        setAttachmentsByRow(previous => ({ ...previous, [recordId]: response.data! }));
      }
    } catch {} finally {
      if (isCurrent()) setAttLoading(previous => ({ ...previous, [recordId]: false }));
    }
  }, []);
  const handleOpenAttachment = useCallback((attachment: SampleInfoAttachment) => {
    closeImagePreview();
    setImagePreview({
      attachmentId: attachment.id,
      fileName: attachment.file_name,
      status: 'queued',
      page_count: 0,
      first_page_ready: false,
      error: null,
    });
  }, [closeImagePreview]);

  const handleDownloadAttachment = useCallback(async (attachmentId: number, fileName: string) => {
    setDownloadingAttachment(attachmentId);
    try {
      const blob = await downloadSampleInfoAttachment(attachmentId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setSnack({ open: true, msg: '附件下载已开始', sev: 'success' });
    } catch (error: any) {
      setSnack({ open: true, msg: error?.message || '附件下载失败', sev: 'error' });
    } finally {
      setDownloadingAttachment(null);
    }
  }, []);

  useEffect(() => {
    if (!imagePreview) return;
    const attachmentId = imagePreview.attachmentId;
    let disposed = false;
    let timer: number | undefined;
    const refreshPreviewStatus = async () => {
      try {
        const result = await getSampleInfoAttachmentImagePreview(attachmentId);
        requireApiSuccess(result, '附件图片预览生成失败');
        const preview = result.data;
        if (!preview || disposed) return;
        setImagePreview(current => current?.attachmentId === attachmentId
          ? { ...current, ...preview }
          : current);
        if (preview.status !== 'ready' && preview.status !== 'failed' && preview.status !== 'first_page_ready') {
          timer = window.setTimeout(refreshPreviewStatus, 700);
        }
      } catch (error) {
        if (disposed) return;
        const responseMessage = (error as any)?.response?.data?.message;
        setImagePreview(current => current?.attachmentId === attachmentId
          ? { ...current, status: 'failed', error: responseMessage || '附件预览任务请求失败' }
          : current);
      }
    };
    void refreshPreviewStatus();
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [imagePreview?.attachmentId]);
  const handleUploadAttachment = useCallback(async (recordId: number, file: File) => {
    try {
      const r = await uploadSampleInfoAttachment(recordId, file);
      if (r.code === 0) {
        setSnack({ open: true, msg: '附件上传成功', sev: 'success' });
        invalidateRecordAttachments(recordId);
        void loadAttachments(recordId);
        if (mountedRef.current && attachmentFiltersActive.current) await currentLoadRef.current();
      } else {
        setSnack({ open: true, msg: r.message || '上传失败', sev: 'error' });
      }
    } catch (e: any) {
      setSnack({ open: true, msg: e.message || '上传失败', sev: 'error' });
    }
  }, [loadAttachments, invalidateRecordAttachments]);
  const handleDeleteAttachment = useCallback(async (attId: number, recordId: number) => {
    const reason = window.prompt('确认将该附件移入回收站？可填写删除原因。');
    if (reason === null) return;
    try {
      requireApiSuccess(await deleteSampleInfoAttachment(attId, reason), '附件删除失败');
      setSnack({ open: true, msg: '附件已移入回收站', sev: 'success' });
      invalidateRecordAttachments(recordId);
      void loadAttachments(recordId);
      if (mountedRef.current && attachmentFiltersActive.current) await currentLoadRef.current();
    } catch (e: any) {
      setSnack({ open: true, msg: e.message || '删除失败', sev: 'error' });
    }
  }, [loadAttachments, invalidateRecordAttachments]);

  // 检测类型
  const [types, setTypes] = useState<SampleInfoType[]>([]);
  useEffect(() => {
    let disposed = false;
    Promise.all([getSampleInfoTypes(), getCurrentRoleDataScopes()]).then(([typeResult, scopeResult]) => {
      if (disposed || typeResult.code !== 0 || !typeResult.data) return;
      const visible = scopeResult.code === 0 && scopeResult.data?.has_sample_info_type_scope
        ? typeResult.data.filter((item) => scopeResult.data!.sample_info_type_keys.includes(item.type_key))
        : typeResult.data;
      setTypes(visible);
    }).catch(() => {});
    return () => { disposed = true; };
  }, [user?.id]);

  // 部门列表
  const [divs, setDivs] = useState<Division[]>([]);
  useEffect(() => {
    let disposed = false;
    setOrganizationLoading(true);
    setOrganizationError('');
    const loadOrganizations = async () => {
      const [divisionResult, groupResult, projectResult] = await Promise.allSettled([
        getDivisions({ portal: 'sample_info' }),
        getGroups({ portal: 'sample_info' }),
        getProjects({ active_only: true, portal: 'sample_info' }),
      ]);
      if (disposed) return;
      const division = divisionResult.status === 'fulfilled' ? divisionResult.value : null;
      const group = groupResult.status === 'fulfilled' ? groupResult.value : null;
      const project = projectResult.status === 'fulfilled' ? projectResult.value : null;
      if (division?.code === 0 && division.data) setDivs(division.data);
      if (group?.code === 0 && group.data) setLabs(group.data);
      if (project?.code === 0 && project.data) setAvailableProjects(project.data);
      const failures = [division, group, project].filter(item => !item || item.code !== 0);
      if (failures.length > 0) setOrganizationError(failures[0]?.message || '组织数据加载失败，请刷新后重试');
      const groupDivisionId = group?.code === 0 && group.data && user?.group_id
        ? group.data.find(item => item.id === user.group_id)?.division_id
        : null;
      const nextDivisionId = user?.division_id ?? groupDivisionId ?? null;
      const nextLabName = user?.group_id && group?.data
        ? group.data.find(item => item.id === user.group_id)?.name || ''
        : '';
      const nextProjects = nextLabName && project?.code === 0 && project.data
        ? project.data.filter(item => (item.lab_ids || []).includes(user?.group_id || 0))
        : [];
      const nextProjectName = nextProjects.length === 1 ? nextProjects[0].name : '';
      setDefaultDivisionId(nextDivisionId);
      setDefaultLabName(nextLabName);
      setDefaultProjectName(nextProjectName);
      setRows(prev => formLock.current ? prev : prev.map(row => row._submissionPayload ? row : ({
        ...row,
        division_id: row.division_id || nextDivisionId || '',
        lab_name: row.lab_name || nextLabName,
        project_name: row.project_name || nextProjectName,
      })));
      setOrganizationLoading(false);
    };
    void loadOrganizations().catch(error => {
      if (!disposed) {
        setOrganizationError(error?.message || '组织数据加载失败，请刷新后重试');
        setOrganizationLoading(false);
      }
    });
    return () => { disposed = true; };
  }, [user?.id, user?.division_id, user?.group_id]);

  useEffect(() => {
    setRecordTypeFilter(dt);
    setPage(0);
  }, [dt]);

  // Form defaults may arrive after columns. They must not trigger another identical column read.
  const formDefaultsRef = useRef({ user, defaultDivisionId, defaultLabName, defaultProjectName });
  formDefaultsRef.current = { user, defaultDivisionId, defaultLabName, defaultProjectName };
  useEffect(() => {
    let disposed = false;
    getActiveSampleInfoColumns(dt || undefined).then(response => {
      if (disposed || response.code !== 0 || !response.data) return;
      const cols = response.data;
      setColumns(cols);
      setRows(previous => {
        if (formLock.current) return previous;
        const defaults = formDefaultsRef.current;
        if (previous.length === 0 || (previous.length === 1 && !previous[0].user_name && !previous[0].project_name)) {
          return [emptyRow(cols, defaults.user, defaults.defaultDivisionId, defaults.defaultLabName, defaults.defaultProjectName)];
        }
        return previous.map(row => {
          const next: any = { ...row, _submissionId: submissionId(row), checked: row.checked || false, _extra: { ...(row._extra || {}) }, user_name: row.user_name ?? defaultSubmitterName(defaults.user), _submitterConfirmed: row._submitterConfirmed };
          cols.forEach(column => {
            if (column.is_predefined) next[column.field_key] = row[column.field_key] ?? '';
            else next._extra[column.field_key] = row._extra?.[column.field_key] ?? '';
          });
          return next;
        });
      });
    }).catch(() => {});
    return () => { disposed = true; };
  }, [dt, user?.id]);

  // Focus refresh is retained; only the latest read for the current type may update columns.
  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    const reloadColumns = () => {
      const request = ++sequence;
      getActiveSampleInfoColumns(recordColumnType || undefined).then(response => {
        if (!disposed && request === sequence && response.code === 0 && response.data) {
          setRecordColumns(response.data);
          const valid = new Set(response.data.filter(column => column.show_in_list && column.data_type !== 'action').map(column => column.field_key).concat('_action'));
          setRecordColumnFilters(previous => {
            const next = Object.fromEntries(Object.entries(previous).filter(([key]) => valid.has(key)));
            return Object.keys(next).length === Object.keys(previous).length ? previous : next;
          });
          setRecordColumnsScope(recordColumnType);
        }
      }).catch(() => {});
    };
    reloadColumns();
    window.addEventListener('focus', reloadColumns);
    return () => { disposed = true; window.removeEventListener('focus', reloadColumns); };
  }, [recordColumnType, user?.id]);

  const recordRequestSequence = useRef(0);
  const recordRequestController = useRef<AbortController | null>(null);
  const recordFiltersReady = !Object.keys(recordColumnFilters).length || recordColumnsScope === recordColumnType;
  const load = useCallback(async (): Promise<SampleInfoRecord[]> => {
    if (!hasNotificationRecord && !recordFiltersReady) return [];
    const sequence = ++recordRequestSequence.current;
    recordRequestController.current?.abort();
    const controller = new AbortController();
    recordRequestController.current = controller;
    const isCurrent = () => mountedRef.current && sequence === recordRequestSequence.current && !controller.signal.aborted;
    setLd(true);
    setNotificationRecordError('');
    if (hasNotificationRecord) setRecords(previous => previous.filter(record => record.id === notificationRecordId));
    try {
      if (hasNotificationRecord && !notificationRecordId) throw new Error('通知关联记录编号无效，请返回通知列表');
      const response = await getSampleInfoRecords(hasNotificationRecord ? {
        record_id: notificationRecordId, page: 1, page_size: 1,
      } : {
        ...recordQuery,
        page: page + 1,
        page_size: recordPageSize,
        sort_by: recordSort.field,
        sort_dir: recordSort.direction,
      }, controller.signal);
      if (!isCurrent()) return [];
      const data = requireApiSuccess(response, '加载失败');
      if (hasNotificationRecord && !data) throw new Error('通知关联记录加载失败，请重试');
      if (data) {
        if (hasNotificationRecord && data.items[0]?.id !== notificationRecordId) throw new Error('通知关联记录已删除或当前账号无权查看');
        setTotal(data.total);
        const lastPage = Math.max(0, Math.ceil(data.total / recordPageSize) - 1);
        if (!hasNotificationRecord && page > lastPage) { setPage(lastPage); return data.items; }
        setRecords(data.items);
        return data.items;
      }
    } catch (error: any) {
      if (isCurrent()) {
        if (hasNotificationRecord) { setRecords([]); setTotal(0); setNotificationRecordError(error.message || '通知关联记录加载失败'); }
        else setSnack({ open: true, msg: error.message || '加载失败', sev: 'error' });
      }
    } finally {
      if (isCurrent()) setLd(false);
    }
    return [];
  }, [recordQuery, recordFiltersReady, page, recordSort, recordPageSize, user?.id, hasNotificationRecord, notificationRecordId]);
  const loadRecordFilterOptions = useCallback(async (field: string, search: string) => {
    if (hasNotificationRecord) throw new Error('通知定位模式不提供普通记录筛选');
    const response = await getSampleInfoFilterOptions({ ...recordQuery, field, search: search || undefined });
    const data = requireApiSuccess(response, '筛选候选加载失败');
    if (!data) throw new Error('筛选候选加载失败');
    return data;
  }, [recordQuery, hasNotificationRecord, user?.id]);
  const currentLoadRef = useRef(load);
  currentLoadRef.current = load;
  const previousPageSize = useRef(recordPageSize);
  useEffect(() => {
    const sizeChanged = previousPageSize.current !== recordPageSize;
    previousPageSize.current = recordPageSize;
    if (sizeChanged && page !== 0) setPage(0);
    else void load();
    return () => {
      recordRequestSequence.current++;
      recordRequestController.current?.abort();
    };
  }, [load, page, recordPageSize]);
  const refreshUpdatedRecord = useCallback(async (record: SampleInfoRecord | null) => {
    if (!mountedRef.current) return;
    if (record) setRecords(previous => previous.map(item => item.id === record.id ? record : item));
    // Keep rows mounted while the server corrects filter membership, ordering, totals and paging.
    await currentLoadRef.current();
  }, []);

  const loadDrafts = useCallback(async () => {
    try { const r = await getSampleInfoDrafts(); if (r.code === 0 && r.data) setDrafts(r.data.filter(d => d.type_key === dt)); } catch {}
  }, [dt]);
  useEffect(() => { if (canCreate) loadDrafts(); }, [loadDrafts, canCreate]);

  // Publish rows and an attachment manifest together. A failed preparation leaves the
  // previous draft recoverable; newly uploaded but unpublished attachments are ignored.
  const persistDraftRows = async (draftRows: RowData[], draftFiles: Map<number, File[]>) => {
    if (!mountedRef.current) throw new Error('已离开当前账号，停止提交');
    if (!dt) throw new Error('请先选择检测类型');
    const title = types.find(t => t.type_key === dt)?.label || dt;
    let id = activeDraftId.current;
    if (!id) {
      const created = requireApiSuccess(await createSampleInfoDraft({ type_key: dt, title,
        payload: { rows: draftRows, attachment_ids: [], attachments_pending: true } }), '草稿创建失败');
      if (!created?.id) throw new Error('草稿创建失败，服务器未返回草稿标识');
      id = created.id;
      activeDraftId.current = id; setDraftId(id);
    }
    if (!mountedRef.current) throw new Error('已离开当前账号，停止提交');
    const existing = requireApiSuccess(await getSampleInfoDraftAttachments(id), '读取草稿附件失败') || [];
    const attachmentIds: number[] = [];
    for (const [rowIndex, files] of draftFiles.entries()) {
      for (const file of files) {
        if (!mountedRef.current) throw new Error('已离开当前账号，停止提交');
        const uploaded = requireApiSuccess(await uploadSampleInfoDraftAttachment(id, rowIndex, file), `保存附件 ${file.name} 失败`);
        if (!uploaded?.id) throw new Error(`保存附件 ${file.name} 失败，服务器未返回附件标识`);
        attachmentIds.push(uploaded.id);
      }
    }
    if (!mountedRef.current) throw new Error('已离开当前账号，停止提交');
    const saved = requireApiSuccess(await updateSampleInfoDraft(id, { type_key: dt, title,
      payload: { rows: draftRows, attachment_ids: attachmentIds, saved_at: new Date().toISOString() } }), '草稿保存失败');
    if (saved?.id !== id) throw new Error('草稿保存结果无效，未发起送样');
    for (const attachment of existing) {
      // Old files are no longer in the manifest. Their cleanup must not undo the new draft.
      try { await deleteSampleInfoDraftAttachment(attachment.id); } catch { /* Removed with the draft after submission. */ }
    }
    return id;
  };
  const saveDraft = async () => {
    if (formLock.current) return;
    formLock.current = true; setDraftBusy(true);
    try {
      const snapshot = rows.map(row => ({ ...row, _submissionId: submissionId(row) }));
      const files = new Map(Array.from(pendingFilesRef.current, ([index, values]) => [index, [...values]]));
      setRows(snapshot);
      await persistDraftRows(snapshot, files);
      setSnack({ open: true, msg: '草稿及附件已保存', sev: 'success' }); void loadDrafts();
    } catch (e: any) { setSnack({ open: true, msg: e.message || '草稿保存失败', sev: 'error' }); }
    finally { formLock.current = false; setDraftBusy(false); }
  };
  const restoreDraftAttachments = async (draft: SampleInfoDraft) => {
      const response = await getSampleInfoDraftAttachments(draft.id);
      if (response.code !== 0) throw new Error(response.message || '读取草稿附件失败');
      const nextFiles = new Map<number, File[]>();
      const manifest = draft.payload?.attachment_ids;
      const selected = (response.data || []).filter(attachment => !Array.isArray(manifest) || manifest.includes(attachment.id));
      if (Array.isArray(manifest) && selected.length !== manifest.length) throw new Error('草稿附件不完整，请先核对草稿，未发起送样');
      for (const attachment of selected) {
        const blob = await downloadSampleInfoDraftAttachment(attachment.id);
        const file = new File([blob], attachment.file_name, { type: attachment.file_type || blob.type });
        const files = nextFiles.get(attachment.row_index) || [];
        files.push(file);
        nextFiles.set(attachment.row_index, files);
      }
      return nextFiles;
  };
  const restoreDraft = async (draft: SampleInfoDraft) => {
    if (formLock.current) return;
    formLock.current = true; setDraftBusy(true);
    try {
    const nextRows = Array.isArray(draft.payload?.rows) ? draft.payload.rows.map((row: RowData) => (
      { ...row, _submissionId: submissionId(row), _submitterConfirmed: row._submissionPayload ? row._submitterConfirmed : !submitterNeedsConfirmation(row, user) && row._submitterConfirmed }
    )) : [];
    if (!nextRows.length) throw new Error('草稿内容为空');
    if (draft.payload?.attachments_pending) throw new Error('这份草稿的附件尚未完整保存，请恢复完整草稿或重新填写；未发起送样');
    const nextFiles = await restoreDraftAttachments(draft);
    pendingFilesRef.current = nextFiles;
    setRows(nextRows.map((row: RowData, index: number) => ({ ...row, _pendingCount: nextFiles.get(index)?.length || 0 })));
    activeDraftId.current = draft.id; setDraftId(draft.id);
    setSnack({ open: true, msg: '草稿已恢复，请确认后提交；待核对行保留原内容重试不会重复新增', sev: 'success' });
    } catch (e: any) { setSnack({ open: true, msg: e.message || '恢复草稿附件失败', sev: 'error' }); }
    finally { formLock.current = false; setDraftBusy(false); }
  };

  // 表单列（show_in_form=true）
  // 操作按钮可在后台的“录入表单”列中配置排序和宽度，但不能成为样品数据输入控件。
  const formColumns = useMemo(() => {
    const visible = columns.filter(c => c.show_in_form && c.data_type !== 'action');
    if (!requireActualSubmitter) return visible;
    const submitter = visible.find(column => column.field_key === 'user_name');
    if (submitter) return visible.map(column => column === submitter ? { ...column, is_required: true } : column);
    const existing = columns.find(column => column.field_key === 'user_name');
    const fallback: SampleInfoColumn = existing || {
      id: -1, field_key: 'user_name', label: '实际送样人', data_type: 'text', is_predefined: true,
      is_required: true, is_active: true, width: 160, sort_order: 0, options: null,
      show_in_list: false, show_in_export: false, show_in_form: true, created_at: '', updated_at: null,
    };
    return [{ ...fallback, is_required: true, show_in_form: true }, ...visible];
  }, [columns, requireActualSubmitter]);
  // 列表列（show_in_list=true）
  const listColumns = useMemo(() => columns.filter(c => c.show_in_list && c.data_type !== 'action'), [columns]);
  // 退回待修改记录沿用当前检测类型的实际表单列，避免编辑区写死字段。
  const editColumns = useMemo(() => recordColumns
    .filter(c => c.is_active && c.show_in_form && c.data_type !== 'action')
    .sort((a, b) => a.sort_order - b.sort_order), [recordColumns]);
  const visibleRecordColumns = useMemo(() => recordColumns.filter(column => column.show_in_list), [recordColumns]);
  const recordTypeOptions = useMemo(() => types.map(type => ({ value: type.type_key, label: type.label })), [types]);
  const recordDivisionOptions = useMemo(() => divs.map(item => ({ value: item.id, label: item.name })), [divs]);

  const updateRow = (idx: number, key: string, val: any) => {
    if (formLock.current) return;
    setRows(prev => prev.map((r, i) => {
      if (i !== idx) return r;
      if (r._submissionUncertain && key !== 'checked') return r;
      if (key === 'user_name') return { ...r, user_name: val, _submitterConfirmed: true };
      // 内部属性（以 _ 开头）直接存顶层
      if (key === 'checked' || key.startsWith('_') || PREDEFINED_FIELDS.has(key)) return { ...r, [key]: val };
      return { ...r, _extra: { ...r._extra, [key]: val } };
    }));
  };

  const getRowValue = (row: RowData, fieldKey: string) => {
    if (PREDEFINED_FIELDS.has(fieldKey)) return row[fieldKey];
    return row._extra?.[fieldKey] ?? '';
  };

  const getLabsForDivision = (row: RowData) => {
    const divisionId = Number(row.division_id || defaultDivisionId || 0);
    if (!divisionId) return [];
    return labs.filter(lab => lab.division_id === divisionId);
  };

  const getProjectsForLab = (row: RowData) => {
    const labName = String(row.lab_name || '');
    const matches = getLabsForDivision(row).filter(item => item.name === labName);
    const lab = matches.find(item => item.id === row._group_id) || (matches.length === 1 ? matches[0] : undefined);
    if (!lab) return [];
    return availableProjects.filter(project => (project.lab_ids || []).includes(lab.id));
  };

  const updateLinkedValue = (idx: number, key: string, value: any) => {
    if (formLock.current) return;
    setRows(prev => prev.map((row, rowIndex) => {
      if (rowIndex !== idx || row._submissionUncertain) return row;
      if (key === 'division_id') return { ...row, division_id: value ? Number(value) : '', lab_name: '', project_name: '', _group_id: undefined, _project_id: undefined };
      if (key === 'lab_name') {
        const matches = getLabsForDivision(row).filter(item => item.name === value);
        return { ...row, lab_name: value, project_name: '', _group_id: matches.length === 1 ? matches[0].id : undefined, _project_id: undefined };
      }
      if (key === 'project_name') {
        const matches = getProjectsForLab(row).filter(item => item.name === value);
        return { ...row, project_name: value, _project_id: matches.length === 1 ? matches[0].id : undefined };
      }
      return { ...row, [key]: value };
    }));
  };

  const fieldWidthBounds = (col: SampleInfoColumn) => {
    if (col.data_type === 'action') {
      const configured = Number(col.width || 100);
      return { min: Math.max(72, Math.min(configured, 220)), max: Math.max(96, Math.min(configured, 260)) };
    }
    if (col.data_type === 'attachment') return { min: 90, max: 140 };
    if (col.data_type === 'number') return { min: 62, max: 82 };
    if (col.data_type === 'date' || col.field_key.includes('date') || col.field_key.includes('time')) {
      return { min: 112, max: 150 };
    }
    if (col.field_key === 'notes' || col.field_key === 'main_components') return { min: 120, max: 220 };
    const configured = Number(col.width || 0);
    return { min: Math.max(70, Math.min(configured || 80, 110)), max: Math.max(120, Math.min(configured || 180, 220)) };
  };

  const formInputWidths = useMemo(() => getAdaptiveColumnWidths(rows, [
    { key: 'checked', header: '', fixed: tableConfig.checkbox_column_width || 44, getValue: () => '' },
    { key: 'seq', header: '序号', fixed: tableConfig.seq_column_width || 54, getValue: () => '' },
    ...formColumns.map(col => {
      const bounds = fieldWidthBounds(col);
      return {
        key: col.field_key,
        header: col.label,
        min: col.data_type === 'attachment' ? 130 : bounds.min,
        max: col.data_type === 'attachment' ? 180 : bounds.max,
        getValue: (row: RowData) => getRowValue(row, col.field_key),
      };
    }),
  ]), [rows, formColumns, tableConfig.checkbox_column_width, tableConfig.seq_column_width]);

  const legacyListColumnCount = listColumns.length + 2;

  const listRecordWidths = useMemo(() => LEGACY_RECORD_TABLE_ENABLED ? getAdaptiveColumnWidths(records, [
    { key: 'status', header: '状态', fixed: 76, getValue: r => r.status },
    { key: 'seq_no', header: '序号', fixed: tableConfig.seq_column_width || 54, getValue: r => `${r.seq_no} ${r.business_no || ''}` },
    ...listColumns.filter(c => !['status', 'seq_no'].includes(c.field_key)).map(col => {
      const bounds = fieldWidthBounds(col);
      return {
        key: col.field_key,
        header: col.label,
        min: col.data_type === 'attachment' ? 76 : bounds.min,
        max: col.data_type === 'attachment' ? 100 : bounds.max,
        getValue: (rec: SampleInfoRecord) => getRecordValue(rec, col.field_key),
      };
    }),
    { key: '_action', header: '其他操作', fixed: 106, getValue: () => '' },
    { key: '_expand', header: '', fixed: 34, getValue: () => '' },
  ]) : {}, [records, listColumns, tableConfig.seq_column_width]);

  // 桌面端将后台配置的像素宽度转换为比例，保证整张表始终在页面内显示。
  // 像素值仍作为比例权重保留，单元格内部负责长内容的滚动。
  // 容器宽度测量与操作列收纳档位。
  const { ref: recordTableRef, width: recordTableWidth } = useContainerWidth<HTMLDivElement>();
  const [actionDisplay, setActionDisplay] = useState<'auto' | 'full' | 'collapsed'>('auto');
  /** v2.3.20：操作列宽度按容器宽度取档；显示模式由记录表样式统一控制。 */
  const recordActionWidth = useMemo(() => {
    const buttonWidthSum = recordColumns
      .filter(column => column.show_in_list && column.data_type === 'action')
      .reduce((sum, column) => sum + Math.max(48, Math.min(Number(column.width) || 96, 500)), 0);
    return computeActionColumnLayout(actionDisplay, recordTableWidth, buttonWidthSum).px;
  }, [recordColumns, actionDisplay, recordTableWidth]);

  const recordDisplayWidths = useMemo(() => {
    const allDisplayColumns = recordColumns.filter(column => column.show_in_list && column.data_type !== 'action');
    const mergeSubmitter = allDisplayColumns.some(column => column.field_key === 'user_name')
      && allDisplayColumns.some(column => column.field_key === 'submitted_at');
    const displayColumns = mergeSubmitter
      ? allDisplayColumns.filter(column => column.field_key !== 'submitted_at')
      : allDisplayColumns;
    const effectiveTableWidth = recordTableWidth > 0 && recordTableWidth < 768
      ? 960
      : recordTableWidth;
    const actionColumns = recordColumns.filter(column => column.show_in_list && column.data_type === 'action');
    const inputs = [
      ...displayColumns.map(column => {
        const custom = column.width_mode === 'custom';
        const isSeq = column.field_key === 'seq_no';
        const isStatus = column.field_key === 'status';
        const isEval = column.field_key === 'eval_status';
        const isMergedSubmitter = mergeSubmitter && column.field_key === 'user_name';
        return {
          key: column.field_key,
          header: column.label,
          dataType: column.data_type,
          width: column.width,
          widthMode: custom ? ('custom' as const) : ('auto' as const),
          // v2.3.20：序号列宽接通后台「表格配置」，作为下限参与内容测量。
          minWidth: isSeq
            ? Math.max(tableConfig.seq_column_width || 82, column.min_width || 0, 82)
            : isStatus
              ? Math.max(column.min_width || 0, 76)
              : isEval
                ? Math.max(column.min_width || 0, 74)
                : (isMergedSubmitter ? Math.max(88, column.min_width || 0) : column.min_width),
          maxWidth: isStatus
            ? Math.max(column.max_width || 0, 128)
            : isEval
              ? 92
              : column.max_width,
          displayMode: column.display_mode || 'single',
          headerDisplayMode: column.header_display_mode || 'single',
          // 长内容列优先吸收富余，让批号 / 主要成分 / 注意事项尽量完整显示。
          extendable: ['batch_no', 'main_components', 'notes'].includes(column.field_key),
          getValue: (record: SampleInfoRecord) => {
            if (isSeq) {
              return record.display_seq || `#${record.seq_no ?? '—'}`;
            }
            if (isEval) {
              return record.eval_status || '待评价';
            }
            if (isStatus) {
              const rawStatus = String(getRecordValue(record, 'status') ?? '');
              const statusLabel = rawStatus === '已退回' ? '已退回' : rawStatus === '已退回已确认' ? '已退回已确认' : rawStatus;
              return `${statusLabel}  `;
            }
            if (isMergedSubmitter) {
              const name = String(getRecordValue(record, 'user_name') ?? '-');
              return name.length >= 8 ? name : '12-30 14:35';
            }
            return getRecordValue(record, column.field_key);
          },
        };
      }),
      {
        key: '_action',
        header: '操作',
        dataType: 'action',
        fixed: recordActionWidth,
        getValue: () => '',
      },
    ];
    const layouts = computeRecordColumnWidths(records, inputs, { containerWidth: effectiveTableWidth });
    return Object.fromEntries(
      Object.entries(layouts).map(([key, item]) => [key, { desktop: item.percent, mobile: item.px }]),
    );
  }, [
    records, recordColumns, tableConfig.seq_column_width, recordTableWidth,
    recordActionWidth,
  ]);

  const formColumnCellSx = (key: string) => adaptiveCellSx(formInputWidths[key]);
  const listColumnCellSx = (key: string) => adaptiveCellSx(listRecordWidths[key]);

  const addRow = () => {
    if (formLock.current) return;
    setRows(prev => [...prev, emptyRow(columns, user, defaultDivisionId, defaultLabName, defaultProjectName)]);
  };

  const deleteSelected = () => {
    if (formLock.current) return;
    if (rows.some(row => row.checked && row._submissionUncertain)
      && !window.confirm('选中行可能已经送样成功。请先核对记录；确定仅移除本页草稿吗？已保存记录不会删除。')) return;
    const remaining: RowData[] = [];
    const nextFiles = new Map<number, File[]>();
    rows.forEach((row, oldIndex) => {
      if (row.checked) return;
      const newIndex = remaining.length;
      remaining.push({ ...row, checked: false });
      const files = pendingFilesRef.current.get(oldIndex);
      if (files?.length) nextFiles.set(newIndex, files);
    });
    if (remaining.length === 0) remaining.push(emptyRow(columns, user, defaultDivisionId, defaultLabName, defaultProjectName));
    pendingFilesRef.current = nextFiles;
    setRows(remaining);
  };

  const resetRows = () => {
    if (formLock.current) return;
    if (rows.some(row => row._submissionUncertain)
      && !window.confirm('当前存在结果待核对的提交。请先核对记录；确定开始新的一批吗？已保存记录及服务器草稿不会删除。')) return;
    pendingFilesRef.current = new Map();
    activeDraftId.current = null; setDraftId(null);
    setRows([emptyRow(columns, user, defaultDivisionId, defaultLabName, defaultProjectName)]);
  };

  const missingFieldsForRow = (row: RowData, idx: number): string[] => {
    const missing: string[] = [];
    if (requireActualSubmitter && (isSubmitterPlaceholder(row.user_name) || submitterNeedsConfirmation(row, user))) {
      missing.push('实际送样人');
    }
    formColumns.forEach(col => {
      if (!col.is_required) return;
      if (col.field_key === 'user_name' && missing.includes('实际送样人')) return;
      if (col.data_type === 'attachment') {
        if (!(pendingFilesRef.current.get(idx)?.length)) missing.push(col.label);
        return;
      }
      if (String(getRowValue(row, col.field_key) ?? '').trim() === '') {
        missing.push(col.label);
      }
    });
    return missing;
  };
  const hasIncompleteRows = rows.some((row, idx) => !row._submissionPayload && missingFieldsForRow(row, idx).length > 0);
  const currentRecordTypeObj = types.find(t => t.type_key === recordTypeFilter);
  const showEvalFilter = !recordTypeFilter || currentRecordTypeObj?.evaluation_enabled !== false;

  const doSubmit = async () => {
    // v2.3.19: 提交期间禁用按钮并忽略重复点击，避免整批记录被重复登记。
    if (formLock.current) return;
    formLock.current = true;
    setSubmitting(true);
    try {
      await performSubmit();
    } catch (error: any) {
      setSnack({ open: true, msg: `送样准备未完成，未发起业务提交：${error?.message || '请重试保存草稿'}`, sev: 'error' });
    } finally {
      formLock.current = false;
      setSubmitting(false);
    }
  };

  const performSubmit = async () => {
    if (!canCreate) {
      setSnack({ open: true, msg: '当前账号没有新建样品信息登记权限', sev: 'error' });
      return;
    }
    const typeLabel = types.find(t => t.type_key === dt)?.label || dt;
    let submitted = 0;
    const errors: string[] = [];
    const successfulRows: number[] = [];
    const batch: RowData[] = JSON.parse(JSON.stringify(rows));
    const batchFiles = new Map(Array.from(pendingFilesRef.current, ([index, files]) => [index, [...files]]));
    const invalid = new Set<number>();

    for (let i = 0; i < batch.length; i++) {
      const row = batch[i];
      row._submissionId = submissionId(row);
      if (row._submissionPayload) { row._submissionUncertain = true; continue; }
      if (requireActualSubmitter && (isSubmitterPlaceholder(row.user_name) || submitterNeedsConfirmation(row, user))) {
        errors.push(`第 ${i + 1} 行请填写并确认实际送样人`);
        document.getElementById(`sample-submitter-${i}`)?.focus();
        invalid.add(i);
        continue;
      }
      const missingFields = formColumns.filter(col => {
        if (!col.is_required) return false;
        if (col.data_type === 'attachment') return !(batchFiles.get(i)?.length);
        return String(getRowValue(row, col.field_key) ?? '').trim() === '';
      });
      if (missingFields.length > 0) {
        errors.push(`第 ${i + 1} 行缺少必填项：${missingFields.map(col => col.label).join('、')}`);
        invalid.add(i);
        continue;
      }
        // 分离预置字段和自定义字段
        const extra_fields: Record<string, any> = {};
        const presetData: any = {
          batch_no: row.batch_no,
          user_name: String(row.user_name ?? '').trim(),
          lab_name: row.lab_name || '',
          project_name: row.project_name || '',
          main_components: row.main_components,
          detection_type: typeLabel,
          type_key: dt,
          division_id: row.division_id || null,
          quantity: row.quantity || 1,
          notes: row.notes || undefined,
        };
        // 关联 ID 只来自当前选项，不用自由名称猜测或回写登记快照。
        const matchingLabs = getLabsForDivision(row).filter(item => item.name === row.lab_name);
        const selectedLab = matchingLabs.find(item => item.id === row._group_id) || (matchingLabs.length === 1 ? matchingLabs[0] : undefined);
        const matchingProjects = selectedLab ? availableProjects.filter(item => item.name === row.project_name && (item.lab_ids || []).includes(selectedLab.id)) : [];
        const selectedProject = matchingProjects.find(item => item.id === row._project_id) || (matchingProjects.length === 1 ? matchingProjects[0] : undefined);
        if (selectedLab) presetData.group_id = selectedLab.id;
        if (selectedProject) presetData.project_id = selectedProject.id;
        // 自定义字段
        if (row._extra) {
          for (const [k, v] of Object.entries(row._extra)) {
            if (v !== '' && v !== null && v !== undefined) {
              extra_fields[k] = v;
            }
          }
        }
        if (Object.keys(extra_fields).length > 0) {
          presetData.extra_fields = extra_fields;
        }
        row._submissionPayload = presetData;
        // Persist this state before POST so a lost response or browser restart can only replay it.
        row._submissionUncertain = true;
    }
    if (new Set(batch.map(row => row._submissionId)).size !== batch.length) throw new Error('提交标识重复，请恢复原草稿并核对');
    if (invalid.size === batch.length || batch.length === 0) {
      setSnack({ open: true, msg: errors.join('；') || '请填写数据', sev: 'error' }); return;
    }
    const preparedDraftId = await persistDraftRows(batch, batchFiles);
    setRows(batch);
    for (let i = 0; i < batch.length; i++) {
      if (invalid.has(i)) continue;
      const row = batch[i];
      if (!mountedRef.current) return;
      try {
        // The record and its selected attachments are submitted as one request so notification
        // delivery always sees the final attachment count.
        const pendingFiles = batchFiles.get(i) || [];
        const created = requireApiSuccess(await createSampleInfoWithAttachments(row._submissionPayload, pendingFiles, row._submissionId), '提交失败');
        if (!created?.id) throw new Error('服务器未返回有效记录，结果待核对');
        submitted++;
        successfulRows.push(i);
      } catch (e: any) {
        const uncertain = submissionResultUncertain(e);
        if (!uncertain) { delete row._submissionPayload; row._submissionUncertain = false; }
        errors.push(`第 ${i + 1} 行: ${e.message || '提交失败'}${uncertain ? '；结果待核对，请原样重试确认，系统不会重复新增' : ''}`);
      }
    }

    if (!mountedRef.current) return;
      const successfulSet = new Set(successfulRows);
      const remainingRows: RowData[] = [];
      const remainingFiles = new Map<number, File[]>();
      batch.forEach((row, oldIndex) => {
        if (successfulSet.has(oldIndex)) return;
        const newIndex = remainingRows.length;
        remainingRows.push({ ...row, checked: false });
        const files = batchFiles.get(oldIndex);
        if (files?.length) remainingFiles.set(newIndex, files);
      });
      let draftWarning = '';
      if (remainingRows.length > 0) {
        try { await persistDraftRows(remainingRows, remainingFiles); }
        catch { draftWarning = '；剩余草稿更新失败，旧草稿仍保留原提交标识，恢复后请原样重试核对'; }
      } else {
        try {
          requireApiSuccess(await deleteSampleInfoDraft(preparedDraftId), '清理草稿失败');
          activeDraftId.current = null; setDraftId(null);
        } catch { draftWarning = '；送样已成功，但旧草稿清理失败。恢复旧草稿原样重试不会重复新增；请核对记录后清理'; }
      }
      pendingFilesRef.current = remainingFiles;
      setRows(remainingRows.length > 0 ? remainingRows : [emptyRow(columns, user, defaultDivisionId, defaultLabName, defaultProjectName)]);
      // A new batch must never overwrite a stale draft containing confirmed submissions.
      if (remainingRows.length === 0) { activeDraftId.current = null; setDraftId(null); }
      if (submitted > 0) {
        if (page === 0) void currentLoadRef.current(); else setPage(0);
      }
      void loadDrafts();
      setSnack({ open: true, msg: `成功登记 ${submitted} 条${errors.length ? `，${errors.length} 条未完成：${errors.join('；')}` : ''}${draftWarning}`, sev: errors.length || draftWarning ? 'error' : 'success' });
  };

  const doExpand = (id: number) => {
    const next = expandedId === id ? null : id;
    setExpandedId(next);
    if (next && !attachments[next]) {
      loadAttachments(next);
    }
  };

  const doEdit = useCallback((rec: SampleInfoRecord) => {
    loadAttachments(rec.id);
    setEditingId(rec.id);
    const initial: Record<string, string> = {};
    for (const column of editColumns) {
      const rawValue = column.field_key === 'division_id'
        ? (rec.division_id ?? '')
        : getRecordValue(rec, column.field_key);
      let value = rawValue === null || rawValue === undefined ? '' : String(rawValue);
      if (column.data_type === 'date' && value) value = value.slice(0, 10);
      initial[column.field_key] = value;
    }
    setEditForm(initial);
  }, [loadAttachments, editColumns]);

  const doCancelEdit = useCallback(() => { setEditingId(null); setEditForm({}); }, []);

  const doReturn = useCallback((record: SampleInfoRecord) => {
    setReturningRecord(record);
    setReturnReason('');
  }, []);

  const submitReturn = async () => {
    const reason = returnReason.trim();
    if (!returningRecord || !reason) {
      setSnack({ open: true, msg: '请填写退回原因', sev: 'error' });
      return;
    }
    await runRecordAction(returningRecord.id, async () => {
      try {
        const updated = requireApiSuccess(await returnSampleInfo(returningRecord.id, reason), '退回失败');
        setReturningRecord(null);
        setReturnReason('');
        setSnack({ open: true, msg: '样品登记已退回', sev: 'success' });
        await refreshUpdatedRecord(updated);
      } catch (error: any) {
        setSnack({ open: true, msg: error.message || '退回失败', sev: 'error' });
      }
    });
  };

  const doConfirmReturn = useCallback((record: SampleInfoRecord) => runRecordAction(record.id, async () => {
    try {
      const updated = requireApiSuccess(await confirmSampleInfoReturn(record.id), '确认退回失败');
      setSnack({ open: true, msg: '已确认退回，已生成待修改草稿', sev: 'success' });
      await refreshUpdatedRecord(updated);
    } catch (error: any) {
      setSnack({ open: true, msg: error.message || '确认退回失败', sev: 'error' });
    }
  }), [runRecordAction, refreshUpdatedRecord]);

  const doVoid = useCallback((record: SampleInfoRecord, reason: string) => runRecordAction(record.id, async () => {
    try {
      const updated = requireApiSuccess(await voidSampleInfoRecord(record.id, reason), '作废失败');
      setSnack({ open: true, msg: '记录已作废', sev: 'success' });
      await refreshUpdatedRecord(updated);
    } catch (error: any) {
      setSnack({ open: true, msg: error.message || '作废失败', sev: 'error' });
      throw error;
    }
  }), [runRecordAction, refreshUpdatedRecord]);

  const doSaveEdit = useCallback((id: number) => runRecordAction(id, async () => {
    try {
      const record = records.find(item => item.id === id);
      const payload: Record<string, any> = {};
      const extra_fields: Record<string, any> = { ...(record?.extra_fields || {}) };
      for (const column of editColumns) {
        if (column.data_type === 'attachment' || column.field_key === 'attachment_files') continue;
        if (['status', 'eval_status', 'seq_no', 'business_no', 'submitted_at', 'type_key', 'detection_type', 'sampled_by', 'sampled_at', 'detected_by'].includes(column.field_key)) continue;
        if (record?.status === '退回待修改' && ['division_id', 'lab_name', 'project_name'].includes(column.field_key)) continue;
        const rawValue = editForm[column.field_key] ?? '';
        const value = column.data_type === 'number'
          ? (String(rawValue).trim() === '' ? null : Number(rawValue))
          : rawValue;
        if (column.field_key === 'division_id') {
          payload.division_id = String(rawValue).trim() === '' ? null : Number(rawValue);
        } else if (PREDEFINED_FIELDS.has(column.field_key)) payload[column.field_key] = value;
        else extra_fields[column.field_key] = value;
      }
      payload.extra_fields = extra_fields;
      const updated = requireApiSuccess(await updateSampleInfo(id, payload), '保存失败');
      setSnack({ open: true, msg: '保存成功', sev: 'success' });
      setEditingId(null); setEditForm({}); await refreshUpdatedRecord(updated);
    } catch (e: any) { setSnack({ open: true, msg: e.message || '保存失败', sev: 'error' }); }
  }), [records, editColumns, editForm, runRecordAction, refreshUpdatedRecord]);

  const doStatusFlow = useCallback((id: number, curStatus: string) => runRecordAction(id, async () => {
    const scrollTop = window.scrollY;
    try {
      if (curStatus !== '待取样' && curStatus !== '待检测') return;
      const next = curStatus === '待取样' ? '待检测' : '已检测';
      const updated = requireApiSuccess(await (curStatus === '待取样' ? sampleSampleInfo(id) : completeSampleInfo(id)), '状态流转失败');
      if (curStatus === '待取样') {
        setActionCooldownUntil(prev => ({ ...prev, [id]: Date.now() + 3000 }));
        setSnack({ open: true, msg: '状态已更新：待取样 → 待检测（完成检测与撤回取样 3 秒防误触冷却）', sev: 'success' });
      } else {
        setSnack({ open: true, msg: '状态已更新：' + curStatus + ' → ' + next, sev: 'success' });
      }
      await refreshUpdatedRecord(updated);
      window.requestAnimationFrame(() => window.scrollTo({ top: scrollTop, behavior: 'auto' }));
    } catch (error: any) { setSnack({ open: true, msg: error.message || '状态流转失败', sev: 'error' }); }
  }), [runRecordAction, refreshUpdatedRecord]);

  const doRevertStatus = useCallback((record: SampleInfoRecord) => {
    setRevertingRecord(record);
    setRevertReason('');
  }, []);

  const submitRevertStatus = async () => {
    const reason = revertReason.trim();
    if (!revertingRecord || !reason) {
      setSnack({ open: true, msg: '请填写回退原因', sev: 'error' });
      return;
    }
    const target = revertingRecord;
    const scrollTop = window.scrollY;
    await runRecordAction(target.id, async () => {
      try {
        const updated = requireApiSuccess(await revertSampleInfoStatus(target.id, '待检测', reason), '回退状态失败');
        setRevertingRecord(null);
        setRevertReason('');
        setSnack({ open: true, msg: '已回退状态：已检测 → 待检测', sev: 'success' });
        await refreshUpdatedRecord(updated);
        window.requestAnimationFrame(() => window.scrollTo({ top: scrollTop, behavior: 'auto' }));
      } catch (error: any) {
        setSnack({ open: true, msg: error.message || '回退状态失败', sev: 'error' });
      }
    });
  };

  const doWithdrawSample = useCallback((id: number) => runRecordAction(id, async () => {
    const scrollTop = window.scrollY;
    try {
      const updated = requireApiSuccess(await withdrawSampleInfo(id), '撤回取样失败');
      setSnack({ open: true, msg: '已撤回取样，记录恢复为待取样', sev: 'success' });
      await refreshUpdatedRecord(updated);
      window.requestAnimationFrame(() => window.scrollTo({ top: scrollTop, behavior: 'auto' }));
    } catch (error: any) { setSnack({ open: true, msg: error.message || '撤回取样失败', sev: 'error' }); }
  }), [runRecordAction, refreshUpdatedRecord]);

  const doRecordSampleWorkload = useCallback((id: number) => runRecordAction(id, async () => {
    closeSampleWorkload();
    workloadSourceId.current = id;
    const request = ++workloadPreviewRequest.current;
    const controller = new AbortController();
    workloadPreviewController.current = controller;
    try {
      const result = requireApiSuccess(await getSampleInfoWorkloadPreview(id, undefined, controller.signal), '获取工作量信息失败');
      if (mountedRef.current && request === workloadPreviewRequest.current && workloadSourceId.current === id && !controller.signal.aborted) setSampleWorkloadPreview(result);
    } catch (error: any) {
      if (mountedRef.current && request === workloadPreviewRequest.current && !controller.signal.aborted) setSnack({ open: true, msg: error.message || '获取工作量信息失败', sev: 'error' });
    }
  }), [runRecordAction, closeSampleWorkload]);

  const reloadSampleWorkload = useCallback(async (target: { project_id: number; group_id: number }) => {
    const id = workloadSourceId.current;
    if (id === null) throw new Error('该录入窗口已关闭，请重新打开。');
    workloadPreviewController.current?.abort();
    const controller = new AbortController();
    workloadPreviewController.current = controller;
    const request = ++workloadPreviewRequest.current;
    const result = requireApiSuccess(await getSampleInfoWorkloadPreview(id, target, controller.signal), '获取标准计量选项失败');
    if (mountedRef.current && request === workloadPreviewRequest.current && workloadSourceId.current === id && !controller.signal.aborted) setSampleWorkloadPreview(result);
  }, []);

  const confirmSampleWorkload = async (data: SampleWorkloadSubmit) => {
    if (!sampleWorkloadPreview) return;
    if (sampleWorkloadPreview.source_summary && (!data.project_id || !data.group_id)) throw new Error('请先选择有效的标准计量实验室和项目，待关联草稿不能提交为工作量。');
    // v2.3.13: 缺少方法时明确提示，不再静默返回导致“点了确认却没反应”。
    // v2.3.14: 方法库没有候选时允许自定义方法/仪器，两条路径至少要有其一。
    if (!data.method_id && !data.custom_method_name) {
      setSnack({ open: true, msg: '请先选择方法 / 仪器，或填写自定义方法名称', sev: 'error' });
      throw new Error('请先选择方法 / 仪器');
    }
    const recordId = sampleWorkloadPreview.source_record_id;
    if (workloadSourceId.current !== recordId || pendingRecordRef.current.has(recordId)) throw new Error('该记录正在处理，请稍后重试。');
    await runRecordAction(recordId, async () => {
      try {
        requireApiSuccess(await createSampleInfoWorkload(recordId, {
          method_id: data.method_id, custom_method_name: data.custom_method_name, custom_instrument_name: data.custom_instrument_name,
          method_config_revision: data.method_config_revision, multiplier_source: data.multiplier_source,
          project_id: data.project_id, group_id: data.group_id, subject_user_id: data.subject_user_id,
          quantity: data.quantity, multiplier: data.multiplier, recorded_at: data.recorded_at, notes: data.notes,
          step_work: data.step_work,
        }), '录入工作量失败');
        // 立即更新当前页，避免列表刷新期间按钮仍显示“录入工作量”。
        if (!data.step_work) {
          const recordedQuantity = (sampleWorkloadPreview.recorded_quantity ?? 0) + data.quantity;
          setRecords(prev => prev.map(record => record.id === recordId ? { ...record, recorded_quantity: recordedQuantity, workload_recorded: recordedQuantity >= record.quantity } : record));
        }
        closeSampleWorkload();
        setSnack({ open: true, msg: '工作量录入成功', sev: 'success' });
        // 分次录入未达到总数量时保持可继续录入，刷新以后端累计数量为准。
        try { await currentLoadRef.current(); }
        catch { setSnack({ open: true, msg: '工作量录入成功，但列表刷新失败，请手动刷新。', sev: 'success' }); }
      } catch (e: any) {
        setSnack({ open: true, msg: e.message || '录入工作量失败', sev: 'error' });
        throw e;
      }
    });
  };

  const changeRecordSort = useCallback((field: string) => {
    setRecordSort(current => current.field === field
      ? { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
      : { field, direction: 'asc' });
    setPage(0);
  }, []);

  const doSortDirect = useCallback((field: string, direction: 'asc' | 'desc') => {
    setRecordSort({ field, direction });
    setPage(0);
  }, []);


  /** 根据 data_type 渲染对应的输入控件 */
  const renderCellInput = (col: SampleInfoColumn, idx: number) => {
    const val = getRowValue(rows[idx], col.field_key);
    if (col.field_key === 'user_name') {
      const needsConfirmation = submitterNeedsConfirmation(rows[idx], user) && !isSubmitterPlaceholder(val);
      return <Box>
        <TextField id={`sample-submitter-${idx}`} size="small" fullWidth value={val ?? ''}
          inputProps={{ 'aria-label': `第 ${idx + 1} 行实际送样人` }}
          placeholder={requireActualSubmitter ? '请填写实际送样人' : col.label}
          required={requireActualSubmitter || col.is_required}
          error={needsConfirmation}
          helperText={needsConfirmation ? '旧草稿可能填入公共账号名，请重新填写或确认' : undefined}
          onChange={event => updateRow(idx, 'user_name', event.target.value)} />
        {needsConfirmation && <Button size="small" onClick={() => updateRow(idx, 'user_name', val)}>确认此人是实际送样人</Button>}
      </Box>;
    }
    if (col.field_key === 'division_id' || col.field_key === 'lab_name' || col.field_key === 'project_name') {
      const options = col.field_key === 'division_id'
        ? divs.map(item => ({ value: item.id, label: item.name }))
        : col.field_key === 'lab_name'
          ? getLabsForDivision(rows[idx]).map(item => ({ value: item.name, label: item.name }))
          : getProjectsForLab(rows[idx]).map(item => ({ value: item.name, label: item.name }));
      const disabled = (col.field_key === 'lab_name' && !rows[idx].division_id)
        || (col.field_key === 'project_name' && !rows[idx].lab_name);
      return <FormControl fullWidth size="small">
        <Select value={val ?? ''} displayEmpty disabled={disabled} onChange={event => updateLinkedValue(idx, col.field_key, event.target.value)} sx={{ fontSize: FONT.sm }}>
          <MenuItem value=""><em>请选择</em></MenuItem>
          {options.map(option => <MenuItem key={String(option.value)} value={option.value}>{option.label}</MenuItem>)}
        </Select>
      </FormControl>;
    }
    switch (col.data_type) {
      case 'attachment':
        const files = pendingFilesRef.current.get(idx) || [];
        return (
          <Box>
            <Button component="label" size="small" startIcon={<AttachFileIcon />}
              sx={{ fontSize: FONT.xs, borderRadius: R, color: '#2e7d32', textTransform: 'none' }}>
              选择文件
              <input type="file" hidden multiple accept=".pdf,.doc,.docx"
                onChange={e => {
                  if (formLock.current || rows[idx]?._submissionUncertain) { e.target.value = ''; return; }
                  const selected = Array.from(e.target.files || []);
                  const existing = pendingFilesRef.current.get(idx) || [];
                  pendingFilesRef.current.set(idx, [...existing, ...selected]);
                  // 强制重渲染显示文件列表
                  setRows(prev => prev.map((r, i) => i === idx ? { ...r, _pendingCount: (r._pendingCount || 0) + selected.length } : r));
                  e.target.value = '';
                }} />
            </Button>
            {files.length > 0 && (
              <Box sx={{ mt: 0.5 }}>
                {files.map((f: File, fi: number) => (
                  <Box key={fi} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, fontSize: FONT.xs, color: '#666' }}>
                    <AttachFileIcon sx={{ fontSize: 14 }} />
                    <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 180 }}>
                      {f.name}
                    </Box>
                    <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                      ({(f.size / 1024).toFixed(0)}KB)
                    </Typography>
                    <IconButton size="small" sx={{ p: 0.3 }} onClick={() => {
                      if (formLock.current || rows[idx]?._submissionUncertain) return;
                      // v0.4.60: 直接修改 pendingFilesRef.current（之前错写到 React state）
                      const arr = [...(pendingFilesRef.current.get(idx) || [])];
                      arr.splice(fi, 1);
                      pendingFilesRef.current.set(idx, arr);
                      // 触发重渲染（不影响数据本身）
                      setRows(prev => prev.map((r, i) => i === idx ? { ...r, _pendingCount: arr.length } : r));
                    }}><CloseIcon fontSize="small" /></IconButton>
                  </Box>
                ))}
              </Box>
            )}
          </Box>
        );
      case 'select':
        return (
          <FormControl fullWidth size="small">
            <Select
              value={val}
              displayEmpty
              onChange={e => updateRow(idx, col.field_key, e.target.value)}
              sx={{ fontSize: FONT.sm }}
            >
              <MenuItem value=""><em>请选择</em></MenuItem>
              {!['division_id', 'lab_name', 'project_name'].includes(col.field_key) && col.options?.split(',').map(opt => (
                <MenuItem key={opt} value={opt}>{opt}</MenuItem>
              ))}
            </Select>
          </FormControl>
        );

      case 'number':
        return (
          <TextField
            size="small" type="number"
            value={val}
            onChange={e => updateRow(idx, col.field_key, Math.max(1, Number(e.target.value) || 1))}
            inputProps={{ min: 1 }}
            sx={{ width: '100%', '& .MuiOutlinedInput-root': { fontSize: FONT.sm } }}
          />
        );
      case 'date':
        return (
          <TextField
            size="small" type="date"
            value={val}
            onChange={e => updateRow(idx, col.field_key, e.target.value)}
            InputLabelProps={{ shrink: true }}
            sx={{ width: '100%', '& .MuiOutlinedInput-root': { fontSize: FONT.sm } }}
          />
        );
      default:
        return (
          <TextField
            size="small" fullWidth
            value={val}
            onChange={e => updateRow(idx, col.field_key, e.target.value)}
            placeholder={col.label}
            required={col.is_required}
            sx={{ '& .MuiOutlinedInput-root': { fontSize: FONT.sm } }}
          />
        );
    }
  };

  /** 根据 data_type 渲染只读显示值 */
  const renderCellValue = (col: SampleInfoColumn, rec: SampleInfoRecord) => {
    if (col.data_type === 'attachment') {
      return <Chip icon={<AttachFileIcon />} label={attachmentsByRow?.[rec.id]?.length || 0} size="small" />;
    }
    let val: any;
    if (PREDEFINED_FIELDS.has(col.field_key)) {
      val = (rec as any)[col.field_key];
    } else if (rec.extra_fields) {
      val = rec.extra_fields[col.field_key];
    }
    if (val === null || val === undefined || val === '') return '-';
    if (col.data_type === 'date') return String(val).slice(0, 10);
    return String(val);
  };

  const changePageSize = useCallback((size: number) => { setPageSizeOverride(size || null); setPage(0); }, []);
  const changeStatusFilter = useCallback((status: string) => { setStatusFilter(status); setPage(0); }, []);
  const changeEvalStatusFilter = useCallback((status: string) => { setEvalStatusFilter(status); setPage(0); }, []);
  const changeTypeFilter = useCallback((typeKey: string) => { setRecordTypeFilter(typeKey); setPage(0); }, []);
  const changeStartDate = useCallback((date: string) => { setRecordStart(date); setPage(0); }, []);
  const changeEndDate = useCallback((date: string) => { setRecordEnd(date); setPage(0); }, []);
  const changeColumnFilter = useCallback((field: string, values: string[]) => {
    setRecordColumnFilters(previous => {
      const next = { ...previous };
      if (values.length) next[field] = values;
      else delete next[field];
      return next;
    });
    setPage(0);
  }, []);
  const changeRecordKeyword = useCallback((keyword: string) => { setRecordKeyword(keyword.trim()); setPage(0); }, []);
  const resetRecordFilters = useCallback(() => {
    const range = recordDatePreset('recent-30', beijingRecordToday());
    setRecordStart(range.start);
    setRecordEnd(range.end);
    setRecordTypeFilter(dt);
    setStatusFilter('全部');
    setEvalStatusFilter('');
    setRecordColumnFilters({});
    setRecordKeyword('');
    setPage(0);
  }, [dt]);
  const configureActions = useCallback(() => n('/manage/sampleinfo?column=_action&type=' + encodeURIComponent(recordColumnType || dt)), [n, recordColumnType, dt]);
  const configureColumn = useCallback((column: SampleInfoColumn) => {
    if (!user?.is_admin) return;
    const params = new URLSearchParams({ column: String(column.id) });
    const typeKey = recordColumnType || dt || types[0]?.type_key;
    if (typeKey) params.set('type', typeKey);
    n('/manage/sampleinfo?' + params);
  }, [user?.is_admin, n, recordColumnType, dt, types]);
  const changeEditForm = useCallback((field: string, value: string) => setEditForm(previous => ({ ...previous, [field]: value })), []);

  if (user?.is_analysis_public_account && !selectedDetectorId && !hasNotificationRecord) {
    return <Navigate to="/sample-info" replace />;
  }

  return (
    
    <Box sx={{ width: '100%', maxWidth: 1536, mx: 'auto', mt: { xs: 0.75, md: 1.25 }, px: { xs: 0, sm: 1 } }}>
      {/* 顶部 */}
      
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 1, gap: 1 }}>
        <IconButton className="labflow-back-button" aria-label="返回样品信息登记" onClick={() => n(selectedDetectorId ? `/sample-info?subject_user_id=${selectedDetectorId}` : '/sample-info')} size="small"><ArrowBackIcon fontSize="small" /></IconButton>
        <Typography variant="h5" fontWeight={700} color="#2e7d32" sx={{ fontSize: { xs: 18, sm: 20 } }}>样品信息登记</Typography>
      </Box>
      

      {/* === 部分 A：登记表单 === */}
      
      {canCreate && !hasNotificationRecord && <Paper component="fieldset" disabled={formBusy} elevation={0} sx={{ p: { xs: 1, md: 1.35 }, m: 0, mb: 1.5, minWidth: 0, borderRadius: '10px', border: '1px solid #d9e2dc', borderTop: '3px solid #2e7d32', bgcolor: '#fff' }}>
        {organizationError && <Alert severity="error" sx={{ mb: 1.25 }}>{organizationError}</Alert>}
        {!organizationLoading && !organizationError && divs.length === 0 && <Alert severity="warning" sx={{ mb: 1.25 }}>当前账号无可用部门，请联系管理员配置样品信息登记权限。</Alert>}
        {requireActualSubmitter && <Alert severity="info" sx={{ mb: 1 }}>提交账号：{user?.username}。请逐条填写实际送样人，保存草稿可暂时留空。</Alert>}
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1, flexWrap: 'wrap', gap: 0.75 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap', minWidth: 0 }}>
            <Typography variant="subtitle1" fontWeight={700} color="#2e7d32" sx={{ fontSize: 15, lineHeight: 1.2 }}>登记信息</Typography>
            <Chip label={types.find(t => t.type_key === dt)?.label || dt || '全部'} size="small" color="success" variant="outlined" sx={{ height: 22, fontSize: 11.5 }} />
            <Box component="span" sx={{ color: '#757575', fontSize: 12 }}>序号: 自动生成</Box>
          </Box>
          <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
            <Box data-tour="si-clock" sx={{ display: 'inline-flex', alignItems: 'center' }}>
              <SampleSubmissionClock />
            </Box>
            <Box data-tour="si-draft" sx={{ display: 'flex', gap: 0.75, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button size="small" variant="outlined" disabled={formBusy} onClick={() => void saveDraft()} sx={{ height: 28, minHeight: 28, px: 1, fontSize: 12, borderRadius: '8px' }}>{draftBusy ? '处理草稿中…' : '保存草稿'}</Button>
              {drafts.map(draft => <Button key={draft.id} size="small" variant="text" disabled={formBusy} onClick={() => void restoreDraft(draft)} sx={{ height: 28, minHeight: 28, px: 0.75, fontSize: 12 }}>恢复草稿 {draft.id}</Button>)}
            </Box>
          </Box>
        </Box>

        {/* 动态多行录入：宽屏五列，紧凑行距 */}
        <Box data-tour="si-form-grid" sx={{ display: 'grid', gap: 0.85, mb: 1.15 }}>
          {rows.map((row, idx) => {
            const missing = row._submissionUncertain ? [] : missingFieldsForRow(row, idx);
            return (
            <Paper key={row._submissionId || idx} variant="outlined" sx={{ p: { xs: 0.85, md: 1.1 }, borderRadius: '10px', bgcolor: row.checked ? '#f1f8f2' : '#fff' }}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 0.6 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.35 }}>
                  <Checkbox size="small" checked={Boolean(row.checked)} onChange={(_, checked) => updateRow(idx, 'checked', checked)} sx={{ p: 0.25 }} />
                  <Typography variant="subtitle2" fontWeight={700} sx={{ fontSize: 13 }}>第 {idx + 1} 条样品</Typography>
                </Box>
                <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11.5 }}>必填字段标有 *</Typography>
              </Box>
              {row._submissionUncertain && <Alert severity="warning" sx={{ mb: 0.75 }}>结果待核对，请保留原内容及附件重试确认；已保存记录不会重复新增。</Alert>}
              <Box component="fieldset" disabled={Boolean(row._submissionUncertain)} sx={{
                border: 0, p: 0, m: 0, minWidth: 0, display: 'grid',
                gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'repeat(2,minmax(0,1fr))', lg: 'repeat(4,minmax(0,1fr))', xl: 'repeat(5,minmax(0,1fr))' },
                gap: { xs: 0.75, sm: 0.85 }, alignItems: 'start',
                '& .MuiOutlinedInput-root': { minHeight: 32, fontSize: 13 },
                '& .MuiOutlinedInput-input, & .MuiSelect-select': { py: '5px', px: '8px' },
                '& .MuiAutocomplete-inputRoot': { py: '2px !important', minHeight: 32 },
              }}>
                {formColumns.map(col => (
                  <Box key={col.field_key} sx={{
                    minWidth: 0,
                    gridColumn: {
                      xs: ['main_components', 'notes'].includes(col.field_key) || col.data_type === 'attachment' ? '1 / -1' : 'auto',
                      sm: 'auto',
                    },
                  }}>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.2, fontSize: 11.5, lineHeight: 1.25, fontWeight: 600 }}>
                      {col.label}{col.is_required ? ' *' : ''}
                    </Typography>
                    {renderCellInput(col, idx)}
                  </Box>
                ))}
              </Box>
              {missing.length > 0 && (
                <Typography variant="caption" color="text.secondary" role="status" sx={{ display: 'block', mt: 0.65, fontSize: 11.5 }}>
                  待填写：{missing.join('、')}
                </Typography>
              )}
            </Paper>
            );
          })}
        </Box>

        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr auto' }, gap: 0.75, alignItems: 'center' }}>
          
          <Box sx={{ display: 'flex', gap: { xs: 0.75, sm: 0.85 }, flexWrap: 'nowrap', width: { xs: '100%', sm: 'auto' }, '& .MuiButton-root': { flex: { xs: 1, sm: 'initial' }, minWidth: 0, height: 32, minHeight: 32, px: { xs: 1, sm: 1.25 } } }}>
            <Button variant="outlined" size="small" startIcon={<AddIcon />} onClick={addRow} sx={{ borderRadius: R }}>
              添加行
            </Button>
            <Button variant="outlined" size="small" color="error" startIcon={<DeleteIcon />} onClick={deleteSelected} disabled={!rows.some(r => r.checked)} sx={{ borderRadius: R }}>
              删除选中行
            </Button>
            <Button variant="outlined" size="small" onClick={resetRows} sx={{ borderRadius: R }}>
              重置
            </Button>
          </Box>
          
          
          <Button
            data-tour="si-submit"
            size="small"
            variant="contained"
            onClick={doSubmit}
            disabled={formBusy || organizationLoading || Boolean(organizationError) || rows.length === 0 || hasIncompleteRows}
            startIcon={submitting ? <CircularProgress size={16} color="inherit" /> : undefined}
            sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: 34, px: 2, borderRadius: R, bgcolor: '#2e7d32', '&:hover': { bgcolor: '#1b5e20' } }}
          >
            {submitting ? '提交中…' : `提交登记（${rows.length} 行）`}
          </Button>
          
        </Box>
      </Paper>}
      

      {/* === 部分 B：记录列表 === */}
      
      {hasNotificationRecord && <Alert severity="info" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={() => {
        const next = new URLSearchParams(sp); next.delete('record_id');
        if (recordColumnType) next.set('type', recordColumnType);
        setSp(next, { replace: true });
      }}>查看普通列表</Button>}>通知关联记录{notificationRecordId ? ` #${notificationRecordId}` : ''}</Alert>}
      {notificationRecordError && <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={() => void load()}>重试</Button>}>{notificationRecordError}</Alert>}
      {!notificationRecordError && <SampleInfoRecordList
        notificationRecordId={notificationRecordId}
        onActionColorsChange={setRecordActionColors}
        onConfigureActions={configureActions}
        records={records}
        total={total}
        page={hasNotificationRecord ? 0 : page}
        pageSize={recordPageSize}
        onPageSizeChange={changePageSize}
        loading={ld}
        pendingRecordIds={pendingRecordIds}
        actionCooldownUntil={actionCooldownUntil}
        statusFilter={statusFilter}
        statusOptions={STATUS_OPTIONS}
        typeFilter={recordTypeFilter}
        typeOptions={recordTypeOptions}
        startDate={recordStart}
        endDate={recordEnd}
        columnFilters={recordColumnFilters}
        keyword={recordKeyword}
        onColumnFilterChange={changeColumnFilter}
        onKeywordChange={changeRecordKeyword}
        loadFilterOptions={loadRecordFilterOptions}
        columns={visibleRecordColumns}
        editColumns={editColumns}
        columnWidths={recordDisplayWidths}
        containerRef={recordTableRef}
        tableContainerWidth={recordTableWidth}
        actionCollapsed={recordTableWidth < 1400}
        onActionDisplayChange={setActionDisplay}
        rowHeight={tableConfig.row_height}
        onConfigureColumn={configureColumn}
        attachmentsByRow={attachmentsByRow}
        attachments={attachments}
        attachmentLoading={attLoading}
        editingId={editingId}
        editForm={editForm}
        hasPermission={hasPermission}
        divisionOptions={recordDivisionOptions}
        onPageChange={setPage}
        onStatusChange={changeStatusFilter}
        onTypeChange={changeTypeFilter}
        onStartChange={changeStartDate}
        onEndChange={changeEndDate}
        onResetFilters={resetRecordFilters}
        onEdit={doEdit}
        onCancelEdit={doCancelEdit}
        onSaveEdit={doSaveEdit}
        onEditFormChange={changeEditForm}
        onStatusFlow={doStatusFlow}
        onRecordWorkload={doRecordSampleWorkload}
        onWithdrawSample={doWithdrawSample}
        onRevertStatus={doRevertStatus}
        onReturn={doReturn}
        onConfirmReturn={doConfirmReturn}
        onVoid={doVoid}
        evalStatusFilter={evalStatusFilter}
        onEvalStatusChange={changeEvalStatusFilter}
        showEvalFilter={showEvalFilter}
        onEvaluationUpdated={updated => {
          setRecords(prev => prev.map(item => item.id === updated.id ? updated : item));
        }}
        currentUserId={user?.id}
        isSystemAdmin={Boolean(user?.is_admin)}
        sortBy={recordSort.field}
        sortDir={recordSort.direction}
        onSortChange={changeRecordSort}
        onSortDirect={doSortDirect}
        onLoadAttachments={loadAttachments}
        onUploadAttachment={handleUploadAttachment}
        onDeleteAttachment={handleDeleteAttachment}
        onOpenAttachment={handleOpenAttachment}
        getRecordValue={getRecordValue}
        formatDate={fmtDate}
      />}
      <SampleWorkloadDialog actionColors={recordActionColors} preview={sampleWorkloadPreview} onClose={closeSampleWorkload} onConfirm={confirmSampleWorkload} onReload={reloadSampleWorkload} draftOwnerId={user?.id} isAnalysisPublicAccount={Boolean(user?.is_analysis_public_account)} initialSubjectUserId={selectedDetectorId || undefined} />

      <Dialog open={Boolean(returningRecord)} onClose={() => setReturningRecord(null)} fullWidth maxWidth="sm" disableRestoreFocus PaperProps={{ sx: { maxHeight: 'min(640px, calc(100vh - 32px))' } }}>
        <DialogTitle>退回样品登记</DialogTitle>
        <DialogContent dividers sx={{ overflowY: 'auto', overscrollBehavior: 'contain' }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {returningRecord ? `记录 ${returningRecord.business_no || `#${returningRecord.seq_no}`} 将退回给提交账号处理。` : ''}
          </Typography>
          <TextField
            fullWidth
            multiline
            minRows={3}
            label="退回原因"
            value={returnReason}
            onChange={event => setReturnReason(event.target.value)}
            placeholder="请说明需要补充或修改的内容"
          />
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 2 }}>
            <Button variant="outlined" onClick={() => setReturningRecord(null)} sx={actionColorSx(recordActionColors, 'cancel')}>取消</Button>
            <Button variant="contained" color="secondary" disabled={Boolean(returningRecord && pendingRecordIds.has(returningRecord.id))} onClick={() => void submitReturn()} sx={actionColorSx(recordActionColors, 'return')}>确认退回</Button>
          </Box>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(revertingRecord)} onClose={() => setRevertingRecord(null)} fullWidth maxWidth="xs" disableRestoreFocus PaperProps={{ sx: { maxHeight: 'min(520px, calc(100vh - 32px))' } }}>
        <DialogTitle sx={{ fontWeight: 700 }}>回退状态</DialogTitle>
        <DialogContent dividers sx={{ overflowY: 'auto', overscrollBehavior: 'contain' }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {revertingRecord ? `将 #${revertingRecord.seq_no ?? revertingRecord.id}（${revertingRecord.batch_no || revertingRecord.business_no}）从「已检测」回退为「待检测」，保留原取样人与已录入工作量，并写入审计日志。` : ''}
          </Typography>
          <TextField
            autoFocus
            fullWidth
            size="small"
            required
            multiline
            minRows={2}
            inputProps={{ maxLength: 500 }}
            label="回退原因"
            placeholder="例如：误触点成完成检测"
            value={revertReason}
            onChange={event => setRevertReason(event.target.value)}
          />
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 2 }}>
            <Button variant="outlined" onClick={() => setRevertingRecord(null)} sx={actionColorSx(recordActionColors, 'cancel')}>取消</Button>
            <Button variant="contained" color="warning" disabled={!revertReason.trim() || Boolean(revertingRecord && pendingRecordIds.has(revertingRecord.id))} onClick={() => void submitRevertStatus()}>确认回退</Button>
          </Box>
        </DialogContent>
      </Dialog>

      {LEGACY_RECORD_TABLE_ENABLED && (
      <Paper elevation={0} sx={{ p: { xs: 1, md: 2 }, borderRadius: R, border: '1px solid #e0e0e0' }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, flexWrap: 'wrap', gap: 1 }}>
          <Typography variant="h6" fontWeight={700}>登记记录</Typography>
          <FormControl size="small" sx={{ minWidth: 120 }}>
            <InputLabel>状态</InputLabel>
            <Select value={statusFilter} label="状态" onChange={e => { setStatusFilter(e.target.value); setPage(0); }}>
              {STATUS_OPTIONS.map(s => <MenuItem key={s} value={s}>{s}</MenuItem>)}
            </Select>
          </FormControl>
        </Box>

        {ld ? <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress size={32} /></Box> : (
          <>
            {/* 动态列表头 — v0.4.34: 改为 MUI Table 布局 */}
            <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: R, mb: 1, overflowX: 'auto' }}>
              <Table size="small" sx={adaptiveTableSx}>
                <TableHead>
                  <TableRow sx={{ bgcolor: '#f5f5f5' }}>
                    <TableCell sx={{ ...listColumnCellSx('status'), fontWeight: 700, fontSize: FONT.base, color: '#666', borderColor: '#e0e0e0' }}>状态</TableCell>
                    <TableCell sx={{ ...listColumnCellSx('seq_no'), fontWeight: 700, fontSize: FONT.base, color: '#666', borderColor: '#e0e0e0' }}>序号</TableCell>
                    {listColumns.filter(c => !['status', 'seq_no'].includes(c.field_key)).map(col => (
                      <TableCell key={col.field_key} sx={{ ...listColumnCellSx(col.field_key), fontWeight: 700, fontSize: FONT.base, color: '#666', borderColor: '#e0e0e0' }}>
                        {col.label}
                      </TableCell>
                    ))}
                    <TableCell sx={{ ...listColumnCellSx('_action'), fontWeight: 700, fontSize: FONT.base, color: '#666', borderColor: '#e0e0e0' }}>操作</TableCell>
                    <TableCell sx={{ ...listColumnCellSx('_expand'), borderColor: '#e0e0e0' }} />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {records.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={legacyListColumnCount} align="center" sx={{ py: 4, color: '#757575', fontSize: FONT.base }}>暂无登记记录</TableCell>
                    </TableRow>
                  ) : records.map(r => {
                    const isDone = r.status === '已检测';
                    const canModifyAttachments = r.status !== '已退回' && r.status !== '已退回已确认' && r.status !== '已作废' && (
                      Boolean(user?.is_admin)
                      || (r.sampled_at == null && (r.created_by_user_id === user?.id || r.business_user_id === user?.id) && hasPermission('sample-info:edit-own'))
                      || hasPermission('sample-info:collect')
                      || hasPermission('sample-info:complete')
                    );
                    return (
                      <React.Fragment key={r.id}>
                        <TableRow
                          hover
                          onClick={() => doExpand(r.id)}
                          sx={{ cursor: 'pointer', opacity: isDone ? 0.5 : 1, '&:hover': { bgcolor: '#fafafa' } }}
                        >
                          <TableCell sx={{ ...listColumnCellSx('status'), fontSize: FONT.base, borderColor: '#e0e0e0' }}>
                            <Chip label={r.status} color={STATUS_COLORS[r.status] || 'default'} size="small" sx={STATUS_CHIP_SX[r.status]} />
                          </TableCell>
                          <TableCell sx={{ ...listColumnCellSx('seq_no'), fontSize: FONT.base, color: '#757575', borderColor: '#e0e0e0' }}>#{r.seq_no}{showBusinessNo && r.business_no && <Box sx={{ mt: 0.25, fontFamily: 'monospace', fontSize: FONT.xs, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{r.business_no}</Box>}</TableCell>
                          {listColumns.filter(c => !['status', 'seq_no'].includes(c.field_key)).map(col => (
                            <TableCell key={col.field_key} sx={{ ...listColumnCellSx(col.field_key), fontSize: FONT.base, borderColor: '#e0e0e0' }}>
                              {renderCellValue(col, r)}
                            </TableCell>
                          ))}
                          <TableCell sx={{ ...listColumnCellSx('_action'), borderColor: '#e0e0e0' }}>
                            {r.status === '待取样' && hasPermission('sample-info:collect') && (
                              <Button size="small" variant="contained" color="error" startIcon={<ScienceIcon />}
                                onClick={e => { e.stopPropagation(); doStatusFlow(r.id, r.status); }} sx={{ borderRadius: R, whiteSpace: 'nowrap' }}>
                                取样
                              </Button>
                            )}
                            {r.status === '待检测' && hasPermission('sample-info:complete') && (
                              <Button size="small" variant="contained" color="success" startIcon={<CheckCircleIcon />}
                                onClick={e => { e.stopPropagation(); doStatusFlow(r.id, r.status); }} sx={{ borderRadius: R, whiteSpace: 'nowrap' }}>
                                完成检测
                              </Button>
                            )}
                            {isDone && '-'}
                          </TableCell>
                          <TableCell sx={{ ...listColumnCellSx('_expand'), borderColor: '#e0e0e0' }}>{expandedId === r.id ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}</TableCell>
                        </TableRow>
                        {expandedId === r.id && (
                          <TableRow>
                            <TableCell colSpan={legacyListColumnCount} sx={{ p: 0, border: 'none' }}>
                              <Collapse in={expandedId === r.id}>
                                <Paper elevation={0} sx={{ mx: 2, mb: 1, p: 2, border: '1px solid #e8e8e8', borderRadius: R, bgcolor: '#fafafa' }}>
                                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                                    <Typography variant="subtitle2" fontWeight={700} color="#2e7d32">登记详情 · 序号 #{r.seq_no}</Typography>
                                    <Chip label={r.status} color={STATUS_COLORS[r.status] || 'default'} size="small" sx={STATUS_CHIP_SX[r.status]} />
                                  </Box>
                                  {editingId === r.id ? (
                                    <Grid container spacing={2}>
                                      <Grid item xs={12} sm={6}>
                                        <TextField label="样品批号" fullWidth size="small" value={editForm.batch_no || ''} onChange={e => setEditForm(p => ({ ...p, batch_no: e.target.value }))} />
                                      </Grid>
                                      <Grid item xs={12} sm={6}>
                                        <TextField label="送样人" fullWidth size="small" value={editForm.user_name || ''} onChange={e => setEditForm(p => ({ ...p, user_name: e.target.value }))} />
                                      </Grid>
                                      <Grid item xs={12} sm={6}>
                                        <TextField label="实验室/车间" fullWidth size="small" value={editForm.lab_name || ''} onChange={e => setEditForm(p => ({ ...p, lab_name: e.target.value }))} />
                                      </Grid>
                                      <Grid item xs={12} sm={6}>
                                        <TextField label="所属项目" fullWidth size="small" value={editForm.project_name || ''} onChange={e => setEditForm(p => ({ ...p, project_name: e.target.value }))} />
                                      </Grid>
                                      <Grid item xs={12} sm={6}>
                                        <Box><Typography variant="caption" color="text.secondary">送样时间</Typography><Typography variant="body2">{fmtDate(r.submitted_at)}</Typography></Box>
                                      </Grid>
                                      <Grid item xs={12}>
                                        <TextField label="样品主要成分" fullWidth size="small" value={editForm.main_components || ''} onChange={e => setEditForm(p => ({ ...p, main_components: e.target.value }))} />
                                      </Grid>
                                      <Grid item xs={12}>
                                        <TextField label="注意事项" fullWidth size="small" multiline rows={2} value={editForm.notes || ''} onChange={e => setEditForm(p => ({ ...p, notes: e.target.value }))} />
                                      </Grid>
                                      <Grid item xs={12}>
                                        <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
                                          <Button variant="outlined" size="small" onClick={doCancelEdit} sx={{ borderRadius: R }}>取消</Button>
                                          <Button variant="contained" size="small" onClick={() => doSaveEdit(r.id)} sx={{ borderRadius: R, bgcolor: '#2e7d32', '&:hover': { bgcolor: '#1b5e20' } }}>保存</Button>
                                        </Box>
                                      </Grid>
                                    </Grid>
                                  ) : (
                                    <>
                                      <Grid container spacing={2} sx={{ mb: 2 }}>
                                        <Grid item xs={12} sm={6}><Typography variant="caption" color="text.secondary">样品批号</Typography><Typography variant="body2">{r.batch_no}</Typography></Grid>
                                        <Grid item xs={12} sm={6}><Typography variant="caption" color="text.secondary">送样人</Typography><Typography variant="body2">{r.user_name}</Typography></Grid>
                                        <Grid item xs={12} sm={6}><Typography variant="caption" color="text.secondary">实验室/车间</Typography><Typography variant="body2">{r.lab_name}</Typography></Grid>
                                        <Grid item xs={12} sm={6}><Typography variant="caption" color="text.secondary">所属项目</Typography><Typography variant="body2">{r.project_name}</Typography></Grid>
                                        <Grid item xs={12} sm={6}><Typography variant="caption" color="text.secondary">送样时间</Typography><Typography variant="body2">{fmtDate(r.submitted_at)}</Typography></Grid>
                                        <Grid item xs={12} sm={6}><Typography variant="caption" color="text.secondary">检测时间</Typography><Typography variant="body2">{fmtDate(r.detection_date)}</Typography></Grid>
                                        <Grid item xs={12} sm={6}><Typography variant="caption" color="text.secondary">取样人 / 取样时间</Typography><Typography variant="body2">{r.sampled_by ? `${r.sampled_by} / ${fmtDate(r.sampled_at || '')}` : '-'}</Typography></Grid>
                                        <Grid item xs={12} sm={6}><Typography variant="caption" color="text.secondary">检测完成人</Typography><Typography variant="body2">{r.detected_by || '-'}</Typography></Grid>
                                        <Grid item xs={12}><Typography variant="caption" color="text.secondary">样品主要成分</Typography><Typography variant="body2">{r.main_components}</Typography></Grid>
                                        {r.notes && <Grid item xs={12}><Typography variant="caption" color="text.secondary">注意事项</Typography><Typography variant="body2">{r.notes}</Typography></Grid>}
                                      </Grid>
                                      <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
                                        {!isDone && <Button variant="outlined" size="small" onClick={() => doEdit(r)} sx={{ borderRadius: R }}>编辑</Button>}
                                      </Box>
                                      <Box sx={{ mt: 2, pt: 2, borderTop: '1px solid #e0e0e0' }}>
                                        <Typography variant="caption" fontWeight={600} color="text.secondary" sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                                          <AttachFileIcon fontSize="inherit" /> 附件
                                        </Typography>
                                        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', mt: 0.5 }}>
                                          {canModifyAttachments && <Button component="label" variant="outlined" size="small" startIcon={<AddIcon />} sx={{ borderRadius: R, fontSize: FONT.xs }}>
                                              上传附件
                                              <input type="file" hidden accept=".pdf,.doc,.docx" onChange={(e) => {
                                                const file = (e.target as HTMLInputElement).files?.[0];
                                                if (file) {
                                                  if (file.size > 100 * 1024 * 1024) {
                                                    setSnack({ open: true, msg: '文件大小不能超过100MB', sev: 'error' });
                                                    return;
                                                  }
                                                  handleUploadAttachment(r.id, file);
                                                }
                                                (e.target as HTMLInputElement).value = '';
                                              }} />
                                            </Button>}
                                          {attLoading[r.id] && <CircularProgress size={16} />}
                                          {(attachments[r.id] || []).map(att => (
                                            <Chip key={att.id} icon={<DescriptionIcon />} label={att.file_name} size="small"
                                              onClick={() => handleOpenAttachment(att)}
                                              onDelete={canModifyAttachments ? () => handleDeleteAttachment(att.id, r.id) : undefined}
                                              sx={{ borderRadius: R, cursor: 'pointer', fontSize: FONT.xs }} />
                                          ))}
                                        </Box>
                                      </Box>
                                    </>
                                  )}
                                </Paper>
                              </Collapse>
                            </TableCell>
                          </TableRow>
                        )}
                      </React.Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
            <TablePagination
              component="div" count={total} page={page} onPageChange={(_, p) => setPage(p)}
              rowsPerPage={recordPageSize} rowsPerPageOptions={[recordPageSize]}
              onRowsPerPageChange={e => { setPage(0); }}
              labelRowsPerPage="每页"
            />
          </>
        )}
      </Paper>
      )}
      

      <Dialog fullScreen open={Boolean(imagePreview)} onClose={closeImagePreview}>
        <DialogTitle sx={{ pr: 6, overflowWrap: 'anywhere' }}>附件预览：{imagePreview?.fileName}</DialogTitle>
        <IconButton aria-label="关闭预览" onClick={closeImagePreview} sx={{ position: 'absolute', right: 10, top: 10 }}><CloseIcon /></IconButton>
        <DialogContent dividers sx={{ bgcolor: '#f3f5f7', p: { xs: 1, sm: 2 } }}>
          <Box sx={{ width: '100%', maxWidth: 1180, mx: 'auto', display: 'grid', gap: { xs: 1, sm: 2 } }}>
            {imagePreview && (
              <>
                <Paper variant="outlined" sx={{ px: 1.5, py: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap', borderRadius: R }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, flex: '1 1 240px' }}>
                    {imagePreview.status !== 'ready' && imagePreview.status !== 'failed' && imagePreview.status !== 'first_page_ready' && <CircularProgress size={18} />}
                    <Typography variant="body2" color={imagePreview.status === 'failed' ? 'error.main' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
                      {imagePreview.error || PREVIEW_STATUS_LABEL[imagePreview.status]}
                    </Typography>
                  </Box>
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={downloadingAttachment === imagePreview.attachmentId ? <CircularProgress size={16} /> : <DownloadIcon />}
                    onClick={() => void handleDownloadAttachment(imagePreview.attachmentId, imagePreview.fileName)}
                    disabled={downloadingAttachment === imagePreview.attachmentId}
                    sx={{ borderRadius: R, flexShrink: 0 }}
                  >下载</Button>
                </Paper>
                {imagePreview.first_page_ready && (
                  <AttachmentPreviewPage attachmentId={imagePreview.attachmentId} page={1} eager />
                )}
                {(imagePreview.status === 'ready' || imagePreview.status === 'first_page_ready') && Array.from(
                  { length: Math.max(0, imagePreview.page_count - 1) },
                  (_, index) => <AttachmentPreviewPage key={index + 2} attachmentId={imagePreview.attachmentId} page={index + 2} />,
                )}
              </>
            )}
          </Box>
        </DialogContent>
      </Dialog>

      <Snackbar open={snack.open} autoHideDuration={3000} onClose={() => setSnack(s => ({ ...s, open: false }))} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
        <Alert severity={snack.sev} sx={{ width: '100%' }} onClose={() => setSnack(s => ({ ...s, open: false }))}>{snack.msg}</Alert>
      </Snackbar>
    </Box>
    
  );
};
const SessionSampleInfoEntry: React.FC = () => {
  const { user, token } = useUser();
  return <SampleInfoEntry key={`${user?.id}:${token}`} />;
};

export default SessionSampleInfoEntry;
