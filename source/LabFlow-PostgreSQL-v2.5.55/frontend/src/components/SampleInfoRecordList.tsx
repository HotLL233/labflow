import { workloadLabel } from '../utils/sampleWorkload';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTour } from './tour/TourProvider';
import { DEMO_SI_RECORD_ID, createDemoSiRecord, nowBeijingStr } from './tour/tourDemoRecords';
import {
  Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton,
  FormControl, InputLabel, LinearProgress, Menu, MenuItem, Paper, Select, Snackbar, Table, TableBody, TableCell, TableContainer, TableHead, TablePagination,
  TableRow, TextField, Tooltip, Typography,
} from '@mui/material';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import DescriptionIcon from '@mui/icons-material/Description';
import DownloadIcon from '@mui/icons-material/Download';
import EditIcon from '@mui/icons-material/Edit';
import FilterAltOutlinedIcon from '@mui/icons-material/FilterAltOutlined';
import ScienceIcon from '@mui/icons-material/Science';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveIcon from '@mui/icons-material/Save';
import CloseIcon from '@mui/icons-material/Close';
import UndoIcon from '@mui/icons-material/Undo';
import AddIcon from '@mui/icons-material/Add';
import SettingsIcon from '@mui/icons-material/Settings';
import { useRecordActionLayout } from './recordTable/RecordActionSettings';
import { placeActionColumn, sortActionItems } from '../utils/recordActionLayout';
import type { SampleInfoColumn, SampleInfoRecord, SampleInfoAttachment } from '../types';
import type { AdaptiveColumnWidth } from '../utils/adaptiveColumns';
import type { SampleInfoFilterOption, SampleInfoFilterOptions } from '../api/sampleInfo';
import { useUiDisplay } from '../UiDisplayContext';
import SampleInfoFilterDialog from './recordTable/SampleInfoFilterDialog';
import { beijingRecordToday, recordDatePreset, shiftRecordWeek, validRecordDate, type RecordDatePreset } from '../utils/recordDateRange';
import { recordCellSx } from '../utils/recordCellStyles';
import {
  ActiveFilterChips, stickyHeaderSx,
  type ActiveFilterItem, type ColumnFilters,
} from './recordTable/RecordTableTools';
import TableStyleBar from './recordTable/TableStyleBar';
import RecordCardSummary from './recordTable/RecordCardSummary';
import VoidRecordDialog from './VoidRecordDialog';
import SampleEvaluationDialog from './SampleEvaluationDialog';
import { mobileActionButtonSx, mobileRecordActionsSx } from './recordTable/mobileCardStyles';
import { useCardLayout, useDesktopTableViewport } from './recordTable/useCardLayout';
import { useRecordTableStyle } from './recordTable/useRecordTableStyle';
import { actionColorSx, cardContainerSx, cardFieldSx, formatDateByPattern, type ActionColorKey, type ActionColorPalette, type ActionColorState } from '../utils/recordTableStyle';
import { ColumnResizeHandle } from './recordTable/columnLayoutHooks';
import { formatCompactRecordTime, resolveRecordHeaderLabel, splitCompactRecordTime } from '../utils/recordTableLayout';
import { FONT } from '../constants/designTokens';

const R = '6px';
/**
 * 桌面表格行内状态胶囊与操作按钮统一尺寸体系：
 * 状态列（状态标签 + 评价按钮）与操作列（所有动作按钮 + 更多▾）共用同一套高度、内边距、字号、间距与 R 角曲率。
 */
const DESKTOP_ROW_STACK_GAP = 0.4; // 3.2px
const DESKTOP_ROW_STACK_SX = {
  display: 'flex',
  flexDirection: 'column' as const,
  alignItems: 'stretch',
  justifyContent: 'flex-start',
  gap: DESKTOP_ROW_STACK_GAP,
  width: '100%',
  minWidth: 0,
} as const;
const DESKTOP_ROW_CONTROL_SX = {
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  height: 'auto',
  minHeight: 24,
  px: 0.375, // 3px 左右内边距（按钮与 Chip label 共用，5 字单行不裁切）
  py: 0.25, // 2px 上下内边距，单行精确稳定在 24px
  boxSizing: 'border-box' as const,
  fontSize: 11.5,
  fontWeight: 600,
  lineHeight: 1.2,
  textTransform: 'none' as const,
  boxShadow: 'none',
  '--lf-r': '6px',
} as const;
const DESKTOP_ACTION_BTN_SX = {
  ...DESKTOP_ROW_CONTROL_SX,
  flex: 'none',
  whiteSpace: 'normal' as const,
  wordBreak: 'keep-all' as const,
  overflowWrap: 'anywhere' as const,
  overflow: 'hidden' as const,
  textAlign: 'center' as const,
  justifyContent: 'center',
  '& .MuiButton-startIcon': { mr: 0.35, ml: 0, '& > *:nth-of-type(1)': { fontSize: 14 } },
} as const;
const DESKTOP_ACTION_ROW_SX = {
  ...DESKTOP_ROW_STACK_SX,
  '& .MuiButton-root': DESKTOP_ACTION_BTN_SX,
} as const;
const EMPTY_PENDING_RECORD_IDS: ReadonlySet<number> = new Set();
const EMPTY_COOLDOWNS: Readonly<Record<number, number>> = {};
const STATUS_WAIT_SAMPLE = '待取样';
const STATUS_WAIT_TEST = '待检测';
const STATUS_DONE = '已检测';

const singleLineValueBoxSx = {
  minWidth: 0,
  maxWidth: '100%',
  width: '100%',
  overflow: 'hidden' as const,
  whiteSpace: 'nowrap' as const,
  overflowWrap: 'normal' as const,
  wordBreak: 'normal' as const,
  textOverflow: 'ellipsis' as const,
};
const multilineValueBoxSx = {
  minWidth: 0,
  maxWidth: '100%',
  width: '100%',
  maxHeight: 180,
  overflowX: 'hidden' as const,
  overflowY: 'auto' as const,
  whiteSpace: 'normal' as const,
  overflowWrap: 'anywhere' as const,
  wordBreak: 'break-word' as const,
};
/** 附件列不参与两行裁剪，需要完整展示按钮与文件名。 */
const plainBoxSx = {
  minWidth: 0,
  maxWidth: '100%',
  width: '100%',
};
const isMultilineColumn = (column: SampleInfoColumn) => (
  column.field_key === 'notes'
    || column.field_key === 'main_components'
    || /备注|注意事项|说明|描述/.test(column.label)
);
const isRemarkColumn = (column: SampleInfoColumn) => (
  column.field_key === 'notes' || /备注|注意事项/.test(column.label)
);
const STATUS_RETURNED = '已退回';
const STATUS_RETURN_CONFIRMED = '已退回已确认';
const STATUS_RETURN_DRAFT = '退回待修改';
const STATUS_VOIDED = '已作废';
const ACTION_COLOR_KEYS: ActionColorKey[] = ['collect', 'workload', 'complete', 'edit', 'return', 'withdraw', 'confirm', 'save', 'cancel', 'delete', 'more'];
const ACTION_COLOR_FIELDS: Record<string, ActionColorKey> = {
  action_collect: 'collect', action_record_workload: 'workload', action_complete: 'complete',
  action_edit: 'edit', action_return: 'return', action_withdraw: 'withdraw',
};

type EditForm = Record<string, string>;

export interface SampleInfoRecordListProps {
  notificationRecordId?: number;
  records: SampleInfoRecord[];
  total: number;
  page: number;
  pageSize: number;
  /** v2.3.32：每页条数变化时通知父页面（取数请求由父页面发出） */
  onPageSizeChange?: (size: number) => void;
  loading: boolean;
  pendingRecordIds?: ReadonlySet<number>;
  actionCooldownUntil?: Readonly<Record<number, number>>;
  statusFilter: string;
  statusOptions: readonly string[];
  typeFilter: string;
  typeOptions: { value: string; label: string }[];
  startDate: string;
  endDate: string;
  columnFilters: ColumnFilters;
  keyword: string;
  onColumnFilterChange: (field: string, values: string[]) => void;
  onKeywordChange: (keyword: string) => void;
  loadFilterOptions: (field: string, search: string) => Promise<SampleInfoFilterOptions>;
  columns: SampleInfoColumn[];
  editColumns: SampleInfoColumn[];
  columnWidths: Record<string, AdaptiveColumnWidth>;
  attachmentsByRow: Record<number, SampleInfoAttachment[]>;
  attachments: Record<number, SampleInfoAttachment[]>;
  attachmentLoading: Record<number, boolean>;
  editingId: number | null;
  editForm: EditForm;
  hasPermission: (permission: string) => boolean;
  divisionOptions: { value: number; label: string }[];
  onPageChange: (page: number) => void;
  onStatusChange: (status: string) => void;
  onTypeChange: (typeKey: string) => void;
  onStartChange: (date: string) => void;
  onEndChange: (date: string) => void;
  onResetFilters: () => void;
  onEdit: (record: SampleInfoRecord) => void;
  onCancelEdit: () => void;
  onSaveEdit: (id: number) => void;
  onEditFormChange: (field: string, value: string) => void;
  onStatusFlow: (id: number, status: string) => void;
  onRecordWorkload: (id: number) => void;
  onWithdrawSample: (id: number) => void;
  onRevertStatus?: (record: SampleInfoRecord) => void;
  onReturn: (record: SampleInfoRecord) => void;
  onConfirmReturn: (record: SampleInfoRecord) => void;
  onVoid?: (record: SampleInfoRecord, reason: string) => Promise<void> | void;
  currentUserId?: number;
  isSystemAdmin?: boolean;
  onLoadAttachments: (id: number) => void;
  onUploadAttachment: (id: number, file: File) => void;
  onDeleteAttachment: (attachmentId: number, recordId: number) => void;
  onOpenAttachment: (attachment: SampleInfoAttachment) => void;
  getRecordValue: (record: SampleInfoRecord, field: string) => any;
  formatDate: (value: string) => string;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  onSortChange: (field: string) => void;
  onSortDirect?: (field: string, direction: 'asc' | 'desc') => void;
  evalStatusFilter?: string;
  onEvalStatusChange?: (status: string) => void;
  showEvalFilter?: boolean;
  onEvaluationUpdated?: (record: SampleInfoRecord) => void;
  onOpenExport?: () => void;
  onExportArchive?: () => void;
  exportArchiveLoading?: boolean;
  onConfigureActions?: () => void;
  onConfigureColumn?: (column: SampleInfoColumn) => void;
  /** v2.3.20：是否把次要操作收进「更多 ▾」。后台关闭收纳开关时传 false，保持全按钮展示。 */
  actionCollapsed?: boolean;
  /** 操作列显示模式：自动、全部显示换行、折叠到更多。 */
  onActionDisplayChange?: (mode: 'auto' | 'full' | 'collapsed') => void;
  /** 列表与父页面弹窗共用当前生效的操作配色。 */
  onActionColorsChange?: (palette: ActionColorPalette) => void;
  /** 后台表格配置的基础行高；两行文本允许自然增高。 */
  rowHeight?: number;
  /** v2.3.20：表格容器 ref，供列宽引擎测量可用宽度。 */
  containerRef?: React.Ref<HTMLDivElement>;
  /** 父容器当前测量宽度，用于小屏强制表格时等比一页显示。 */
  tableContainerWidth?: number;
}

const isColumnVisibleForRecord = (column: SampleInfoColumn, record: SampleInfoRecord) => {
  if (column.is_active === false || column.show_in_list === false || column.is_visible_in_type === false) return false;
  if (column.type_rules?.length) {
    const rule = column.type_rules.find(item => item.type_key === record.type_key);
    return Boolean(rule?.is_visible && rule.show_in_list);
  }
  return !column.visible_types?.length || column.visible_types.includes(record.type_key);
};

const valueText = (value: any) => {
  if (value === null || value === undefined || value === '') return '-';
  return String(value);
};

const statusSx = (status: string) => {
  if (status === STATUS_WAIT_SAMPLE) return { bgcolor: '#ffcdd2', color: '#b71c1c', border: '1px solid #ef9a9a' };
  if (status === STATUS_WAIT_TEST) return { bgcolor: '#fff3cd', color: '#8a5a00', border: '1px solid #ffe082' };
  if (status === STATUS_DONE) return { bgcolor: '#c8e6c9', color: '#1b5e20', border: '1px solid #a5d6a7' };
  if (status === STATUS_RETURNED) return { bgcolor: '#ffcdd2', color: '#b71c1c', border: '1px solid #ef9a9a' };
  if (status === STATUS_RETURN_CONFIRMED) return { bgcolor: '#e8eaf6', color: '#283593', border: '1px solid #c5cae9' };
  if (status === STATUS_RETURN_DRAFT) return { bgcolor: '#fff3cd', color: '#8a5a00', border: '1px solid #ffe082' };
  if (status === STATUS_VOIDED) return { bgcolor: '#eceff1', color: '#546e7a', border: '1px solid #cfd8dc' };
  return {};
};

const formatStatusLabel = (status: string) => {
  if (status === STATUS_RETURNED) return '已退回';
  if (status === STATUS_RETURN_CONFIRMED) return '已退回已确认';
  return status || '-';
};

const STATUS_ACTION_COLORS: Record<string, [ActionColorKey, ActionColorState]> = {
  [STATUS_WAIT_SAMPLE]: ['collect', 'idle'], [STATUS_WAIT_TEST]: ['collect', 'completed'],
  [STATUS_DONE]: ['complete', 'completed'], [STATUS_RETURNED]: ['return', 'completed'],
  [STATUS_RETURN_CONFIRMED]: ['confirm', 'completed'], [STATUS_RETURN_DRAFT]: ['confirm', 'completed'],
};
const StatusChip = ({
  status,
  actionColors,
  fullWidth = false,
}: {
  status: string;
  actionColors: ActionColorPalette;
  fullWidth?: boolean;
}) => {
  const state = STATUS_ACTION_COLORS[status];
  return (
    <Chip
      label={formatStatusLabel(status)}
      size="small"
      className="lf-squircle"
      sx={{
        ...statusSx(status),
        ...(state ? actionColorSx(actionColors, ...state) : {}),
        '--lf-r': '6px',
        boxSizing: 'border-box',
        height: 24,
        minHeight: 24,
        fontWeight: 600,
        fontSize: 11.5,
        lineHeight: 1.2,
        ...(fullWidth
          ? {
              width: '100%',
              maxWidth: '100%',
              minWidth: 0,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
            }
          : {
              minWidth: 68,
              maxWidth: '100%',
            }),
        '& .MuiChip-label': {
          px: fullWidth ? 0.375 : 0.75,
          py: 0,
          width: fullWidth ? '100%' : 'auto',
          textAlign: 'center',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        },
      }}
    />
  );
};

/**
 * 卡片与表格单元格都保留长内容的内部滚动。
 */
const Wrap = ({ children, muted = false }: { children: React.ReactNode; muted?: boolean }) => (
  <Box sx={{ minWidth: 0, boxSizing: 'border-box', border: '1px solid #d9dfe7', borderRadius: R, bgcolor: '#fff', maxHeight: 180, overflow: 'auto', whiteSpace: 'normal', overflowWrap: 'anywhere', wordBreak: 'break-word', color: muted ? 'text.secondary' : 'text.primary', lineHeight: 1.45, px: 0.7, py: 0.45 }}>
    {children}
  </Box>
);

/**
 * v2.3.20：操作列收纳。主操作保持可见，其余动作收进「更多 ▾」，
 * 避免多个按钮把数据列宽度挤没（样品信息登记记录原先 6 个按钮占 29.9% 表宽）。
 */
const ActionOverflowMenu = ({ items, mobile = false, actionColors }: { items: { key: string; node: React.ReactNode }[]; mobile?: boolean; actionColors: ActionColorPalette }) => {
  const [anchor, setAnchor] = useState<null | HTMLElement>(null);
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        className={mobile ? undefined : 'lf-squircle'}
        onClick={event => {
          event.stopPropagation();
          setAnchor(event.currentTarget);
        }}
        sx={{ ...(mobile ? { ...mobileActionButtonSx, minWidth: 0, px: 1, py: 0.15, fontSize: FONT.xs, whiteSpace: 'nowrap', width: 96 } : { ...DESKTOP_ACTION_BTN_SX, flexShrink: 0, color: 'text.secondary', borderColor: '#cfd8dc' }), ...actionColorSx(actionColors, 'more') }}
      >
        更多 ▾
      </Button>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} onClick={event => event.stopPropagation()}>
        {items.map(item => (
          <MenuItem key={item.key} dense onClick={() => setAnchor(null)} sx={mobile ? { '& .MuiButton-root': mobileActionButtonSx } : undefined}>{item.node}</MenuItem>
        ))}
      </Menu>
    </>
  );
};

const Label = ({ children }: { children: React.ReactNode }) => (
  <Box component="span" sx={{ color: 'text.secondary', mr: 0.5 }}>{children}:</Box>
);

const SORTABLE_FIELDS = new Set([
  'submitted_at', 'created_at', 'status', 'seq_no', 'business_no', 'batch_no',
  'user_name', 'division_id', 'lab_name', 'project_name', 'detection_type',
  'detection_date', 'quantity', 'sampled_at', 'detected_by', 'main_components', 'notes', 'eval_status',
]);

const EditField = ({ label, value, onChange, multiline = false }: { label: string; value: string; onChange: (value: string) => void; multiline?: boolean }) => (
  <TextField
    label={label}
    value={value || ''}
    onChange={e => onChange(e.target.value)}
    size="small"
    fullWidth
    multiline={multiline}
    minRows={multiline ? 2 : undefined}
    sx={{ '& .MuiInputBase-root': { fontSize: FONT.sm }, '& .MuiInputLabel-root': { fontSize: FONT.sm } }}
  />
);

const READONLY_EDIT_FIELDS = new Set([
  'status', 'seq_no', 'business_no', 'submitted_at', 'type_key', 'detection_type',
  'sampled_by', 'sampled_at', 'detected_by', 'return_reason', 'returned_by', 'returned_at',
  'return_confirmed_by', 'return_confirmed_at',
]);

const parseColumnOptions = (options: string | null): string[] => {
  if (!options) return [];
  try {
    const parsed = JSON.parse(options);
    if (Array.isArray(parsed)) return parsed.map(item => String(item)).filter(Boolean);
  } catch {
    // Older column configurations use a comma-separated option string.
  }
  return options.split(',').map(item => item.trim()).filter(Boolean);
};

const DynamicEditField = ({
  column, value, formatDate, onChange, readOnly = false, divisionOptions = [],
}: {
  column: SampleInfoColumn;
  value: string;
  formatDate: (value: string) => string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  divisionOptions?: { value: number; label: string }[];
}) => {
  if (readOnly || READONLY_EDIT_FIELDS.has(column.field_key)) {
    return <Box sx={{ display: 'grid', gap: 0.25, minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary">{column.label}</Typography>
      <Typography variant="body2" sx={{ overflowWrap: 'break-word', wordBreak: 'normal' }}>{column.data_type === 'date' ? formatDate(value) : valueText(value)}</Typography>
    </Box>;
  }

  const options = column.field_key === 'division_id'
    ? divisionOptions.map(item => ({ value: String(item.value), label: item.label }))
    : column.data_type === 'select'
      ? parseColumnOptions(column.options).map(item => ({ value: item, label: item }))
      : [];
  if (options.length > 0) {
    return <FormControl fullWidth size="small">
      <InputLabel>{column.label}</InputLabel>
      <Select value={value} label={column.label} onChange={event => onChange(String(event.target.value))}>
        <MenuItem value=""><em>请选择</em></MenuItem>
        {options.map(option => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>)}
      </Select>
    </FormControl>;
  }

  const multiline = column.field_key === 'notes'
    || column.field_key === 'main_components'
    || /备注|注意|成分|描述/.test(column.label);
  return <TextField
    label={column.label}
    value={value}
    onChange={event => onChange(event.target.value)}
    type={column.data_type === 'date' ? 'date' : column.data_type === 'number' ? 'number' : 'text'}
    size="small"
    fullWidth
    multiline={multiline}
    minRows={multiline ? 2 : undefined}
    InputLabelProps={column.data_type === 'date' ? { shrink: true } : undefined}
    sx={{ '& .MuiInputBase-root': { fontSize: FONT.sm }, '& .MuiInputLabel-root': { fontSize: FONT.sm } }}
  />;
};

interface SampleInfoEditActionsProps {
  recordId: number;
  onCancel: () => void;
  onSave: (id: number) => void;
  actionColors: ActionColorPalette;
  pending?: boolean;
}

const SampleInfoEditActions = ({ recordId, onCancel, onSave, actionColors, pending = false }: SampleInfoEditActionsProps) => (
  <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
    <Button disabled={pending} size="small" variant="outlined" startIcon={<CloseIcon />} onClick={event => { event.stopPropagation(); onCancel(); }} sx={{ borderRadius: R, ...actionColorSx(actionColors, 'cancel') }}>取消</Button>
    <Button disabled={pending} size="small" variant="contained" startIcon={<SaveIcon />} onClick={event => { event.stopPropagation(); onSave(recordId); }} sx={{ borderRadius: R, bgcolor: '#2e7d32', '&:hover': { bgcolor: '#1b5e20' }, ...actionColorSx(actionColors, 'save') }}>保存</Button>
  </Box>
);

interface SampleInfoEditRowProps {
  record: SampleInfoRecord;
  columnCount: number;
  editColumns: SampleInfoColumn[];
  editForm: EditForm;
  formatDate: (value: string) => string;
  onEditFormChange: (field: string, value: string) => void;
  onCancel: () => void;
  onSave: (id: number) => void;
  divisionOptions: { value: number; label: string }[];
  actionColors: ActionColorPalette;
  pending?: boolean;
}

// This must remain a module-level component. Defining it inside the list would
// recreate its component type for every keystroke and make the input lose focus.
const SampleInfoEditRow = ({
  record, columnCount, editColumns, editForm, formatDate, onEditFormChange, onCancel, onSave, divisionOptions, actionColors, pending,
}: SampleInfoEditRowProps) => (
  <TableRow sx={{ bgcolor: '#f5fbf5' }}>
    <TableCell colSpan={Math.max(1, columnCount)} sx={{ borderColor: '#d8e7d9', p: 1 }}>
      <Box
        onClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2,minmax(0,1fr))', lg: 'repeat(4,minmax(0,1fr))' }, gap: 1 }}
      >
        {editColumns.filter(column => column.data_type !== 'attachment' && column.field_key !== 'attachment_files').map(column => {
          const longField = column.field_key === 'notes' || column.field_key === 'main_components' || /备注|注意|成分|描述/.test(column.label);
          return <Box key={column.field_key} sx={{ minWidth: 0, gridColumn: longField ? { xs: 'auto', lg: 'span 2' } : undefined }}>
            <DynamicEditField column={column} value={editForm[column.field_key] || ''} formatDate={formatDate} onChange={value => onEditFormChange(column.field_key, value)} readOnly={record.status === STATUS_RETURN_DRAFT && ['division_id', 'lab_name', 'project_name'].includes(column.field_key)} divisionOptions={divisionOptions} />
          </Box>;
        })}
        {editColumns.length === 0 && <Typography variant="body2" color="text.secondary">当前检测类型没有配置可编辑字段。</Typography>}
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}><SampleInfoEditActions recordId={record.id} onCancel={onCancel} onSave={onSave} actionColors={actionColors} pending={pending} /></Box>
      </Box>
    </TableCell>
  </TableRow>
);

const AttachmentSummary = ({
  record,
  attachmentsByRow,
  attachments,
  loading,
  onLoad,
  onUpload,
  onDelete,
  onOpenAttachment,
  hasPermission,
  currentUserId,
  isSystemAdmin,
  actionColors,
}: {
  record: SampleInfoRecord;
  attachmentsByRow: Record<number, SampleInfoAttachment[]>;
  attachments: Record<number, SampleInfoAttachment[]>;
  loading: boolean;
  onLoad: () => void;
  onUpload: (file: File) => void;
  onDelete: (id: number) => void;
  onOpenAttachment: (attachment: SampleInfoAttachment) => void;
  hasPermission: (permission: string) => boolean;
  currentUserId?: number;
  isSystemAdmin?: boolean;
  actionColors: ActionColorPalette;
}) => {
  const loaded = attachments[record.id] ?? attachmentsByRow[record.id] ?? [];
  const count = loaded.length;
  const isSubmitter = record.created_by_user_id === currentUserId || record.business_user_id === currentUserId;
  const notReturnedOrigin = record.status !== STATUS_RETURNED && record.status !== STATUS_RETURN_CONFIRMED && record.status !== STATUS_VOIDED;
  const canUpload = notReturnedOrigin && (
    Boolean(isSystemAdmin)
    || (record.sampled_at == null && isSubmitter && hasPermission('sample-info:edit-own'))
    || hasPermission('sample-info:collect')
    || hasPermission('sample-info:complete')
  );
  const canDelete = notReturnedOrigin && (
    Boolean(isSystemAdmin)
    || (record.sampled_at == null && isSubmitter && hasPermission('sample-info:edit-own'))
  );
  return (
    <Box sx={{ minWidth: 0 }}>
      <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.35, flexWrap: 'nowrap', maxWidth: '100%' }}>
        <Chip
          icon={<AttachFileIcon sx={{ fontSize: 13 }} />}
          label={count > 0 ? `${count}个` : '0'}
          size="small"
          sx={{
            height: 22,
            fontSize: 11.5,
            borderRadius: '6px',
            '& .MuiChip-icon': { fontSize: 13, ml: 0.35, mr: -0.25 },
            '& .MuiChip-label': { px: 0.55 },
          }}
          onClick={onLoad}
        />
        {canUpload && <Tooltip title="上传附件">
          <IconButton
            component="label"
            size="small"
            sx={{
              p: 0,
              width: 22,
              height: 22,
              border: '1px dashed #b8c2cc',
              borderRadius: '6px',
              bgcolor: '#fff',
              color: '#475569',
              flexShrink: 0,
              '&:hover': { borderColor: 'primary.main', color: 'primary.main', bgcolor: '#f0f7ff' },
            }}
          >
            <AddIcon sx={{ fontSize: 14 }} />
            <input type="file" hidden accept=".pdf,.doc,.docx" onChange={e => {
              const file = e.target.files?.[0];
              if (file) onUpload(file);
              e.currentTarget.value = '';
            }} />
          </IconButton>
        </Tooltip>}
        {loading && <CircularProgress size={13} />}
      </Box>
      {loaded.length > 0 && (
        <Box sx={{ mt: 0.45, display: 'flex', flexDirection: 'column', gap: 0.35 }}>
          {loaded.map(att => (
            <Box
              key={att.id}
              sx={{
                display: 'grid',
                gridTemplateColumns: canDelete ? '13px minmax(0,1fr) 18px' : '13px minmax(0,1fr)',
                alignItems: 'start',
                gap: 0.3,
                minWidth: 0,
                px: 0.55,
                py: 0.3,
                border: '1px solid #d9dfe7',
                borderRadius: '6px',
                bgcolor: '#f8fafc',
                transition: 'border-color 0.15s, background-color 0.15s',
                '&:hover': { borderColor: '#90caf9', bgcolor: '#f0f7ff' },
              }}
            >
              <DescriptionIcon sx={{ fontSize: 13, mt: 0.15, color: '#475569' }} />
              <Tooltip title={att.file_name} arrow placement="top">
                <Box
                  sx={{ minWidth: 0, whiteSpace: 'normal', overflowWrap: 'break-word', wordBreak: 'normal', fontSize: FONT.xs, lineHeight: 1.35, cursor: 'pointer', color: '#1e293b' }}
                  onClick={() => onOpenAttachment(att)}
                >
                  {att.file_name}
                </Box>
              </Tooltip>
              {canDelete && (
                <IconButton size="small" onClick={() => onDelete(att.id)} sx={{ p: 0.1, mt: -0.05, ...actionColorSx(actionColors, 'delete') }} aria-label="删除附件">
                  <DeleteOutlineIcon sx={{ fontSize: 14 }} />
                </IconButton>
              )}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
};

const TimeSummary = ({ record, formatDate, showType = true }: { record: SampleInfoRecord; formatDate: (value: string) => string; showType?: boolean }) => (
  <Box sx={{ display: 'grid', gap: 0.35 }}>
    <Wrap><Label>送样</Label>{formatDate(record.submitted_at)}</Wrap>
    <Wrap><Label>取样</Label>{record.sampled_at ? `${valueText(record.sampled_by)} / ${formatDate(record.sampled_at)}` : '-'}</Wrap>
    <Wrap><Label>检测</Label>{record.detection_date ? `${valueText(record.detected_by)} / ${formatDate(record.detection_date)}` : '-'}</Wrap>
    {showType && <Wrap><Label>类型</Label>{valueText(record.detection_type)}</Wrap>}
  </Box>
);

const DetailSummary = ({ record, columns, getRecordValue }: { record: SampleInfoRecord; columns: SampleInfoColumn[]; getRecordValue: (record: SampleInfoRecord, field: string) => any }) => {
  const extra = columns.filter(c => c.show_in_list && !['status', 'seq_no', 'user_name', 'division_id', 'lab_name', 'project_name', 'quantity', 'batch_no', 'main_components', 'notes', 'submitted_at', 'detection_type', 'detection_date', 'type_key', 'sampled_by', 'sampled_at', 'detected_by'].includes(c.field_key) && c.data_type !== 'attachment');
  const detectionElements = extra.filter(col => col.label.includes('检测元素') || col.field_key.includes('element'));
  const otherExtra = extra.filter(col => !detectionElements.includes(col));
  return (
    <Box sx={{ display: 'grid', gap: 0.4 }}>
      <Wrap><Label>主要成分</Label><Box component="span" sx={{ fontWeight: 700 }}>{valueText(record.main_components)}</Box></Wrap>
      {detectionElements.map(col => <Wrap key={col.field_key}><Label>{col.label}</Label><Box component="span" sx={{ fontWeight: 600 }}>{valueText(getRecordValue(record, col.field_key))}</Box></Wrap>)}
      <Wrap><Label>备注</Label>{valueText(record.notes)}</Wrap>
      {otherExtra.map(col => <Wrap key={col.field_key}><Label>{col.label}</Label>{valueText(getRecordValue(record, col.field_key))}</Wrap>)}
    </Box>
  );
};

const SampleInfoRecordList = React.memo(function SampleInfoRecordList(props: SampleInfoRecordListProps) {
  const { activeChapterId } = useTour();
  const demoActive = activeChapterId === 'si_entry_fill';
  const [demoRecord, setDemoRecord] = useState<SampleInfoRecord | null>(null);
  const [demoCooldownUntil, setDemoCooldownUntil] = useState(0);
  const [demoEditing, setDemoEditing] = useState(false);
  const [demoEditForm, setDemoEditForm] = useState<Record<string, string>>({});
  const [demoReasonDialog, setDemoReasonDialog] = useState<{ kind: 'withdraw' | 'return' | 'revert'; reason: string } | null>(null);
  const [demoWorkloadDialog, setDemoWorkloadDialog] = useState<{ quantity: string; multiplier: string; notes: string } | null>(null);
  const [confirmingReturnRecord, setConfirmingReturnRecord] = useState<SampleInfoRecord | null>(null);
  const [voidingRecord, setVoidingRecord] = useState<SampleInfoRecord | null>(null);
  const [voidingBusy, setVoidingBusy] = useState(false);
  const [evaluatingRecord, setEvaluatingRecord] = useState<SampleInfoRecord | null>(null);
  const [demoSnack, setDemoSnack] = useState('');
  const {
    notificationRecordId, records, total, page, pageSize, loading, statusFilter, statusOptions, typeFilter, typeOptions, startDate, endDate, columns, editColumns, columnWidths, divisionOptions,
    columnFilters, keyword, onColumnFilterChange, onKeywordChange, loadFilterOptions,
    attachmentsByRow, attachments, attachmentLoading, editingId, editForm,
    hasPermission, onPageChange, onStatusChange, onTypeChange, onStartChange, onEndChange, onResetFilters, onEdit, onCancelEdit, onSaveEdit,
    onEditFormChange, onStatusFlow, onRecordWorkload, onWithdrawSample, onRevertStatus, onReturn, onConfirmReturn, onVoid, currentUserId, isSystemAdmin, onLoadAttachments, onUploadAttachment, onDeleteAttachment,
    getRecordValue, formatDate, onOpenAttachment, sortBy, sortDir, onSortChange, onSortDirect,
    evalStatusFilter = '', onEvalStatusChange, showEvalFilter = false, onEvaluationUpdated, onOpenExport,
    onExportArchive, exportArchiveLoading = false, onConfigureColumn,
    pendingRecordIds = EMPTY_PENDING_RECORD_IDS, actionCooldownUntil = EMPTY_COOLDOWNS, actionCollapsed = false, onActionDisplayChange, onActionColorsChange, rowHeight = 48, containerRef, tableContainerWidth = 0, onPageSizeChange,
  } = props;

  const [cooldownNow, setCooldownNow] = useState(() => Date.now());
  useEffect(() => { setCooldownNow(Date.now()); }, [actionCooldownUntil, demoCooldownUntil]);
  const hasActiveCooldown = useMemo(
    () => demoCooldownUntil > cooldownNow || Object.values(actionCooldownUntil).some(until => until > cooldownNow),
    [actionCooldownUntil, demoCooldownUntil, cooldownNow],
  );
  useEffect(() => {
    if (!hasActiveCooldown) return;
    const timer = window.setInterval(() => setCooldownNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [hasActiveCooldown]);
  const cooldownSec = (id: number) => {
    const until = id === DEMO_SI_RECORD_ID ? demoCooldownUntil : (actionCooldownUntil[id] || 0);
    const diff = until - cooldownNow;
    return diff > 0 ? Math.ceil(diff / 1000) : 0;
  };

  const editable = (record: SampleInfoRecord) => (record.id === DEMO_SI_RECORD_ID ? demoEditing : editingId === record.id);

  const openDemoEdit = (record: SampleInfoRecord) => {
    const form: Record<string, string> = {};
    for (const col of editColumns) {
      const val = getRecordValue(record, col.field_key);
      form[col.field_key] = val == null ? '' : String(val);
    }
    setDemoEditForm(form);
    setDemoEditing(true);
  };

  const saveDemoEdit = () => {
    setDemoRecord(prev => {
      if (!prev) return prev;
      const prevExtra = (prev as any).extra_fields;
      const nextExtra: Record<string, any> = prevExtra && typeof prevExtra === 'object' ? { ...prevExtra } : {};
      const patch: Record<string, any> = {};
      for (const [k, v] of Object.entries(demoEditForm)) {
        nextExtra[k] = v;
        if (k in prev) patch[k] = v;
      }
      const qtyNum = Number(demoEditForm.quantity);
      return {
        ...prev,
        ...patch,
        quantity: Number.isFinite(qtyNum) && qtyNum >= 1 ? qtyNum : prev.quantity,
        status: prev.status === STATUS_RETURN_DRAFT ? STATUS_WAIT_SAMPLE : prev.status,
        extra_fields: nextExtra,
      } as SampleInfoRecord;
    });
    setDemoEditing(false);
    setDemoEditForm({});
    setDemoSnack('【示例】保存成功（未写入数据库）');
  };

  const confirmDemoReason = () => {
    if (!demoReasonDialog || !demoReasonDialog.reason.trim()) return;
    const reason = demoReasonDialog.reason.trim();
    if (demoReasonDialog.kind === 'withdraw') {
      setDemoRecord(prev => prev ? { ...prev, status: STATUS_WAIT_SAMPLE, sampled_at: '', sampled_by: '' } : prev);
      setDemoSnack('【示例】已撤回取样，记录恢复为待取样（未写入数据库）');
    } else if (demoReasonDialog.kind === 'return') {
      setDemoRecord(prev => prev ? { ...prev, status: STATUS_RETURNED, return_reason: reason, returned_by: '示例操作人', returned_at: nowBeijingStr() } : prev);
      setDemoSnack('【示例】已退回记录（未写入数据库）');
    } else {
      setDemoRecord(prev => prev ? { ...prev, status: STATUS_WAIT_TEST, detection_date: '' } : prev);
      setDemoSnack('【示例】已回退状态为待检测（未写入数据库，真实操作将写入审计日志）');
    }
    setDemoReasonDialog(null);
  };

  const confirmDemoWorkload = () => {
    if (!demoWorkloadDialog) return;
    const qty = Math.max(1, Number(demoWorkloadDialog.quantity) || 1);
    setDemoRecord(prev => {
      if (!prev) return prev;
      const totalQty = (prev.recorded_quantity || 0) + qty;
      return {
        ...prev,
        recorded_quantity: totalQty,
        workload_recorded: prev.quantity > 0 && totalQty >= prev.quantity,
        workload_recorders: [{ user_id: currentUserId || -1, username: '示例操作人', quantity: totalQty, entry_count: 1 }],
      };
    });
    setDemoWorkloadDialog(null);
    setDemoSnack('【示例】工作量录入成功（未写入数据库）');
  };
  const extraClass = 'sample-info-desktop-list';
  // v2.3.18: 业务编号是否显示由管理后台“页面布局 → 业务编号显示”统一切换。
  const { showBusinessNo } = useUiDisplay();

  // 操作字段参与按钮顺序和权限控制，但统一渲染到一个“操作”列，避免
  // 编辑、录入工作量、退回分别占用表格列宽。
  const dataColumns = useMemo(
    () => columns.filter(column => column.data_type !== 'action' && column.field_key !== 'eval_status'),
    [columns],
  );
  const columnsByKey = useMemo(() => new Map(columns.map(column => [column.field_key, column])), [columns]);

  useEffect(() => {
    if (!demoActive) {
      setDemoRecord(null);
      setDemoCooldownUntil(0);
      setDemoEditing(false);
      setDemoEditForm({});
      setDemoReasonDialog(null);
      setDemoWorkloadDialog(null);
      return;
    }
    setDemoRecord(prev => prev || createDemoSiRecord({
      template: records[0],
      columns: dataColumns,
      typeFilter,
      currentUserId,
    }));
  }, [demoActive, records, dataColumns, typeFilter, currentUserId]);

  const resetDemoRecord = () => {
    setDemoCooldownUntil(0);
    setDemoEditing(false);
    setDemoEditForm({});
    setDemoReasonDialog(null);
    setDemoWorkloadDialog(null);
    setDemoRecord(createDemoSiRecord({
      template: records[0],
      columns: dataColumns,
      typeFilter,
      currentUserId,
    }));
    setDemoSnack('【示例】已重置为待取样（未写入数据库）');
  };

  const canSimulateDemoReturn = hasPermission('sample-info:return-confirm') && !hasPermission('sample-info:return');
  const simulateDemoReturned = () => {
    setDemoCooldownUntil(0);
    setDemoEditing(false);
    setDemoEditForm({});
    setDemoReasonDialog(null);
    setDemoWorkloadDialog(null);
    setDemoRecord(prev => {
      const base = prev || createDemoSiRecord({
        template: records[0],
        columns: dataColumns,
        typeFilter,
        currentUserId,
      });
      return {
        ...base,
        status: STATUS_RETURNED,
        return_reason: '示例退回：请核对批号或补充样品信息',
        returned_by: '示例检测人',
        returned_at: nowBeijingStr(),
        sampled_at: '',
        sampled_by: '',
        detection_date: '',
      };
    });
    setDemoSnack('【示例】已模拟被退回状态，可点击「确认退回」体验修改与重新提交（未写入数据库）');
  };
  const [expandedCardIds, setExpandedCardIds] = useState<ReadonlySet<number>>(() => new Set());
  const [visitedCardIds, setVisitedCardIds] = useState<ReadonlySet<number>>(() => new Set());

  const [keywordDraft, setKeywordDraft] = useState(keyword);
  useEffect(() => { setKeywordDraft(keyword); }, [keyword]);
  const [filterLabels, setFilterLabels] = useState<Record<string, Record<string, string>>>({});
  const rememberFilterOptions = useCallback((field: string, options: SampleInfoFilterOption[]) => {
    setFilterLabels(previous => ({ ...previous, [field]: { ...previous[field], ...Object.fromEntries(options.map(option => [option.value, option.label])) } }));
  }, []);
  const [filterField, setFilterField] = useState<string | null>(null);
  const [datePreset, setDatePreset] = useState<RecordDatePreset | 'custom' | 'week'>('recent-30');
  useEffect(() => {
    setDatePreset(previous => {
      if (previous === 'week' && validRecordDate(startDate) && shiftRecordWeek(startDate, 0).end === endDate) return previous;
      return (['recent-30', 'this-week', 'last-week', 'recent', 'all'] as const).find(value => {
        const range = recordDatePreset(value, beijingRecordToday());
        return range.start === startDate && range.end === endDate;
      }) ?? 'custom';
    });
  }, [startDate, endDate]);
  const [columnMenu, setColumnMenu] = useState<{ targets: SampleInfoColumn[]; left: number; top: number } | null>(null);
  const openColumnMenu = (event: React.MouseEvent, column?: SampleInfoColumn) => {
    if (!isSystemAdmin || !onConfigureColumn) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]')) return;
    const targets = column ? [column] : columns.filter(item => item.data_type === 'action');
    if (targets.length === 0 && !props.onConfigureActions) return;
    event.preventDefault();
    event.stopPropagation();
    setColumnMenu({ targets, left: event.clientX, top: event.clientY });
  };

  const rowFilterValues = useMemo(() => {
    const map: Record<number, Record<string, string>> = {};
    records.forEach(record => {
      const values: Record<string, string> = {};
      dataColumns.forEach(column => {
        values[column.field_key] = String(getRecordValue(record, column.field_key) ?? '').trim();
      });
      values._action = [STATUS_RETURNED, STATUS_RETURN_CONFIRMED, STATUS_RETURN_DRAFT].includes(record.status) ? record.status
        : record.workload_recorded ? '已录入工作量'
        : (record.recorded_quantity ?? 0) > 0 ? '部分录入工作量'
        : record.status === STATUS_DONE ? '已完成检测（未录入工作量）'
        : record.sampled_at || record.status === STATUS_WAIT_TEST ? '已取样未录入工作量'
        : record.status || STATUS_WAIT_SAMPLE;
      map[record.id] = values;
    });
    return map;
  }, [records, dataColumns, getRecordValue]);

  // v2.3.29：记录表 Excel 化样式（个人视图 / 全局样式 / 条件格式规则）。
  const styleRowValues = useMemo(() => {
    const map: Record<string, Record<string, string>> = {};
    records.forEach(record => { map[String(record.id)] = rowFilterValues[record.id] || {}; });
    return map;
  }, [records, rowFilterValues]);
  const tableStyle = useRecordTableStyle('sample_info', styleRowValues, { defaultHeaderBg: '#f5f7f5' });
  const auxFontSize = tableStyle.spec.table.auxFontSize;
  const actionFieldColorSx = (record: SampleInfoRecord, key: string) => {
    if (key === 'sampled_by' && record.sampled_at != null && [STATUS_WAIT_TEST, STATUS_DONE].includes(record.status)) {
      return actionColorSx(tableStyle.spec.actionColors, 'collect', 'completed');
    }
    if (key === 'detected_by' && record.status === STATUS_DONE) return actionColorSx(tableStyle.spec.actionColors, 'complete', 'completed');
    if (key === 'action_record_workload') return actionColorSx(tableStyle.spec.actionColors, 'workload', record.workload_recorded ? 'completed' : (record.recorded_quantity ?? 0) > 0 ? 'partial' : 'idle');
    return {};
  };
  const actionDisplay = tableStyle.spec.table.actionDisplay;
  useEffect(() => { onActionDisplayChange?.(actionDisplay); }, [actionDisplay, onActionDisplayChange]);
  useEffect(() => { onActionColorsChange?.(tableStyle.spec.actionColors); }, [tableStyle.spec.actionColors, onActionColorsChange]);
  const styleRowOptions = useMemo(
    () => records.map(record => ({
      key: String(record.id),
      label: `#${record.seq_no ?? record.id}${record.batch_no ? ` · ${record.batch_no}` : ''}`,
    })),
    [records],
  );
  /** v2.3.32：窄屏卡片的外框与字段块样式（内外框颜色分别配置）。 */
  const cardBoxSx = useMemo(() => cardContainerSx(tableStyle.spec), [tableStyle.spec]);
  const cardFieldBaseSx = useMemo(() => cardFieldSx(tableStyle.spec), [tableStyle.spec]);
  /** v2.3.34：卡片 / 表格布局由「表格样式 → 布局」决定，auto 时按设备判定。 */
  const cardLayout = useCardLayout(tableStyle.spec);
  useDesktopTableViewport(tableStyle.spec.layout.mode === 'table');
  const compactTableScale = !cardLayout && tableContainerWidth > 0 && tableContainerWidth < 768 ? Number((tableContainerWidth / 960).toFixed(4)) : 1;

  /** 列显示 / 隐藏与列宽都由「表格样式」控制（含序号列）。 */
  const visibleColumns = useMemo(
    () => dataColumns.filter(column => (
      column.is_active !== false && column.show_in_list !== false
      && !tableStyle.spec.hiddenColumns.includes(column.field_key)
      && (column.field_key !== 'seq_no' || tableStyle.spec.table.showSeq)
    )),
    [dataColumns, tableStyle.spec.hiddenColumns, tableStyle.spec.table.showSeq],
  );
  const summaryDefaultRows = useMemo(() => [
    ['batch_no', 'business_no', 'seq_no', 'status'],
    ['lab_name', 'project_name', 'user_name'],
    [...new Set(['detection_type', 'method_name', 'instrument_code', 'quantity',
      ...visibleColumns.filter(column => /方法|仪器/.test(column.label)).map(column => column.field_key)])],
    ['sampled_by', '_key_time', '_workload_progress', ...new Set(['notes', ...visibleColumns.filter(isRemarkColumn).map(column => column.field_key)])],
  ], [visibleColumns]);
  const summaryColumns = visibleColumns
    .filter(column => column.data_type !== 'attachment' && column.field_key !== 'attachment_files'
      && (column.field_key !== 'business_no' || showBusinessNo))
    .map(column => ({ key: column.field_key, label: column.label }));
  if (showBusinessNo && !tableStyle.spec.hiddenColumns.includes('business_no')
    && visibleColumns.some(column => column.field_key === 'seq_no')
    && !summaryColumns.some(column => column.key === 'business_no')) {
    summaryColumns.push({ key: 'business_no', label: '样品编号' });
  }
  if (visibleColumns.some(column => ['detection_date', 'sampled_at', 'submitted_at'].includes(column.field_key))) {
    summaryColumns.push({ key: '_key_time', label: '关键时间（检测 / 取样 / 登记）' });
  }
  if (columns.some(column => column.field_key === 'action_record_workload')
    && !tableStyle.spec.hiddenColumns.includes('action_record_workload')) {
    summaryColumns.push({ key: '_workload_progress', label: '工作量进度' });
  }
  const summaryFields = (record: SampleInfoRecord, rowIndex: number) => {
    const available = visibleColumns.filter(column => isColumnVisibleForRecord(column, record));
    const fieldValue = (column: SampleInfoColumn): string | number | null => {
      const raw = getRecordValue(record, column.field_key);
      if (raw === null || raw === undefined || String(raw).trim() === '') return null;
      if (column.data_type === 'date' || ['submitted_at', 'detection_date', 'sampled_at'].includes(column.field_key)) {
        const pattern = tableStyle.spec.columns[column.field_key]?.dateFormat;
        return (pattern ? formatDateByPattern(String(raw), pattern) : null) ?? formatDate(String(raw));
      }
      return typeof raw === 'number' ? raw : String(raw);
    };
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
    const styledValue = (key: string, value: React.ReactNode, nowrap = false) => <Box component="span" sx={{
      ...stripBorderSx(tableStyle.resolver.visualSx(key, String(record.id), rowIndex)),
      ...stripBorderSx(actionFieldColorSx(record, key)),
      whiteSpace: nowrap ? 'nowrap' : 'normal',
      overflowWrap: 'anywhere',
      wordBreak: nowrap ? 'normal' : 'break-word',
    }}>{value}</Box>;
    const fields: { key: string; label: string; value: React.ReactNode; fullWidth?: boolean }[] = [];
    available.forEach(column => {
      if (column.data_type === 'attachment' || column.field_key === 'attachment_files'
        || (column.field_key === 'business_no' && !showBusinessNo)) return;
      const value = fieldValue(column);
      if (value === null) return;
      const isDateLike = column.data_type === 'date' || ['submitted_at', 'detection_date', 'sampled_at'].includes(column.field_key);
      fields.push({
        key: column.field_key,
        label: resolveRecordHeaderLabel(column.label, tableStyle.spec.headerColumns[column.field_key]),
        fullWidth: isRemarkColumn(column),
        value: styledValue(
          column.field_key,
          column.field_key === 'status' ? (
            <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, flexWrap: 'wrap' }}>
              <StatusChip status={String(value)} actionColors={tableStyle.spec.actionColors} />
              {record.id !== DEMO_SI_RECORD_ID && record.status === STATUS_DONE && record.evaluation_enabled !== false && (
                <Box component="span" onClick={event => event.stopPropagation()}>
                  {renderEvaluationBadge(record, false)}
                </Box>
              )}
            </Box>
          ) : value,
          isDateLike,
        ),
      });
    });
    if (showBusinessNo && record.business_no?.trim() && !tableStyle.spec.hiddenColumns.includes('business_no')
      && available.some(column => column.field_key === 'seq_no') && !fields.some(field => field.key === 'business_no')) {
      fields.push({ key: 'business_no', label: '样品编号', value: styledValue('seq_no', record.business_no) });
    }
    const timeKeys = record.status === STATUS_DONE ? ['detection_date', 'sampled_at', 'submitted_at'] : ['sampled_at', 'submitted_at'];
    for (const key of timeKeys) {
      const column = available.find(item => item.field_key === key);
      if (!column) continue;
      const value = fieldValue(column);
      if (value === null) continue;
      fields.push({ key: '_key_time', label: resolveRecordHeaderLabel(column.label, tableStyle.spec.headerColumns[column.field_key]), value: styledValue(key, value, true) });
      break;
    }
    const workloadColumn = columns.find(column => column.field_key === 'action_record_workload'
      && isColumnVisibleForRecord(column, record));
    if (workloadColumn && !tableStyle.spec.hiddenColumns.includes(workloadColumn.field_key)) {
      const quantityVisible = available.some(column => column.field_key === 'quantity');
      const progress = record.workload_recorded ? '已录入'
        : (record.recorded_quantity ?? 0) > 0 ? (quantityVisible ? workloadLabel(record) : '部分录入') : '未录入';
      fields.push({ key: '_workload_progress', label: '工作量', value: styledValue(workloadColumn.field_key, progress) });
    }
    return fields;
  };
  const { config: actionConfig } = useRecordActionLayout('sample_info');
  const mergeSubmitterWithTime = useMemo(
    () => visibleColumns.some(column => column.field_key === 'user_name') && visibleColumns.some(column => column.field_key === 'submitted_at'),
    [visibleColumns],
  );
  const desktopVisibleColumns = useMemo(
    () => mergeSubmitterWithTime ? visibleColumns.filter(column => column.field_key !== 'submitted_at') : visibleColumns,
    [visibleColumns, mergeSubmitterWithTime],
  );
  const physicalColumnKeys = useMemo(
    () => placeActionColumn(visibleColumns.map(column => column.field_key), actionConfig.before_column),
    [visibleColumns, actionConfig.before_column],
  );
  const desktopPhysicalColumnKeys = useMemo(
    () => placeActionColumn(desktopVisibleColumns.map(column => column.field_key), actionConfig.before_column),
    [desktopVisibleColumns, actionConfig.before_column],
  );
  const desktopTableColumnCount = desktopPhysicalColumnKeys.length;
  const visibleColumnsByKey = useMemo(() => new Map(visibleColumns.map(column => [column.field_key, column])), [visibleColumns]);
  const orderedActionColumns = useMemo(() => sortActionItems(columns
    .filter(column => column.data_type === 'action')
    .map(column => ({ key: column.field_key, column })), actionConfig.button_order)
    .map(item => item.column), [columns, actionConfig.button_order]);
  const submitterTimeTwoLine = ['wrap', 'clamp2'].includes(tableStyle.spec.columns.submitted_at?.wrap || tableStyle.spec.columns.user_name?.wrap || '');
  /** 个人视图里配置的列宽优先于自适应宽度；合并后的送样人列按单/双行模式保留最小宽度防止截断。 */
  const columnWidthPx = (key: string) => {
    const styleWidth = tableStyle.spec.columns[key]?.width;
    const raw = styleWidth ?? columnWidths[key]?.mobile ?? 0;
    const minFloor = submitterTimeTwoLine ? 54 : 76;
    return mergeSubmitterWithTime && key === 'user_name' && raw > 0 ? Math.max(raw, minFloor) : raw;
  };
  const columnWidthCss = (key: string) => {
    const styleWidth = tableStyle.spec.columns[key]?.width;
    if (styleWidth) {
      const minFloor = submitterTimeTwoLine ? 54 : 76;
      const floored = mergeSubmitterWithTime && key === 'user_name' ? Math.max(styleWidth, minFloor) : styleWidth;
      return `${floored}px`;
    }
    return columnWidths[key]?.desktop;
  };
  const cellWidthSx = (key: string) => {
    const width = columnWidthPx(key);
    if (!width) return {};
    return {
      width: `${width}px`,
      minWidth: `${width}px`,
      maxWidth: `${width}px`,
    };
  };

  const activeFilterItems: ActiveFilterItem[] = [
    ...(keyword ? [{ key: 'server:keyword', label: `搜索记录：${keyword}` }] : []),
    ...(startDate || endDate ? [{ key: 'server:time', label: `送样时间：${startDate || '不限开始'} 至 ${endDate || '不限结束'}` }] : []),
    ...(statusFilter && statusFilter !== '全部' ? [{ key: 'server:status', label: `状态：${formatStatusLabel(statusFilter)}` }] : []),
    ...(evalStatusFilter && evalStatusFilter !== '全部' ? [{ key: 'server:eval_status', label: `评价：${evalStatusFilter}` }] : []),
    ...(typeFilter
      ? [{ key: 'server:type', label: `检测类型：${typeOptions.find(type => type.value === typeFilter)?.label || typeFilter}` }]
      : []),
    ...Object.entries(columnFilters)
      .filter(([, values]) => values.length > 0)
      .map(([fieldKey, values]) => ({
        key: `col:${fieldKey}`,
        label: `${fieldKey === '_action' ? '操作进度' : dataColumns.find(column => column.field_key === fieldKey)?.label || fieldKey}：${values.map(value => filterLabels[fieldKey]?.[value] ?? (value || '未填写')).join('、')}`,
      })),
    ...((sortBy && sortBy !== 'submitted_at') || (sortDir && sortDir !== 'desc')
      ? [{
          key: 'sort',
          label: `排序：${resolveRecordHeaderLabel(dataColumns.find(c => c.field_key === sortBy)?.label || (sortBy === 'submitted_at' ? '送样时间' : sortBy), tableStyle.spec.headerColumns[sortBy])} ${sortDir === 'asc' ? '升序' : '降序'}`,
        }]
      : []),
  ];

  const removeActiveFilter = (key: string) => {
    if (key === 'server:keyword') { onKeywordChange(''); return; }
    if (key === 'server:time') { onStartChange(''); onEndChange(''); return; }
    if (key === 'server:status') { onStatusChange('全部'); return; }
    if (key === 'server:eval_status') { onEvalStatusChange?.(''); return; }
    if (key === 'sort') { if (onSortDirect) onSortDirect('submitted_at', 'desc'); else onSortChange('submitted_at'); return; }
    if (key === 'server:type') { onTypeChange(''); return; }
    if (key.startsWith('col:')) {
      const fieldKey = key.slice(4);
      onColumnFilterChange(fieldKey, []);
    }
  };

  const resetFilters = () => { setKeywordDraft(''); onResetFilters(); };
  const applyDateRange = (start: string, end: string) => { onStartChange(start); onEndChange(end); };
  const filterColumns = [
    ...dataColumns.map(column => ({ key: column.field_key, label: column.label })),
    ...(!dataColumns.some(column => column.field_key === 'submitted_at') ? [{ key: 'submitted_at', label: '送样时间' }] : []),
    { key: '_action', label: '操作进度' },
  ];
  useEffect(() => {
    if (filterField && !filterColumns.some(column => column.key === filterField)) setFilterField(null);
  }, [filterField, dataColumns]);
  const renderFilterButton = (key: string, label: string, mobile = false) => notificationRecordId || !filterColumns.some(column => column.key === key) ? null : <Button size="small" aria-label={`筛选 ${label}`} onClick={() => setFilterField(key)} variant={(key === 'submitted_at' ? startDate || endDate : columnFilters[key]?.length) ? 'contained' : 'outlined'} sx={{ minWidth: mobile ? 40 : 0, width: mobile ? 'auto' : '100%', flexShrink: 0, px: mobile ? 0.75 : 0, py: 0.25, minHeight: mobile ? 40 : 28, fontSize: auxFontSize, whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.2 }}>筛选</Button>;
  const renderHeaderFilterIcon = (key: string, label: string) => {
    if (notificationRecordId || !filterColumns.some(column => column.key === key)) return null;
    const isNonDefaultSort = (sortBy !== 'submitted_at' || sortDir !== 'desc') && sortBy === key;
    const active = Boolean(isNonDefaultSort || (key === 'submitted_at' ? startDate || endDate : columnFilters[key]?.length));
    const tip = isNonDefaultSort
      ? `筛选 / 排序 ${label}（当前${sortDir === 'asc' ? '升序' : '降序'}）`
      : active ? `筛选 ${label}（已启用）` : `筛选 ${label}`;
    return (
      <Tooltip title={tip} arrow placement="top">
        <IconButton
          size="small"
          aria-label={`筛选 ${label}`}
          className="record-header-filter-btn"
          onClick={event => { event.stopPropagation(); setFilterField(key); }}
          sx={{
            p: '1px',
            flexShrink: 0,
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

  // v2.3.13: 操作按钮宽度在卡片/独立场景沿用后台配置值；桌面表格纵向叠放时自适应列宽防止重叠溢出。
  const actionButtonSx = (fieldKey: string, state: ActionColorState = 'idle', action: ActionColorKey = ACTION_COLOR_FIELDS[fieldKey] ?? 'more', compactDesktop = false) => {
    const colorPalette: ActionColorPalette = state === 'completed'
      ? { [action]: { completed: { color: '#2e7d32', bgColor: '#edf7ed', borderColor: '#81c784', ...tableStyle.spec.actionColors[action]?.completed } } }
      : tableStyle.spec.actionColors;
    return {
      '--lf-r': compactDesktop ? '6px' : undefined,
      width: compactDesktop ? '100%' : 'auto',
      maxWidth: '100%',
      minWidth: compactDesktop ? 0 : 72,
      minHeight: compactDesktop ? undefined : 36,
      flex: compactDesktop ? 'none' : '1 1 0',
      whiteSpace: compactDesktop ? 'nowrap' as const : 'normal' as const,
      ...actionColorSx(colorPalette, action, state),
    };
  };

  const renderConfiguredAction = (record: SampleInfoRecord, fieldKey: string, compactDesktop = false) => {
    if (fieldKey === 'action_edit') {
      const allowed = !editable(record)
        && hasPermission('sample-info:edit-own')
        && (record.status === STATUS_WAIT_SAMPLE || record.status === STATUS_RETURN_DRAFT)
        && (isSystemAdmin || record.created_by_user_id === currentUserId || record.business_user_id === currentUserId);
      return allowed ? <Button className={compactDesktop ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id)} size="small" variant="outlined" startIcon={compactDesktop ? undefined : <EditIcon />} onClick={event => { event.stopPropagation(); if (record.id === DEMO_SI_RECORD_ID) openDemoEdit(record); else onEdit(record); }} sx={actionButtonSx(fieldKey, 'idle', 'edit', compactDesktop)}>编辑</Button> : null;
    }
    if (fieldKey === 'action_record_workload') {
      if (record.workload_recorded) {
        const canOpen = (record.status === STATUS_WAIT_TEST || record.status === STATUS_DONE) && record.sampled_at != null && hasPermission('sample-info:record-workload');
        return <Button className={compactDesktop ? 'lf-squircle' : undefined} size="small" variant="outlined" color="success" disabled={!canOpen || pendingRecordIds.has(record.id)} onClick={event => { event.stopPropagation(); if (record.id === DEMO_SI_RECORD_ID) setDemoWorkloadDialog({ quantity: '1', multiplier: '1', notes: '' }); else onRecordWorkload(record.id); }} sx={actionButtonSx(fieldKey, 'completed', 'workload', compactDesktop)}>已录入</Button>;
      }
      // v2.3.17: 只要取样已完成且未被撤回/退回就可以录入工作量。
      // 之前只判断“待检测”，记录点过“完成检测”后按钮会消失，无法补录工作量。
      const canRecordWorkload = (record.status === STATUS_WAIT_TEST || record.status === STATUS_DONE)
        && record.sampled_at != null
        && hasPermission('sample-info:record-workload');
      return canRecordWorkload
        ? <Button className={compactDesktop ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id)} size="small" variant="outlined" color="primary" onClick={event => { event.stopPropagation(); if (record.id === DEMO_SI_RECORD_ID) setDemoWorkloadDialog({ quantity: String(Math.max(1, (record.quantity || 1) - (record.recorded_quantity || 0))), multiplier: '1', notes: '' }); else onRecordWorkload(record.id); }} sx={actionButtonSx(fieldKey, (record.recorded_quantity ?? 0) > 0 ? 'partial' : 'idle', 'workload', compactDesktop)}>{workloadLabel(record)}</Button>
        : null;
    }
    if (fieldKey === 'action_return') {
      if (record.status === STATUS_WAIT_SAMPLE && hasPermission('sample-info:return')) {
        return <Button className={compactDesktop ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id)} size="small" variant="outlined" color="secondary" startIcon={compactDesktop ? undefined : <UndoIcon />} onClick={event => { event.stopPropagation(); if (record.id === DEMO_SI_RECORD_ID) setDemoReasonDialog({ kind: 'return', reason: '' }); else onReturn(record); }} sx={actionButtonSx(fieldKey, 'idle', 'return', compactDesktop)}>退回</Button>;
      }
      if (record.status === STATUS_RETURNED && hasPermission('sample-info:return-confirm') && (isSystemAdmin || record.created_by_user_id === currentUserId)) {
        return <Button className={compactDesktop ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id)} size="small" variant="outlined" color="primary" startIcon={compactDesktop ? undefined : <UndoIcon />} onClick={event => { event.stopPropagation(); setConfirmingReturnRecord(record); }} sx={actionButtonSx(fieldKey, 'idle', 'confirm', compactDesktop)}>确认退回</Button>;
      }
    }
    if (fieldKey === 'action_collect') {
      return record.status === STATUS_WAIT_SAMPLE && hasPermission('sample-info:collect')
        ? <Button className={compactDesktop ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id)} size="small" variant="outlined" color="primary" startIcon={compactDesktop ? undefined : <ScienceIcon />} onClick={event => { event.stopPropagation(); if (record.id === DEMO_SI_RECORD_ID) { const now = nowBeijingStr(); setDemoRecord(prev => prev ? { ...prev, status: STATUS_WAIT_TEST, sampled_at: now, sampled_by: '示例操作人' } : prev); setDemoCooldownUntil(Date.now() + 3000); setCooldownNow(Date.now()); setDemoSnack('【示例】取样成功！已触发 3 秒防误触冷却（未写入数据库）'); } else onStatusFlow(record.id, record.status); }} sx={{ borderColor: '#283593', color: '#283593', '&:hover': { bgcolor: '#e8eaf6', borderColor: '#283593' }, ...actionButtonSx(fieldKey, 'idle', 'collect', compactDesktop) }}>取样</Button>
        : null;
    }
    if (fieldKey === 'action_withdraw') {
      const cd = cooldownSec(record.id);
      const hasRecordedWorkload = Boolean(record.workload_recorded) || (record.recorded_quantity ?? 0) > 0;
      return record.status === STATUS_WAIT_TEST && !hasRecordedWorkload && hasPermission('sample-info:withdraw')
        ? <Button className={compactDesktop ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id) || cd > 0} size="small" variant="outlined" color="warning" startIcon={compactDesktop ? undefined : <UndoIcon />} onClick={event => { event.stopPropagation(); if (record.id === DEMO_SI_RECORD_ID) setDemoReasonDialog({ kind: 'withdraw', reason: '' }); else onWithdrawSample(record.id); }} sx={actionButtonSx(fieldKey, 'idle', 'withdraw', compactDesktop)}>{cd > 0 ? `撤回 (${cd}s)` : '撤回取样'}</Button>
        : null;
    }
    if (fieldKey === 'action_complete') {
      const cd = cooldownSec(record.id);
      return record.status === STATUS_WAIT_TEST && hasPermission('sample-info:complete')
        ? <Button className={compactDesktop ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id) || cd > 0} size="small" variant="outlined" color="success" startIcon={compactDesktop ? undefined : <CheckCircleIcon />} onClick={event => { event.stopPropagation(); if (record.id === DEMO_SI_RECORD_ID) { setDemoRecord(prev => prev ? { ...prev, status: STATUS_DONE, detection_date: nowBeijingStr() } : prev); setDemoSnack('【示例】已完成检测（未写入数据库）'); } else onStatusFlow(record.id, record.status); }} sx={{ ...(cd === 0 ? { bgcolor: '#edf7ed', borderColor: '#81c784', color: '#1b5e20', '&:hover': { bgcolor: '#c8e6c9' } } : {}), ...actionButtonSx(fieldKey, 'idle', 'complete', compactDesktop) }}>{cd > 0 ? `完成 (${cd}s)` : '完成检测'}</Button>
        : null;
    }
    return null;
  };

  // v2.3.13: 这里必须是普通渲染函数，不能定义成组件。
  // 在组件内部定义子组件会让每次父组件渲染都产生新的组件类型，React 会卸载并重建整棵
  // 子树，造成退回原因等长内容区域滚动后被弹回顶部（附件回填、筛选变化都会触发）。
  const isPrimaryAction = (key: string, status: string) => (
    key === 'action_collect'
    || key === 'action_complete'
    || key === 'action_record_workload'
    || (key === 'action_return' && status === STATUS_RETURNED)
  );
  const renderConfiguredActions = (record: SampleInfoRecord, mobile = false) => {
    const compactDesktop = !mobile;
    const allItems = orderedActionColumns
      .map(column => ({
        key: column.field_key,
        primary: isPrimaryAction(column.field_key, record.status),
        node: renderConfiguredAction(record, column.field_key, compactDesktop),
        menuNode: renderConfiguredAction(record, column.field_key, false),
      }))
      .filter(item => Boolean(item.node));
    if (record.status === STATUS_DONE && onRevertStatus && (isSystemAdmin || hasPermission('sample-info:revert-status'))) {
      const revertNode = (compact: boolean) => (
        <Button className={compact ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id)} size="small" variant="outlined" color="warning" startIcon={compact ? undefined : <RestoreIcon />} onClick={event => { event.stopPropagation(); if (record.id === DEMO_SI_RECORD_ID) setDemoReasonDialog({ kind: 'revert', reason: '' }); else onRevertStatus(record); }} sx={{ '--lf-r': compact ? '6px' : undefined, minWidth: 0, width: compact ? '100%' : 'auto', whiteSpace: compact ? 'nowrap' as const : 'normal' as const }}>回退状态</Button>
      );
      allItems.push({
        key: '_revert_status',
        primary: false,
        node: revertNode(compactDesktop),
        menuNode: revertNode(false),
      });
    }
    const canVoid = Boolean(onVoid || record.id === DEMO_SI_RECORD_ID)
      && (record.status === STATUS_RETURNED || record.status === STATUS_RETURN_DRAFT)
      && (Boolean(isSystemAdmin) || ((record.created_by_user_id === currentUserId || record.business_user_id === currentUserId) && (hasPermission('sample-info:return-confirm') || hasPermission('sample-info:edit-own'))));
    if (canVoid) {
      const voidNode = (compact: boolean) => (
        <Button className={compact ? 'lf-squircle' : undefined} disabled={pendingRecordIds.has(record.id)} size="small" variant="outlined" color="error" onClick={event => { event.stopPropagation(); setVoidingRecord(record); }} sx={{ '--lf-r': compact ? '6px' : undefined, minWidth: 0, width: compact ? '100%' : 'auto', whiteSpace: compact ? 'nowrap' as const : 'normal' as const }}>作废</Button>
      );
      allItems.push({
        key: '_void',
        primary: false,
        node: voidNode(compactDesktop),
        menuNode: voidNode(false),
      });
    }
    const demoInlineControls = record.id === DEMO_SI_RECORD_ID && !demoEditing ? (
      <>
        {canSimulateDemoReturn && record.status === STATUS_WAIT_SAMPLE && (
          <Button size="small" variant="outlined" color="secondary" onClick={event => { event.stopPropagation(); simulateDemoReturned(); }} sx={{ borderRadius: R, minWidth: 0, whiteSpace: 'normal' as const }}>模拟被退回</Button>
        )}
        {(record.status !== STATUS_WAIT_SAMPLE || Boolean(record.workload_recorded)) && (
          <Button size="small" variant="text" color="inherit" onClick={event => { event.stopPropagation(); resetDemoRecord(); }} sx={{ borderRadius: R, minWidth: 0, whiteSpace: 'normal' as const }}>重置示例</Button>
        )}
      </>
    ) : null;
    const primaryItems = allItems.filter(item => item.primary);
    const secondaryItems = allItems.filter(item => !item.primary);
    if (mobile && allItems.length === 0 && !demoInlineControls) return null;
    let inlineItems: typeof allItems;
    let menuItems: typeof allItems;
    if (actionDisplay === 'full') {
      inlineItems = allItems;
      menuItems = [];
    } else if (actionDisplay === 'collapsed') {
      if (allItems.length <= 2) {
        inlineItems = allItems;
        menuItems = [];
      } else {
        inlineItems = primaryItems.length > 0 ? primaryItems.slice(0, 1) : allItems.slice(0, 1);
        const inlineKeys = new Set(inlineItems.map(item => item.key));
        menuItems = allItems.filter(item => !inlineKeys.has(item.key));
      }
    } else {
      // auto: 总按钮 <= 3 或溢出仅 1 个时全部直接外露，避免「更多 ▾」里只藏一个按钮
      if (allItems.length <= 3) {
        inlineItems = allItems;
        menuItems = [];
      } else {
        inlineItems = primaryItems;
        menuItems = secondaryItems;
        if (inlineItems.length === 0 || menuItems.length === 1) {
          inlineItems = allItems;
          menuItems = [];
        }
      }
    }
    return (
      <Box sx={mobile ? mobileRecordActionsSx : DESKTOP_ACTION_ROW_SX}>
        {inlineItems.map(item => <React.Fragment key={item.key}>{item.node}</React.Fragment>)}
        {menuItems.length > 0 && <ActionOverflowMenu items={menuItems.map(item => ({ key: item.key, node: item.menuNode }))} mobile={mobile} actionColors={tableStyle.spec.actionColors} />}
        {demoInlineControls}
      </Box>
    );
  };

  const isResubmittedSampleRecord = (record: SampleInfoRecord) => (
    record.id !== DEMO_SI_RECORD_ID
    && record.status === STATUS_WAIT_SAMPLE
    && !record.sampled_at
    && !record.workload_recorded
    && !((record.recorded_quantity ?? 0) > 0)
    && Boolean(record.returned_at || record.return_confirmed_at || record.return_reason || record.source_record_id)
  );
  const buildSampleReturnTraceTooltip = (record: SampleInfoRecord) => {
    const returnedTime = record.returned_at ? formatCompactRecordTime(record.returned_at) : null;
    const confirmedTime = record.return_confirmed_at ? formatCompactRecordTime(record.return_confirmed_at) : null;
    return [
      '退回修改',
      record.returned_by ? `退回人：${record.returned_by}` : '',
      returnedTime ? `退回时间：${returnedTime.full}` : '',
      record.return_confirmed_by ? `确认人：${record.return_confirmed_by}` : '',
      confirmedTime ? `确认时间：${confirmedTime.full}` : '',
      record.return_reason ? `原因：${record.return_reason}` : '',
    ].filter(Boolean).join(' · ');
  };
  const renderReturnEditBadge = (record: SampleInfoRecord) => (
    <Tooltip title={buildSampleReturnTraceTooltip(record)} arrow placement="top">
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

  const canEvaluateRecord = (record: SampleInfoRecord) => {
    if (record.id === DEMO_SI_RECORD_ID || record.status !== STATUS_DONE || record.evaluation_enabled === false) return false;
    const isOwner = record.created_by_user_id === currentUserId || record.business_user_id === currentUserId;
    return Boolean(
      isSystemAdmin
      || hasPermission('sample-info:evaluate-scope')
      || (hasPermission('sample-info:evaluate-own') && isOwner),
    );
  };

  const renderEvaluationBadge = (record: SampleInfoRecord, compact = true, fullWidth = false) => {
    if (record.id === DEMO_SI_RECORD_ID || record.status !== STATUS_DONE || record.evaluation_enabled === false) {
      return compact ? <Box component="span" sx={{ color: 'text.disabled' }}>-</Box> : null;
    }
    const status = record.eval_status || '';
    const isInvalid = status === '无效';
    const isValid = status === '有效';
    const canEval = canEvaluateRecord(record);
    const label = isValid ? '有效' : isInvalid ? '无效' : canEval ? '去评价' : '待评价';
    const evalCount = record.eval_count || 0;
    const replyCount = record.reply_count || 0;
    const showSub = Boolean(
      (record.evaluated_by && record.evaluated_by !== record.user_name)
      || evalCount > 1
      || replyCount > 0,
    );
    const subText = [
      record.evaluated_by && record.evaluated_by !== record.user_name ? `评:${record.evaluated_by}` : '',
      evalCount > 1 || replyCount > 0 ? `${evalCount}评${replyCount ? ` ${replyCount}复` : ''}` : '',
    ].filter(Boolean).join(' ');
    const tip = status
      ? `最新评价：${status}${record.evaluated_by ? `（${record.evaluated_by}）` : ''}${record.eval_reason ? `\n原因：${record.eval_reason}` : ''}\n点击查看或新增评价/回复`
      : canEval ? '点击新增检测评价' : '点击查看评价或回复评论';
    return (
      <Tooltip title={<Box sx={{ whiteSpace: 'pre-line' }}>{tip}</Box>} arrow placement="top">
        <Box
          sx={{
            display: fullWidth ? 'flex' : 'inline-flex',
            flexDirection: compact ? 'column' : 'row',
            alignItems: fullWidth ? 'stretch' : 'center',
            gap: compact ? 0.2 : 0.45,
            width: fullWidth ? '100%' : 'auto',
            minWidth: 0,
            maxWidth: '100%',
          }}
        >
          <Button
            size="small"
            variant="outlined"
            color={isValid ? 'success' : isInvalid ? 'error' : canEval ? 'warning' : 'inherit'}
            className="lf-squircle"
            onClick={event => { event.stopPropagation(); setEvaluatingRecord(record); }}
            sx={{
              ...(fullWidth
                ? {
                    ...DESKTOP_ROW_CONTROL_SX,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    justifyContent: 'center',
                  }
                : {
                    '--lf-r': '6px',
                    minHeight: 24,
                    height: 24,
                    minWidth: 68,
                    px: 0.75,
                    py: 0.25,
                    boxSizing: 'border-box',
                    fontSize: 11.5,
                    fontWeight: 600,
                    lineHeight: 1.2,
                    textTransform: 'none',
                    whiteSpace: 'nowrap',
                    boxShadow: 'none',
                  }),
              ...(isValid
                ? { bgcolor: '#edf7ed', borderColor: '#81c784', color: '#1b5e20', '&:hover': { bgcolor: '#c8e6c9', borderColor: '#4caf50' } }
                : isInvalid
                  ? { bgcolor: '#fef2f2', borderColor: '#ef9a9a', color: '#c62828', '&:hover': { bgcolor: '#fee2e2', borderColor: '#e57373' } }
                  : canEval
                    ? { bgcolor: '#fff8f1', borderColor: '#f59e0b', color: '#c2410c', '&:hover': { bgcolor: '#ffedd5', borderColor: '#d97706' } }
                    : { bgcolor: '#fff', borderColor: '#cbd5e1', color: '#475569', '&:hover': { bgcolor: '#f8fafc', borderColor: '#94a3b8' } }),
            }}
          >
            {label}
          </Button>
          {showSub && (
            <Box component="span" sx={{ fontSize: 10, color: 'text.secondary', textAlign: fullWidth ? 'center' : 'left', whiteSpace: 'nowrap', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {subText}
            </Box>
          )}
        </Box>
      </Tooltip>
    );
  };

  const renderColumnValue = (record: SampleInfoRecord, column: SampleInfoColumn, flow: Record<string, unknown> = {}, forDesktopTable = false) => {
    // 退回原因只保留外层一个滚动容器，避免嵌套滚动导致位置错乱。
    const mode = column.display_mode || (isMultilineColumn(column) ? 'clamp2' : 'single');
    const hasFlow = Object.keys(flow).length > 0;
    const baseSx: any = mode === 'single' ? singleLineValueBoxSx : {
      ...multilineValueBoxSx,
      maxHeight: mode === 'clamp2' ? '2.9em' : 180,
    };
    // 没有配置换行时直接复用模块级常量对象：每个单元格每帧新建样式对象是纵向滚动卡顿的主要来源。
    const valueSx: any = hasFlow ? { ...baseSx, ...flow } : baseSx;
    if (column.field_key === 'status') {
      const isActiveReturn = [STATUS_RETURNED, STATUS_RETURN_CONFIRMED, STATUS_RETURN_DRAFT].includes(record.status);
      const isResubmitted = isResubmittedSampleRecord(record);
      const returnedTime = record.returned_at ? formatCompactRecordTime(record.returned_at) : null;
      const confirmedTime = record.return_confirmed_at ? formatCompactRecordTime(record.return_confirmed_at) : null;
      const seqColumnVisible = visibleColumns.some(item => item.field_key === 'seq_no');
      const showStatusFallbackBadge = isResubmitted && (!forDesktopTable || !seqColumnVisible);
      return (
        <Box sx={{ minWidth: 0, maxWidth: '100%', width: '100%', overflow: 'hidden' }}>
          <Box
            sx={forDesktopTable
              ? DESKTOP_ROW_STACK_SX
              : { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: DESKTOP_ROW_STACK_GAP, width: '100%', minWidth: 0 }}
          >
            {showStatusFallbackBadge ? (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.4, flexWrap: 'wrap', minWidth: 0, width: '100%' }}>
                <StatusChip status={record.status} actionColors={tableStyle.spec.actionColors} />
                {renderReturnEditBadge(record)}
              </Box>
            ) : (
              <StatusChip status={record.status} actionColors={tableStyle.spec.actionColors} fullWidth={forDesktopTable} />
            )}
            {record.id !== DEMO_SI_RECORD_ID && record.status === STATUS_DONE && record.evaluation_enabled !== false && (
              renderEvaluationBadge(record, true, forDesktopTable)
            )}
            {isActiveReturn && (record.return_reason || returnedTime || confirmedTime) && !tableStyle.spec.hiddenColumns.includes('return_reason') && (
              <Box sx={{ border: '1px solid #d9dfe7', borderRadius: R, bgcolor: '#fff', maxHeight: 120, overflowX: 'hidden', overflowY: 'auto', px: 0.65, py: 0.4, color: 'text.secondary', lineHeight: 1.4, whiteSpace: 'normal', overflowWrap: 'break-word', wordBreak: 'normal' }}>
                {record.return_reason && <Box>原因：{record.return_reason}</Box>}
                {(record.returned_by || returnedTime) && (
                  <Tooltip title={returnedTime ? `退回时间：${returnedTime.full}` : ''} arrow>
                    <Box sx={{ fontSize: Math.max(10, auxFontSize - 1), color: 'text.secondary', mt: record.return_reason ? 0.15 : 0 }}>
                      退回：{[record.returned_by, returnedTime?.compact].filter(Boolean).join(' · ')}
                    </Box>
                  </Tooltip>
                )}
                {[STATUS_RETURN_CONFIRMED, STATUS_RETURN_DRAFT].includes(record.status) && confirmedTime && (
                  <Tooltip title={`确认时间：${confirmedTime.full}`} arrow>
                    <Box sx={{ fontSize: Math.max(10, auxFontSize - 1), color: 'text.secondary' }}>
                      确认：{confirmedTime.compact}
                    </Box>
                  </Tooltip>
                )}
              </Box>
            )}
            {record.status === STATUS_VOIDED && (record.void_reason || record.voided_by) && (
              <Typography variant="caption" component="div" sx={{ color: '#546e7a', lineHeight: 1.35, overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
                {record.void_reason || '退回后作废'}{record.voided_by ? `（${record.voided_by}）` : ''}
              </Typography>
            )}
          </Box>
        </Box>
      );
    }
    if (forDesktopTable && mergeSubmitterWithTime && column.field_key === 'user_name') {
      const timeInfo = formatCompactRecordTime(record.submitted_at, tableStyle.spec.columns.submitted_at?.dateFormat, formatDateByPattern, true);
      const split = submitterTimeTwoLine ? splitCompactRecordTime(timeInfo.compact) : null;
      return (
        <Box sx={{ minWidth: 0, maxWidth: '100%' }}>
          <Box sx={{ fontWeight: 600, color: 'text.primary', lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {valueText(record.user_name)}
          </Box>
          <Tooltip title={timeInfo.full ? `送样时间：${timeInfo.full}` : ''} arrow placement="top">
            <Box sx={{ mt: 0.15, fontSize: Math.max(10, auxFontSize - 1), color: 'text.secondary', lineHeight: split ? 1.15 : 1.25, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {split ? <>{split[0]}<br />{split[1]}</> : timeInfo.compact}
            </Box>
          </Tooltip>
        </Box>
      );
    }
    if (column.data_type === 'attachment' || column.field_key === 'attachment_files') {
      if (record.id === DEMO_SI_RECORD_ID) return <Box sx={valueSx}><Typography variant="caption" color="text.secondary">示例无附件</Typography></Box>;
      return <Box sx={plainBoxSx}><AttachmentSummary record={record} attachmentsByRow={attachmentsByRow} attachments={attachments} loading={!!attachmentLoading[record.id]} onLoad={() => onLoadAttachments(record.id)} onUpload={file => onUploadAttachment(record.id, file)} onDelete={id => onDeleteAttachment(id, record.id)} onOpenAttachment={onOpenAttachment} hasPermission={hasPermission} currentUserId={currentUserId} isSystemAdmin={isSystemAdmin} actionColors={tableStyle.spec.actionColors} /></Box>;
    }
    if (column.field_key === 'eval_status') {
      return (
        <Box sx={{ minWidth: 0, maxWidth: '100%', width: '100%', display: 'flex', justifyContent: 'flex-start', alignItems: 'center' }}>
          {renderEvaluationBadge(record, forDesktopTable, forDesktopTable)}
        </Box>
      );
    }
    if (column.field_key === 'seq_no') {
      const isResubmitted = forDesktopTable && isResubmittedSampleRecord(record);
      return (
        <Box sx={{ minWidth: 0, maxWidth: '100%', width: '100%', overflow: 'hidden', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.2 }}>
          <Tooltip title={record.business_no ? `业务编号：${record.business_no}` : ''} arrow placement="top">
            <Box sx={{ fontWeight: 700, whiteSpace: 'nowrap', lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>
              {record.id === DEMO_SI_RECORD_ID ? <Chip size="small" color="info" label="示例" sx={{ height: 20, fontSize: 11, fontWeight: 700, borderRadius: R }} /> : (record.display_seq || `#${record.seq_no ?? '—'}`)}
            </Box>
          </Tooltip>
          {isResubmitted && renderReturnEditBadge(record)}
          {showBusinessNo && !tableStyle.spec.hiddenColumns.includes('business_no') && <Box sx={{ color: 'text.secondary', fontSize: FONT.xs, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>{valueText(record.business_no)}</Box>}
        </Box>
      );
    }
    if (['submitted_at', 'detection_date', 'sampled_at'].includes(column.field_key)) {
      const raw = String(getRecordValue(record, column.field_key) || '');
      // v2.3.30：日期显示格式按列配置，未配置时沿用原来的格式。
      const pattern = tableStyle.spec.columns[column.field_key]?.dateFormat;
      const formatted = pattern ? formatDateByPattern(raw, pattern) : null;
      const text = formatted ?? formatDate(raw);
      return <Box sx={valueSx} title={text && text !== '-' ? text : undefined}>{text}</Box>;
    }
    const rendered = valueText(getRecordValue(record, column.field_key));
    return <Box sx={{ ...valueSx, ...actionFieldColorSx(record, column.field_key) }} title={typeof rendered === 'string' && rendered !== '-' ? rendered : undefined}>{rendered}</Box>;
  };

  return (
    <Paper data-tour="si-record-list" elevation={0} aria-busy={loading} sx={{ p: { xs: 1, sm: 1.5, lg: 2 }, borderRadius: '10px', border: '1px solid #e0e0e0' }}>
      <Box sx={{ mb: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Box component="h2" sx={{ m: 0, fontSize: { xs: 17, sm: FONT.lg }, fontWeight: 700 }}>登记记录</Box>
          <Box sx={{ color: 'text.secondary', fontSize: 12 }}>记录状态、送样信息和处理时间{isSystemAdmin && <>
            <Box component="span" sx={{ display: cardLayout ? 'none' : 'inline' }}> · 右键对应列可编辑全局设置</Box>
            <Box component="span" sx={{ display: cardLayout ? 'inline' : 'none' }}> · 点击字段设置图标可编辑全局配置</Box>
          </>}</Box>
          {(onOpenExport || onExportArchive) && !notificationRecordId && (
            <Button variant="outlined" size="small" startIcon={<DownloadIcon />} disabled={exportArchiveLoading} onClick={onOpenExport || onExportArchive}
              sx={{ ml: 'auto', borderRadius: R, borderColor: '#1565c0', color: '#1565c0', height: 28, fontSize: 12 }}>
              {exportArchiveLoading ? '导出中…' : '导出'}
            </Button>
          )}
        </Box>
      </Box>

      {!notificationRecordId && <Paper variant="outlined" sx={{ p: { xs: 0.85, sm: 1 }, mb: 1, borderRadius: '10px', bgcolor: '#fafbfd', borderColor: '#e5e9f0' }}>
        <Box role="group" aria-label="登记记录筛选" sx={{ display: 'flex', flexWrap: 'wrap', gap: cardLayout ? 0.6 : 0.75, alignItems: 'center', minWidth: 0, mb: 0, '& .MuiInputBase-root, & .MuiInputLabel-root': { fontSize: 12 } }}>
          <Box component="form" onSubmit={(event: React.FormEvent) => { event.preventDefault(); onKeywordChange(keywordDraft); }} sx={{ display: 'flex', gap: 0.5, minWidth: 0, width: cardLayout ? '100%' : 'auto', alignItems: 'center' }}>
            <TextField
              size="small"
              label="搜索记录"
              placeholder="批号、人员、项目或记录内容"
              value={keywordDraft}
              onChange={event => setKeywordDraft(event.target.value)}
              inputProps={{ maxLength: 120 }}
              sx={{
                minWidth: 0,
                flex: cardLayout ? '1 1 auto' : '0 0 auto',
                width: cardLayout ? 'auto' : 188,
                bgcolor: '#fff',
                '& .MuiInputBase-root': { height: cardLayout ? 34 : 30, fontSize: 12, borderRadius: '6px' },
                '& .MuiInputLabel-root': { fontSize: 12 },
              }}
            />
            <Button size="small" type="submit" variant="outlined" sx={{ height: cardLayout ? 34 : 30, minHeight: cardLayout ? 34 : 30, minWidth: 0, px: 1, fontSize: 12, borderRadius: '6px', borderColor: '#d0d7e2', bgcolor: '#fff', flexShrink: 0 }}>搜索</Button>
          </Box>
          <FormControl size="small" sx={{ width: cardLayout ? 'auto' : 124, flex: cardLayout ? '1 1 112px' : '0 0 auto', minWidth: 0, maxWidth: '100%', bgcolor: '#fff', '& .MuiInputBase-root': { height: cardLayout ? 34 : 30, fontSize: 12, borderRadius: '6px' } }}>
            <InputLabel>检测类型</InputLabel>
            <Select value={typeFilter} label="检测类型" onChange={event => onTypeChange(event.target.value)}>
              <MenuItem value="">全部检测类型</MenuItem>
              {typeOptions.map(type => <MenuItem key={type.value} value={type.value}>{type.label}</MenuItem>)}
            </Select>
          </FormControl>
          <FormControl size="small" sx={{ width: cardLayout ? 'auto' : 104, flex: cardLayout ? '1 1 92px' : '0 0 auto', minWidth: 0, maxWidth: '100%', bgcolor: '#fff', '& .MuiInputBase-root': { height: cardLayout ? 34 : 30, fontSize: 12, borderRadius: '6px' } }}>
            <InputLabel>状态</InputLabel>
            <Select value={statusFilter} label="状态" onChange={event => onStatusChange(event.target.value)}>
              {statusOptions.map(status => <MenuItem key={status} value={status}>{status === '全部' ? status : formatStatusLabel(status)}</MenuItem>)}
            </Select>
          </FormControl>
          {showEvalFilter && onEvalStatusChange && (
            <FormControl size="small" sx={{ width: cardLayout ? 'auto' : 104, flex: cardLayout ? '1 1 92px' : '0 0 auto', minWidth: 0, maxWidth: '100%', bgcolor: '#fff', '& .MuiInputBase-root': { height: cardLayout ? 34 : 30, fontSize: 12, borderRadius: '6px' } }}>
              <InputLabel>评价</InputLabel>
              <Select value={evalStatusFilter || '全部'} label="评价" onChange={event => onEvalStatusChange(event.target.value === '全部' ? '' : event.target.value)}>
                <MenuItem value="全部">全部评价</MenuItem>
                <MenuItem value="待评价">待评价</MenuItem>
                <MenuItem value="有效">有效</MenuItem>
                <MenuItem value="无效">无效</MenuItem>
              </Select>
            </FormControl>
          )}
          {cardLayout ? (
            <FormControl size="small" sx={{ flex: '1 1 100px', minWidth: 0, maxWidth: '100%', bgcolor: '#fff', '& .MuiInputBase-root': { height: 34, fontSize: 12, borderRadius: '6px' } }}>
              <InputLabel>时间范围</InputLabel>
              <Select
                value={datePreset === 'week' ? 'this-week' : datePreset}
                label="时间范围"
                onChange={event => {
                  const value = event.target.value as RecordDatePreset | 'custom';
                  if (value === 'custom') {
                    setFilterField('submitted_at');
                    return;
                  }
                  const range = recordDatePreset(value, beijingRecordToday());
                  applyDateRange(range.start, range.end);
                  setDatePreset(value);
                }}
              >
                <MenuItem value="recent-30">近30天</MenuItem>
                <MenuItem value="this-week">本周</MenuItem>
                <MenuItem value="last-week">上周</MenuItem>
                <MenuItem value="recent">近7天</MenuItem>
                <MenuItem value="all">全部历史</MenuItem>
                <MenuItem value="custom">自定义时间</MenuItem>
              </Select>
            </FormControl>
          ) : (
            <Box role="group" aria-label="时间范围" sx={{ display: 'inline-flex', alignItems: 'center', bgcolor: '#eef1f6', p: '2px', borderRadius: '6px', gap: '2px', flexWrap: 'wrap' }}>
              {([['recent-30', '近30天'], ['this-week', '本周'], ['last-week', '上周'], ['recent', '近7天'], ['all', '全部历史']] as const).map(([value, label]) => {
                const active = datePreset === value;
                return (
                  <Button
                    key={value}
                    size="small"
                    aria-pressed={active}
                    onClick={() => { const range = recordDatePreset(value, beijingRecordToday()); applyDateRange(range.start, range.end); setDatePreset(value); }}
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
            <Tooltip title="全部条件作用于授权范围内的记录，先筛选再分页；同列多选为“或”，不同条件为“且”。" arrow>
              <Button size="small" variant="outlined" onClick={() => setFilterField('_action')} sx={{ height: 34, minHeight: 34, px: 1, fontSize: 12, borderRadius: '6px', borderColor: '#d0d7e2', bgcolor: '#fff', flexShrink: 0 }}>按列筛选</Button>
            </Tooltip>
          )}
          <Button size="small" variant="text" onClick={resetFilters} sx={{ height: cardLayout ? 34 : 28, minHeight: cardLayout ? 34 : 28, minWidth: 0, px: 0.75, fontSize: 12, borderRadius: '6px', flexShrink: 0 }}>重置</Button>
          {['this-week', 'last-week', 'week'].includes(datePreset) && startDate && <>
            <Button size="small" aria-label="查看前一周" onClick={() => { const range = shiftRecordWeek(startDate, -1); applyDateRange(range.start, range.end); setDatePreset('week'); }} sx={{ minWidth: 0, px: 0.75, height: cardLayout ? 32 : 26, fontSize: 12 }}>← 前一周</Button>
            <Button size="small" aria-label="查看后一周" onClick={() => { const range = shiftRecordWeek(startDate, 1); applyDateRange(range.start, range.end); setDatePreset('week'); }} sx={{ minWidth: 0, px: 0.75, height: cardLayout ? 32 : 26, fontSize: 12 }}>后一周 →</Button>
          </>}
          <ActiveFilterChips
            compact
            inline
            items={activeFilterItems}
            onRemove={removeActiveFilter}
            onClearAll={resetFilters}
            matched={total}
            total={total}
            scopeHint="全部筛选结果"
          />
          <Typography variant="caption" color="text.secondary" aria-live="polite" sx={{ ml: 'auto', minWidth: 0, fontSize: cardLayout ? 11.5 : 12, whiteSpace: 'nowrap' }}>{loading ? '加载中…' : `共 ${total} 条`}</Typography>
        </Box>
      </Paper>}
      {!notificationRecordId && <SampleInfoFilterDialog field={filterField} columns={filterColumns} filters={columnFilters} labels={filterLabels} loadOptions={loadFilterOptions} rememberOptions={rememberFilterOptions} start={startDate} end={endDate} fontSize={auxFontSize} onFieldChange={setFilterField} onClose={() => setFilterField(null)} onApply={onColumnFilterChange} onApplyTime={applyDateRange} sortable={Boolean(filterField && SORTABLE_FIELDS.has(filterField))} sortField={sortBy} sortDirection={sortDir} onApplySort={(field, direction) => { if (onSortDirect) onSortDirect(field, direction); else onSortChange(field); }} />}

      <Menu open={Boolean(columnMenu)} onClose={() => setColumnMenu(null)}
        anchorReference="anchorPosition"
        anchorPosition={columnMenu ? { left: columnMenu.left, top: columnMenu.top } : undefined}>
        {props.onConfigureActions && <MenuItem onClick={() => { setColumnMenu(null); props.onConfigureActions?.(); }}>操作列位置与按钮顺序</MenuItem>}
        {columnMenu?.targets.map(column => <MenuItem key={column.id} onClick={() => {
          setColumnMenu(null);
          onConfigureColumn?.(column);
        }}>编辑“{column.label}”列（应用所有用户）</MenuItem>)}
      </Menu>

      {loading && records.length === 0 ? <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress size={32} /></Box> : (
        <>
          {loading && <LinearProgress aria-label="正在刷新登记记录" sx={{ mb: 1 }} />}
          <Box sx={{ mb: 1 }}>
            <TableStyleBar
              api={tableStyle}
              actionColorKeys={ACTION_COLOR_KEYS}
              columns={[{ key: '_action', label: '操作' }, ...dataColumns.map(column => ({ key: column.field_key, label: column.label }))]}
              rows={styleRowOptions}
              hasSeq={dataColumns.some(column => column.field_key === 'seq_no')}
              dateColumns={dataColumns.filter(column => column.data_type === 'date').map(column => column.field_key).concat(['submitted_at', 'detection_date', 'sampled_at'])}
              cardLayout={cardLayout}
              summaryDefaultRows={summaryDefaultRows}
              summaryColumns={summaryColumns}
              onPageSizeChange={onPageSizeChange}
            />
          </Box>
          {demoActive && demoRecord && (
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
              向导模拟中：表格第 1 行「示例」与真实登记记录及操作弹窗完全一致，所有操作仅在浏览器内存模拟，<strong>不会写入数据库</strong>（退出向导后自动消失）。
            </Alert>
          )}
          {/* v2.3.35：表格显隐跟随卡片/表格判定，避免「用表格 + 视口小于 1200px」时两边都不渲染。 */}
          {!cardLayout && <TableContainer ref={containerRef} component={Paper} elevation={0} className={extraClass} sx={{ display: cardLayout ? 'none' : 'block', width: '100%', maxHeight: demoActive ? 'none' : '72vh', overflowX: 'hidden', overflowY: demoActive ? 'visible' : 'auto', border: '1px solid #e5e5e5', borderRadius: '10px' }}>
            <Table size="small" stickyHeader={!demoActive} sx={{
              ...(compactTableScale < 1 ? { width: 960, minWidth: 960, zoom: compactTableScale } : { width: '100%', minWidth: 0 }),
              tableLayout: 'fixed',
              ...(demoActive ? {} : stickyHeaderSx),
              ...tableStyle.tableSx,
            }}>
              <colgroup>
                {desktopPhysicalColumnKeys.map(key => <col key={key} style={{ width: columnWidthCss(key) }} />)}
              </colgroup>
              <TableHead><TableRow>
                {desktopPhysicalColumnKeys.map(key => {
                  if (key === '_action') return <TableCell key={key} onContextMenu={event => openColumnMenu(event)} sx={{ ...cellWidthSx(key), fontWeight: 700, fontSize: FONT.sm, verticalAlign: 'middle', overflow: 'hidden', px: 0.25, py: 0.75, '&:hover .record-header-filter-btn': { opacity: 1 }, ...tableStyle.resolver.headerSx(key) }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.25, minWidth: 0 }}>
                      <Box component="span" sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', ...tableStyle.resolver.headerFlowSx(key) }}>操作</Box>
                      {renderHeaderFilterIcon(key, '操作进度')}
                    </Box>
                  </TableCell>;
                  const column = visibleColumnsByKey.get(key)!;
                  const sortable = SORTABLE_FIELDS.has(column.field_key);
                  const shortLabel = resolveRecordHeaderLabel(column.label, tableStyle.spec.headerColumns[column.field_key]);
                  const isSorted = sortBy === column.field_key;
                  return <TableCell key={column.field_key} title={column.label} onContextMenu={event => openColumnMenu(event, column)} sx={{ ...cellWidthSx(column.field_key), position: 'relative', fontWeight: 700, fontSize: FONT.sm, lineHeight: 1.25, verticalAlign: 'middle', overflow: 'hidden', wordBreak: 'normal', px: 0.4, py: 0.75, borderColor: '#e0e0e0', '&:hover .record-header-filter-btn': { opacity: 1 }, ...tableStyle.resolver.headerSx(column.field_key) }}>
                    {/* v2.3.30：恢复拖动调整列宽，拖完写入个人视图，与「表格样式 → 列宽」互通。 */}
                    <ColumnResizeHandle
                      currentWidth={columnWidthPx(column.field_key) || 96}
                      onResize={width => tableStyle.setColumnWidth(column.field_key, width)}
                      onReset={() => tableStyle.setColumnWidth(column.field_key, undefined)}
                    />
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: column.field_key === 'seq_no' ? 'center' : 'space-between', gap: 0.15, minWidth: 0 }}>
                      <Tooltip title={isSorted && sortable ? `${column.label}（当前${sortDir === 'asc' ? '升序' : '降序'}，点击右侧漏斗调整）` : column.label} arrow enterDelay={300} placement="top">
                        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.2, minWidth: 0, flex: '1 1 auto', overflow: 'hidden' }}>
                          <Box component="span" sx={{ flex: '0 1 auto', minWidth: 0, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'keep-all', overflowWrap: 'break-word', lineHeight: 1.25, ...tableStyle.resolver.headerFlowSx(column.field_key) }}>{shortLabel}</Box>
                        </Box>
                      </Tooltip>
                      {renderHeaderFilterIcon(column.field_key, column.label)}
                    </Box>
                  </TableCell>;
                })}
              </TableRow></TableHead>
              {demoActive && demoRecord && (
                <TableBody
                  data-tour="si-demo-row"
                  sx={{
                    '& > tr.si-data-row > td': { px: 0.8, py: 1, height: rowHeight },
                    '& > tr.si-data-row > td[data-col-key="status"], & > tr.si-data-row > td[data-col-key="_action"]': { px: 0.5 },
                    '& > tr.si-data-row > td[data-col-key="seq_no"]': { px: 0.45 },
                  }}
                >
                  <TableRow
                    className="si-data-row"
                    hover
                    sx={{
                      bgcolor: 'rgba(25, 118, 210, 0.06)',
                      boxShadow: 'inset 3px 0 0 #1976d2',
                      verticalAlign: 'top',
                    }}
                  >
                    {desktopPhysicalColumnKeys.map(key => {
                      const column = visibleColumnsByKey.get(key);
                      const styleSx = column ? tableStyle.resolver.cellSx(key, String(demoRecord.id), 0) : {};
                      const flowSx = column ? tableStyle.resolver.flowSx(key, String(demoRecord.id), 0) : {};
                      return <TableCell key={key} data-col-key={key} onContextMenu={event => openColumnMenu(event, column)} sx={[{ ...recordCellSx, ...cellWidthSx(key), overflow: 'hidden' }, styleSx] as any}>
                        {column ? renderColumnValue(demoRecord, column, flowSx, true) : renderConfiguredActions(demoRecord)}
                      </TableCell>;
                    })}
                  </TableRow>
                  {editable(demoRecord) && (
                    <SampleInfoEditRow
                      record={demoRecord}
                      columnCount={desktopTableColumnCount}
                      editColumns={editColumns}
                      editForm={demoEditForm}
                      formatDate={formatDate}
                      onEditFormChange={(k, v) => setDemoEditForm(prev => ({ ...prev, [k]: v }))}
                      onCancel={() => { setDemoEditing(false); setDemoEditForm({}); }}
                      onSave={saveDemoEdit}
                      divisionOptions={divisionOptions}
                      actionColors={tableStyle.spec.actionColors}
                      pending={false}
                    />
                  )}
                </TableBody>
              )}
              <TableBody
                sx={{
                  '& > tr.si-data-row > td': { px: 0.8, py: 1, height: rowHeight },
                  '& > tr.si-data-row > td[data-col-key="status"], & > tr.si-data-row > td[data-col-key="_action"]': { px: 0.5 },
                  '& > tr.si-data-row > td[data-col-key="seq_no"]': { px: 0.45 },
                }}
              >
                {records.length === 0 && !(demoActive && demoRecord) ? (
                  <TableRow><TableCell colSpan={desktopTableColumnCount} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                    暂无符合条件的登记记录
                  </TableCell></TableRow>
                ) : records.map((record, rowIndex) => {
                  const isResubmitted = isResubmittedSampleRecord(record);
                  return (
                  <React.Fragment key={record.id}>
                    <TableRow
                      className="si-data-row"
                      hover
                      sx={{
                        bgcolor: record.status === STATUS_DONE ? '#fbfbfb' : isResubmitted ? '#fffbf5' : '#fff',
                        verticalAlign: 'top',
                      }}
                    >
                      {desktopPhysicalColumnKeys.map((key, colIdx) => {
                        const column = visibleColumnsByKey.get(key);
                        const styleSx = column ? tableStyle.resolver.cellSx(key, String(record.id), rowIndex) : {};
                        const flowSx = column ? tableStyle.resolver.flowSx(key, String(record.id), rowIndex) : {};
                        const stripeSx = isResubmitted && colIdx === 0 ? { boxShadow: 'inset 3px 0 0 #ed6c02' } : {};
                        return <TableCell key={key} data-col-key={key} onContextMenu={event => openColumnMenu(event, column)} sx={[{ ...recordCellSx, ...cellWidthSx(key), overflow: 'hidden' }, styleSx, stripeSx] as any}>
                          {column ? renderColumnValue(record, column, flowSx, true) : renderConfiguredActions(record)}
                        </TableCell>;
                      })}
                    </TableRow>
                    {editable(record) && (
                      <SampleInfoEditRow
                        record={record}
                        columnCount={desktopTableColumnCount}
                        editColumns={editColumns}
                        editForm={editForm}
                        formatDate={formatDate}
                        onEditFormChange={onEditFormChange}
                        onCancel={onCancelEdit}
                        onSave={onSaveEdit}
                        divisionOptions={divisionOptions}
                        actionColors={tableStyle.spec.actionColors}
                        pending={pendingRecordIds.has(record.id)}
                      />
                    )}
                  </React.Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>}

          {cardLayout && (
          <Box sx={{ display: 'grid', gap: 1 }}>
            <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', alignItems: 'center' }}>
              <TextField select size="small" label="记录排序" value={sortBy} onChange={event => onSortChange(event.target.value)} sx={{ minWidth: 136, '& .MuiInputBase-root': { height: 32, fontSize: 12, borderRadius: '6px' }, '& .MuiInputLabel-root': { fontSize: 12 } }}>
                {!visibleColumns.some(column => column.field_key === sortBy) && <MenuItem value={sortBy}>当前排序</MenuItem>}
                {visibleColumns.filter(column => SORTABLE_FIELDS.has(column.field_key)).map(column => <MenuItem key={column.field_key} value={column.field_key}>{column.label}</MenuItem>)}
              </TextField>
              <Button size="small" onClick={() => onSortChange(sortBy)} sx={{ minHeight: 32, fontSize: 12 }}>{sortDir === 'asc' ? '升序 ↑' : '降序 ↓'}</Button>
            </Box>
            {records.length === 0 && !(demoActive && demoRecord) ? <Box sx={{ py: 4, textAlign: 'center', color: 'text.secondary' }}>暂无符合条件的登记记录</Box> : (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: 1, alignItems: 'start', minWidth: 0 }}>
            {(demoActive && demoRecord ? [demoRecord, ...records] : records).map((record, rowIndex) => {
              const isDemo = record.id === DEMO_SI_RECORD_ID;
              const mobileActionsNode = renderConfiguredActions(record, true);
              const isResubmittedCard = isResubmittedSampleRecord(record);
              return (
              <Card key={record.id} data-tour={isDemo ? 'si-demo-row' : undefined} variant="outlined" sx={{ borderRadius: '10px', ...cardBoxSx, ...(isDemo ? { bgcolor: 'rgba(25, 118, 210, 0.06)', borderLeft: '3px solid #1976d2' } : {}), '& details[open] + .compact-record-actions': { display: 'none' } }}>
                <CardContent sx={{ p: 1, '&:last-child': { pb: 1 }, ...tableStyle.resolver.rowSx(String(record.id)) }}>
                  {editable(record) ? <Box onClick={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} sx={{ display: 'grid', gap: 1 }}>
                    {editColumns.filter(column => column.data_type !== 'attachment' && column.field_key !== 'attachment_files').map(column => <DynamicEditField key={column.field_key} column={column} value={(isDemo ? demoEditForm : editForm)[column.field_key] || ''} formatDate={formatDate} onChange={value => { if (isDemo) setDemoEditForm(prev => ({ ...prev, [column.field_key]: value })); else onEditFormChange(column.field_key, value); }} readOnly={record.status === STATUS_RETURN_DRAFT && ['division_id', 'lab_name', 'project_name'].includes(column.field_key)} divisionOptions={divisionOptions} />)}
                    {editColumns.length === 0 && <Typography variant="body2" color="text.secondary">当前检测类型没有配置可编辑字段。</Typography>}
                    <SampleInfoEditActions recordId={record.id} onCancel={() => { if (isDemo) { setDemoEditing(false); setDemoEditForm({}); } else onCancelEdit(); }} onSave={isDemo ? saveDemoEdit : onSaveEdit} actionColors={tableStyle.spec.actionColors} pending={!isDemo && pendingRecordIds.has(record.id)} />
                  </Box> : <>
                    <Box component="details" open={expandedCardIds.has(record.id)} onToggle={event => {
                      const open = (event.currentTarget as HTMLDetailsElement).open;
                      setExpandedCardIds(previous => {
                        if (previous.has(record.id) === open) return previous;
                        const next = new Set(previous);
                        if (open) next.add(record.id); else next.delete(record.id);
                        return next;
                      });
                      if (open) setVisitedCardIds(previous => previous.has(record.id) ? previous : new Set(previous).add(record.id));
                    }}>
                      <Box component="summary" sx={{ cursor: 'pointer', listStyle: 'none', '&::-webkit-details-marker': { display: 'none' }, minHeight: 36, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.75, mb: 0.4 }}>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', minWidth: 0 }}>
                            {tableStyle.spec.table.showSeq && (
                              <Typography component="span" sx={{ fontSize: 12.5, fontWeight: 700, color: 'text.primary', fontVariantNumeric: 'tabular-nums' }}>
                                {isDemo ? '示例记录' : (record.display_seq || `#${record.seq_no ?? '—'}`)}
                              </Typography>
                            )}
                            {isResubmittedCard && (
                              <Chip size="small" label="退回修改" sx={{ height: 18, fontSize: 10, fontWeight: 600, bgcolor: '#fff3e0', color: '#e65100', border: '1px solid #ffcc80', borderRadius: '4px', '& .MuiChip-label': { px: 0.45 } }} />
                            )}
                          </Box>
                          <Typography component="span" variant="caption" color="primary" sx={{ fontSize: 11.5, flexShrink: 0, whiteSpace: 'nowrap' }}>展开 / 收起 ▾</Typography>
                        </Box>
                        <RecordCardSummary card={tableStyle.spec.card} fields={summaryFields(record, rowIndex)} defaultRows={summaryDefaultRows} />
                        {[STATUS_RETURNED, STATUS_RETURN_CONFIRMED, STATUS_RETURN_DRAFT].includes(record.status) && (record.return_reason?.trim() || record.returned_at || record.return_confirmed_at) && visibleColumns.some(column => column.field_key === 'status' && isColumnVisibleForRecord(column, record))
                          && !tableStyle.spec.hiddenColumns.includes('return_reason') && (() => {
                            const returnedTime = record.returned_at ? formatCompactRecordTime(record.returned_at) : null;
                            const confirmedTime = record.return_confirmed_at ? formatCompactRecordTime(record.return_confirmed_at) : null;
                            return (
                              <Box
                                onClick={event => event.preventDefault()}
                                sx={{ mt: 0.5, mb: 0.5, px: 0.75, py: 0.5, border: '1px solid', borderColor: 'warning.light', borderRadius: '4px',
                                  color: 'warning.dark', bgcolor: '#fff8e1', whiteSpace: 'normal', overflowWrap: 'anywhere',
                                  maxHeight: 112, overflowY: 'auto', fontSize: FONT.sm, lineHeight: 1.4 }}>
                                {record.return_reason?.trim() && <Box><Box component="span" sx={{ fontWeight: 700 }}>退回原因：</Box>{record.return_reason}</Box>}
                                {(record.returned_by || returnedTime) && (
                                  <Box sx={{ fontSize: Math.max(10, auxFontSize - 1), color: 'text.secondary', mt: record.return_reason?.trim() ? 0.2 : 0 }}>
                                    退回：{[record.returned_by, returnedTime?.compact].filter(Boolean).join(' · ')}
                                  </Box>
                                )}
                                {[STATUS_RETURN_CONFIRMED, STATUS_RETURN_DRAFT].includes(record.status) && confirmedTime && (
                                  <Box sx={{ fontSize: Math.max(10, auxFontSize - 1), color: 'text.secondary' }}>
                                    确认：{confirmedTime.compact}
                                  </Box>
                                )}
                              </Box>
                            );
                          })()}
                        {isResubmittedCard && (record.returned_at || record.return_confirmed_at) && (
                          <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, mt: 0.4, px: 0.7, py: 0.25, bgcolor: '#fffbf5', borderLeft: '3px solid #ed6c02', borderRadius: '3px', flexWrap: 'wrap' }}>
                            {record.returned_at && <Typography variant="caption" sx={{ color: 'text.secondary', fontSize: Math.max(10, auxFontSize - 1) }}>退回 {formatCompactRecordTime(record.returned_at).compact}</Typography>}
                            {record.return_confirmed_at && <Typography variant="caption" sx={{ color: 'text.secondary', fontSize: Math.max(10, auxFontSize - 1) }}>确认 {formatCompactRecordTime(record.return_confirmed_at).compact}</Typography>}
                          </Box>
                        )}
                      </Box>
                    {visitedCardIds.has(record.id) && <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1 }}>
                      {physicalColumnKeys.filter(key => key === '_action' || visibleColumns.some(column => column.field_key === key && isColumnVisibleForRecord(column, record))).map(key => {
                        const column = visibleColumnsByKey.get(key);
                        const label = column ? resolveRecordHeaderLabel(column.label, tableStyle.spec.headerColumns[column.field_key]) : '操作';
                        const fullWidth = !column || column.data_type === 'attachment' || column.field_key === 'batch_no' || isMultilineColumn(column);
                        return <Box key={key} sx={{ minWidth: 0, borderRadius: R, p: 0.75, gridColumn: fullWidth ? '1 / -1' : 'auto', ...cardFieldBaseSx, ...tableStyle.resolver.visualSx(key, String(record.id), rowIndex) }}>
                          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.5, mb: 0.5 }}>
                            <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{label}</Typography>
                            {isSystemAdmin && <IconButton size="small" aria-label={`设置${label}列`} onClick={event => {
                              if (column) onConfigureColumn?.(column); else openColumnMenu(event);
                            }}><SettingsIcon sx={{ fontSize: 16 }} /></IconButton>}
                            {renderFilterButton(key, column?.label || '操作进度', true)}
                          </Box>
                          {column ? renderColumnValue(record, column, tableStyle.resolver.flowSx(key, String(record.id), rowIndex)) : renderConfiguredActions(record, true)}
                        </Box>;
                      })}
                    </Box>}
                    </Box>
                    {mobileActionsNode && <Box className="compact-record-actions" sx={{ ...mobileRecordActionsSx, mt: 0.75, pt: 0.75, borderTop: `${tableStyle.spec.card.fieldBorderWidth}px solid ${tableStyle.spec.card.fieldBorderColor}` }}>{mobileActionsNode}</Box>}
                  </>}
                </CardContent>
              </Card>
              );
            })}
            </Box>
            )}
          </Box>
          )}

          {!notificationRecordId && <TablePagination component="div" count={total} page={page} onPageChange={(_, nextPage) => onPageChange(nextPage)} rowsPerPage={pageSize} rowsPerPageOptions={[pageSize]} labelRowsPerPage="每页" labelDisplayedRows={({ from, to, count }) => `${from}-${to} / ${count}`} sx={{ '& .MuiTablePagination-toolbar': { minHeight: 52, flexWrap: 'wrap', justifyContent: { xs: 'center', sm: 'flex-end' }, py: 0.5 }, '& .MuiTablePagination-actions': { ml: { xs: 0.5, sm: 2 } } }} />}
        </>
      )}

      {/* Simulated reason dialog for demo row (withdraw / return / revert) */}
      <Dialog open={Boolean(demoReasonDialog)} onClose={() => setDemoReasonDialog(null)} fullWidth maxWidth="xs">
        <DialogTitle>
          {demoReasonDialog?.kind === 'withdraw' ? '撤回取样（示例模拟）' : demoReasonDialog?.kind === 'return' ? '退回登记记录（示例模拟）' : '回退状态（示例模拟）'}
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            DEMO-TOUR-SI-001 · {demoReasonDialog?.kind === 'withdraw' ? '撤回后记录恢复为待取样。' : demoReasonDialog?.kind === 'return' ? '退回后送样人需确认并修改。' : '已检测将回退为待检测，真实操作会写入审计日志。'}（仅前端模拟，不会写入数据库）
          </Typography>
          <TextField
            autoFocus
            label={demoReasonDialog?.kind === 'withdraw' ? '撤回原因' : demoReasonDialog?.kind === 'return' ? '退回原因' : '回退原因'}
            value={demoReasonDialog?.reason || ''}
            onChange={e => setDemoReasonDialog(prev => prev ? { ...prev, reason: e.target.value } : prev)}
            required
            multiline
            minRows={3}
            fullWidth
            inputProps={{ maxLength: 500 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDemoReasonDialog(null)}>取消</Button>
          <Button
            variant="contained"
            color={demoReasonDialog?.kind === 'return' ? 'error' : 'warning'}
            disabled={!demoReasonDialog?.reason.trim()}
            onClick={confirmDemoReason}
          >
            {demoReasonDialog?.kind === 'withdraw' ? '确认撤回' : demoReasonDialog?.kind === 'return' ? '确认退回' : '确认回退'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Simulated workload entry dialog for demo row */}
      <Dialog open={Boolean(demoWorkloadDialog)} onClose={() => setDemoWorkloadDialog(null)} fullWidth maxWidth="xs">
        <DialogTitle>录入工作量（示例模拟）</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            DEMO-TOUR-SI-001 · 模拟录入检测工作量（仅前端模拟，不会写入数据库）。
          </Typography>
          <Box sx={{ display: 'grid', gap: 1.25 }}>
            <TextField
              size="small"
              type="number"
              label="录入数量"
              value={demoWorkloadDialog?.quantity || '1'}
              onChange={e => setDemoWorkloadDialog(prev => prev ? { ...prev, quantity: e.target.value } : prev)}
              inputProps={{ min: 1 }}
            />
            <TextField
              size="small"
              type="number"
              label="倍率"
              value={demoWorkloadDialog?.multiplier || '1'}
              onChange={e => setDemoWorkloadDialog(prev => prev ? { ...prev, multiplier: e.target.value } : prev)}
              inputProps={{ min: 0, step: 0.1 }}
            />
            <TextField
              size="small"
              label="备注（选填）"
              value={demoWorkloadDialog?.notes || ''}
              onChange={e => setDemoWorkloadDialog(prev => prev ? { ...prev, notes: e.target.value } : prev)}
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDemoWorkloadDialog(null)}>取消</Button>
          <Button variant="contained" onClick={confirmDemoWorkload}>确认录入</Button>
        </DialogActions>
      </Dialog>

      {/* Confirm-return traceability dialog */}
      <Dialog open={Boolean(confirmingReturnRecord)} onClose={() => setConfirmingReturnRecord(null)} fullWidth maxWidth="xs">
        <DialogTitle>确认退回</DialogTitle>
        <DialogContent dividers>
          {confirmingReturnRecord && (
            <Box sx={{ display: 'grid', gap: 0.75, fontSize: FONT.sm }}>
              <Box><strong>记录编号：</strong>{confirmingReturnRecord.business_no || `#${confirmingReturnRecord.seq_no ?? confirmingReturnRecord.id}`}</Box>
              <Box><strong>样品批号：</strong>{confirmingReturnRecord.batch_no || '-'}</Box>
              <Box><strong>原送样时间：</strong>{formatDate(confirmingReturnRecord.submitted_at) || '-'}</Box>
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
              if (!target) return;
              if (target.id === DEMO_SI_RECORD_ID) {
                const next = { ...target, status: STATUS_RETURN_DRAFT, return_confirmed_at: nowBeijingStr(), return_confirmed_by: '示例操作人' };
                setDemoRecord(next);
                openDemoEdit(next);
                setDemoSnack('【示例】已确认退回，可直接编辑保存（未写入数据库）');
              } else {
                onConfirmReturn(target);
              }
            }}
            sx={actionColorSx(tableStyle.spec.actionColors, 'confirm')}
          >
            确认并生成修改草稿
          </Button>
        </DialogActions>
      </Dialog>

      <VoidRecordDialog
        open={Boolean(voidingRecord)}
        recordLabel={voidingRecord ? (voidingRecord.business_no || `#${voidingRecord.seq_no ?? voidingRecord.id}`) : ''}
        summary={voidingRecord ? [voidingRecord.user_name, voidingRecord.project_name, voidingRecord.detection_type, `${voidingRecord.quantity ?? 1}个`].filter(Boolean).join(' · ') : undefined}
        returnReason={voidingRecord?.return_reason}
        busy={voidingBusy}
        onCancel={() => !voidingBusy && setVoidingRecord(null)}
        onConfirm={async reason => {
          if (!voidingRecord) return;
          if (voidingRecord.id === DEMO_SI_RECORD_ID) {
            setDemoRecord(prev => prev ? {
              ...prev,
              status: STATUS_VOIDED,
              void_reason: reason || prev.return_reason || '退回后作废',
              voided_by: '示例操作人',
              voided_at: nowBeijingStr(),
            } : prev);
            setVoidingRecord(null);
            setDemoSnack('【示例】记录已作废（未写入数据库）');
            return;
          }
          if (!onVoid) return;
          setVoidingBusy(true);
          try {
            await onVoid(voidingRecord, reason);
            setVoidingRecord(null);
          } catch {
            // 错误提示由父页面 Snackbar 展示，保留弹窗方便重试
          } finally {
            setVoidingBusy(false);
          }
        }}
      />

      <SampleEvaluationDialog
        open={Boolean(evaluatingRecord)}
        record={evaluatingRecord}
        onClose={() => setEvaluatingRecord(null)}
        onUpdated={updated => {
          setEvaluatingRecord(updated);
          onEvaluationUpdated?.(updated);
        }}
      />

      <Snackbar open={Boolean(demoSnack)} autoHideDuration={3000} onClose={() => setDemoSnack('')} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity="success" sx={{ borderRadius: R }} onClose={() => setDemoSnack('')}>{demoSnack}</Alert>
      </Snackbar>
    </Paper>
  );
});

export default SampleInfoRecordList;
