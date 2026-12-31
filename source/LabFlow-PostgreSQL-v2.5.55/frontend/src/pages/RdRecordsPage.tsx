import { RD_SORTABLE_FIELDS, workloadLabel } from '../utils/sampleWorkload';
import SettingsIcon from '@mui/icons-material/Settings';
import { useRecordActionLayout } from '../components/recordTable/RecordActionSettings';
import { placeActionColumn, sortActionItems } from '../utils/recordActionLayout';
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useTour } from '../components/tour/TourProvider';
import {
  DEMO_RD_RECORD_ID,
  createDemoRdRecord,
  createDemoRdWorkloadPreview,
  nowBeijingStr,
} from '../components/tour/tourDemoRecords';
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Menu, MenuItem, Paper, Select,
  Snackbar, Table, TableBody, TableCell, TableContainer, TableHead,
  TablePagination, TableRow, TextField, Tooltip, Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import FilterAltOutlinedIcon from '@mui/icons-material/FilterAltOutlined';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Division, Method, Project, ProjectGroup, RdRecordColumn, WorkRecord } from '../types';
import {
  getDivisions,
  getGroups,
  getMethods,
  getProjects,
  getRdRecordColumns,
  getRdRecords,
  getRdRecordFilterOptions,
  getRdRecordWorkloadEntries,
  sampleRdRecord,
  withdrawRdRecordSample,
  returnRdRecord,
  confirmRdRecordReturn,
  voidRdRecord,
  updateRdRecord,
  getRdSampleWorkloadPreview,
  createRdSampleWorkload,
} from '../api/client';
import { useUser } from '../UserContext';
import { useUiDisplay } from '../UiDisplayContext';
import { adaptiveTableSx } from '../utils/adaptiveColumns';
import { compactRecordHeaderLabel, computeActionColumnLayout, computeRecordColumnWidths, formatCompactRecordTime, resolveRecordHeaderLabel, shouldWrapColumn, splitCompactRecordTime } from '../utils/recordTableLayout';
import { ColumnResizeHandle, RowActionsMenu, useContainerWidth } from '../components/recordTable/columnLayoutHooks';
import { useTableConfig } from '../hooks/useTableConfig';
import { recordCellSx } from '../utils/recordCellStyles';
import { formatRdOptionValue, getRdOptionSelection, parseRdOptionDetailRules, rdOptionDetailKey } from '../utils/rdOptionDetails';
import SampleWorkloadDialog, { type SampleWorkloadPreview, type SampleWorkloadSubmit } from '../components/SampleWorkloadDialog';
import ConfirmDialog from '../components/ConfirmDialog';
import VoidRecordDialog from '../components/VoidRecordDialog';
import {
  ActiveFilterChips, BulkActionsBar, stickyHeaderSx,
  type ActiveFilterItem, type ColumnFilters,
} from '../components/recordTable/RecordTableTools';
import TableStyleBar from '../components/recordTable/TableStyleBar';
import RecordCardSummary from '../components/recordTable/RecordCardSummary';
import { mobileActionButtonSx, mobileRecordActionsSx } from '../components/recordTable/mobileCardStyles';
import { useCardLayout, useDesktopTableViewport, useVeryNarrowViewport } from '../components/recordTable/useCardLayout';
import { useRecordTableStyle } from '../components/recordTable/useRecordTableStyle';
import { actionColorSx, cardContainerSx, cardFieldSx, cardSummaryGroups, formatDateByPattern } from '../utils/recordTableStyle';
import RdRecordFilterDialog from '../components/recordTable/RdRecordFilterDialog';
import type { RdFilterOption, RdRecordQuery, RdWorkloadEntries } from '../api/rd';
import { RD_OPERATION_LABELS, rdFilterQuery, workloadRecorderLabel } from '../utils/rdRecordFilters';
import { beijingRecordToday, recordDatePreset, shiftRecordWeek, type RecordDatePreset } from '../utils/recordDateRange';
import { readRecordSort } from '../utils/recordSortState';
import { parseNotificationRecordId } from '../utils/notificationRecord';
import { FONT } from '../constants/designTokens';

const R = '6px';
const RD_SUMMARY_ROWS = [
  ['batch_no', 'business_no', 'status'],
  ['lab_name', 'project_name'],
  ['detection_type', 'method_name', 'instrument_code', 'quantity'],
  ['user_name', 'submitted_at', 'sampling_person', 'sampling_time', 'workload_progress', 'notes'],
];

const editCellSx = {
  '& .MuiInputBase-root': {
    minHeight: 36,
    borderRadius: R,
    fontSize: FONT.sm,
    alignItems: 'flex-start',
  },
  '& input': { padding: '7px 8px' },
  '& textarea': { padding: '7px 8px' },
  '& select': { padding: '7px 8px' },
};

const DateTimeCell: React.FC<{ value?: string }> = ({ value }) => {
  if (!value) return <>-</>;
  const text = value.replace('T', ' ').substring(0, 19);
  const [date, time] = text.split(' ');
  return (
    <Box component="span" sx={{ display: 'inline-block', minWidth: 0 }}>
      <Box component="span">{date}</Box>
      {time && <><br /><Box component="span">{time}</Box></>}
    </Box>
  );
};

const parseOptions = (source?: string): string[] => {
  const raw = (source || '').trim();
  if (!raw) return [];
  try {
    const json = JSON.parse(raw);
    if (Array.isArray(json)) return json.map(value => String(value).trim()).filter(Boolean);
  } catch {}
  return raw.split(/[,，\n]/).map(value => value.trim()).filter(Boolean);
};

const rulesForColumn = (column?: RdRecordColumn) => {
  const rules = parseRdOptionDetailRules(column?.option_detail_rules);
  return rules.length || column?.data_type !== 'select_other'
    ? rules
    : [{ trigger_value: '其他', label: '补充说明', placeholder: '请填写补充说明', required: false }];
};

const getFieldValue = (rec: WorkRecord, fieldKey: string, divs: Division[], groups: ProjectGroup[], column?: RdRecordColumn) => {
  const extraFields = rec.extra_fields || {};
  const rules = rulesForColumn(column);
  switch (fieldKey) {
    case 'seq_no': return '';
    case 'user_name': return rec.user_name || '-';
    case 'division_id':
      return rec.division_id ? (divs.find(d => d.id === rec.division_id)?.name || String(rec.division_id)) : '-';
    case 'lab_name':
      return (rec as any).group_id ? (groups.find(g => g.id === (rec as any).group_id)?.name || rec.group_name || '-') : (rec.group_name || '-');
    case 'project_name': return rec.project_name || '-';
    case 'detection_type': return rec.method_type || '-';
    case 'method_name': return rec.method_name || '-';
    case 'quantity': return String(rec.quantity ?? '-');
    case 'batch_no': return rec.batch_no || '-';
    case 'instrument_code': return rec.instrument_code || '-';
    case 'submitted_at': return rec.recorded_at || '';
    case 'sampling_person': return rec.sampler || '-';
    case 'sampling_time': return rec.sampled_at || '';
    case 'status': return rec.status || '待取样';
    case 'notes': return formatRdOptionValue(rec.notes, extraFields[rdOptionDetailKey(fieldKey)], rules);
    case 'high_item': return rec.high_item || '-';
    default: return formatRdOptionValue(extraFields[fieldKey], extraFields[rdOptionDetailKey(fieldKey)], rules);
  }
};

export interface RdRecordsPageProps { analysisGroupId?: number; hideHeading?: boolean; }
const RdRecordsPage: React.FC<RdRecordsPageProps> = ({ analysisGroupId, hideHeading = false }) => {
  const { activeChapterId } = useTour();
  const demoActive = !hideHeading && activeChapterId === 'rd_records_flow';
  const [demoRecord, setDemoRecord] = useState<WorkRecord | null>(null);
  const [demoWorkloadEntries, setDemoWorkloadEntries] = useState<any[]>([]);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const hasNotificationRecord = searchParams.has('record_id');
  const notificationRecordId = parseNotificationRecordId(searchParams.get('record_id'));
  const { user, hasPermission } = useUser();
  const selectedDetectorId = Number(searchParams.get('subject_user_id')) || 0;
  const [storedRecords, setRecords] = useState<WorkRecord[]>([]);
  const records = useMemo(() => hasNotificationRecord
    ? storedRecords.filter(record => record.id === notificationRecordId)
    : storedRecords, [storedRecords, hasNotificationRecord, notificationRecordId]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [loadError, setLoadError] = useState('');
  const recordRequest = useRef(0);
  const pageMounted = useRef(true);
  useEffect(() => { pageMounted.current = true; return () => { pageMounted.current = false; recordRequest.current += 1; }; }, []);
  const [page, setPage] = useState(0);
  const [initialRange] = useState(() => recordDatePreset('recent-30', beijingRecordToday()));
  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [groupFilter, setGroupFilter] = useState(0);
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [snackMsg, setSnackMsg] = useState('');
  const [snackErr, setSnackErr] = useState(false);
  const [columns, setColumns] = useState<RdRecordColumn[]>([]);
  const [divs, setDivs] = useState<Division[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [methods, setMethods] = useState<Method[]>([]);
  const [returningRecord, setReturningRecord] = useState<WorkRecord | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [returning, setReturning] = useState(false);
  const [confirmingReturnRecord, setConfirmingReturnRecord] = useState<WorkRecord | null>(null);
  const [voidingRecord, setVoidingRecord] = useState<WorkRecord | null>(null);
  const [voidingBusy, setVoidingBusy] = useState(false);
  const [withdrawingRecord, setWithdrawingRecord] = useState<WorkRecord | null>(null);
  const [withdrawReason, setWithdrawReason] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [sampleWorkloadPreview, setSampleWorkloadPreview] = useState<SampleWorkloadPreview | null>(null);
  const [sampleSubmitting, setSampleSubmitting] = useState(false);
  const sampleSubmitLock = useRef(false);
  const [samplingId, setSamplingId] = useState<number | null>(null);
  const samplingLock = useRef(false);
  const [workloadDetail, setWorkloadDetail] = useState<WorkRecord | null>(null);
  const [workloadEntries, setWorkloadEntries] = useState<RdWorkloadEntries | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const detailRequest = useRef(0);
  const [datePreset, setDatePreset] = useState<RecordDatePreset | 'custom' | 'week'>('recent-30');
  const sortStorageKey = user?.id ? `labflow.rd-record-sort:${user.id}` : '';
  const [recordSort, setRecordSort] = useState(() => readRecordSort(sortStorageKey, RD_SORTABLE_FIELDS));
  const tableConfig = useTableConfig('form_sample_entry');
  const [expandedCards, setExpandedCards] = useState<Set<number>>(() => new Set());
  const [visitedCards, setVisitedCards] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    const next = readRecordSort(sortStorageKey, RD_SORTABLE_FIELDS);
    setRecordSort(previous => previous.field === next.field && previous.direction === next.direction ? previous : next);
  }, [sortStorageKey]);

  const handleApplySort = (field: string, direction: 'asc' | 'desc') => {
    if (!RD_SORTABLE_FIELDS.has(field)) return;
    setPage(0);
    setRecordSort(() => {
      const next = { field, direction };
      if (sortStorageKey) localStorage.setItem(sortStorageKey, JSON.stringify(next));
      return next;
    });
  };

  const displayColumns = useMemo(() => {
    return columns.filter(c => c.is_active && c.show_in_list);
  }, [columns]);

  // v2.3.18: 业务编号显示 / 隐藏由管理后台统一控制。
  const { showBusinessNo } = useUiDisplay();
  const hasRecordedWorkload = (rec: WorkRecord) => Boolean(rec.workload_recorded) || (rec.recorded_quantity ?? 0) > 0;
  const canWithdrawSampleFor = useCallback((rec: WorkRecord) => hasPermission('sample:withdraw') && rec.status === '已取样'
    && !hasRecordedWorkload(rec)
    && (user?.is_admin || rec.sampler === user?.username || hasPermission('stats:workload:view-all')
      || (user?.is_analysis_public_account && selectedDetectorId > 0)), [hasPermission, user, selectedDetectorId]);

  // v2.3.20：列宽使用「内容测量 + 管理员配置」，不再把后台配置当作固定宽度。
  const { ref: tableBoxRef, width: tableWidth } = useContainerWidth<HTMLDivElement>();
  const [columnMenu, setColumnMenu] = useState<{ key: string; label: string; left: number; top: number } | null>(null);
  const openColumnMenu = (event: React.MouseEvent, key: string, label: string) => {
    if (!user?.is_admin) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    setColumnMenu({ key, label, left: event.clientX, top: event.clientY });
  };

  // v2.3.30：列筛选与条件格式都需要「每行的字段值」，统一算一次后共用，避免重复测量。
  const rowFilterValues = useMemo(() => {
    const map: Record<number, Record<string, string>> = {};
    records.forEach(rec => {
      const values: Record<string, string> = {};
      displayColumns.forEach(col => {
        values[col.name] = String(getFieldValue(rec, col.name, divs, groups, col) ?? '').trim();
      });
      map[rec.id] = values;
    });
    return map;
  }, [records, displayColumns, divs, groups]);

  // v2.3.30：记录表样式（个人视图 / 全局样式 / 条件格式规则）。吸顶表头需要不透明底色。
  const styleRowValues = useMemo(() => {
    const map: Record<string, Record<string, string>> = {};
    records.forEach(rec => { map[String(rec.id)] = rowFilterValues[rec.id] || {}; });
    return map;
  }, [records, rowFilterValues]);
  const tableStyle = useRecordTableStyle('rd', styleRowValues, { defaultHeaderBg: '#f5f7f5' });
  const auxFontSize = tableStyle.spec.table.auxFontSize;
  const actionFontSize = tableStyle.spec.table.actionFontSize;
  const actionButtonWidth = tableStyle.spec.table.actionButtonWidth;
  const styleRowOptions = useMemo(
    () => records.map(rec => ({
      key: String(rec.id),
      label: rec.id === DEMO_RD_RECORD_ID ? '示例记录' : `#${rec.sequence_no || rec.id}${rec.batch_no ? ` · ${rec.batch_no}` : ''}`,
    })),
    [records],
  );

  /** v2.3.32：每页条数由「表格样式 → 分页」决定，0 表示沿用页面默认 20 行。 */
  const pageSize = tableStyle.spec.paging.size || 20;
  /** 窄屏卡片的外框与字段块样式（内外框颜色分别配置）。 */
  const cardBoxSx = useMemo(() => cardContainerSx(tableStyle.spec), [tableStyle.spec]);
  const cardFieldBaseSx = useMemo(() => cardFieldSx(tableStyle.spec), [tableStyle.spec]);
  /** v2.3.34：卡片 / 表格布局由「表格样式 → 布局」决定，auto 时按设备判定。 */
  const cardLayout = useCardLayout(tableStyle.spec);
  const isSmallScreenTable = useVeryNarrowViewport();
  useDesktopTableViewport(tableStyle.spec.layout.mode === 'table');

  /** 列显示 / 隐藏、序号列开关都由「表格样式」控制。 */
  const { hiddenColumns, showCheckbox, showSeq } = {
    hiddenColumns: tableStyle.spec.hiddenColumns,
    showCheckbox: tableStyle.spec.table.showCheckbox,
    showSeq: tableStyle.spec.table.showSeq,
  };
  const visibleColumns = useMemo(
    () => displayColumns.filter(col => !hiddenColumns.includes(col.name) && (col.name !== 'seq_no' || showSeq)),
    [displayColumns, hiddenColumns, showSeq],
  );
  const mergeSubmitterWithTime = useMemo(
    () => visibleColumns.some(col => col.name === 'user_name') && visibleColumns.some(col => col.name === 'submitted_at'),
    [visibleColumns],
  );
  const mergeSamplerWithTime = useMemo(
    () => visibleColumns.some(col => col.name === 'sampling_person') && visibleColumns.some(col => col.name === 'sampling_time'),
    [visibleColumns],
  );
  const submitterTimeTwoLine = ['wrap', 'clamp2'].includes(tableStyle.spec.columns.submitted_at?.wrap || tableStyle.spec.columns.user_name?.wrap || '');
  const samplerTimeTwoLine = ['wrap', 'clamp2'].includes(tableStyle.spec.columns.sampling_time?.wrap || tableStyle.spec.columns.sampling_person?.wrap || '');
  const desktopVisibleColumns = useMemo(
    () => visibleColumns.filter(col => !(mergeSubmitterWithTime && col.name === 'submitted_at') && !(mergeSamplerWithTime && col.name === 'sampling_time')),
    [visibleColumns, mergeSubmitterWithTime, mergeSamplerWithTime],
  );
  const { config: actionConfig } = useRecordActionLayout('rd');

  // v2.3.20：操作列按容器宽度取档。`full` 开关下回到按按钮累加（等同升级前）。
  const actionLayout = useMemo(() => {
    const buttonWidthSum = 6 * actionButtonWidth;
    return computeActionColumnLayout(tableStyle.spec.table.actionDisplay, tableWidth, buttonWidthSum);
  }, [tableStyle.spec.table.actionDisplay, actionButtonWidth, tableWidth]);
  const actionsWidth = tableStyle.spec.columns._action?.width ?? actionLayout.px;
  const compactTableScale = !cardLayout && tableWidth > 0 && tableWidth < 768 ? Number((tableWidth / 960).toFixed(4)) : 1;
  const effectiveTableWidth = compactTableScale < 1 ? 960 : tableWidth;

  // v2.3.20：列宽引擎。后台自定义配置优先，其次内容测量。
  const columnLayouts = useMemo(() => {
    const inputs = [
      // 选择列纳入引擎，避免它额外占用宽度造成横向滚动。
      ...(showCheckbox ? [{ key: '_select', header: '', dataType: 'text', fixed: tableConfig.checkbox_column_width, getValue: () => '' }] : []),
      ...desktopVisibleColumns.map(col => {
        // v2.3.30：个人视图里设置的列宽优先于后台配置，与拖动表头分隔线共用同一份数据。
        const styleWidth = tableStyle.spec.columns[col.name]?.width;
        const custom = Boolean(styleWidth) || col.width_mode === 'custom';
        const isMergedSubmitter = mergeSubmitterWithTime && col.name === 'user_name';
        const isMergedSampler = mergeSamplerWithTime && col.name === 'sampling_person';
        const isTwoLine = isMergedSubmitter ? submitterTimeTwoLine : (isMergedSampler ? samplerTimeTwoLine : false);
        const mergedFloor = isTwoLine ? 54 : 76;
        return {
          key: col.name,
          header: resolveRecordHeaderLabel(col.label, tableStyle.spec.headerColumns[col.name]),
          dataType: col.data_type,
          width: (isMergedSubmitter || isMergedSampler) && styleWidth
            ? Math.max(styleWidth, mergedFloor)
            : (styleWidth ?? col.width),
          widthMode: custom ? ('custom' as const) : ('auto' as const),
          minWidth: col.name === 'seq_no'
            ? Math.max(tableConfig.seq_column_width || 78, col.min_width || 0, 78)
            : col.name === 'status'
              ? Math.max(col.min_width || 0, 68)
              : (isMergedSubmitter || isMergedSampler ? Math.max(isTwoLine ? 58 : 84, col.min_width || 0) : col.min_width),
          maxWidth: col.name === 'status' ? Math.max(col.max_width || 0, 128) : col.max_width,
          displayMode: col.display_mode || 'single',
          headerDisplayMode: col.header_display_mode || 'single',
          // 长内容列优先吸收富余空间，让批号 / 方法 / 注意事项尽量完整显示。
          extendable: ['notes', 'batch_no', 'method_name', 'high_item'].includes(col.name),
          getValue: (rec: WorkRecord) => {
            if (col.name === 'seq_no') {
              return rec.display_seq || String(rec.sequence_no || 0);
            }
            if (col.name === 'status') {
              const rawStatus = rec.status || '待取样';
              const statusLabel = rawStatus === '已退回' ? '已退回' : rawStatus === '已退回已确认' ? '已退回已确认' : rawStatus === '退回待修改' ? '待修改（退回）' : rawStatus;
              return `${statusLabel}  `;
            }
            if (isMergedSubmitter) {
              const name = rec.user_name || '-';
              if (submitterTimeTwoLine) return name.length >= 5 ? name : '12/30';
              return name.length >= 8 ? name : '12-30 14:35';
            }
            if (isMergedSampler) {
              const sampler = rec.sampler || '待取样';
              if (samplerTimeTwoLine) return sampler.length >= 5 ? sampler : '12/30';
              return sampler.length >= 8 ? sampler : '12-30 14:35';
            }
            return getFieldValue(rec, col.name, divs, groups, col);
          },
        };
      }),
      ...(!hiddenColumns.includes('_action') ? [{ key: '_action', header: '操作', dataType: 'action', fixed: actionsWidth, getValue: () => '' }] : []),
    ];
    return computeRecordColumnWidths(records, inputs, { containerWidth: effectiveTableWidth });
  }, [
    records,
    desktopVisibleColumns,
    mergeSubmitterWithTime,
    mergeSamplerWithTime,
    submitterTimeTwoLine,
    samplerTimeTwoLine,
    divs,
    groups,
    effectiveTableWidth,
    actionsWidth,
    tableConfig.checkbox_column_width,
    tableConfig.seq_column_width,
    tableStyle.spec.columns,
    tableStyle.spec.headerColumns,
    showCheckbox,
    hiddenColumns,
  ]);

  const physicalColumnKeys = useMemo(
    () => [
      ...(showCheckbox ? ['_select'] : []),
      ...(!hiddenColumns.includes('_action') ? placeActionColumn(visibleColumns.map(col => col.name), actionConfig.before_column) : visibleColumns.map(col => col.name)),
    ],
    [visibleColumns, actionConfig.before_column, showCheckbox, hiddenColumns],
  );
  const desktopPhysicalColumnKeys = useMemo(
    () => [
      ...(showCheckbox ? ['_select'] : []),
      ...(!hiddenColumns.includes('_action') ? placeActionColumn(desktopVisibleColumns.map(col => col.name), actionConfig.before_column) : desktopVisibleColumns.map(col => col.name)),
    ],
    [desktopVisibleColumns, actionConfig.before_column, showCheckbox, hiddenColumns],
  );
  const desktopTableColumnCount = desktopPhysicalColumnKeys.length;
  const cellWidthSx = (key: string) => {
    const layout = columnLayouts[key];
    return layout ? {
      width: `${layout.px}px`,
      minWidth: `${layout.px}px`,
      maxWidth: `${layout.px}px`,
    } : {};
  };

  /** 记录表按后台字段配置控制单行、自动换行或两行截断。 */
  const cellWrapSx = (column: RdRecordColumn) => {
    const layout = columnLayouts[column.name];
    const mode = column.display_mode || 'single';
    const wrap = Boolean(layout && shouldWrapColumn(column.label, column.data_type, layout.px, mode));
    return {
      minWidth: 0,
      maxWidth: '100%',
      whiteSpace: wrap ? 'normal' : 'nowrap',
      maxHeight: mode === 'clamp2' ? '2.9em' : 180,
      overflowX: 'hidden',
      overflowY: wrap ? 'auto' : 'hidden',
      overflowWrap: wrap ? 'anywhere' : 'normal',
      wordBreak: wrap ? 'break-word' : 'normal',
      textOverflow: 'clip',
    };
  };
  const [columnFilters, setColumnFilters] = useState<ColumnFilters>({});
  const [operationFilters, setOperationFilters] = useState<string[]>([]);
  const [recorderFilters, setRecorderFilters] = useState<string[]>([]);
  const [filterField, setFilterField] = useState<string | null>(null);
  const [filterLabels, setFilterLabels] = useState<Record<string, Record<string, string>>>({});
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [batchWithdrawOpen, setBatchWithdrawOpen] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);

  // 列、状态和人员条件由服务端在授权范围内先筛后分页，不能再次只筛当前页。
  const filteredRecords = records;
  const query = useMemo<RdRecordQuery>(() => hasNotificationRecord ? {
    record_id: notificationRecordId, analysis_lab_id: analysisGroupId,
  } : ({
    start: startDate || undefined, end: endDate || undefined,
    analysis_lab_id: analysisGroupId,
    group_id: analysisGroupId === undefined ? groupFilter || undefined : undefined,
    ...rdFilterQuery(columnFilters, operationFilters, recorderFilters),
  }), [hasNotificationRecord, notificationRecordId, startDate, endDate, analysisGroupId, groupFilter, columnFilters, operationFilters, recorderFilters]);
  const recordQueryKey = JSON.stringify([query, recordSort, pageSize, user?.id]);
  const currentQuery = useRef(recordQueryKey);
  currentQuery.current = recordQueryKey;
  const currentViewKey = JSON.stringify([recordQueryKey, page, selectedDetectorId]);
  const currentView = useRef(currentViewKey);
  currentView.current = currentViewKey;
  const loadFilterOptions = useCallback(async (field: string, search: string) => {
    const response = await getRdRecordFilterOptions({ ...query, field, search: search || undefined, limit: 200 });
    if (response.code !== 0 || !response.data) throw new Error(response.message || '筛选候选加载失败');
    return response.data;
  }, [query]);
  const rememberFilterOptions = useCallback((field: string, options: RdFilterOption[]) => {
    setFilterLabels(current => ({ ...current, [field]: { ...current[field], ...Object.fromEntries(options.map(option => [option.value, option.label])) } }));
  }, []);

  const activeFilterItems: ActiveFilterItem[] = Object.entries(columnFilters)
    .filter(([, values]) => values.length > 0)
    .map(([fieldKey, values]) => ({
      key: `col:${fieldKey}`,
      label: `${displayColumns.find(col => col.name === fieldKey)?.label || fieldKey}：${values.map(value => filterLabels[fieldKey]?.[value] ?? (value || '未填写')).join('、')}`,
    }));
  if (startDate || endDate) activeFilterItems.unshift({ key: 'time', label: `送样时间：${startDate.replace('T', ' ') || '不限开始'} 至 ${endDate.replace('T', ' ') || '不限结束'}` });
  if (analysisGroupId === undefined && groupFilter) activeFilterItems.unshift({ key: 'group', label: `实验室：${groups.find(group => group.id === groupFilter)?.name || '所选实验室'}` });
  if (operationFilters.length) activeFilterItems.push({ key: 'operations', label: `操作状态：${operationFilters.map(value => RD_OPERATION_LABELS[value] || value).join('、')}` });
  if (recorderFilters.length) activeFilterItems.push({ key: 'recorders', label: `实际录入人：${recorderFilters.map(value => filterLabels._recorder?.[value] || (value === 'unknown' ? '历史账号未关联' : `账号 #${value}`)).join('、')}` });
  if (recordSort.field !== 'submitted_at' || recordSort.direction !== 'desc') {
    const sortCol = displayColumns.find(col => col.name === recordSort.field);
    const sortLabel = recordSort.field === 'submitted_at' ? '送样时间' : resolveRecordHeaderLabel(sortCol?.label || recordSort.field, tableStyle.spec.headerColumns[recordSort.field]);
    activeFilterItems.push({ key: 'sort', label: `排序：${sortLabel} ${recordSort.direction === 'asc' ? '升序' : '降序'}` });
  }
  const applyTimeRange = (start: string, end: string) => { setStartDate(start); setEndDate(end); setDatePreset(start || end ? 'custom' : 'all'); };
  const clearFilters = () => { setColumnFilters({}); setOperationFilters([]); setRecorderFilters([]); if (analysisGroupId === undefined) setGroupFilter(0); applyTimeRange('', ''); };
  const renderFilterButton = (key: string, label: string) => hasNotificationRecord ? null : <Button size="small" aria-label={`筛选 ${label}`} onClick={() => setFilterField(key)} variant={(key === '_action' ? operationFilters.length || recorderFilters.length : key === 'submitted_at' ? startDate || endDate : columnFilters[key]?.length) ? 'contained' : 'outlined'} sx={{ minWidth: 0, width: '100%', flexShrink: 0, px: 0, py: 0.25, minHeight: 28, fontSize: auxFontSize, whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.2 }}>筛选</Button>;
  const renderHeaderFilterIcon = (key: string, label: string) => {
    if (hasNotificationRecord) return null;
    const isNonDefaultSort = (recordSort.field !== 'submitted_at' || recordSort.direction !== 'desc')
      && (recordSort.field === key || (key === 'seq_no' && recordSort.field === 'submitted_at'));
    const active = Boolean(isNonDefaultSort || (key === '_action' ? operationFilters.length || recorderFilters.length : key === 'submitted_at' ? startDate || endDate : columnFilters[key]?.length));
    const tooltipText = isNonDefaultSort
      ? `筛选 / 排序 ${label}（当前${recordSort.direction === 'asc' ? '升序' : '降序'}）`
      : active ? `筛选 ${label}（已启用）` : `筛选 ${label}`;
    return (
      <Tooltip title={tooltipText} arrow placement="top">
        <IconButton
          size="small"
          aria-label={`筛选 ${label}`}
          className="record-header-filter-btn"
          onClick={event => { event.stopPropagation(); setFilterField(key); }}
          sx={{
            p: 0.15,
            flexShrink: 0,
            ml: 'auto',
            opacity: active ? 1 : 0.42,
            color: active ? 'primary.main' : 'text.secondary',
            '&:hover': { opacity: 1, color: 'primary.main', bgcolor: 'rgba(25,118,210,0.08)' },
          }}
        >
          <FilterAltOutlinedIcon sx={{ fontSize: 14 }} />
        </IconButton>
      </Tooltip>
    );
  };

  const selectedRecords = useMemo(
    () => records.filter(rec => selectedIds.includes(rec.id)),
    [records, selectedIds],
  );
  const withdrawableSelected = useMemo(
    () => selectedRecords.filter(rec => canWithdrawSampleFor(rec)),
    [selectedRecords, canWithdrawSampleFor],
  );

  const runBatchWithdraw = async (reason?: string) => {
    setBatchWithdrawOpen(false);
    setBatchRunning(true);
    const text = reason?.trim() || '批量撤回取样';
    let ok = 0;
    let fail = 0;
    const queue = [...withdrawableSelected];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length > 0) {
        const rec = queue.shift()!;
        try {
          const result = await withdrawRdRecordSample(rec.id, text, selectedDetectorId || undefined);
          if (result.code === 0) ok += 1; else fail += 1;
        } catch {
          fail += 1;
        }
      }
    });
    await Promise.all(workers);
    const skipped = selectedRecords.length - withdrawableSelected.length;
    setBatchRunning(false);
    setSelectedIds([]);
    setSnackErr(fail > 0);
    setSnackMsg(`批量撤回取样：成功 ${ok} 条，失败 ${fail} 条${skipped > 0 ? `，跳过 ${skipped} 条不符合条件的记录` : ''}`);
    loadRecords(page);
  };

  const loadColumns = useCallback(async () => {
    try {
      const r = await getRdRecordColumns();
      if (r.code === 0 && r.data) setColumns(r.data);
    } catch {}
  }, []);

  const loadRecords = useCallback(async (p: number, background = false) => {
    if (!pageMounted.current || recordQueryKey !== currentQuery.current) return;
    const requestId = ++recordRequest.current;
    const fresh = () => pageMounted.current && requestId === recordRequest.current && recordQueryKey === currentQuery.current;
    if (!background) setLoading(true);
    setLoadError('');
    try {
      if (hasNotificationRecord && !notificationRecordId) throw new Error('通知关联记录编号无效，请返回通知列表');
      if (analysisGroupId !== undefined && (!Number.isSafeInteger(analysisGroupId) || analysisGroupId <= 0)) throw new Error('实验室范围无效，请重新进入实验室');
      const r = await getRdRecords({
        ...query,
        page: hasNotificationRecord ? 1 : p + 1, page_size: hasNotificationRecord ? 1 : pageSize, sort_by: recordSort.field, sort_dir: recordSort.direction,
      });
      if (!fresh()) return;
      if (r.code !== 0 || !r.data) throw new Error(r.message || '记录加载失败');
      let data = r.data;
      const lastPage = Math.max(0, Math.ceil(data.total / pageSize) - 1);
      if (!hasNotificationRecord && p > lastPage) {
        setPage(lastPage);
        setSelectedIds([]);
        const fallback = await getRdRecords({ ...query, page: lastPage + 1, page_size: pageSize, sort_by: recordSort.field, sort_dir: recordSort.direction });
        if (!fresh()) return;
        if (fallback.code !== 0 || !fallback.data) throw new Error(fallback.message || '记录加载失败');
        data = fallback.data;
      }
      if (hasNotificationRecord && data.items[0]?.id !== notificationRecordId) throw new Error('通知关联记录已删除或当前账号无权查看');
      setRecords(data.items);
      setTotal(data.total);
    } catch (error: unknown) {
      if (!fresh()) return;
      if (!background) { setRecords([]); setTotal(0); }
      const message = error instanceof Error ? error.message : '记录加载失败，请重试';
      if (background) { setSnackMsg(message); setSnackErr(true); }
      else setLoadError(message);
    } finally {
      if (fresh()) setLoading(false);
    }
  }, [recordSort, pageSize, analysisGroupId, query, recordQueryKey, hasNotificationRecord, notificationRecordId]);

  const loadMeta = useCallback(async () => {
    try {
      const [gr, dr] = await Promise.all([getGroups(), getDivisions()]);
      if (gr.code === 0 && gr.data) setGroups(gr.data);
      if (dr.code === 0 && dr.data) setDivs(dr.data);
    } catch {}
  }, []);

  useEffect(() => {
    loadColumns();
    loadMeta();
  }, [loadColumns, loadMeta]);

  const editMetadataLoaded = useRef(false);
  const editing = editingId !== null;
  useEffect(() => {
    if (!editing || editMetadataLoaded.current) return;
    let active = true;
    Promise.all([getProjects(), getMethods()]).then(([pr, mr]) => {
      if (!active) return;
      if (pr.code !== 0 || mr.code !== 0) throw new Error(pr.code !== 0 ? pr.message : mr.message);
      setProjects(pr.data || []);
      setMethods(mr.data || []);
      editMetadataLoaded.current = true;
    }).catch((error: any) => {
      if (active) { setSnackMsg(error?.message || '编辑选项加载失败，请重新打开编辑'); setSnackErr(true); }
    });
    return () => { active = false; };
  }, [editing]);

  useEffect(() => {
    setPage(0);
    setSelectedIds([]);
    setRecords([]);
    setTotal(0);
    loadRecords(0);
  }, [loadRecords]);

  const handlePageChange = (_e: unknown, newPage: number) => {
    setPage(newPage);
    setEditingId(null);
    setEditForm({});
    loadRecords(newPage);
  };

  const getAvailableMethods = (projectId: number | null) => {
    if (!projectId) return [];
    const proj = projects.find(p => p.id === projectId);
    if (!proj) return [];
    return methods.filter(m => (proj.method_ids || []).includes(m.id));
  };

  useEffect(() => {
    if (!demoActive) {
      setDemoRecord(null);
      setDemoWorkloadEntries([]);
      setEditingId(prev => (prev === DEMO_RD_RECORD_ID ? null : prev));
      setReturningRecord(prev => (prev?.id === DEMO_RD_RECORD_ID ? null : prev));
      setWithdrawingRecord(prev => (prev?.id === DEMO_RD_RECORD_ID ? null : prev));
      setSampleWorkloadPreview(prev => (prev?.source_record_id === DEMO_RD_RECORD_ID ? null : prev));
      setWorkloadDetail(prev => (prev?.id === DEMO_RD_RECORD_ID ? null : prev));
      return;
    }
    setDemoRecord(prev => prev || createDemoRdRecord({
      template: records[0],
      user,
      divs,
      groups,
      projects,
      methods,
    }));
  }, [demoActive, records, user, divs, groups, projects, methods]);

  const resetDemoRecord = () => {
    setDemoWorkloadEntries([]);
    setEditingId(prev => (prev === DEMO_RD_RECORD_ID ? null : prev));
    setReturningRecord(null);
    setWithdrawingRecord(null);
    setSampleWorkloadPreview(null);
    setWorkloadDetail(null);
    setDemoRecord(createDemoRdRecord({
      template: records[0],
      user,
      divs,
      groups,
      projects,
      methods,
    }));
    setSnackMsg('【示例】已重置为待取样（未写入数据库）');
    setSnackErr(false);
  };

  const canSimulateDemoReturn = (hasPermission('records:rd:return-confirm') || hasPermission('records:rd:return-delegate')) && !hasPermission('sample:return');
  const simulateDemoReturned = () => {
    setDemoWorkloadEntries([]);
    setEditingId(prev => (prev === DEMO_RD_RECORD_ID ? null : prev));
    setReturningRecord(null);
    setWithdrawingRecord(null);
    setSampleWorkloadPreview(null);
    setWorkloadDetail(null);
    setDemoRecord(prev => {
      const base = prev || createDemoRdRecord({
        template: records[0],
        user,
        divs,
        groups,
        projects,
        methods,
      });
      return {
        ...base,
        status: '已退回',
        return_reason: '示例退回：请核对批号与检测方法',
        returned_by: '示例检测人',
        returned_at: nowBeijingStr(),
        sampled_at: undefined,
        sampler: undefined,
        sampling_time: undefined,
      };
    });
    setSnackMsg('【示例】已模拟被退回状态，可点击「确认退回并修改」体验修改保存（未写入数据库）');
    setSnackErr(false);
  };

  const handleSample = async (id: number) => {
    if (id === DEMO_RD_RECORD_ID) {
      setDemoRecord(prev => prev ? {
        ...prev,
        status: '已取样',
        sampler: user?.username || '示例操作人',
        sampled_at: nowBeijingStr(),
        sampling_time: nowBeijingStr(),
      } : prev);
      setSnackMsg('【示例】取样成功（未写入数据库）');
      setSnackErr(false);
      return;
    }
    if (loading || samplingLock.current) return;
    const view = currentView.current;
    const initialRequest = recordRequest.current;
    samplingLock.current = true; setSamplingId(id);
    try {
      const result = await sampleRdRecord(id, selectedDetectorId || undefined);
      if (result.code !== 0) throw new Error(result.message || '取样失败');
      if (!pageMounted.current || view !== currentView.current) return;
      const listChanged = initialRequest !== recordRequest.current;
      // 服务端确认后更新这一行，并使取样之前的列表响应失效。
      recordRequest.current += 1; setLoading(false);
      // 单条接口的 sequence_no 是中性值，列表编号仍由当前查询决定。
      if (result.data) setRecords(previous => previous.map(record => record.id === id ? { ...record, ...result.data, sequence_no: record.sequence_no } : record));
      setSnackMsg('取样成功');
      setSnackErr(false);
      const samplingFields = ['status', 'sampling_person', 'sampling_time'];
      if (listChanged || !result.data || operationFilters.length > 0 || samplingFields.some(field => (columnFilters[field]?.length || 0) > 0 || recordSort.field === field)) {
        await loadRecords(page, true);
      }
    } catch (error: any) {
      if (pageMounted.current && view === currentView.current) { setSnackMsg(error?.message || '取样失败'); setSnackErr(true); }
    } finally { samplingLock.current = false; if (pageMounted.current) setSamplingId(null); }
  };

  const handleWithdrawSample = async () => {
    if (!withdrawingRecord || !withdrawReason.trim()) return;
    if (withdrawingRecord.id === DEMO_RD_RECORD_ID) {
      setDemoRecord(prev => prev ? {
        ...prev,
        status: '待取样',
        sampler: undefined,
        sampled_at: undefined,
        sampling_time: undefined,
        notes: prev.notes,
      } : prev);
      setWithdrawingRecord(null);
      setWithdrawReason('');
      setSnackMsg('【示例】已撤回取样，记录恢复为待取样（未写入数据库）');
      setSnackErr(false);
      return;
    }
    setWithdrawing(true);
    try {
      const result = await withdrawRdRecordSample(withdrawingRecord.id, withdrawReason.trim(), selectedDetectorId || undefined);
      if (result.code !== 0) throw new Error(result.message || '撤回取样失败');
      setWithdrawingRecord(null);
      setWithdrawReason('');
      setSnackMsg('已撤回取样，记录恢复为待取样');
      setSnackErr(false);
      loadRecords(page);
    } catch (error: any) {
      setSnackMsg(error?.message || '撤回取样失败');
      setSnackErr(true);
    } finally {
      setWithdrawing(false);
    }
  };

  const openSampleWorkload = async (id: number) => {
    if (id === DEMO_RD_RECORD_ID) {
      if (demoRecord) {
        setSampleWorkloadPreview(createDemoRdWorkloadPreview(demoRecord, user?.username));
      }
      return;
    }
    try {
      const result = await getRdSampleWorkloadPreview(id);
      if (result.code !== 0 || !result.data) throw new Error(result.message || '获取工作量信息失败');
      setSampleWorkloadPreview(result.data);
    } catch (error: any) {
      setSnackMsg(error?.message || '获取工作量信息失败');
      setSnackErr(true);
    }
  };

  const confirmSampleWorkload = async (data: SampleWorkloadSubmit) => {
    if (!sampleWorkloadPreview || sampleSubmitLock.current) return;
    if (sampleWorkloadPreview.source_record_id === DEMO_RD_RECORD_ID) {
      setDemoRecord(prev => {
        if (!prev) return prev;
        const added = Math.max(1, Number(data.quantity) || 1);
        const totalQty = (prev.recorded_quantity || 0) + added;
        const recorder = user?.username || '示例操作人';
        const people = [...(prev.workload_recorders || [])];
        const idx = people.findIndex(p => p.user_id === (user?.id || -1));
        if (idx >= 0) people[idx] = { ...people[idx], quantity: people[idx].quantity + added, entry_count: people[idx].entry_count + 1 };
        else people.push({ user_id: user?.id || -1, username: recorder, quantity: added, entry_count: 1 });
        return {
          ...prev,
          recorded_quantity: totalQty,
          workload_recorded: prev.quantity > 0 && totalQty >= prev.quantity,
          workload_recorders: people,
        };
      });
      setDemoWorkloadEntries(prev => [
        ...prev,
        {
          id: -(prev.length + 1),
          recorder_username: user?.username || '示例操作人',
          method_name: data.custom_method_name || demoRecord?.method_name || '示例检测方法',
          source_method_name: demoRecord?.method_name || '示例检测方法',
          coefficient_snapshot: 1,
          quantity: data.quantity,
          multiplier: data.multiplier,
          business_no: 'DEMO-TOUR-001',
          created_at: nowBeijingStr(),
          recorded_at: data.recorded_at || nowBeijingStr(),
          subject_user_id: user?.id,
          recorder_user_id: user?.id,
          user_name: demoRecord?.user_name || user?.username,
        },
      ]);
      setSampleWorkloadPreview(null);
      setSnackMsg('【示例】工作量录入成功（未写入数据库）');
      setSnackErr(false);
      return;
    }
    sampleSubmitLock.current = true; setSampleSubmitting(true);
    try {
      const result = await createRdSampleWorkload(sampleWorkloadPreview.source_record_id, data);
      if (result.code !== 0) throw new Error(result.message || '录入工作量失败');
      if (!data.step_work) setRecords(prev => prev.map(record => {
        if (record.id !== sampleWorkloadPreview.source_record_id) return record;
        const quantity = (sampleWorkloadPreview.recorded_quantity ?? 0) + data.quantity;
        const people = [...(record.workload_recorders || [])];
        if (user) {
          const existing = people.find(person => person.user_id === user.id);
          if (existing) { const index = people.indexOf(existing); people[index] = { ...existing, quantity: existing.quantity + data.quantity, entry_count: existing.entry_count + 1 }; }
          else people.push({ user_id: user.id, username: user.username, quantity: data.quantity, entry_count: 1 });
        }
        return { ...record, recorded_quantity: quantity, workload_recorded: record.quantity > 0 && record.status !== '已作废' && quantity >= record.quantity, workload_recorders: people };
      }));
      setSampleWorkloadPreview(null);
      setSnackMsg('工作量录入成功');
      setSnackErr(false);
      loadRecords(page);
    } catch (error: any) {
      setSnackMsg(error?.message || '录入工作量失败');
      setSnackErr(true);
      throw error;
    } finally { sampleSubmitLock.current = false; setSampleSubmitting(false); }
  };

  const reloadSampleWorkload = async () => {
    const id = sampleWorkloadPreview?.source_record_id;
    if (id === DEMO_RD_RECORD_ID) {
      if (demoRecord) setSampleWorkloadPreview(createDemoRdWorkloadPreview(demoRecord, user?.username));
      return;
    }
    if (!id) throw new Error('录入窗口已关闭，请重新打开。');
    const result = await getRdSampleWorkloadPreview(id);
    if (result.code !== 0 || !result.data) throw new Error(result.message || '方法配置加载失败');
    setSampleWorkloadPreview(current => current?.source_record_id === id ? result.data! : current);
  };

  const openWorkloadDetail = async (record: WorkRecord) => {
    if (record.id === DEMO_RD_RECORD_ID) {
      setWorkloadDetail(record);
      setDetailLoading(false);
      setDetailError('');
      setWorkloadEntries({
        items: demoWorkloadEntries,
        has_hidden_entries: false,
        visible_quantity: demoWorkloadEntries.reduce((sum, e) => sum + (Number(e.quantity) || 0), 0),
        recorded_quantity: record.recorded_quantity || 0,
      } as any);
      return;
    }
    const requestId = ++detailRequest.current;
    setWorkloadDetail(record); setWorkloadEntries(null); setDetailError('');
    if (!hasPermission('entry:workload')) { setDetailLoading(false); setDetailError('当前角色可查看本条记录的录入人摘要；完整工作量明细需要原工作量查看权限。'); return; }
    setDetailLoading(true);
    try {
      const response = await getRdRecordWorkloadEntries(record.id, analysisGroupId);
      if (requestId !== detailRequest.current) return;
      if (response.code !== 0 || !response.data) throw new Error(response.message || '工作量明细加载失败');
      setWorkloadEntries(response.data);
    } catch (error: unknown) {
      if (requestId === detailRequest.current) setDetailError(error instanceof Error ? error.message : '当前角色无法查看完整工作量明细');
    } finally { if (requestId === detailRequest.current) setDetailLoading(false); }
  };
  const closeWorkloadDetail = () => { detailRequest.current += 1; setWorkloadDetail(null); setWorkloadEntries(null); setDetailLoading(false); };

  const handleReturn = async () => {
    if (!returningRecord) return;
    if (!returnReason.trim()) {
      setSnackMsg('请填写退回原因');
      setSnackErr(true);
      return;
    }
    if (returningRecord.id === DEMO_RD_RECORD_ID) {
      setDemoRecord(prev => prev ? {
        ...prev,
        status: '已退回',
        return_reason: returnReason.trim(),
        returned_by: user?.username || '示例操作人',
        returned_at: nowBeijingStr(),
      } : prev);
      setReturningRecord(null);
      setReturnReason('');
      setSnackMsg('【示例】已退回送样记录（未写入数据库）');
      setSnackErr(false);
      return;
    }
    setReturning(true);
    try {
      const result = await returnRdRecord(returningRecord.id, returnReason.trim());
      if (result.code !== 0) throw new Error(result.message || '退回失败');
      setReturningRecord(null);
      setReturnReason('');
      setSnackMsg('已退回送样记录');
      setSnackErr(false);
      loadRecords(page);
    } catch (error: any) {
      setSnackMsg(error?.message || '退回失败');
      setSnackErr(true);
    } finally {
      setReturning(false);
    }
  };

  const handleConfirmReturn = async (rec: WorkRecord) => {
    if (rec.id === DEMO_RD_RECORD_ID) {
      const next: WorkRecord = {
        ...rec,
        status: '退回待修改',
        return_confirmed_at: nowBeijingStr(),
        return_confirmed_by: user?.username || '示例操作人',
      };
      setDemoRecord(next);
      setSnackMsg('【示例】已确认退回，请直接编辑并保存（未写入数据库）');
      setSnackErr(false);
      startEdit(next);
      return;
    }
    try {
      const result = await confirmRdRecordReturn(rec.id);
      if (result.code !== 0) throw new Error(result.message || '确认退回失败');
      setSnackMsg('已生成一条新的修改记录，原退回记录已保留');
      setSnackErr(false);
      startEdit(result.data || rec);
      loadRecords(page);
    } catch (error: any) {
      setSnackMsg(error?.message || '确认退回失败');
      setSnackErr(true);
    }
  };

  const handleVoidRecord = async (reason: string) => {
    if (!voidingRecord || voidingBusy) return;
    if (voidingRecord.id === DEMO_RD_RECORD_ID) {
      setDemoRecord(prev => prev ? {
        ...prev,
        status: '已作废',
        void_reason: reason || prev.return_reason || '退回后作废',
        voided_by: user?.username || '示例操作人',
        voided_at: nowBeijingStr(),
      } : prev);
      setVoidingRecord(null);
      setSnackMsg('【示例】记录已作废（未写入数据库）');
      setSnackErr(false);
      return;
    }
    setVoidingBusy(true);
    try {
      const result = await voidRdRecord(voidingRecord.id, reason);
      if (result.code !== 0) throw new Error(result.message || '作废失败');
      setVoidingRecord(null);
      setSnackMsg('记录已作废');
      setSnackErr(false);
      loadRecords(page);
    } catch (error: any) {
      setSnackMsg(error?.message || '作废失败');
      setSnackErr(true);
    } finally {
      setVoidingBusy(false);
    }
  };

  const startEdit = (rec: WorkRecord) => {
    setEditingId(rec.id);
    setEditForm({
      user_name: rec.user_name || '',
      division_id: rec.division_id ?? '',
      group_id: (rec as any).group_id ?? '',
      project_id: rec.project_id ?? '',
      method_id: rec.method_id ?? '',
      quantity: rec.quantity ?? 1,
      batch_no: rec.batch_no || '',
      notes: rec.notes || '',
      extra_fields: rec.extra_fields || {},
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditForm({});
  };

  const handleSave = async (rec: WorkRecord) => {
    setSaving(true);
    try {
      for (const column of columns.filter(item => item.is_active && item.show_in_form)) {
        const rules = rulesForColumn(column);
        if (!rules.length) continue;
        const value = column.name === 'notes'
          ? editForm.notes || ''
          : (editForm.extra_fields || {})[column.name] ?? '';
        const { selected } = getRdOptionSelection(value, rules);
        const rule = rules.find(item => item.trigger_value === selected);
        if (rule?.required && !String((editForm.extra_fields || {})[rdOptionDetailKey(column.name)] ?? '').trim()) {
          throw new Error(`请填写${rule.label}`);
        }
      }
      const data: any = {};
      if (editForm.user_name !== rec.user_name) data.user_name = editForm.user_name;
      if (Number(editForm.quantity) !== rec.quantity) data.quantity = rec.status === '退回待修改'
        ? Math.max(0, Number(editForm.quantity) || 0)
        : Math.max(1, Number(editForm.quantity) || 1);
      if (editForm.project_id && Number(editForm.project_id) !== rec.project_id) data.project_id = Number(editForm.project_id);
      if (editForm.method_id !== '' && Number(editForm.method_id) !== (rec.method_id ?? 0)) data.method_id = Number(editForm.method_id);
      if ((editForm.batch_no || '') !== (rec.batch_no || '')) data.batch_no = editForm.batch_no || '';
      if ((editForm.notes || '') !== (rec.notes || '')) data.notes = editForm.notes || '';
      if (editForm.group_id !== '' && Number(editForm.group_id) !== ((rec as any).group_id ?? 0)) data.group_id = Number(editForm.group_id);
      if (editForm.division_id !== '' && Number(editForm.division_id) !== (rec.division_id ?? 0)) data.division_id = Number(editForm.division_id);
      if (JSON.stringify(editForm.extra_fields || {}) !== JSON.stringify(rec.extra_fields || {})) data.extra_fields = editForm.extra_fields || {};

      if (Object.keys(data).length === 0) {
        setSnackMsg('没有需要修改的字段');
        setSnackErr(true);
        setSaving(false);
        return;
      }

      if (rec.status === '退回待修改' && data.quantity === 0 && !window.confirm('数量设置为 0 后，本条退回修改记录将标记为“已作废”，并不参与统计。是否确认作废？')) {
        setSaving(false);
        return;
      }
      if (rec.id === DEMO_RD_RECORD_ID) {
        const nextQty = data.quantity !== undefined ? data.quantity : rec.quantity;
        setDemoRecord(prev => prev ? {
          ...prev,
          ...data,
          quantity: nextQty,
          status: prev.status === '退回待修改' ? (nextQty === 0 ? '已作废' : '待取样') : prev.status,
        } : prev);
        setSnackMsg('【示例】保存成功（未写入数据库）');
        setSnackErr(false);
        cancelEdit();
        return;
      }
      const r = await updateRdRecord(rec.id, data);
      if (r.code !== 0) throw new Error(r.message || '保存失败');
      setSnackMsg('保存成功');
      setSnackErr(false);
      cancelEdit();
      loadRecords(page);
    } catch (e: any) {
      setSnackMsg(e.message || '保存失败');
      setSnackErr(true);
    } finally {
      setSaving(false);
    }
  };

  const isResubmittedRecord = (rec: WorkRecord) => (
    (rec.status || '待取样') === '待取样'
    && !rec.sampled_at
    && !rec.workload_recorded
    && !((rec.recorded_quantity ?? 0) > 0)
    && Boolean(rec.returned_at || rec.return_confirmed_at || rec.return_reason)
  );
  const buildReturnTraceTooltip = (rec: WorkRecord) => {
    const returnedTime = rec.returned_at ? formatCompactRecordTime(rec.returned_at) : null;
    const confirmedTime = rec.return_confirmed_at ? formatCompactRecordTime(rec.return_confirmed_at) : null;
    return [
      '退回修改记录',
      rec.returned_by ? `退回人：${rec.returned_by}` : '',
      returnedTime ? `退回时间：${returnedTime.full}` : '',
      rec.return_confirmed_by ? `确认人：${rec.return_confirmed_by}` : '',
      confirmedTime ? `确认时间：${confirmedTime.full}` : '',
      rec.return_reason ? `原因：${rec.return_reason}` : '',
    ].filter(Boolean).join(' · ');
  };
  const renderReturnEditBadge = (rec: WorkRecord) => (
    <Tooltip title={buildReturnTraceTooltip(rec)} arrow placement="top">
      <Box
        component="span"
        sx={{
          display: 'inline-block',
          fontSize: 10,
          fontWeight: 700,
          lineHeight: 1.2,
          px: 0.45,
          py: '1px',
          borderRadius: '3px',
          bgcolor: '#fff3e0',
          color: '#e65100',
          border: '1px solid #ffcc80',
          whiteSpace: 'nowrap',
        }}
      >
        退改
      </Box>
    </Tooltip>
  );

  const renderStatus = (rec: WorkRecord) => {
    const status = rec.status || '待取样';
    const sampled = status === '已取样';
    const returned = status === '已退回' || status === '已退回已确认';
    const editableAfterReturn = status === '退回待修改';
    const voided = status === '已作废';
    const isActiveReturn = returned || editableAfterReturn;
    const isResubmitted = isResubmittedRecord(rec);
    const returnedTime = rec.returned_at ? formatCompactRecordTime(rec.returned_at) : null;
    const confirmedTime = rec.return_confirmed_at ? formatCompactRecordTime(rec.return_confirmed_at) : null;
    const statusLabel = status === '已退回'
      ? '已退回'
      : status === '已退回已确认'
        ? '已退回已确认'
        : editableAfterReturn
          ? '待修改（退回）'
          : status;
    return (
      <Box>
        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{
            display: 'inline-block', px: 1, py: 0.3, borderRadius: R, fontSize: 'inherit', fontWeight: 600,
            bgcolor: sampled ? '#c8e6c9' : returned ? '#ffcdd2' : editableAfterReturn ? '#fff3cd' : voided ? '#eceff1' : '#ffcdd2',
            color: sampled ? '#2e7d32' : returned ? '#c62828' : editableAfterReturn ? '#8a5a00' : voided ? '#546e7a' : '#c62828',
            ...(voided ? {} : actionColorSx(tableStyle.spec.actionColors, sampled ? 'collect' : status === '已退回已确认' || editableAfterReturn ? 'confirm' : returned ? 'return' : 'collect', sampled || returned || editableAfterReturn ? 'completed' : 'idle')),
          }}>{statusLabel}</Typography>
          {isResubmitted && renderReturnEditBadge(rec)}
        </Box>
        {isActiveReturn && (rec.return_reason || returnedTime || confirmedTime) && (
          <Typography variant="caption" component="div" sx={{ mt: 0.5, color: returned ? '#c62828' : 'text.secondary', lineHeight: 1.35, overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
            {rec.return_reason ? `退回原因：${rec.return_reason}` : '退回记录'}
            {(rec.returned_by || returnedTime) && (
              <Tooltip title={returnedTime ? `退回时间：${returnedTime.full}` : ''} arrow>
                <Box component="span" sx={{ display: 'block', color: 'text.secondary', fontSize: Math.max(10, auxFontSize - 1), mt: 0.15 }}>
                  退回：{[rec.returned_by, returnedTime?.compact].filter(Boolean).join(' · ')}
                </Box>
              </Tooltip>
            )}
            {(status === '已退回已确认' || editableAfterReturn) && confirmedTime && (
              <Tooltip title={`确认时间：${confirmedTime.full}`} arrow>
                <Box component="span" sx={{ display: 'block', color: 'text.secondary', fontSize: Math.max(10, auxFontSize - 1) }}>
                  确认：{confirmedTime.compact}
                </Box>
              </Tooltip>
            )}
          </Typography>
        )}
        {voided && <Typography variant="caption" component="div" sx={{ mt: 0.5, color: '#546e7a', lineHeight: 1.35 }}>
          {rec.void_reason || '退回后数量调整为 0'}{rec.voided_by ? `（${rec.voided_by}）` : ''}
        </Typography>}
      </Box>
    );
  };

  const renderEditCell = (rec: WorkRecord, col: RdRecordColumn, mobile = false) => {
    const update = (patch: Record<string, any>) => setEditForm(prev => ({ ...prev, ...patch }));
    const renderSelectWithDetail = (value: any, setValue: (next: string) => void) => {
      const rules = rulesForColumn(col);
      const { selected, legacyDetail } = getRdOptionSelection(value, rules);
      const rule = rules.find(item => item.trigger_value === selected);
      const detailKey = rdOptionDetailKey(col.name);
      const detailValue = String((editForm.extra_fields || {})[detailKey] ?? legacyDetail);
      const setDetail = (next: string) => update({ extra_fields: { ...(editForm.extra_fields || {}), [detailKey]: next } });
      return <Box sx={{ display: 'grid', gap: 0.5 }}>
        <TextField select size="small" value={selected} onChange={event => setValue(event.target.value)} sx={{ width: '100%', ...editCellSx }} SelectProps={{ native: true }}>
          <option value="">-</option>{parseOptions(col.options).map(option => <option key={option} value={option}>{option}</option>)}
        </TextField>
        {rule && <TextField size="small" required={Boolean(rule.required)} label={rule.label} value={detailValue} placeholder={rule.placeholder || `请填写${rule.label}`} onChange={event => setDetail(event.target.value)} sx={{ width: '100%', ...editCellSx }} />}
      </Box>;
    };
    switch (col.name) {
      case 'seq_no':
      case 'status':
      case 'detection_type':
      case 'sampling_person':
      case 'sampling_time':
        return getFieldDisplay(rec, col, mobile);
      case 'user_name':
        return <TextField size="small" value={editForm.user_name || ''} onChange={e => update({ user_name: e.target.value })} sx={{ width: '100%', ...editCellSx }} />;
      case 'division_id':
        return (
          <TextField select size="small" value={editForm.division_id ?? ''} onChange={e => update({ division_id: e.target.value === '' ? '' : Number(e.target.value) })} sx={{ width: '100%', ...editCellSx }} SelectProps={{ native: true }}>
            <option value="">-</option>
            {divs.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </TextField>
        );
      case 'lab_name':
        return (
          <TextField select size="small" value={editForm.group_id ?? ''} onChange={e => update({ group_id: e.target.value === '' ? '' : Number(e.target.value) })} sx={{ width: '100%', ...editCellSx }} SelectProps={{ native: true }}>
            <option value="">-</option>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          </TextField>
        );
      case 'project_name':
        return (
          <TextField select size="small" value={editForm.project_id ?? ''} onChange={e => {
            const projectId = e.target.value === '' ? '' : Number(e.target.value);
            update({ project_id: projectId, method_id: '' });
          }} sx={{ width: '100%', ...editCellSx }} SelectProps={{ native: true }}>
            <option value="">-</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </TextField>
        );
      case 'method_name':
        return (
          <Select size="small" value={editForm.method_id ?? ''} displayEmpty onChange={e => update({ method_id: e.target.value === '' ? '' : Number(e.target.value) })} sx={{ width: '100%', minHeight: 36, borderRadius: R, fontSize: FONT.sm }}>
            <MenuItem value=""><em>-</em></MenuItem>
            {getAvailableMethods(editForm.project_id ? Number(editForm.project_id) : rec.project_id).map(m => <MenuItem key={m.id} value={m.id}>{m.name}{m.instrument_code ? ` · ${m.instrument_code}` : ''}</MenuItem>)}
          </Select>
        );
      case 'quantity':
        return <TextField type="number" size="small" value={editForm.quantity ?? 1} onChange={e => update({ quantity: rec.status === '退回待修改' ? Math.max(0, Number(e.target.value) || 0) : Math.max(1, Number(e.target.value) || 1) })} inputProps={{ min: rec.status === '退回待修改' ? 0 : 1, style: { textAlign: 'center' } }} sx={{ width: '100%', ...editCellSx }} />;
      case 'batch_no':
        return <TextField size="small" value={editForm.batch_no || ''} onChange={e => update({ batch_no: e.target.value })} sx={{ width: '100%', ...editCellSx }} />;
      case 'submitted_at':
      case 'recorded_at':
        return getFieldDisplay(rec, col, mobile);
      case 'notes':
        if (col.data_type === 'select' || col.data_type === 'select_other') {
          return renderSelectWithDetail(editForm.notes || '', next => update({ notes: next }));
        }
        return <TextField size="small" multiline minRows={1} maxRows={4} value={editForm.notes || ''} onChange={e => update({ notes: e.target.value })} sx={{ width: '100%', ...editCellSx }} />;
      default:
        const value = (editForm.extra_fields || {})[col.name] ?? '';
        const setExtra = (next: any) => update({ extra_fields: { ...(editForm.extra_fields || {}), [col.name]: next } });
        if (col.data_type === 'select' || col.data_type === 'select_other') {
          return renderSelectWithDetail(value, setExtra);
        }
        return <TextField size="small" type={col.data_type === 'number' ? 'number' : col.data_type === 'date' ? 'date' : col.data_type === 'datetime' ? 'datetime-local' : 'text'} multiline={col.data_type === 'textarea'} minRows={col.data_type === 'textarea' ? 2 : undefined} value={value} onChange={e => setExtra(e.target.value)} sx={{ width: '100%', ...editCellSx }} />;
    }
  };

  const canSampleFor = (rec: WorkRecord) => hasPermission('sample:collect') && !rec.sampled_at && (rec.status || '待取样') === '待取样';
  const samplingColumnVisible = visibleColumns.some(col => col.name === 'sampling_person');
  const samplingInSummary = false;
  const renderSampleButton = (rec: WorkRecord, mobile = false) => canSampleFor(rec) ? <Button
    variant="contained" size="small" disabled={loading || samplingId !== null}
    onClick={event => { event.preventDefault(); event.stopPropagation(); void handleSample(rec.id); }}
    sx={{ ...(mobile ? { ...mobileActionButtonSx, width: actionButtonWidth, maxWidth: '100%', minHeight: 40 } : { width: '100%', maxWidth: 82, height: 26, minHeight: 26, borderRadius: '6px', px: 0.5, py: 0, fontWeight: 500, lineHeight: 1 }), fontSize: actionFontSize, minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere', ...actionColorSx(tableStyle.spec.actionColors, 'collect', samplingId === rec.id ? 'loading' : loading || samplingId !== null ? 'disabled' : 'idle') }}
  >{samplingId === rec.id ? '取样中…' : '取样'}</Button> : null;

  const getFieldDisplay = (rec: WorkRecord, col: RdRecordColumn, mobile = false) => {
    const status = rec.status || '待取样';
    const isSampled = status === '已取样';
    const isReturned = status === '已退回' || status === '已退回已确认';
    const isReturnDraft = status === '退回待修改';
    const isVoided = status === '已作废';
    if (col.name === 'status') return renderStatus(rec);
    // v2.3.30：日期 / 时间显示格式按列配置，未配置时沿用原来的两行日期时间样式。
    const datePattern = tableStyle.spec.columns[col.name]?.dateFormat;
    const renderCompactTime = (timeInfo: { compact: string; full: string }, twoLine: boolean, prefix: string) => {
      const split = twoLine ? splitCompactRecordTime(timeInfo.compact) : null;
      return (
        <Tooltip title={timeInfo.full ? `${prefix}：${timeInfo.full}` : ''} arrow placement="top">
          <Box sx={{ mt: 0.15, fontSize: Math.max(10, auxFontSize - 1), color: 'text.secondary', lineHeight: split ? 1.15 : 1.25, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {split ? <>{split[0]}<br />{split[1]}</> : timeInfo.compact}
          </Box>
        </Tooltip>
      );
    };
    if (col.name === 'user_name' && !mobile && mergeSubmitterWithTime) {
      const timeInfo = formatCompactRecordTime(rec.recorded_at, tableStyle.spec.columns.submitted_at?.dateFormat, formatDateByPattern, true);
      const showFallbackBadge = !tableStyle.spec.table.showSeq && rec.id !== DEMO_RD_RECORD_ID && isResubmittedRecord(rec);
      return (
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ fontWeight: 600, color: 'text.primary', lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {rec.user_name || '-'}
          </Box>
          {renderCompactTime(timeInfo, submitterTimeTwoLine, '送样时间')}
          {showFallbackBadge && <Box sx={{ mt: 0.15 }}>{renderReturnEditBadge(rec)}</Box>}
          {showBusinessNo && rec.business_no && <Box sx={{ mt: 0.15, color: 'text.secondary', fontFamily: 'monospace', fontSize: Math.max(10, auxFontSize - 1), lineHeight: 1.2, overflowWrap: 'anywhere' }}>{rec.business_no}</Box>}
        </Box>
      );
    }
    if (col.name === 'submitted_at' || col.name === 'recorded_at') {
      const formatted = datePattern ? formatDateByPattern(rec.recorded_at, datePattern) : null;
      return <>
        {formatted ? <Box sx={{ whiteSpace: 'inherit', overflowWrap: 'inherit', wordBreak: 'inherit' }}>{formatted}</Box> : <DateTimeCell value={rec.recorded_at} />}
        {showBusinessNo && rec.business_no && <Box sx={{ mt: 0.25, color: 'text.secondary', fontFamily: 'monospace', fontSize: auxFontSize, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{rec.business_no}</Box>}
      </>;
    }
    if (col.name === 'sampling_time') {
      const formatted = datePattern ? formatDateByPattern(rec.sampled_at, datePattern) : null;
      return formatted ? <Box sx={{ whiteSpace: 'inherit', overflowWrap: 'inherit', wordBreak: 'inherit' }}>{formatted}</Box> : <DateTimeCell value={rec.sampled_at} />;
    }
    if (col.name === 'sampling_person') {
      const statusColumnVisible = visibleColumns.some(item => item.name === 'status');
      const returnTip = buildReturnTraceTooltip(rec);
      const samplerColWidth = columnLayouts.sampling_person?.px ?? tableStyle.spec.columns.sampling_person?.width ?? 100;
      const samplerNarrow = samplerColWidth < 92;
      const renderTraceTimeLine = (prefix: string, info: { compact: string; full: string }) => {
        const split = samplerNarrow ? splitCompactRecordTime(info.compact) : null;
        return (
          <Box sx={{ fontSize: Math.max(9.5, auxFontSize - 2), color: 'text.secondary', lineHeight: 1.15, textAlign: 'center', whiteSpace: split ? 'normal' : 'nowrap' }}>
            {split ? <>{prefix} {split[0]}<br />{split[1]}</> : `${prefix} ${info.compact}`}
          </Box>
        );
      };
      const retCompact = rec.returned_at ? formatCompactRecordTime(rec.returned_at, 'MM/dd HH:mm', formatDateByPattern, true) : null;
      const confCompact = rec.return_confirmed_at ? formatCompactRecordTime(rec.return_confirmed_at, 'MM/dd HH:mm', formatDateByPattern, true) : null;
      if (isVoided) return <Typography component="span" variant="body2" sx={{ color: '#546e7a', fontWeight: 600, fontSize: 'inherit' }}>已作废</Typography>;
      if (isReturned || isReturnDraft) {
        const label = isReturned ? '已退回' : '待修改（退回）';
        const labelColor = isReturned ? '#c62828' : '#8a5a00';
        const labelStyle = isReturned
          ? actionColorSx(tableStyle.spec.actionColors, 'return', 'completed')
          : actionColorSx(tableStyle.spec.actionColors, 'confirm', 'completed');
        const singleTimeLine = isReturnDraft && confCompact
          ? renderTraceTimeLine(samplerNarrow ? '确' : '确认', confCompact)
          : retCompact
            ? renderTraceTimeLine(samplerNarrow ? '退' : '退回', retCompact)
            : (rec.returned_by ? <Box sx={{ fontSize: Math.max(9.5, auxFontSize - 2), color: 'text.secondary', lineHeight: 1.15, textAlign: 'center', overflowWrap: 'anywhere' }}>退回 {rec.returned_by}</Box> : null);
        return (
          <Box sx={{ minWidth: 0, width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
            <Typography component="span" variant="body2" sx={{ display: 'block', color: labelColor, fontWeight: 600, fontSize: 'inherit', lineHeight: 1.3, ...labelStyle }}>{label}</Typography>
            {!mobile && !statusColumnVisible && singleTimeLine && (
              <Tooltip title={returnTip || undefined} arrow placement="top">
                <Box sx={{ mt: 0.15, width: '100%' }}>{singleTimeLine}</Box>
              </Tooltip>
            )}
          </Box>
        );
      }
      if (isSampled) {
        if (!mobile && mergeSamplerWithTime) {
          const timeInfo = formatCompactRecordTime(rec.sampled_at, tableStyle.spec.columns.sampling_time?.dateFormat, formatDateByPattern, true);
          return (
            <Box sx={{ minWidth: 0, width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
              <Typography component="span" variant="body2" sx={{ display: 'block', color: '#2e7d32', fontWeight: 600, fontSize: 'inherit', lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%', ...actionColorSx(tableStyle.spec.actionColors, 'collect', 'completed') }}>
                {rec.sampler || '已取样'}
              </Typography>
              {rec.sampled_at && renderCompactTime(timeInfo, samplerTimeTwoLine, '取样时间')}
            </Box>
          );
        }
        return (
          <Box sx={{ minWidth: 0, width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
            <Typography component="span" variant="body2" sx={{ display: 'block', color: '#2e7d32', fontWeight: 600, fontSize: 'inherit', ...actionColorSx(tableStyle.spec.actionColors, 'collect', 'completed') }}>{rec.sampler || '已取样'}</Typography>
          </Box>
        );
      }
      const btn = renderSampleButton(rec, mobile);
      return (
        <Box sx={{ minWidth: 0, width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
          {btn || <Typography component="span" variant="body2" sx={{ color: '#757575', fontSize: 'inherit' }}>待取样</Typography>}
        </Box>
      );
    }
    return getFieldValue(rec, col.name, divs, groups, col);
  };

  const summaryColumns = [
    ...visibleColumns.filter(col => col.name !== 'seq_no').map(col => ({ key: col.name, label: col.label })),
    ...(showBusinessNo && !hiddenColumns.includes('business_no') ? [{ key: 'business_no', label: '业务编号' }] : []),
    ...(!hiddenColumns.includes('_action') ? [{ key: 'workload_progress', label: '工作量' }] : []),
  ];
  const stripBorderSx = (sx: Record<string, any>) => {
    const clean = (obj: Record<string, any>) => {
      const { border: _b, borderColor: _bc, borderWidth: _bw, borderStyle: _bs, ...rest } = obj || {};
      return rest;
    };
    const next = clean(sx);
    if (next['&:hover'] && typeof next['&:hover'] === 'object') next['&:hover'] = clean(next['&:hover']);
    if (next['&.Mui-disabled, &:disabled'] && typeof next['&.Mui-disabled, &:disabled'] === 'object') {
      next['&.Mui-disabled, &:disabled'] = clean(next['&.Mui-disabled, &:disabled']);
    }
    return next;
  };
  const summaryFields = (rec: WorkRecord, rowIndex: number) => summaryColumns.flatMap(({ key, label }) => {
    const col = visibleColumns.find(item => item.name === key);
    const displayLabel = resolveRecordHeaderLabel(label, tableStyle.spec.headerColumns[key]);
    if (key === 'sampling_person' && col && canSampleFor(rec)) return [];
    let raw = key === 'business_no' ? rec.business_no
      : key === 'workload_progress' ? (rec.sampled_at || (rec.recorded_quantity ?? 0) > 0 ? `${workloadLabel(rec) === '录入工作量' ? '未录入' : workloadLabel(rec)}${workloadRecorderLabel(rec) ? ` · ${workloadRecorderLabel(rec)}` : ''}` : '')
      : key === 'recorded_at' ? rec.recorded_at : getFieldValue(rec, key, divs, groups, col);
    if (!tableStyle.spec.card.summaryFields && key === 'submitted_at' && rec.sampled_at && visibleColumns.some(item => item.name === 'sampling_time')) return [];
    if (key === 'workload_progress' && !visibleColumns.some(item => item.name === 'quantity') && (rec.recorded_quantity ?? 0) > 0 && !rec.workload_recorded) raw = '部分录入';
    if (raw == null || ['', '-', '—'].includes(String(raw).trim())) return [];
    if (key === 'status') {
      raw = raw === '已退回' ? '已退回' : raw === '已退回已确认' ? '已退回已确认' : raw === '退回待修改' ? '待修改（退回）' : raw;
      const isResubmitted = isResubmittedRecord(rec);
      if (isResubmitted) {
        return [{
          key,
          label: displayLabel,
          value: (
            <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, flexWrap: 'wrap' }}>
              <Box component="span" sx={{ ...stripBorderSx(tableStyle.resolver.visualSx(key, String(rec.id), rowIndex)), ...stripBorderSx(actionColorSx(tableStyle.spec.actionColors, 'collect', rec.status === '已取样' ? 'completed' : 'idle')) }}>{raw}</Box>
              <Chip size="small" label="退回修改" sx={{ height: 18, fontSize: 10, fontWeight: 600, bgcolor: '#fff3e0', color: '#e65100', border: '1px solid #ffcc80', borderRadius: R, '& .MuiChip-label': { px: 0.45 } }} />
            </Box>
          ),
        }];
      }
    }
    const isDateLike = Boolean(tableStyle.spec.columns[key]?.dateFormat || ['date', 'datetime'].includes(col?.data_type || '') || ['submitted_at', 'recorded_at', 'sampling_time'].includes(key));
    if (isDateLike) {
      const pattern = tableStyle.spec.columns[key]?.dateFormat;
      raw = pattern ? (formatDateByPattern(String(raw), pattern) || String(raw)) : String(raw).replace('T', ' ').slice(0, 16);
    }
    const stateColor = key === 'sampling_person' && rec.status === '已取样' ? actionColorSx(tableStyle.spec.actionColors, 'collect', 'completed')
      : key === 'workload_progress' ? actionColorSx(tableStyle.spec.actionColors, 'workload', rec.workload_recorded ? 'completed' : (rec.recorded_quantity || 0) > 0 ? 'partial' : 'idle')
      : key === 'status' && rec.status === '已取样' ? actionColorSx(tableStyle.spec.actionColors, 'collect', 'completed')
      : key === 'status' && (rec.status || '待取样') === '待取样' ? actionColorSx(tableStyle.spec.actionColors, 'collect', 'idle')
      : key === 'status' && rec.status === '已退回' ? actionColorSx(tableStyle.spec.actionColors, 'return', 'completed')
      : key === 'status' && ['已退回已确认', '退回待修改'].includes(rec.status || '') ? actionColorSx(tableStyle.spec.actionColors, 'confirm', 'completed') : {};
    return [{
      key,
      label: displayLabel,
      fullWidth: key === 'notes' || Boolean(col && /备注|注意事项/.test(col.label)),
      value: <Box component="span" sx={{ ...stripBorderSx(tableStyle.resolver.visualSx(key, String(rec.id), rowIndex)), ...stripBorderSx(stateColor), whiteSpace: isDateLike ? 'nowrap' : 'normal', overflowWrap: 'anywhere', wordBreak: isDateLike ? 'normal' : 'break-word' }}>{raw}</Box>,
    }];
  });
  const renderActions = (rec: WorkRecord, mobile = false) => {
    const isEditing = editingId === rec.id;
                const isCreator = user?.is_admin || rec.created_by_user_id === user?.id;
                const isActualSender = user?.is_admin || rec.subject_user_id === user?.id;
                const isRelatedSender = isCreator || isActualSender;
                const canReturn = hasPermission('sample:return') && !rec.sampled_at && rec.status !== '已取样' && rec.status !== '已退回' && rec.status !== '已退回已确认' && rec.status !== '退回待修改' && rec.status !== '已作废';
                const canWithdrawSample = canWithdrawSampleFor(rec);
                const canSample = (!samplingColumnVisible || mobile) && canSampleFor(rec);
                const canRecordSampleWorkload = hasPermission('sample:record-workload') && rec.status === '已取样';
                const canDelegateReturn = hasPermission('records:rd:return-delegate');
                const canConfirm = rec.status === '已退回' && (canDelegateReturn || (isRelatedSender && hasPermission('records:rd:return-confirm')));
                const canEdit = !rec.sampled_at && rec.status !== '已取样' && rec.status !== '已退回' && rec.status !== '已退回已确认' && rec.status !== '已作废'
                  && ((isCreator && hasPermission('records:rd:edit-created')) || (isActualSender && hasPermission('records:rd:edit-subject')) || (rec.status === '退回待修改' && canDelegateReturn));
                const canVoid = (rec.status === '已退回' || rec.status === '退回待修改')
                  && (Boolean(user?.is_admin) || canDelegateReturn || (isRelatedSender && (hasPermission('records:rd:return-confirm') || hasPermission('records:rd:edit-created') || hasPermission('records:rd:edit-subject'))));
    const recorderText = workloadRecorderLabel(rec);
    const rawItems = sortActionItems([
      ...(rec.workload_recorded ? [{ key: 'workload', tier: 'primary' as const, state: 'completed' as const, tone: 'success' as const, label: '已录入', subLabel: recorderText || undefined, onClick: () => void openWorkloadDetail(rec) }] : []),
      ...(canSample ? [{ key: 'collect', tier: 'primary' as const, state: samplingId === rec.id ? 'loading' as const : loading || samplingId !== null ? 'disabled' as const : 'idle' as const, tone: 'primary' as const, label: samplingId === rec.id ? '取样中…' : '取样', disabledReason: loading ? '正在加载记录' : samplingId !== null ? '正在提交取样' : undefined, onClick: () => void handleSample(rec.id) }] : []),
      ...(canReturn ? [{ key: 'return', tier: 'secondary' as const, tone: 'error' as const, label: '退回送样', onClick: () => { setReturningRecord(rec); setReturnReason(''); } }] : []),
      ...(canWithdrawSample ? [{ key: 'withdraw', tier: 'secondary' as const, tone: 'warning' as const, label: '撤回取样', onClick: () => { setWithdrawingRecord(rec); setWithdrawReason(''); } }] : []),
      ...(canRecordSampleWorkload && !rec.workload_recorded ? [{ key: 'workload', tier: 'primary' as const, state: sampleSubmitting && sampleWorkloadPreview?.source_record_id === rec.id ? 'loading' as const : sampleSubmitting ? 'disabled' as const : (rec.recorded_quantity || 0) > 0 ? 'partial' as const : 'idle' as const, tone: 'primary' as const, label: sampleSubmitting && sampleWorkloadPreview?.source_record_id === rec.id ? '录入中…' : (rec.recorded_quantity || 0) > 0 ? '继续录入' : '录入工作量', subLabel: !(sampleSubmitting && sampleWorkloadPreview?.source_record_id === rec.id) && (rec.recorded_quantity || 0) > 0 ? `${rec.recorded_quantity}/${rec.quantity}` : undefined, disabledReason: sampleSubmitting ? '正在录入工作量' : undefined, onClick: () => void openSampleWorkload(rec.id) }] : []),
      ...(canConfirm ? [{ key: 'confirm', tier: 'primary' as const, label: '确认退回并修改', onClick: () => setConfirmingReturnRecord(rec) }] : []),
      ...(canEdit ? [{ key: 'edit', tier: 'secondary' as const, label: '编辑', onClick: () => startEdit(rec) }] : []),
      ...(canVoid ? [{ key: 'void', tier: 'secondary' as const, tone: 'error' as const, label: '作废', onClick: () => setVoidingRecord(rec) }] : []),
    ], actionConfig.button_order);
    const orderedItems = tableStyle.spec.table.actionDisplay === 'full'
      ? rawItems
      : [
          ...rawItems.filter(item => item.tier === 'primary'),
          ...rawItems.filter(item => item.tier !== 'primary'),
        ];
    const hasAnyAction = isEditing
      || rawItems.length > 0
      || rec.id === DEMO_RD_RECORD_ID
      || (!rec.workload_recorded && (rec.recorded_quantity || 0) > 0);
    if (mobile && !hasAnyAction) return null;
    const actions = (isEditing ? (
                        <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                          <Button size="small" color="success" disabled={saving} onClick={() => handleSave(rec)} sx={actionColorSx(tableStyle.spec.actionColors, 'save', saving ? 'loading' : 'idle')}>{saving ? '保存中…' : '保存'}</Button>
                          <Button size="small" disabled={saving} onClick={cancelEdit} sx={actionColorSx(tableStyle.spec.actionColors, 'cancel', saving ? 'disabled' : 'idle')}>取消</Button>
                        </Box>
                      ) : (
                        <RowActionsMenu
                          actionColors={tableStyle.spec.actionColors}
                          fontSize={actionFontSize}
                          keepDisabledInline
                          vertical={!mobile}
                          actionDisplay={tableStyle.spec.table.actionDisplay}
                          collapsed={mobile ? tableStyle.spec.table.actionDisplay === 'collapsed' : actionLayout.collapsed}
                          maxInline={mobile ? (tableStyle.spec.table.actionDisplay === 'full' ? 10 : 1) : actionLayout.tier === 'text' ? 10 : 1}
                          items={orderedItems}
                        />
                      ));
    return <Box sx={{ minWidth: 0, width: '100%', ...(mobile ? { display: 'flex', flexWrap: 'wrap', alignItems: 'stretch', gap: 0.75 } : {}), '& > .MuiBox-root': mobile ? { display: 'flex', flexWrap: 'wrap', alignItems: 'stretch', gap: 0.75, width: '100%' } : { display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 0.4, width: '100%' }, '& .MuiButton-root': { ...(mobile ? mobileActionButtonSx : {}), flex: mobile ? '1 1 0' : 'none', fontSize: mobile ? actionFontSize : (actionsWidth < 80 ? Math.min(actionFontSize, 11) : actionFontSize), fontWeight: 500, width: mobile ? 'auto' : '100%', maxWidth: '100%', minWidth: mobile ? 72 : 0, height: mobile ? undefined : 'auto', minHeight: mobile ? 36 : 24, px: mobile ? 1 : 0.25, py: mobile ? 0.5 : 0.2, borderRadius: mobile ? '6px' : '4px', lineHeight: mobile ? 1.25 : 1.15, justifyContent: 'center', textAlign: 'center', whiteSpace: 'normal', wordBreak: 'keep-all', overflowWrap: 'anywhere', overflow: 'hidden', boxSizing: 'border-box' } }}>
      {actions}
      {rec.id === DEMO_RD_RECORD_ID && !isEditing && (
        <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mt: 0.5 }}>
          {canSimulateDemoReturn && (rec.status || '待取样') === '待取样' && (
            <Button size="small" variant="outlined" color="secondary" onClick={event => { event.stopPropagation(); simulateDemoReturned(); }}>模拟被退回</Button>
          )}
          {((rec.status || '待取样') !== '待取样' || Boolean(rec.workload_recorded)) && (
            <Button size="small" variant="text" color="inherit" onClick={event => { event.stopPropagation(); resetDemoRecord(); }}>重置示例</Button>
          )}
        </Box>
      )}
      {!rec.workload_recorded && (rec.recorded_quantity || 0) > 0 && (
        <Button size="small" title={recorderText ? `部分录入 ${rec.recorded_quantity}/${rec.quantity} · ${recorderText}` : undefined} onClick={() => void openWorkloadDetail(rec)} sx={{ mt: 0.5, color: 'text.secondary', fontSize: auxFontSize, ...actionColorSx(tableStyle.spec.actionColors, 'workload', 'partial') }}>
          <Box component="span" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.15, minWidth: 0, maxWidth: '100%' }}>
            <Box component="span" sx={{ whiteSpace: 'nowrap' }}>部分录入 {rec.recorded_quantity}/{rec.quantity}</Box>
            {recorderText && <Box component="span" sx={{ fontSize: '0.9em', opacity: 0.9, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{recorderText}</Box>}
          </Box>
        </Button>
      )}
    </Box>;
  };

  return (
    <Box sx={{ '& .rd-aux, & .MuiTypography-caption': { fontSize: auxFontSize } }}>
      {!hideHeading && <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1, flexWrap: 'wrap' }}>
        <IconButton size="small" className="labflow-back-button" aria-label="返回上一页" onClick={() => navigate(-1)}>
          <ArrowBackIcon fontSize="small" />
        </IconButton>
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap', minWidth: 0 }}>
          <Typography variant="h5" fontWeight={700} sx={{ fontSize: { xs: 18, sm: 20 } }}>研发送样记录</Typography>
          {user?.is_admin && <>
            <Typography variant="caption" color="text.secondary" sx={{ display: cardLayout ? 'none' : 'inline' }}>右键对应列可编辑全局设置</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: cardLayout ? 'inline' : 'none' }}>点击字段设置图标可编辑全局配置</Typography>
          </>}
        </Box>
      </Box>}

      {hasNotificationRecord && <Alert severity="info" sx={{ mb: 1.5 }} action={<Button color="inherit" size="small" onClick={() => { const next = new URLSearchParams(searchParams); next.delete('record_id'); setSearchParams(next, { replace: true }); }}>查看普通列表</Button>}>通知关联记录{notificationRecordId ? ` #${notificationRecordId}` : ''}</Alert>}
      {!hasNotificationRecord && <Paper variant="outlined" sx={{ p: { xs: 0.85, sm: 1 }, mb: 1, borderRadius: '10px', bgcolor: '#fafbfd', borderColor: '#e5e9f0' }}>
        <Box data-tour="rec-filters" role="group" aria-label="送样记录筛选" sx={{ display: 'flex', flexWrap: 'wrap', gap: cardLayout ? 0.6 : 0.75, alignItems: 'center', minWidth: 0, mb: 0 }}>
          {analysisGroupId !== undefined ? (
            <Chip size="small" variant="outlined" color="primary" label={`固定实验室：${groups.find(group => group.id === analysisGroupId)?.name || '当前实验室'}`} sx={{ borderRadius: '6px', maxWidth: '100%' }} />
          ) : (
            <TextField
              select
              size="small"
              label={cardLayout ? '实验室' : '实验室筛选'}
              value={groupFilter}
              onChange={event => setGroupFilter(Number(event.target.value))}
              sx={{
                width: cardLayout ? 'auto' : 156,
                flex: cardLayout ? '1 1 118px' : '0 0 auto',
                minWidth: 0,
                maxWidth: '100%',
                bgcolor: '#fff',
                '& .MuiInputBase-root': { height: cardLayout ? 34 : 30, fontSize: 12, borderRadius: '6px' },
                '& .MuiInputLabel-root': { fontSize: 12 },
              }}
            >
              <MenuItem value={0}>全部可见实验室</MenuItem>
              {groups.map(group => <MenuItem key={group.id} value={group.id}>{group.name}</MenuItem>)}
            </TextField>
          )}
          {cardLayout ? (
            <TextField
              select
              size="small"
              label="时间范围"
              value={datePreset === 'week' ? 'this-week' : datePreset}
              onChange={event => {
                const value = event.target.value as RecordDatePreset | 'custom';
                if (value === 'custom') {
                  setFilterField('submitted_at');
                  return;
                }
                const range = recordDatePreset(value, beijingRecordToday());
                setStartDate(range.start);
                setEndDate(range.end);
                setDatePreset(value);
              }}
              sx={{
                flex: '1 1 100px',
                minWidth: 0,
                maxWidth: '100%',
                bgcolor: '#fff',
                '& .MuiInputBase-root': { height: 34, fontSize: 12, borderRadius: '6px' },
                '& .MuiInputLabel-root': { fontSize: 12 },
              }}
            >
              <MenuItem value="recent-30">近30天</MenuItem>
              <MenuItem value="this-week">本周</MenuItem>
              <MenuItem value="last-week">上周</MenuItem>
              <MenuItem value="recent">近7天</MenuItem>
              <MenuItem value="all">全部历史</MenuItem>
              <MenuItem value="custom">自定义时间</MenuItem>
            </TextField>
          ) : (
            <Box role="group" aria-label="时间范围" sx={{ display: 'inline-flex', alignItems: 'center', bgcolor: '#eef1f6', p: '2px', borderRadius: '6px', gap: '2px', flexWrap: 'wrap' }}>
              {([['recent-30', '近30天'], ['this-week', '本周'], ['last-week', '上周'], ['recent', '近7天'], ['all', '全部历史']] as const).map(([value, label]) => {
                const active = datePreset === value;
                return (
                  <Button
                    key={value}
                    size="small"
                    aria-pressed={active}
                    onClick={() => { const range = recordDatePreset(value, beijingRecordToday()); setStartDate(range.start); setEndDate(range.end); setDatePreset(value); }}
                    sx={{
                      height: 26, minHeight: 26, minWidth: 0, px: 1, fontSize: 12, fontWeight: active ? 600 : 500, borderRadius: '4px',
                      bgcolor: active ? '#fff' : 'transparent',
                      color: active ? 'primary.main' : '#475569',
                      boxShadow: active ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
                      '&:hover': { bgcolor: active ? '#fff' : 'rgba(255,255,255,0.6)' },
                    }}
                  >
                    {label}
                  </Button>
                );
              })}
              <Button
                size="small"
                aria-pressed={datePreset === 'custom'}
                onClick={() => setFilterField('submitted_at')}
                sx={{
                  height: 26, minHeight: 26, minWidth: 0, px: 1, fontSize: 12, fontWeight: datePreset === 'custom' ? 600 : 500, borderRadius: '4px',
                  bgcolor: datePreset === 'custom' ? '#fff' : 'transparent',
                  color: datePreset === 'custom' ? 'primary.main' : '#475569',
                  boxShadow: datePreset === 'custom' ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
                  '&:hover': { bgcolor: datePreset === 'custom' ? '#fff' : 'rgba(255,255,255,0.6)' },
                }}
              >
                自定义时间
              </Button>
            </Box>
          )}
          {cardLayout && (
            <Button
              size="small"
              variant="outlined"
              onClick={() => setFilterField('_action')}
              sx={{ height: 34, minHeight: 34, px: 1, fontSize: 12, borderRadius: '6px', borderColor: '#d0d7e2', bgcolor: '#fff', flexShrink: 0 }}
            >
              按列筛选
            </Button>
          )}
          {['this-week', 'last-week', 'week'].includes(datePreset) && startDate && <>
            <Button size="small" aria-label="查看前一周" onClick={() => { const range = shiftRecordWeek(startDate, -1); setStartDate(range.start); setEndDate(range.end); setDatePreset('week'); }} sx={{ minWidth: 0, px: 0.75, height: cardLayout ? 32 : 26, fontSize: 12 }}>← 前一周</Button>
            <Button size="small" aria-label="查看后一周" onClick={() => { const range = shiftRecordWeek(startDate, 1); setStartDate(range.start); setEndDate(range.end); setDatePreset('week'); }} sx={{ minWidth: 0, px: 0.75, height: cardLayout ? 32 : 26, fontSize: 12 }}>后一周 →</Button>
          </>}
          <ActiveFilterChips compact inline items={activeFilterItems} onRemove={key => {
            if (key === 'time') applyTimeRange('', '');
            else if (key === 'group') setGroupFilter(0);
            else if (key === 'operations') setOperationFilters([]);
            else if (key === 'recorders') setRecorderFilters([]);
            else if (key === 'sort') handleApplySort('submitted_at', 'desc');
            else setColumnFilters(current => { const next = { ...current }; delete next[key.slice(4)]; return next; });
          }} onClearAll={clearFilters} matched={total} total={total} scopeHint="全部授权记录" />
          <Typography variant="caption" color="text.secondary" aria-live="polite" sx={{ ml: 'auto', minWidth: 0, fontSize: cardLayout ? 11.5 : 12, whiteSpace: 'nowrap' }}>{loading ? '加载中…' : `共 ${total} 条`}</Typography>
        </Box>
      </Paper>}

      {loading && <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}><CircularProgress size={28} /></Box>}
      {loadError ? <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void loadRecords(page)}>重试</Button>}>{loadError}</Alert> : (
        <>
        <Menu open={Boolean(columnMenu)} onClose={() => setColumnMenu(null)}
          anchorReference="anchorPosition"
          anchorPosition={columnMenu ? { left: columnMenu.left, top: columnMenu.top } : undefined}>
          <MenuItem onClick={() => {
            if (!columnMenu) return;
            navigate(`/manage/forms?column=${encodeURIComponent(columnMenu.key)}`);
            setColumnMenu(null);
          }}>{columnMenu?.key === '_action' ? '打开操作列配置（应用所有用户）' : `编辑“${columnMenu?.label}”列（应用所有用户）`}</MenuItem>
        </Menu>
        <BulkActionsBar count={selectedIds.length} onClear={() => setSelectedIds([])} clearButtonSx={actionColorSx(tableStyle.spec.actionColors, 'cancel')}>
          <Button
            size="small"
            variant="contained"
            color="warning"
            disabled={batchRunning || withdrawableSelected.length === 0}
            onClick={() => setBatchWithdrawOpen(true)}
            sx={{ borderRadius: R, ...actionColorSx(tableStyle.spec.actionColors, 'withdraw', batchRunning ? 'loading' : withdrawableSelected.length === 0 ? 'disabled' : 'idle') }}
          >
            批量撤回取样（{withdrawableSelected.length} 条可撤回）
          </Button>
        </BulkActionsBar>
        <Box data-tour="rec-table-area" sx={{ mb: 0.75 }}>
          <TableStyleBar
            api={tableStyle}
            columns={[{ key: '_action', label: '操作' }, ...displayColumns.map(col => ({ key: col.name, label: col.label }))]}
            rows={styleRowOptions}
            hasCheckbox
            hasSeq={displayColumns.some(col => col.name === 'seq_no')}
            dateColumns={['submitted_at', 'recorded_at', 'sampling_time']}
            cardLayout={cardLayout}
            summaryDefaultRows={RD_SUMMARY_ROWS}
            summaryColumns={summaryColumns}
            hasActionStyle
            actionColorKeys={['collect', 'workload', 'edit', 'return', 'withdraw', 'confirm', 'save', 'cancel', 'more']}
          />
        </Box>
        {!hideHeading && demoActive && demoRecord && (
          <Alert
            severity="info"
            sx={{ mb: 1, py: 0.25, borderRadius: R }}
            action={
              <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>
                {canSimulateDemoReturn && (
                  <Button color="inherit" size="small" onClick={simulateDemoReturned}>模拟被退回</Button>
                )}
                <Button color="inherit" size="small" onClick={resetDemoRecord}>重置示例</Button>
              </Box>
            }
          >
            向导模拟中：表格第 1 行「示例」与真实记录及弹窗完全一致，所有操作仅在浏览器内存模拟，<strong>不会写入数据库</strong>（退出向导后自动消失）。
          </Alert>
        )}
        {/* v2.3.35：表格显隐必须跟随卡片/表格判定，不能再按 lg 断点判断。
            否则「强制表格 / 桌面设备 + 视口小于 1200px」时卡片不渲染、表格又被断点隐藏，整页空白。 */}
        {!cardLayout && <TableContainer ref={tableBoxRef} component={Paper} variant="outlined" className="rd-record-table" sx={{ borderRadius: '10px', boxShadow: 'none', maxHeight: demoActive ? 'none' : '72vh', overflowX: 'hidden', overflowY: demoActive ? 'visible' : 'auto' }}>
          <Table size="small" stickyHeader={!demoActive} sx={{
            ...adaptiveTableSx,
            ...(demoActive ? {} : stickyHeaderSx),
            ...(compactTableScale < 1 ? { width: 960, minWidth: 960, zoom: compactTableScale } : { width: '100%', minWidth: 0 }),
            tableLayout: 'fixed',
            ...tableStyle.tableSx,
          }}>
            <colgroup>
              {desktopPhysicalColumnKeys.map(key => <col key={key} style={{ width: columnLayouts[key]?.percent || `${columnLayouts[key]?.px || 0}px` }} />)}
            </colgroup>
            <TableHead>
              <TableRow>
                {showCheckbox && (
                <TableCell padding="checkbox" sx={{ ...cellWidthSx('_select'), px: 0.5, py: 0.5, textAlign: 'center', fontWeight: 700 }}>
                  <Checkbox
                    size="small"
                    checked={filteredRecords.length > 0 && filteredRecords.every(rec => selectedIds.includes(rec.id))}
                    indeterminate={filteredRecords.some(rec => selectedIds.includes(rec.id)) && !filteredRecords.every(rec => selectedIds.includes(rec.id))}
                    onChange={event => {
                      const ids = filteredRecords.map(rec => rec.id);
                      setSelectedIds(prev => event.target.checked
                        ? Array.from(new Set([...prev, ...ids]))
                        : prev.filter(id => !ids.includes(id)));
                    }}
                    inputProps={{ 'aria-label': '选择本页全部记录' }}
                  />
                </TableCell>
                )}
                {desktopPhysicalColumnKeys.filter(key => key !== '_select').map(key => {
                  if (key === '_action') return <TableCell key={key} onContextMenu={event => openColumnMenu(event, key, '操作')} sx={{ position: 'relative', fontWeight: 700, fontSize: FONT.sm, verticalAlign: 'middle', ...tableStyle.resolver.headerSx(key), ...cellWidthSx(key), px: 0.5, py: 0.75, '&:hover .record-header-filter-btn': { opacity: 1 } }}>
                    <ColumnResizeHandle currentWidth={columnLayouts[key]?.px || 96} onResize={width => tableStyle.setColumnWidth(key, width)} onReset={() => tableStyle.setColumnWidth(key, undefined)} />
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.25, minWidth: 0 }}>
                      <Box component="span" sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', ...tableStyle.resolver.headerFlowSx(key) }}>操作</Box>
                      {renderHeaderFilterIcon(key, '操作')}
                    </Box>
                  </TableCell>;
                  const col = visibleColumns.find(item => item.name === key)!;
                  const shortLabel = resolveRecordHeaderLabel(col.label, tableStyle.spec.headerColumns[col.name]);
                  const isSorted = recordSort.field === col.name || (col.name === 'seq_no' && recordSort.field === 'submitted_at');
                  return <TableCell key={col.name} title={col.label} onContextMenu={event => openColumnMenu(event, col.name, col.label)} data-header-display-mode={col.header_display_mode === 'wrap' ? 'wrap' : 'single'} sx={{
                    position: 'relative',
                    fontWeight: 700,
                    fontSize: FONT.sm,
                    lineHeight: 1.25,
                    verticalAlign: 'middle',
                    ...cellWidthSx(col.name),
                    textAlign: col.name === 'seq_no' ? 'center' : 'left',
                    overflow: 'hidden',
                    wordBreak: 'normal',
                    px: 0.5,
                    py: 0.75,
                    '&:hover .record-header-filter-btn': { opacity: 1 },
                    ...tableStyle.resolver.headerSx(col.name),
                  }}>
                    {/* v2.3.30：恢复拖动调整列宽，拖完写入个人视图，与「表格样式 → 列宽」互通。 */}
                    <ColumnResizeHandle
                      currentWidth={columnLayouts[col.name]?.px || 96}
                      onResize={width => tableStyle.setColumnWidth(col.name, width)}
                      onReset={() => tableStyle.setColumnWidth(col.name, undefined)}
                    />
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: col.name === 'seq_no' ? 'center' : 'space-between', gap: 0.25, minWidth: 0 }}>
                      <Tooltip title={isSorted ? `${col.label}（当前${recordSort.direction === 'asc' ? '升序' : '降序'}，点击右侧漏斗调整）` : col.label} arrow enterDelay={300} placement="top">
                        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25, minWidth: 0, flex: '0 1 auto', maxWidth: '100%' }}>
                          <Box component="span" sx={{
                            flex: '0 1 auto',
                            minWidth: 0,
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                            wordBreak: 'keep-all',
                            overflowWrap: 'break-word',
                            lineHeight: 1.25,
                            ...tableStyle.resolver.headerFlowSx(col.name),
                          }}>{shortLabel}</Box>
                        </Box>
                      </Tooltip>
                      {renderHeaderFilterIcon(col.name, col.label)}
                    </Box>
                  </TableCell>;
                })}
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredRecords.length === 0 && !(demoActive && demoRecord) && (
                <TableRow><TableCell colSpan={desktopTableColumnCount} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                  {loading ? '正在加载记录' : activeFilterItems.length ? '当前筛选条件下没有匹配记录' : '暂无记录'}
                </TableCell></TableRow>
              )}
              {(demoActive && demoRecord ? [demoRecord, ...filteredRecords] : filteredRecords).map((rec, idx) => {
                const isDemo = rec.id === DEMO_RD_RECORD_ID;
                const isEditing = editingId === rec.id;
                const isResubmitted = !isDemo && isResubmittedRecord(rec);
                const firstDataKey = desktopPhysicalColumnKeys.find(k => k !== '_select');
                return (
                  <TableRow
                    key={rec.id}
                    data-tour={isDemo ? 'rec-demo-row' : undefined}
                    hover
                    selected={!isDemo && selectedIds.includes(rec.id)}
                    sx={{
                      '&:last-child td': { borderBottom: 0 },
                      verticalAlign: 'top',
                      bgcolor: isDemo ? 'rgba(25, 118, 210, 0.06)' : isResubmitted ? '#fffbf5' : undefined,
                      boxShadow: isDemo ? 'inset 3px 0 0 #1976d2' : undefined,
                      '& > td': { minHeight: `${tableConfig.row_height}px` },
                    }}
                  >
                    {showCheckbox && (
                    <TableCell padding="checkbox" sx={{ ...cellWidthSx('_select'), px: 0.5, textAlign: 'center', height: tableConfig.row_height, ...(isResubmitted ? { boxShadow: 'inset 3px 0 0 #ed6c02' } : {}) }}>
                      <Checkbox
                        size="small"
                        disabled={isDemo}
                        checked={!isDemo && selectedIds.includes(rec.id)}
                        onChange={event => {
                          if (isDemo) return;
                          setSelectedIds(prev => event.target.checked
                            ? [...prev, rec.id]
                            : prev.filter(id => id !== rec.id));
                        }}
                        inputProps={{ 'aria-label': isDemo ? '示例记录不参与批量选择' : `选择第 ${rec.sequence_no || rec.id} 条记录` }}
                      />
                    </TableCell>
                    )}
                    {desktopPhysicalColumnKeys.filter(key => key !== '_select').map(key => {
                      const stripeSx = !showCheckbox && isResubmitted && key === firstDataKey ? { boxShadow: 'inset 3px 0 0 #ed6c02' } : {};
                      if (key === '_action') return <TableCell key={key} onContextMenu={event => openColumnMenu(event, key, '操作')} sx={[recordCellSx, tableStyle.resolver.cellSx(key, String(rec.id), idx), cellWidthSx(key), { px: 0.25 }, stripeSx]}>{renderActions(rec)}</TableCell>;
                      const col = visibleColumns.find(item => item.name === key)!;
                      const layout = columnLayouts[col.name];
                      const wrap = Boolean(layout && shouldWrapColumn(col.label, col.data_type, layout.px, col.display_mode || 'single'));
                      const value = col.name === 'seq_no'
                        ? (isDemo
                          ? <Chip size="small" color="info" label="示例" sx={{ height: 20, fontSize: 11, fontWeight: 700, borderRadius: R }} />
                          : (
                            <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.2, lineHeight: 1.15 }}>
                              <Tooltip title={rec.business_no ? `业务编号：${rec.business_no}` : ''} arrow placement="top">
                                <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums' }}>{rec.display_seq || rec.sequence_no || 0}</Box>
                              </Tooltip>
                              {isResubmitted && renderReturnEditBadge(rec)}
                            </Box>
                          ))
                        : (isEditing ? renderEditCell(rec, col) : getFieldDisplay(rec, col));
                      const styleSx = tableStyle.resolver.cellSx(col.name, String(rec.id), idx);
                      const flowSx = tableStyle.resolver.flowSx(col.name, String(rec.id), idx);
                      return (
                        <TableCell key={col.name} onContextMenu={event => openColumnMenu(event, col.name, col.label)} sx={[
                          recordCellSx,
                          cellWidthSx(col.name),
                          { textAlign: col.name === 'seq_no' ? 'center' : 'left' },
                          col.name === 'seq_no' || col.name === 'status'
                            ? { whiteSpace: 'nowrap' }
                            : { whiteSpace: 'nowrap' },
                          styleSx,
                          stripeSx,
                        ]}>
                          <Box sx={[
                            (col.name === 'sampling_person' || col.name === 'seq_no' || col.name === 'status' || (col.name === 'user_name' && mergeSubmitterWithTime))
                              ? {
                                  minWidth: 0,
                                  maxWidth: '100%',
                                  overflow: 'hidden',
                                  whiteSpace: 'normal',
                                  overflowWrap: 'anywhere',
                                  wordBreak: 'normal',
                                }
                              : wrap ? cellWrapSx(col) : {
                                  minWidth: 0,
                                  maxWidth: '100%',
                                  overflow: 'hidden',
                                  whiteSpace: 'nowrap',
                                  overflowWrap: 'normal',
                                  wordBreak: 'normal',
                                  textOverflow: 'ellipsis',
                                },
                            flowSx,
                          ]}>
                            {value}
                          </Box>
                        </TableCell>
                      );
                    })}

                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

        </TableContainer>}
        {cardLayout && (
        <Box sx={{ display: 'grid', gap: 1, minWidth: 0 }}>
          {showCheckbox && (
            <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', alignItems: 'center' }}>
              <Checkbox checked={filteredRecords.length > 0 && filteredRecords.every(rec => selectedIds.includes(rec.id))}
                onChange={event => setSelectedIds(event.target.checked ? filteredRecords.map(rec => rec.id) : [])} inputProps={{ 'aria-label': '选择本页全部记录' }} />
              <Typography variant="caption" color="text.secondary">全选本页</Typography>
            </Box>
          )}
          {!loading && filteredRecords.length === 0 && !(demoActive && demoRecord) && <Typography color="text.secondary">{activeFilterItems.length ? '当前筛选条件下没有匹配记录' : '暂无记录'}</Typography>}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: 1, alignItems: 'start', minWidth: 0 }}>
          {(demoActive && demoRecord ? [demoRecord, ...filteredRecords] : filteredRecords).map((rec, rowIndex) => {
            const isDemo = rec.id === DEMO_RD_RECORD_ID;
            const mobileActionsNode = !hiddenColumns.includes('_action') ? renderActions(rec, true) : null;
            const showMobileActionBar = Boolean(mobileActionsNode);
            const isResubmittedCard = !isDemo && isResubmittedRecord(rec);
            return <Paper key={rec.id} data-tour={isDemo ? 'rec-demo-row' : undefined} variant="outlined" sx={{ p: 1, minWidth: 0, position: 'relative', borderRadius: '10px', ...cardBoxSx, ...tableStyle.resolver.rowSx(String(rec.id)), ...(isDemo ? { bgcolor: 'rgba(25, 118, 210, 0.06)', borderLeft: '3px solid #1976d2' } : { borderLeft: undefined }), '& details[open] + .compact-record-actions': { display: 'none' } }}>
            {showCheckbox && (
              <Checkbox disabled={isDemo} checked={!isDemo && selectedIds.includes(rec.id)} onChange={event => { if (!isDemo) setSelectedIds(prev => event.target.checked ? [...prev, rec.id] : prev.filter(id => id !== rec.id)); }}
                sx={{ position: 'absolute', top: 4, right: 4, p: 0.5 }}
                inputProps={{ 'aria-label': isDemo ? '示例记录不参与批量选择' : `选择第 ${rec.sequence_no || rec.id} 条记录` }} />
            )}
            <Box component="details" open={editingId === rec.id || expandedCards.has(rec.id)} onToggle={event => {
              const open = (event.currentTarget as HTMLDetailsElement).open;
              setExpandedCards(previous => { if (previous.has(rec.id) === open) return previous; const next = new Set(previous); if (open) next.add(rec.id); else next.delete(rec.id); return next; });
              if (open) setVisitedCards(previous => previous.has(rec.id) ? previous : new Set([...previous, rec.id]));
            }} sx={{ borderLeft: tableStyle.resolver.rowSx(String(rec.id)).borderLeft as string | undefined }}>
              <Box component="summary" sx={{ cursor: 'pointer', listStyle: 'none', '&::-webkit-details-marker': { display: 'none' }, minHeight: 36, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.75, mb: 0.4, pr: showCheckbox ? 4 : 0 }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', minWidth: 0 }}>
                    {showSeq && (
                      <Typography component="span" sx={{ fontSize: 12.5, fontWeight: 700, color: 'text.primary', fontVariantNumeric: 'tabular-nums' }}>
                        {isDemo ? '示例记录' : (rec.display_seq || `#${rec.sequence_no || rec.id}`)}
                      </Typography>
                    )}
                    {isResubmittedCard && (
                      <Chip size="small" label="退回修改" sx={{ height: 18, fontSize: 10, fontWeight: 600, bgcolor: '#fff3e0', color: '#e65100', border: '1px solid #ffcc80', borderRadius: '4px', '& .MuiChip-label': { px: 0.45 } }} />
                    )}
                  </Box>
                  <Typography component="span" variant="caption" color="primary" sx={{ fontSize: 11.5, flexShrink: 0, whiteSpace: 'nowrap' }}>展开 / 收起 ▾</Typography>
                </Box>
                <RecordCardSummary card={tableStyle.spec.card} fields={summaryFields(rec, rowIndex)} defaultRows={RD_SUMMARY_ROWS} auxFontSize={auxFontSize} />
                {['已退回', '已退回已确认', '退回待修改'].includes(rec.status || '') && (rec.return_reason || rec.returned_at || rec.return_confirmed_at) && (() => {
                  const returnedTime = rec.returned_at ? formatCompactRecordTime(rec.returned_at) : null;
                  const confirmedTime = rec.return_confirmed_at ? formatCompactRecordTime(rec.return_confirmed_at) : null;
                  return (
                    <Box sx={{ color: 'error.main', fontSize: auxFontSize, whiteSpace: 'normal', overflowWrap: 'anywhere', mt: 0.5, px: 0.7, py: 0.4, bgcolor: '#fff8f6', border: '1px solid #f5c2c0', borderRadius: '4px' }}>
                      {rec.return_reason ? `退回原因：${rec.return_reason}` : '退回记录'}
                      {(rec.returned_by || returnedTime) && (
                        <Box component="span" sx={{ display: 'block', color: 'text.secondary', fontSize: Math.max(10, auxFontSize - 1) }}>
                          退回：{[rec.returned_by, returnedTime?.compact].filter(Boolean).join(' · ')}
                        </Box>
                      )}
                      {['已退回已确认', '退回待修改'].includes(rec.status || '') && confirmedTime && (
                        <Box component="span" sx={{ display: 'block', color: 'text.secondary', fontSize: Math.max(10, auxFontSize - 1) }}>
                          确认：{confirmedTime.compact}
                        </Box>
                      )}
                    </Box>
                  );
                })()}
                {isResubmittedCard && (rec.returned_at || rec.return_confirmed_at) && (
                  <Box sx={{ color: 'text.secondary', fontSize: Math.max(10, auxFontSize - 1), mt: 0.4, px: 0.7, py: 0.25, bgcolor: '#fffbf5', borderLeft: '3px solid #ed6c02', borderRadius: '3px' }}>
                    {rec.returned_at ? `退回 ${formatCompactRecordTime(rec.returned_at).compact}` : ''}
                    {rec.returned_at && rec.return_confirmed_at ? ' · ' : ''}
                    {rec.return_confirmed_at ? `确认 ${formatCompactRecordTime(rec.return_confirmed_at).compact}` : ''}
                  </Box>
                )}
              </Box>
            {(visitedCards.has(rec.id) || expandedCards.has(rec.id) || editingId === rec.id) && <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1, pt: 1 }}>
              {physicalColumnKeys.filter(key => key !== '_select').map(key => {
                const col = visibleColumns.find(item => item.name === key);
                const label = col ? resolveRecordHeaderLabel(col.label, tableStyle.spec.headerColumns[col.name]) : '操作';
                const fullWidth = !col || col.data_type === 'textarea' || ['notes', 'method_name', 'batch_no'].includes(key);
                return <Box key={key} sx={{ minWidth: 0, borderRadius: R, p: 0.75, gridColumn: fullWidth ? '1 / -1' : 'auto', ...cardFieldBaseSx, ...tableStyle.resolver.visualSx(key, String(rec.id), rowIndex) }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 0.5, mb: 0.5 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{label}</Typography>
                    {user?.is_admin && <IconButton size="small" aria-label={`设置${label}列`} onClick={() => navigate(`/manage/forms?column=${encodeURIComponent(key)}`)}><SettingsIcon sx={{ fontSize: 16 }} /></IconButton>}
                    <Button size="small" onClick={() => setFilterField(key)} aria-label={`筛选 ${label}`} sx={{ minWidth: 40, minHeight: 40, fontSize: auxFontSize }}>筛选</Button>
                  </Box>
                  {col ? <Box sx={{ minWidth: 0, maxHeight: editingId === rec.id ? undefined : col.display_mode === 'clamp2' ? '2.9em' : 180, overflow: 'auto', whiteSpace: editingId !== rec.id && col.display_mode === 'single' ? 'nowrap' : 'normal', overflowWrap: 'anywhere', ...tableStyle.resolver.flowSx(key, String(rec.id), rowIndex) }}>
                    {key === 'seq_no' ? (isDemo ? <Chip size="small" color="info" label="示例" sx={{ height: 20, fontSize: 11, fontWeight: 700, borderRadius: R }} /> : (rec.display_seq || rec.sequence_no || 0)) : editingId === rec.id ? renderEditCell(rec, col, true) : getFieldDisplay(rec, col, true)}
                  </Box> : <Box sx={mobileRecordActionsSx}>{renderActions(rec, true)}</Box>}
                </Box>;
              })}
            </Box>}
            </Box>
            {showMobileActionBar && <Box className="compact-record-actions" sx={{ ...mobileRecordActionsSx, mt: 0.75, pt: 0.75, borderTop: `${tableStyle.spec.card.fieldBorderWidth}px solid ${tableStyle.spec.card.fieldBorderColor}` }}>
              {mobileActionsNode}
            </Box>}
          </Paper>; })}
          </Box>
        </Box>
        )}
          {!hasNotificationRecord && total > pageSize && (
            <TablePagination
              component="div"
              count={total}
              page={page}
              onPageChange={handlePageChange}
              rowsPerPage={pageSize}
              rowsPerPageOptions={[pageSize]}
              labelDisplayedRows={({ from, to, count }) => `${from}-${to} / ${count}`}
              sx={{ '& .MuiTablePagination-toolbar': { minHeight: 40 }, '& .MuiTablePagination-selectLabel': { fontSize: auxFontSize }, '& .MuiTablePagination-displayedRows': { fontSize: auxFontSize } }}
            />
          )}
        </>
      )}

      <RdRecordFilterDialog field={filterField} columns={[...displayColumns.map(column => ({ key: column.name, label: column.label })), ...(!displayColumns.some(column => column.name === 'submitted_at') ? [{ key: 'submitted_at', label: '送样时间' }] : []), { key: '_action', label: '操作' }]} filters={columnFilters} operations={operationFilters} recorders={recorderFilters} labels={filterLabels} start={startDate} end={endDate} fontSize={auxFontSize} loadOptions={loadFilterOptions} rememberOptions={rememberFilterOptions} onFieldChange={setFilterField} onClose={() => setFilterField(null)} onApply={(field, values) => setColumnFilters(current => ({ ...current, [field]: values }))} onApplyAction={(operations, recorders) => { setOperationFilters(operations); setRecorderFilters(recorders); }} onApplyTime={applyTimeRange} sortable={Boolean(filterField && RD_SORTABLE_FIELDS.has(filterField === 'seq_no' ? 'submitted_at' : filterField))} sortField={filterField === 'seq_no' && recordSort.field === 'submitted_at' ? 'seq_no' : recordSort.field} sortDirection={recordSort.direction} onApplySort={(field, direction) => handleApplySort(field === 'seq_no' ? 'submitted_at' : field, direction)} />

      <Dialog open={!!workloadDetail} onClose={closeWorkloadDetail} fullWidth maxWidth="sm">
        <DialogTitle>工作量录入明细</DialogTitle>
        <DialogContent>
          <Typography>{workloadDetail?.business_no || '当前记录'} · 取样人：{workloadDetail?.sampler || '未取样'}</Typography>
          <Typography variant="body2" sx={{ mb: 1.5 }}>录入进度：{workloadDetail?.recorded_quantity || 0}/{workloadDetail?.quantity} · 实际录入人：{workloadDetail ? workloadRecorderLabel(workloadDetail) || '未录入' : ''}</Typography>
          {detailLoading && <CircularProgress size={24} />}
          {detailError && <Alert severity="info">{detailError}</Alert>}
          {workloadEntries?.has_hidden_entries && <Alert severity="info" sx={{ mb: 1.5 }}>部分明细不在当前工作量查看范围内。下方可见明细录入数量合计 {workloadEntries.visible_quantity}，整条记录已完成计量的样品数为 {workloadEntries.recorded_quantity}。</Alert>}
          {workloadEntries?.items.map(entry => <Paper key={entry.id} variant="outlined" sx={{ p: 1.5, mb: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            <Typography fontWeight={700}>实际录入账号：{entry.recorder_username || '姓名未记录'}</Typography>
            <Typography variant="body2">实际计量方法：{entry.method_name || '历史未记录'}{entry.coefficient_snapshot !== undefined ? ` · 工作量系数 ${entry.coefficient_snapshot}` : ''}</Typography>
            {entry.source_method_name && <Typography variant="caption" color="text.secondary" display="block">原提交方法：{entry.source_method_name}</Typography>}
            <Typography variant="body2">数量 {entry.quantity} · 金额倍率 {entry.multiplier} · {entry.business_no}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>真实提交时间：{entry.created_at?.replace('T', ' ') || '未记录'} · 工作量日期：{entry.recorded_at?.replace('T', ' ') || '未记录'}</Typography>
            {entry.subject_user_id !== entry.recorder_user_id && <Typography variant="caption" color="text.secondary">业务归属人：{entry.user_name || '未记录'}（与实际操作账号分开）</Typography>}
          </Paper>)}
          {workloadEntries && !workloadEntries.items.length && <Typography color="text.secondary">当前工作量查看范围内没有可显示的有效批次。</Typography>}
        </DialogContent>
        <DialogActions>{hasPermission('sample:record-workload') && workloadDetail?.status === '已取样' && workloadDetail.workload_recorded && <Button onClick={() => { const id = workloadDetail.id; closeWorkloadDetail(); void openSampleWorkload(id); }}>记录返工</Button>}<Button onClick={closeWorkloadDetail} sx={actionColorSx(tableStyle.spec.actionColors, 'cancel')}>关闭</Button></DialogActions>
      </Dialog>

      <ConfirmDialog
        open={batchWithdrawOpen}
        title="批量撤回取样"
        message={`将对选中的 ${withdrawableSelected.length} 条已取样记录执行撤回，撤回后记录恢复为待取样。`}
        confirmText="确认撤回"
        collectReason
        reasonLabel="撤回原因"
        loading={batchRunning}
        confirmSx={actionColorSx(tableStyle.spec.actionColors, 'withdraw', batchRunning ? 'loading' : 'idle')}
        cancelSx={actionColorSx(tableStyle.spec.actionColors, 'cancel', batchRunning ? 'disabled' : 'idle')}
        onConfirm={runBatchWithdraw}
        onCancel={() => setBatchWithdrawOpen(false)}
      />

      <Dialog open={!!returningRecord} onClose={() => !returning && setReturningRecord(null)} fullWidth maxWidth="xs">
        <DialogTitle>退回送样记录</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {returningRecord?.business_no || '当前记录'} 将退回给 {returningRecord?.user_name || '送样人'}。
          </Typography>
          <TextField autoFocus label="退回原因" value={returnReason} onChange={event => setReturnReason(event.target.value)} required multiline minRows={3} fullWidth inputProps={{ maxLength: 500 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setReturningRecord(null)} disabled={returning} sx={actionColorSx(tableStyle.spec.actionColors, 'cancel', returning ? 'disabled' : 'idle')}>取消</Button>
          <Button variant="contained" color="error" onClick={handleReturn} disabled={returning || !returnReason.trim()} sx={actionColorSx(tableStyle.spec.actionColors, 'return', returning ? 'loading' : !returnReason.trim() ? 'disabled' : 'idle')}>确认退回</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!confirmingReturnRecord} onClose={() => setConfirmingReturnRecord(null)} fullWidth maxWidth="xs">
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
                确认后原退回记录保留只读留痕，系统将生成一条「退回待修改」草稿供编辑重提（并保留退回重提标记）。
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmingReturnRecord(null)} sx={actionColorSx(tableStyle.spec.actionColors, 'cancel')}>取消</Button>
          <Button
            variant="contained"
            color="warning"
            onClick={() => {
              const target = confirmingReturnRecord;
              setConfirmingReturnRecord(null);
              if (target) void handleConfirmReturn(target);
            }}
            sx={actionColorSx(tableStyle.spec.actionColors, 'confirm')}
          >
            确认并生成修改草稿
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
          <Button onClick={() => setWithdrawingRecord(null)} disabled={withdrawing} sx={actionColorSx(tableStyle.spec.actionColors, 'cancel', withdrawing ? 'disabled' : 'idle')}>取消</Button>
          <Button variant="contained" color="warning" onClick={handleWithdrawSample} disabled={withdrawing || !withdrawReason.trim()} sx={actionColorSx(tableStyle.spec.actionColors, 'withdraw', withdrawing ? 'loading' : !withdrawReason.trim() ? 'disabled' : 'idle')}>确认撤回</Button>
        </DialogActions>
      </Dialog>
      <SampleWorkloadDialog actionColors={tableStyle.spec.actionColors} preview={sampleWorkloadPreview} onClose={() => setSampleWorkloadPreview(null)} onConfirm={confirmSampleWorkload} onRefresh={reloadSampleWorkload} draftOwnerId={user?.id} isAnalysisPublicAccount={Boolean(user?.is_analysis_public_account)} initialSubjectUserId={selectedDetectorId || undefined} />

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
};

const SessionRdRecordsPage: React.FC<RdRecordsPageProps> = props => {
  const { user, token } = useUser();
  return <RdRecordsPage key={`${user?.id}:${token}`} {...props} />;
};

export default SessionRdRecordsPage;
