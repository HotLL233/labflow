import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Box,
  Typography,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Button,
  CircularProgress,
  Alert,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Chip,
  Snackbar,
  IconButton,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Grid,
  Checkbox,
  ListItemText,
  Tabs,
  Tab,
  Tooltip,
} from "@mui/material";
import DownloadIcon from "@mui/icons-material/Download";
import EditIcon from "@mui/icons-material/Edit";
import DeleteForeverIcon from "@mui/icons-material/DeleteForever";
import DeleteIcon from "@mui/icons-material/Delete";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import dayjs from "dayjs";
import isoWeek from "dayjs/plugin/isoWeek";
import StatsCards from "../components/StatsCards";
import StatsChartPanel from "../components/StatsChartPanel";
import StatsCardChartGlyph from "../components/StatsCardChartGlyph";
import DateRangePicker from "../components/DateRangePicker";
import ConfirmDialog from "../components/ConfirmDialog";
import WorkloadExportDialog from "../components/WorkloadExportDialog";
import PreviewTable from "../components/PreviewTable";
import WorkloadTypeSummary from "../components/WorkloadTypeSummary";
import AuxiliaryStatsRecords from "../components/AuxiliaryStatsRecords";
import RecordMetadataEditor, { type RecordMetadataSource } from "../components/RecordMetadataEditor";
import StepGroupChange, { type StepGroupView } from "../components/StepGroupChange";
import { client, requireApiSuccess } from "../api/http";
import { canDeleteAuxiliaryRecord, canEditAuxiliaryRecord, getPersonRecords, patchDetectionRecord, personRecordKey, type PersonRecordRow } from "../api/personRecords";
import { deleteRecordTarget, type RecordMetadataWrite } from "../api/recordMaintenance";
import { getWorkloadReport, type WorkloadBreakdown, type WorkloadReportQuery } from "../api/workloadReport";
import type { PageLayout } from "../components/PageSectionEditor";
import { validRecordDate } from "../utils/recordDateRange";
import { workloadPersonKey } from "../utils/workloadMatrix";
import { STAT_CARDS, STAT_CARD_PERMISSIONS, type TabValue } from "./statsConfig";
export type { TabValue } from "./statsConfig";
import { adaptiveCellSx, adaptiveDateCellSx, adaptiveTableSx, formatDateTimeDisplay, getAdaptiveColumnWidths } from "../utils/adaptiveColumns";
import { recordCellSx } from "../utils/recordCellStyles";
import { useUser } from "../UserContext";
import { hasPermission as hasPermissionKey } from "../constants/permissions";
import { BUSINESS_COLORS, FONT } from "../constants/designTokens";
import {
  getStatsSummary,
  getStatsByType,
  getStatsByProject,
  getStatsByInstrument,
  getStatsByUser,
  getStatsByDivision,
  exportExcel,
  getGroups,
  updateRecord,
  getWorkloadMethodOptions,
  deleteRecord,
  deleteRecordsByUser,
  getPreviewSheet1,
  getPreviewSheet2,
  getPreviewSheet3,
  getPreviewSheet4,
  getPreviewSheet5,
  getPreviewSheet6,
  getPreviewSheet7,
  getPreviewSheet8,
  getPreviewSheet9,
  getPreviewSheet10,
  getPreviewSheet11,
  getPreviewSheet13,
  getExportFilterOptions,
  getSetting,
} from "../api/client";
import type {
  StatsSummary,
  ProjectGroup,
  StatsDetail,
  WorkRecord,
  Method,
  TypeStats,
  ProjectStats,
  InstrumentStats,
  UserStats,
  DivisionStats,
  Division,
  Sheet1Data,
  Sheet2Row,
  Sheet3Row,
  Sheet4Row,
  AnalysisSheet5Row,
  Sheet6Row,
  Sheet7Row,
  Sheet8Row,
  Sheet9Row,
  Sheet10Row,
  AnalysisSheet11Row,
  Sheet13Row,
} from "../types";


dayjs.extend(isoWeek);

const R = "8px";
const cardSx = {
  p: 1.5,
  borderRadius: '10px',
  cursor: "pointer",
  background: '#fff',
  border: '1px solid #dbe2ec',
  boxShadow: 'none',
  transition: 'border-color 0.15s',
  "&:hover": {
    bgcolor: '#f8fafc',
  },
  '&:focus-visible': { outline: '2px solid #1976d2', outlineOffset: 2 },
};
const tablePaperSx = {
  borderRadius: '10px',
  background: '#fff',
  border: '1px solid #dbe2ec',
  boxShadow: 'none',
};
const userLogWrapCellSx = recordCellSx;
const userLogNowrapCellSx = recordCellSx;
const chipSx = {
  bgcolor: "rgba(25,118,210,0.08)",
  color: "#1976d2",
  fontWeight: 600,
  borderRadius: R,
};

function previewProjectTotals(rows: Sheet1Data): Map<string, number> {
  const totals = new Map<string, number>();
  rows.forEach(row => {
    const key = JSON.stringify([row[0], row[1]]);
    totals.set(key, (totals.get(key) || 0) + (row[5] || 0));
  });
  return totals;
}

const StatsPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchRef = useRef(searchParams);
  searchRef.current = searchParams;
  const updateSearch = (values: Record<string, string | null>, replace = true) => {
    const next = new URLSearchParams(searchRef.current);
    Object.entries(values).forEach(([key, value]) => value == null ? next.delete(key) : next.set(key, value));
    searchRef.current = next;
    setSearchParams(next, { replace, preventScrollReset: true });
  };
  const fromManage = searchParams.get("from") === "manage";
  const { user } = useUser();
  const requestedReport = searchParams.get('report');
  const ac = STAT_CARDS.find(card => card.key === requestedReport)?.key ?? null;
  const portalScroll = useRef(0);
  const setAc = (report: TabValue | null) => {
    if (!ac && report) portalScroll.current = window.scrollY;
    updateSearch({ report }, false);
    requestAnimationFrame(() => window.scrollTo(0, report ? 0 : portalScroll.current));
  };
  const s = searchParams.get('start') ?? dayjs().format('YYYY-MM-DD');
  const e = searchParams.get('end') ?? dayjs().format('YYYY-MM-DD');
  const setS = (date: string) => updateSearch({ start: date });
  const setE = (date: string) => updateSearch({ end: date });
  const validRange = validRecordDate(s) && validRecordDate(e) && s <= e;
  const [layout, setLayout] = useState<PageLayout | null>(null);
  const [layoutError, setLayoutError] = useState('');
  const [layoutRevision, setLayoutRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setLayoutError('');
    getSetting('layout_stats').then(response => {
      if (response.code !== 0) throw new Error(response.message || '统计布局配置读取失败');
      const value = response.data ? JSON.parse(response.data.value) as PageLayout : null;
      if (value !== null && (typeof value !== 'object' || Array.isArray(value) || !value.sections || typeof value.sections !== 'object' || Array.isArray(value.sections))) throw new Error('统计布局配置格式不正确');
      if (active) setLayout(value);
    }).catch(error => { if (active) setLayoutError(error?.message || '统计布局配置读取失败'); });
    return () => { active = false; };
  }, [layoutRevision, user?.id]);
  const [ld, setLd] = useState(false);
  const [er, setEr] = useState("");
  const [sm, setSm] = useState<StatsSummary | null>(null);
  const [dt, setDt] = useState<StatsDetail[]>([]);
  const [trendDetails, setTrendDetails] = useState<StatsDetail[]>([]);
  const [gf, setGf] = useState(0);
  const [includePendingOwnership, setIncludePendingOwnership] = useState(false);
  const [detectionDivisions, setDetectionDivisions] = useState<Division[]>([]);
  const [sendingDivisions, setSendingDivisions] = useState<Division[]>([]);
  const [selectedDetectionDivisions, setSelectedDetectionDivisions] = useState<number[]>([]);
  const [selectedSendingDivisions, setSelectedSendingDivisions] = useState<number[]>([]);
  const EXPORT_SHEETS = [
    ['sheet1', '送样实验室-项目-方法'], ['sheet2', '仪器汇总'], ['sheet3', '项目汇总'],
    ['sheet4', '送样实验室汇总'], ['sheet5', '检测记录明细'], ['sheet6', '检测人员汇总'],
    ['sheet7', '送样实验室总表'], ['sheet8', '项目总表'], ['sheet9', '仪器总表'],
    ['sheet10', '检测类型汇总'], ['sheet11', '检测部门-送样部门汇总'],
    ['sheet12', '辅助工作明细表'], ['sheet13', '人员工作量汇总'],
  ] as const;
  const [selectedExportSheets, setSelectedExportSheets] = useState<string[]>(() => EXPORT_SHEETS.map(([key]) => key));
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [byType, setByType] = useState<TypeStats[]>([]);
  const [byProject, setByProject] = useState<ProjectStats[]>([]);
  const [byInstrument, setByInstrument] = useState<InstrumentStats[]>([]);
  const [satSort, setSatSort] = useState<'rate' | 'quantity' | 'duration' | 'name'>('rate');
  const [satStatusFilter, setSatStatusFilter] = useState<'all' | 'overload' | 'high' | 'normal' | 'idle' | 'unconfigured'>('all');
  const [satTypeFilter, setSatTypeFilter] = useState('');
  const [satHideUnconfigured, setSatHideUnconfigured] = useState(false);
  const [byUser, setByUser] = useState<UserStats[]>([]);
  const [byDivision, setByDivision] = useState<DivisionStats[]>([]);
  const [s1d, setS1d] = useState<Sheet1Data>([]);
  const [s2d, setS2d] = useState<Sheet2Row[]>([]);
  const [s3d, setS3d] = useState<Sheet3Row[]>([]);
  const [s4d, setS4d] = useState<Sheet4Row[]>([]);
  const [s5d, setS5d] = useState<AnalysisSheet5Row[]>([]);
  const [s6d, setS6d] = useState<Sheet6Row[]>([]);
  const [s7d, setS7d] = useState<Sheet7Row[]>([]);
  const [s8d, setS8d] = useState<Sheet8Row[]>([]);
  const [s9d, setS9d] = useState<Sheet9Row[]>([]);
  const [s10d, setS10d] = useState<Sheet10Row[]>([]);
  const [s11d, setS11d] = useState<AnalysisSheet11Row[]>([]);
  const [s13d, setS13d] = useState<Sheet13Row[]>([]);
  const [personSummaryView, setPersonSummaryView] = useState<'people' | 'types'>('people');
  const [typeSummaryResetKey, setTypeSummaryResetKey] = useState(0);
  const [dataRevision, setDataRevision] = useState(0);
  const [auxiliarySummary, setAuxiliarySummary] = useState<WorkloadBreakdown[]>([]);
  const [auxiliarySummaryLoading, setAuxiliarySummaryLoading] = useState(false);
  const [auxiliarySummaryError, setAuxiliarySummaryError] = useState('');
  const [ul, setUl] = useState<PersonRecordRow[]>([]);
  const [ull, setUll] = useState(false);
  const [ulp, setUlp] = useState(1);
  const [ult, setUlt] = useState(0);
  const [personRowsQuery, setPersonRowsQuery] = useState("");
  const [editHighItem, setEditHighItem] = useState<Record<number, string>>({});
  const [uf, setUf] = useState(searchParams.get("subject_user_id") || "");
  const [personOptions, setPersonOptions] = useState<UserStats[]>([]);
  const [auxiliaryPageSize, setAuxiliaryPageSize] = useState(50);
  const PS = ac === "auxiliary-log" ? auxiliaryPageSize : 100;
  const [edo, setEdo] = useState(false);
  const [ef, setEf] = useState({
    id: 0,
    user_name: "",
    quantity: 0,
    recorded_at: "",
    method_id: 0,
    multiplier: "1",
    notes: "",
  });
  const [editContext, setEditContext] = useState<{ revision: string; record: WorkRecord; notes: string; step_work: StepGroupView | null } | null>(null);
  const [editMethods, setEditMethods] = useState<Method[]>([]);
  const [editSaving, setEditSaving] = useState(false);
  const editSession = useRef(0);
  const editPending = useRef(false);
  const [ee, setEe] = useState("");
  const [duo, setDuo] = useState(false);
  const [dun, setDun] = useState("");
  const [dul, setDul] = useState(false);
  const [sdr, setSdr] = useState<WorkRecord | null>(null);
  const [auxiliaryDeleteRecord, setAuxiliaryDeleteRecord] = useState<PersonRecordRow | null>(null);
  const [auxiliaryDeleting, setAuxiliaryDeleting] = useState(false);
  const [auxiliaryDeleteError, setAuxiliaryDeleteError] = useState("");
  const auxiliaryDeletePending = useRef(false);
  const [auxiliaryEditRecord, setAuxiliaryEditRecord] = useState<RecordMetadataSource | null>(null);
  // 各 Sheet 筛选状态
  const [fUser, setFUser] = useState(searchParams.get("subject_user_id") || "");
  const [fLab, setFLab] = useState(""); // sheet1/4/7 按实验室筛选
  const [fProject, setFProject] = useState(""); // sheet1/3/8 按项目筛选
  const [fInstrument, setFInstrument] = useState(""); // sheet2/9 按仪器筛选
  const [fMethod, setFMethod] = useState(""); // sheet10 filter
  const canViewRoleStats = !!(
    user?.is_admin ||
    ["records:work:view-scope", "records:work:view-all", "stats:workload:view-all"].some(key => hasPermissionKey(user?.permissions || [], key))
  );
  const personLogActive = ac === "user-log" || ac === "auxiliary-log";
  const canChoosePerson = canViewRoleStats || Boolean(user?.is_analysis_public_account);
  const requestedSubject = Number(searchParams.get("subject_user_id"));
  const deniedRequestedSubject = !canChoosePerson && requestedSubject > 0 && requestedSubject !== user?.id;
  const selectedPerson = personLogActive ? (canChoosePerson ? Number(uf) || undefined : user?.id) : canViewRoleStats ? Number(fUser) || undefined : user?.id;
  const canMutateDetection = (record: WorkRecord) => Boolean(user && (user.is_admin || hasPermissionKey(user.permissions || [], "entry:workload")) &&
    (canViewRoleStats || (user.is_analysis_public_account ? record.created_by_user_id === user.id : record.subject_user_id === user.id)));
  const activeLab = ["sheet1", "sheet3", "sheet4", "sheet7"].includes(ac || "") ? fLab || undefined : undefined;
  const activeProject = ["sheet1", "sheet3", "sheet4", "sheet8"].includes(ac || "") ? fProject || undefined : undefined;
  const activeInstrument = ["sheet2", "sheet9"].includes(ac || "") ? fInstrument || undefined : undefined;
  const activeMethod = ac === "sheet10" ? fMethod || undefined : undefined;
  const analysisParams = useMemo(() => ({
    subject_user_id: selectedPerson,
    lab_name: activeLab,
    project_name: activeProject,
    instrument_code: activeInstrument,
    method_name: activeMethod,
    detection_division_ids: selectedDetectionDivisions.length ? selectedDetectionDivisions.join(",") : undefined,
    sending_division_ids: selectedSendingDivisions.length ? selectedSendingDivisions.join(",") : undefined,
    include_pending_ownership: includePendingOwnership || undefined,
  }), [selectedPerson, activeLab, activeProject, activeInstrument, activeMethod, selectedDetectionDivisions.join(','), selectedSendingDivisions.join(','), includePendingOwnership]);
  const projectTotals = useMemo(() => previewProjectTotals(s1d), [s1d]);
  const canExportStats = !!(
    user?.is_admin ||
    hasPermissionKey(user?.permissions || [], "stats:workload:export")
  );
  const currentUserName = user?.username || "";
  const personOptionLabel = (person: UserStats) => {
    const ids = personOptions.filter(item => item.user_name === person.user_name && item.user_id != null).map(item => item.user_id!).sort((a, b) => a - b);
    return ids.length > 1 ? `${person.user_name}（同名账号 ${ids.indexOf(person.user_id!) + 1}）` : person.user_name;
  };
  const si = dayjs(s).format("YYYY-MM-DDTHH:mm:ss");
  const ei = dayjs(e).endOf("day").format("YYYY-MM-DDTHH:mm:ss");
  const typeSummaryActive = ac === 'sheet13' && personSummaryView === 'types';
  const typeSummaryQuery = useMemo<WorkloadReportQuery>(() => ({
    start: dayjs(s).format('YYYY-MM-DD'), end: dayjs(e).format('YYYY-MM-DD'), view: canViewRoleStats ? 'scope' : 'mine', subject_user_id: selectedPerson,
    detection_division_ids: selectedDetectionDivisions.length ? selectedDetectionDivisions.join(',') : undefined,
    sending_division_ids: selectedSendingDivisions.length ? selectedSendingDivisions.join(',') : undefined,
    include_pending_ownership: includePendingOwnership || undefined,
  }), [si, ei, canViewRoleStats, selectedPerson, selectedDetectionDivisions.join(','), selectedSendingDivisions.join(','), includePendingOwnership]);
  const visibleStatCards = STAT_CARDS.filter(
    (card) =>
      user?.is_admin ||
      hasPermissionKey(user?.permissions || [], STAT_CARD_PERMISSIONS[card.key]),
  );
  const canOpenTab = (tab: TabValue) => visibleStatCards.some(card => card.key === tab);
  const auxiliaryChartSupported = canViewRoleStats || !user?.is_analysis_public_account;
  const auxiliaryQueryKey = JSON.stringify([typeSummaryQuery, dataRevision, user?.id]);
  const [auxiliaryLoadedKey, setAuxiliaryLoadedKey] = useState('');
  useEffect(() => {
    let active = true;
    if (ac !== 'auxiliary-log' || !canOpenTab(ac) || !validRange || !auxiliaryChartSupported) { setAuxiliarySummaryLoading(false); return; }
    setAuxiliarySummaryLoading(true);
    setAuxiliarySummaryError('');
    getWorkloadReport({ ...typeSummaryQuery, sending_division_ids: undefined, kind: 'auxiliary', compact_type_summary: true, include_people: false, page_size: 1 }).then(response => {
      if (!active) return;
      if (response.code !== 0 || !response.data) throw new Error(response.message || '辅助工作图表加载失败');
      setAuxiliarySummary(response.data.breakdowns.auxiliary_method || []);
      setAuxiliaryLoadedKey(auxiliaryQueryKey);
    }).catch(error => { if (active) setAuxiliarySummaryError(error?.message || '辅助工作图表加载失败'); })
      .finally(() => { if (active) setAuxiliarySummaryLoading(false); });
    return () => { active = false; };
  }, [ac, auxiliaryQueryKey, validRange, auxiliaryChartSupported, user?.id, user?.permissions, user?.is_admin]);


  useEffect(() => {
    if (!validRange) return;
    getExportFilterOptions({
      start: si,
      end: ei,
      detection_division_ids: selectedDetectionDivisions.length ? selectedDetectionDivisions.join(",") : undefined,
      include_pending_ownership: includePendingOwnership || undefined,
    }).then(r => {
      if (r.code !== 0 || !r.data) return;
      setDetectionDivisions(r.data.detection_departments as Division[]);
      setSendingDivisions(r.data.sending_departments as Division[]);
      const available = new Set(r.data.sending_departments.map(item => item.id));
      setSelectedSendingDivisions(current => current.filter(id => available.has(id)));
    }).catch(() => {});
  }, [si, ei, validRange, selectedDetectionDivisions.join(','), includePendingOwnership]);
  const userLogWidths = useMemo(() => getAdaptiveColumnWidths(ul.map(row => ({
    ...row.normal_record, ...row, group_name: row.kind === "auxiliary" ? "" : row.lab,
    project_name: row.kind === "auxiliary" ? "" : row.project, method_name: row.method,
    method_type: row.type, instrument_code: row.kind === "auxiliary" ? "" : row.instrument,
    high_item: row.normal_record?.high_item, multiplier: row.normal_record?.multiplier,
  })), [
    { key: "seq", header: "序号", fixed: 44, getValue: (_r) => "" },
    { key: "recorded_at", header: "日期时间", fixed: 118, getValue: (r) => r.recorded_at ? dayjs(r.recorded_at).format("YYYY-MM-DD HH:mm:ss") : "" },
    { key: "user_name", header: "检测人", min: 58, max: 96, getValue: (r) => r.user_name },
    { key: "group_name", header: "实验室", min: 62, max: 110, getValue: (r) => (r.group_name || "").split(",")[0].trim() },
    { key: "project_name", header: "项目", min: 70, max: 140, getValue: (r) => r.project_name },
    { key: "high_item", header: "高项", min: 70, max: 120, getValue: (r) => (r as any).high_item },
    { key: "method_name", header: "方法", min: 140, max: 260, getValue: (r) => r.method_name },
    { key: "method_type", header: "类型", min: 58, max: 100, getValue: (r) => r.method_type },
    { key: "instrument", header: "仪器", min: 62, max: 120, getValue: (r) => r.instrument_code || "" },
    { key: "quantity", header: "数量", fixed: 56, getValue: (r) => r.quantity },
    { key: "multiplier", header: "单价倍率", fixed: 78, getValue: (r) => r.multiplier ?? 1.0 },
    { key: "actions", header: "操作", fixed: 76, getValue: (_r) => "" },
  ]), [ul]);
  const toolbarOptions = useMemo(() => {
    const unique = (values: Array<string | null | undefined>) =>
      [...new Set(values.filter((value): value is string => Boolean(value)))].sort();
    return {
      labs: unique([...s1d.map(row => row[0]), ...s3d.map(row => row.lab), ...s4d.map(row => row.lab), ...s7d.map(row => row.lab)]),
      projects: unique([...s1d.map(row => row[1]), ...s3d.map(row => row.project), ...s4d.map(row => row.project), ...s8d.map(row => row.project)]),
      instruments: unique([...s2d.map(row => row.instrument), ...s9d.map(row => row.instrument)]),
      methods: unique(s10d.map(row => row.method)),
    };
  }, [s1d, s2d, s3d, s4d, s5d, s6d, s7d, s8d, s9d, s10d, s13d]);

  const saturationChipColor = (status?: string): "default" | "info" | "success" | "warning" | "error" => {
    switch (status) {
      case "空闲":
        return "info";
      case "正常":
        return "success";
      case "高负荷":
        return "warning";
      case "饱和":
      case "超负荷":
        return "error";
      default:
        return "default";
    }
  };

  const renderInstrumentSaturationSection = () => {
    const baseRows = fInstrument
      ? byInstrument.filter((item) => item.instrument === fInstrument)
      : byInstrument;
    if (!baseRows.length) return null;

    const bucketOf = (item: InstrumentStats): 'overload' | 'high' | 'normal' | 'idle' | 'unconfigured' => {
      if (!item.duration_record_count) return 'unconfigured';
      const status = item.saturation_status || '';
      if (status === '饱和' || status === '超负荷') return 'overload';
      if (status === '高负荷') return 'high';
      if (status === '正常') return 'normal';
      return 'idle';
    };

    const counts = { all: baseRows.length, overload: 0, high: 0, normal: 0, idle: 0, unconfigured: 0 };
    const typeSet = new Set<string>();
    baseRows.forEach((item) => {
      counts[bucketOf(item)] += 1;
      if (item.instrument_type) typeSet.add(item.instrument_type);
    });
    const typeOptions = [...typeSet].sort((a, b) => a.localeCompare(b, 'zh-CN'));

    const filteredRows = baseRows
      .filter((item) => {
        if (satTypeFilter && item.instrument_type !== satTypeFilter) return false;
        const bucket = bucketOf(item);
        if (satHideUnconfigured && bucket === 'unconfigured') return false;
        if (satStatusFilter !== 'all' && bucket !== satStatusFilter) return false;
        return true;
      })
      .sort((a, b) => {
        if (satSort === 'name') return a.instrument.localeCompare(b.instrument, 'zh-CN');
        if (satSort === 'quantity') return b.total_quantity - a.total_quantity || a.instrument.localeCompare(b.instrument, 'zh-CN');
        if (satSort === 'duration') {
          const aHas = Number(a.duration_record_count ?? 0) > 0;
          const bHas = Number(b.duration_record_count ?? 0) > 0;
          if (aHas !== bHas) return aHas ? -1 : 1;
          return Number(b.total_duration_minutes ?? 0) - Number(a.total_duration_minutes ?? 0) || b.total_quantity - a.total_quantity;
        }
        const aHas = Number(a.duration_record_count ?? 0) > 0;
        const bHas = Number(b.duration_record_count ?? 0) > 0;
        if (aHas !== bHas) return aHas ? -1 : 1;
        if (aHas) return Number(b.saturation_rate ?? 0) - Number(a.saturation_rate ?? 0) || b.total_quantity - a.total_quantity;
        return b.total_quantity - a.total_quantity || a.instrument.localeCompare(b.instrument, 'zh-CN');
      });

    const periodDays = Math.max(1, dayjs(e).diff(dayjs(s), 'day') + 1);
    const barColorFor = (bucket: ReturnType<typeof bucketOf>) => {
      if (bucket === 'overload') return '#dc2626';
      if (bucket === 'high') return '#d97706';
      if (bucket === 'normal') return '#16a34a';
      if (bucket === 'idle') return '#0284c7';
      return '#94a3b8';
    };
    const pillPalette: Record<'all' | 'overload' | 'high' | 'normal' | 'idle' | 'unconfigured', { label: string; color: string; bg: string; border: string }> = {
      all: { label: '全部', color: '#334155', bg: '#f1f5f9', border: '#cbd5e1' },
      overload: { label: '饱和/超负荷', color: '#b91c1c', bg: '#fef2f2', border: '#fecaca' },
      high: { label: '高负荷', color: '#b45309', bg: '#fffbeb', border: '#fde68a' },
      normal: { label: '正常', color: '#15803d', bg: '#f0fdf4', border: '#bbf7d0' },
      idle: { label: '空闲', color: '#0369a1', bg: '#f0f9ff', border: '#bae6fd' },
      unconfigured: { label: '未配置时长', color: '#64748b', bg: '#f8fafc', border: '#cbd5e1' },
    };
    const statusChipStyle = (status?: string) => {
      switch (status) {
        case '饱和':
        case '超负荷':
          return { bgcolor: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca' };
        case '高负荷':
          return { bgcolor: '#fffbeb', color: '#b45309', border: '1px solid #fde68a' };
        case '正常':
          return { bgcolor: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0' };
        case '空闲':
          return { bgcolor: '#f0f9ff', color: '#0369a1', border: '1px solid #bae6fd' };
        default:
          return { bgcolor: '#f1f5f9', color: '#64748b', border: '1px solid #e2e8f0' };
      }
    };
    const formatDurationHours = (minutes: number) => (
      minutes > 0 && minutes < 60
        ? `${minutes.toFixed(0)} min`
        : `${(minutes / 60).toFixed(1)} h`
    );

    return (
      <Paper variant="outlined" sx={{ mt: 2, p: { xs: 1.25, sm: 2 }, borderRadius: '10px', borderColor: '#e2e8f0' }}>
        <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 0.75 }}>
          <Typography variant="subtitle1" fontWeight={700} sx={{ fontSize: 15 }}>
            仪器检测量与饱和状态
          </Typography>
          <Typography variant="caption" color="text.secondary">
            累计检测时长 = 方法单次检测时长 × 数量；气/液相默认 24 h/天，其余默认 8 h/天（可在仪器管理中调整）
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1.25 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.65, alignItems: 'center' }}>
            {(['all', 'overload', 'high', 'normal', 'idle', 'unconfigured'] as const).map((key) => {
              if (key !== 'all' && counts[key] === 0 && satStatusFilter !== key) return null;
              const meta = pillPalette[key];
              const active = satStatusFilter === key;
              return (
                <Chip
                  key={key}
                  size="small"
                  label={`${meta.label} ${counts[key]}`}
                  clickable
                  aria-pressed={active}
                  onClick={() => setSatStatusFilter((prev) => (prev === key && key !== 'all' ? 'all' : key))}
                  sx={{
                    height: 26,
                    fontSize: 12,
                    fontWeight: active ? 700 : 500,
                    borderRadius: '6px',
                    color: active ? '#fff' : meta.color,
                    bgcolor: active ? (key === 'all' ? '#334155' : barColorFor(key)) : meta.bg,
                    border: `1px solid ${active ? 'transparent' : meta.border}`,
                    '&:hover': {
                      bgcolor: active ? (key === 'all' ? '#1e293b' : barColorFor(key)) : meta.bg,
                      filter: active ? 'none' : 'brightness(0.97)',
                    },
                  }}
                />
              );
            })}
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75 }}>
            {typeOptions.length > 1 && (
              <FormControl size="small" sx={{ minWidth: 108, '& .MuiOutlinedInput-root': { height: 28, fontSize: 12, borderRadius: '6px', bgcolor: '#fff' }, '& .MuiInputLabel-root': { fontSize: 11.5 } }}>
                <InputLabel>仪器类型</InputLabel>
                <Select value={satTypeFilter} label="仪器类型" onChange={(event) => setSatTypeFilter(event.target.value)}>
                  <MenuItem value="">全部类型</MenuItem>
                  {typeOptions.map((type) => <MenuItem key={type} value={type}>{type}</MenuItem>)}
                </Select>
              </FormControl>
            )}
            <Box role="group" aria-label="饱和状态排序" sx={{ display: 'inline-flex', alignItems: 'center', bgcolor: '#eef1f6', p: '2px', borderRadius: '6px', gap: '2px' }}>
              {([['rate', '按饱和率'], ['quantity', '按检测量'], ['duration', '按时长'], ['name', '按名称']] as const).map(([key, label]) => {
                const active = satSort === key;
                return (
                  <Button
                    key={key}
                    size="small"
                    aria-pressed={active}
                    onClick={() => setSatSort(key)}
                    sx={{
                      height: 24,
                      minHeight: 24,
                      minWidth: 0,
                      px: 0.9,
                      fontSize: 11.5,
                      fontWeight: active ? 600 : 500,
                      borderRadius: '5px',
                      bgcolor: active ? '#fff' : 'transparent',
                      color: active ? 'primary.main' : '#475569',
                      boxShadow: active ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
                      '&:hover': { bgcolor: active ? '#fff' : 'rgba(255,255,255,0.65)' },
                    }}
                  >
                    {label}
                  </Button>
                );
              })}
            </Box>
            {counts.unconfigured > 0 && (
              <Button
                size="small"
                variant={satHideUnconfigured ? 'contained' : 'outlined'}
                onClick={() => setSatHideUnconfigured((prev) => !prev)}
                sx={{
                  height: 28,
                  minHeight: 28,
                  px: 1,
                  fontSize: 11.5,
                  borderRadius: '6px',
                  ...(satHideUnconfigured
                    ? { bgcolor: '#334155', '&:hover': { bgcolor: '#1e293b' } }
                    : { borderColor: '#cbd5e1', color: '#475569', bgcolor: '#fff' }),
                }}
              >
                {satHideUnconfigured ? '已隐藏未配置' : '隐藏未配置'}
              </Button>
            )}
          </Box>
        </Box>
        <TableContainer>
          <Table size="small" sx={{ minWidth: 740, '& th:not(:last-of-type), & td:not(:last-of-type)': { borderRight: '1px solid #eef2f6' }, '& th': { bgcolor: '#f8fafc', fontWeight: 600, fontSize: 12, color: '#475569', py: 0.85 }, '& td': { py: 0.85, fontSize: 13 }, '& tbody tr:nth-of-type(even)': { bgcolor: '#fafbfd' } }}>
            <TableHead>
              <TableRow>
                <TableCell>仪器</TableCell>
                <TableCell>仪器类型</TableCell>
                <TableCell align="right">检测数量</TableCell>
                <TableCell align="right">记录数</TableCell>
                <TableCell align="right">累计检测时长</TableCell>
                <TableCell align="right">周期可用机时</TableCell>
                <TableCell align="right" sx={{ width: 158 }}>饱和率</TableCell>
                <TableCell>饱和状态</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} align="center" sx={{ py: 3, color: 'text.secondary' }}>
                    当前筛选条件下无仪器数据
                  </TableCell>
                </TableRow>
              ) : filteredRows.map((item) => {
                const durationMin = Number(item.total_duration_minutes ?? 0);
                const availMin = Number(item.available_minutes ?? 0);
                const dailyMin = Number(item.daily_capacity_minutes ?? 480);
                const durationCount = Number(item.duration_record_count ?? 0);
                const hasDuration = durationCount > 0;
                const partialCoverage = hasDuration && durationCount < item.record_count;
                const ratePctNum = Number(item.saturation_rate ?? 0) * 100;
                const ratePct = ratePctNum.toFixed(1);
                const statusLabel = item.saturation_status || "未配置时长";
                const bucket = bucketOf(item);
                const barColor = barColorFor(bucket);
                const rowMuted = !hasDuration;
                return (
                  <TableRow key={`${item.instrument}-${item.instrument_type}`} hover sx={rowMuted ? { color: '#64748b', bgcolor: '#fcfdff' } : undefined}>
                    <TableCell sx={{ fontWeight: rowMuted ? 500 : 600, color: rowMuted ? '#64748b' : '#0f172a' }}>{item.instrument}</TableCell>
                    <TableCell sx={{ color: rowMuted ? '#94a3b8' : '#475569' }}>{item.instrument_type}</TableCell>
                    <TableCell align="right" sx={{ fontVariantNumeric: "tabular-nums", color: rowMuted ? '#64748b' : '#0f172a' }}>
                      {item.total_quantity}
                    </TableCell>
                    <TableCell align="right" sx={{ fontVariantNumeric: "tabular-nums", color: rowMuted ? '#64748b' : '#475569' }}>
                      {item.record_count}
                    </TableCell>
                    <TableCell align="right" sx={{ fontVariantNumeric: "tabular-nums" }}>
                      {hasDuration ? (
                        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.25 }}>
                          <Box component="span" sx={{ fontWeight: 600, color: '#0f172a' }}>{formatDurationHours(durationMin)}</Box>
                          <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
                            {Math.round(durationMin).toLocaleString('zh-CN')} min · 日均 {(durationMin / 60 / periodDays).toFixed(1)} h
                          </Typography>
                          {partialCoverage && (
                            <Tooltip title={`本周期共 ${item.record_count} 条记录，其中 ${item.duration_record_count} 条已配置方法单次检测时长，其余未计入累计时长`} arrow>
                              <Typography variant="caption" sx={{ fontSize: 10.5, color: '#b45309', fontWeight: 600 }}>
                                覆盖 {item.duration_record_count}/{item.record_count} 条
                              </Typography>
                            </Tooltip>
                          )}
                        </Box>
                      ) : (
                        <Tooltip title="在「方法管理」为方法配置单次检测时长后即可自动计算饱和率" arrow>
                          <Box component="span" sx={{ color: '#94a3b8' }}>-</Box>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell align="right" sx={{ fontVariantNumeric: "tabular-nums" }}>
                      {availMin > 0 ? (
                        <Tooltip title={`周期可用 ${availMin.toFixed(0)} min（${dailyMin.toFixed(0)} min/天 × ${periodDays} 天）`} arrow>
                          <Box sx={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.25 }}>
                            <Box component="span" sx={{ color: rowMuted ? '#64748b' : '#334155', fontWeight: 500 }}>
                              {(availMin / 60).toFixed(0)} h
                            </Box>
                            <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
                              {(dailyMin / 60).toFixed(dailyMin % 60 === 0 ? 0 : 1)} h/天
                            </Typography>
                          </Box>
                        </Tooltip>
                      ) : "-"}
                    </TableCell>
                    <TableCell align="right" sx={{ fontVariantNumeric: "tabular-nums" }}>
                      {hasDuration ? (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, justifyContent: 'flex-end' }}>
                          <Box sx={{ width: 68, height: 6, borderRadius: '999px', bgcolor: '#e2e8f0', overflow: 'hidden', flexShrink: 0 }}>
                            <Box sx={{ height: '100%', width: `${Math.min(100, Math.max(ratePctNum > 0 ? 2 : 0, ratePctNum))}%`, bgcolor: barColor, borderRadius: '999px', transition: 'width 200ms ease' }} />
                          </Box>
                          <Box component="span" sx={{ minWidth: 44, textAlign: 'right', fontWeight: 600, color: bucket === 'overload' ? '#b91c1c' : '#0f172a' }}>
                            {ratePct}%
                          </Box>
                        </Box>
                      ) : (
                        <Box component="span" sx={{ color: '#94a3b8' }}>-</Box>
                      )}
                    </TableCell>
                    <TableCell>
                      <Tooltip title={rowMuted ? "在「方法管理」为方法配置单次检测时长后即可自动计算饱和率" : `饱和状态：${statusLabel}（${ratePct}%）`} arrow>
                        <Chip
                          size="small"
                          label={statusLabel}
                          color={saturationChipColor(statusLabel)}
                          sx={{ height: 22, fontSize: 11.5, fontWeight: 600, borderRadius: '6px', ...statusChipStyle(statusLabel) }}
                        />
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>
    );
  };

  const renderToolbarFilters = () => {
    const needsUser = !!ac && !(personLogActive && user?.is_analysis_public_account && !canViewRoleStats);
    const needsLab = ac === "sheet1" || ac === "sheet3" || ac === "sheet4" || ac === "sheet7";
    const needsProject = ac === "sheet1" || ac === "sheet3" || ac === "sheet4" || ac === "sheet8";
    const needsInstrument = ac === "sheet2" || ac === "sheet9";
    const needsMethod = ac === "sheet10";
    const hasFilters = needsUser || needsLab || needsProject || needsInstrument || needsMethod;
    if (!hasFilters) return null;
    return (
      <>
        {needsUser && (
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <InputLabel>检测人</InputLabel>
            <Select value={personLogActive ? uf : fUser} disabled={personLogActive && !canViewRoleStats} label="检测人" inputProps={{ 'aria-label': '检测人' }} onChange={event => {
              const value = event.target.value;
              updateSearch({ subject_user_id: value });
              setFUser(value);
              if (personLogActive) { setUf(value); setUlp(1); }
              else setFUser(value);
            }}>
              <MenuItem value="">全部检测人</MenuItem>
              {(personLogActive ? uf : fUser) && !personOptions.some(person => String(person.user_id) === (personLogActive ? uf : fUser)) && <MenuItem value={personLogActive ? uf : fUser}>所选人员</MenuItem>}
              {personOptions.filter(person => person.user_id != null).map(person => <MenuItem key={person.user_id} value={String(person.user_id)}>{personOptionLabel(person)}</MenuItem>)}
            </Select>
          </FormControl>
        )}
        {needsLab && (
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <InputLabel>实验室</InputLabel>
            <Select value={fLab} label="实验室" inputProps={{ 'aria-label': '实验室' }} onChange={event => setFLab(event.target.value)}>
              <MenuItem value="">全部实验室</MenuItem>
              {toolbarOptions.labs.map(value => <MenuItem key={value} value={value}>{value}</MenuItem>)}
            </Select>
          </FormControl>
        )}
        {needsProject && (
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <InputLabel>项目</InputLabel>
            <Select value={fProject} label="项目" inputProps={{ 'aria-label': '项目' }} onChange={event => setFProject(event.target.value)}>
              <MenuItem value="">全部项目</MenuItem>
              {toolbarOptions.projects.map(value => <MenuItem key={value} value={value}>{value}</MenuItem>)}
            </Select>
          </FormControl>
        )}
        {needsInstrument && (
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <InputLabel>仪器</InputLabel>
            <Select value={fInstrument} label="仪器" inputProps={{ 'aria-label': '仪器' }} onChange={event => setFInstrument(event.target.value)}>
              <MenuItem value="">全部仪器</MenuItem>
              {toolbarOptions.instruments.map(value => <MenuItem key={value} value={value}>{value}</MenuItem>)}
            </Select>
          </FormControl>
        )}
        {needsMethod && (
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <InputLabel>方法</InputLabel>
            <Select value={fMethod} label="方法" inputProps={{ 'aria-label': '方法' }} onChange={event => setFMethod(event.target.value)}>
              <MenuItem value="">全部方法</MenuItem>
              {toolbarOptions.methods.map(value => <MenuItem key={value} value={value}>{value}</MenuItem>)}
            </Select>
          </FormControl>
        )}
        <Button size="small" variant="outlined" onClick={() => {
          updateSearch({ subject_user_id: null });
          setFUser(""); setFLab(""); setFProject(""); setFInstrument(""); setFMethod("");
          setTypeSummaryResetKey(value => value + 1);
          if (personLogActive) {
            const value = canChoosePerson ? "" : String(user?.id || "");
            setUf(value); setUlp(1);
          }
        }} sx={{ height: 34, minHeight: 34, px: 1.5, borderRadius: '8px', borderColor: '#cbd5e1', color: '#475569', bgcolor: '#fff', '&:hover': { bgcolor: '#f1f5f9', borderColor: '#94a3b8' } }}>重置</Button>
      </>
    );
  };
  useEffect(() => {
    if (!canViewRoleStats && !user?.is_analysis_public_account && currentUserName) {
      setUf(String(user?.id || ""));
      setFUser(String(user?.id || ""));
    }
  }, [canViewRoleStats, currentUserName, user?.id, user?.is_analysis_public_account]);
  useEffect(() => {
    const subject = canChoosePerson ? searchParams.get('subject_user_id') || '' : String(user?.id || '');
    setUf(subject);
    setFUser(subject);
    setUlp(1);
  }, [searchParams.get('subject_user_id'), canChoosePerson, user?.id]);

  useEffect(() => {
    setFLab(""); setFProject(""); setFInstrument(""); setFMethod(""); setGf(0);
    setUlp(1);
  }, [ac]);

  useEffect(() => {
    if (ac && !visibleStatCards.some((card) => card.key === ac)) {
      updateSearch({ report: null });
    }
  }, [ac, visibleStatCards]);

  // The selector keeps stable account IDs even when the current report is filtered.
  useEffect(() => {
    let active = true;
    if (!validRange) return;
    getStatsByUser({
      start: si, end: ei,
      detection_division_ids: selectedDetectionDivisions.length ? selectedDetectionDivisions.join(',') : undefined,
      sending_division_ids: selectedSendingDivisions.length ? selectedSendingDivisions.join(',') : undefined,
      include_pending_ownership: includePendingOwnership || undefined,
    }).then(response => {
      if (active && response.code === 0) setPersonOptions(response.data || []);
    }).catch(() => {});
    return () => { active = false; };
  }, [si, ei, validRange, selectedDetectionDivisions.join(','), selectedSendingDivisions.join(','), includePendingOwnership, dataRevision]);
  const userLogSeq = useRef(0);
  const userLogQueryKey = JSON.stringify([ac, PS, si, ei, validRange, uf, canViewRoleStats, user?.id, user?.is_analysis_public_account, selectedDetectionDivisions, selectedSendingDivisions, includePendingOwnership]);
  const currentUserLogQuery = useRef(userLogQueryKey);
  const requestedUserLogPage = useRef({ query: '', page: 1 });
  currentUserLogQuery.current = userLogQueryKey;
  const visiblePersonRows = personRowsQuery === userLogQueryKey ? ul : [];
  const visiblePersonTotal = personRowsQuery === userLogQueryKey ? ult : 0;
  const lul = useCallback(
    async (pg = 1, userName = uf): Promise<void> => {
      if (userLogQueryKey !== currentUserLogQuery.current || !validRange || !personLogActive || !ac || !canOpenTab(ac)) return;
      requestedUserLogPage.current = { query: userLogQueryKey, page: pg };
      const seq = ++userLogSeq.current;
      setUll(true);
      try {
        const p: any = {
          start: si,
          end: ei,
          page: pg,
          page_size: PS,
          detection_division_ids: selectedDetectionDivisions.length ? selectedDetectionDivisions.join(",") : undefined,
          sending_division_ids: ac === "auxiliary-log" ? undefined : selectedSendingDivisions.length ? selectedSendingDivisions.join(",") : undefined,
          include_pending_ownership: includePendingOwnership || undefined,
          kind: ac === "auxiliary-log" ? "auxiliary" : undefined,
        };
        p.subject_user_id = canViewRoleStats || user?.is_analysis_public_account ? Number(userName) || undefined : user?.id;
        const r = await getPersonRecords(p);
        if (r.code === 0 && seq === userLogSeq.current && userLogQueryKey === currentUserLogQuery.current) {
          const d = r.data as { items: PersonRecordRow[]; total: number };
          const lastPage = Math.max(1, Math.ceil((d.total || 0) / PS));
          if (pg > lastPage) { await lul(lastPage, userName); return; }
          setUl(d.items || []);
          setUlt(d.total || 0);
          setUlp(pg);
          setPersonRowsQuery(userLogQueryKey);
        } else if (r.code !== 0 && seq === userLogSeq.current && userLogQueryKey === currentUserLogQuery.current) {
          setEr(r.message || "人员记录加载失败");
        }
      } catch (error: any) {
        if (seq === userLogSeq.current && userLogQueryKey === currentUserLogQuery.current) setEr(error?.message || "人员记录加载失败");
      } finally {
        if (seq === userLogSeq.current && userLogQueryKey === currentUserLogQuery.current) setUll(false);
      }
    },
    [ac, PS, validRange, personLogActive, canViewRoleStats, user?.id, user?.is_admin, user?.permissions, user?.is_analysis_public_account, si, ei, uf, selectedDetectionDivisions.join(","), selectedSendingDivisions.join(","), includePendingOwnership, userLogQueryKey],
  );
  // v2.3.19: 快速切换筛选/页签时会有多个请求并发返回，只接受最后一次请求的结果，
  // 避免慢响应覆盖新数据，出现「筛选条件与图表内容不一致」。
  const loadSeq = useRef(0);
  const summarySeq = useRef(0);
  const breakdownSeq = useRef(0);
  const summaryLoadedKey = useRef('');
  const breakdownLoadedKey = useRef('');
  const aggregateQueryKey = JSON.stringify({ start: si, end: ei, ...analysisParams, dataRevision });
  const invalidateAggregates = useCallback(() => {
    summarySeq.current += 1;
    breakdownSeq.current += 1;
    setDataRevision(previous => previous + 1);
  }, []);

  const ld2 = useCallback(async () => {
    if (!ac || typeSummaryActive || !validRange || !visibleStatCards.some(card => card.key === ac)) { ++loadSeq.current; setLd(false); return; }
    const seq = ++loadSeq.current;
    const fresh = () => seq === loadSeq.current;
    setLd(true);
    setEr("");
    try {
      const previewParams = { start: si, end: ei, ...analysisParams };
      if (ac === "week" || ac === "month") {
        const r = await getStatsSummary({
          start: si,
          end: ei,
          group_by: ac === "week" ? "week" : "month",
          ...analysisParams,
        });
        if (r.code === 0 && fresh()) {
          setDt((r.data as any).details || []);
        } else if (r.code !== 0 && fresh()) setEr(r.message);
      } else if (ac === "user-log" || ac === "auxiliary-log") {
        const requested = requestedUserLogPage.current;
        await lul(requested.query === userLogQueryKey ? requested.page : 1);
      }
      else if (ac === "sheet1") {
        const r = await getPreviewSheet1({
          ...previewParams,
          group_id: gf || undefined,
        });
        if (r.code === 0 && fresh()) setS1d((r.data || []) as Sheet1Data);
      } else if (ac === "sheet2") {
        const r = await getPreviewSheet2(previewParams);
        if (r.code === 0 && fresh()) setS2d(r.data || []);
      } else if (ac === "sheet3") {
        const r = await getPreviewSheet3(previewParams);
        if (r.code === 0 && fresh()) setS3d(r.data || []);
      } else if (ac === "sheet4") {
        const r = await getPreviewSheet4(previewParams);
        if (r.code === 0 && fresh()) setS4d(r.data || []);
      } else if (ac === "sheet5") {
        const r = await getPreviewSheet5(previewParams);
        if (r.code === 0 && fresh()) setS5d(r.data || []);
      } else if (ac === "sheet6") {
        const r = await getPreviewSheet6(previewParams);
        if (r.code === 0 && fresh()) setS6d(r.data || []);
      } else if (ac === "sheet7") {
        const r = await getPreviewSheet7(previewParams);
        if (r.code === 0 && fresh()) setS7d(r.data || []);
      } else if (ac === "sheet8") {
        const r = await getPreviewSheet8(previewParams);
        if (r.code === 0 && fresh()) setS8d(r.data || []);
      } else if (ac === "sheet9") {
        const r = await getPreviewSheet9(previewParams);
        if (r.code === 0 && fresh()) setS9d(r.data || []);
      } else if (ac === "sheet10") {
        const r = await getPreviewSheet10(previewParams);
        if (r.code === 0 && fresh()) setS10d(r.data || []);
      } else if (ac === "division" || ac === "sheet11") {
        const r = await getPreviewSheet11(previewParams);
        if (r.code === 0 && fresh()) setS11d(r.data || []);
      } else if (ac === "sheet13") {
        const r = await getPreviewSheet13(previewParams);
        if (r.code === 0 && fresh()) setS13d(r.data || []);
      }
    } catch {
      if (fresh()) setEr("加载失败");
    } finally {
      if (fresh()) setLd(false);
    }
  }, [ac, typeSummaryActive, validRange, si, ei, gf, analysisParams, lul, userLogQueryKey]);
  useEffect(() => {
    if (requestedUserLogPage.current.query !== userLogQueryKey) {
      requestedUserLogPage.current = { query: userLogQueryKey, page: 1 };
    }
    void ld2();
    return () => { loadSeq.current += 1; userLogSeq.current += 1; };
  }, [ld2, userLogQueryKey]);
  useEffect(() => {
    const seq = ++summarySeq.current;
    if (!validRange || typeSummaryActive || summaryLoadedKey.current === aggregateQueryKey) return;
    (async () => {
      try {
        const r = await getStatsSummary({
          start: si,
          end: ei,
          group_by: "day",
          ...analysisParams,
        });
        if (r.code === 0 && seq === summarySeq.current) {
          summaryLoadedKey.current = aggregateQueryKey;
          setSm(r.data as StatsSummary);
          setTrendDetails((r.data as StatsSummary).details || []);
        }
      } catch {}
    })();
    return () => { summarySeq.current += 1; };
  }, [si, ei, validRange, typeSummaryActive, analysisParams, aggregateQueryKey]);
  useEffect(() => {
    const seq = ++breakdownSeq.current;
    if (!validRange || typeSummaryActive || breakdownLoadedKey.current === aggregateQueryKey) return;
    (async () => {
      try {
        const [rt, rp, ri, ru, rd] = await Promise.all([
          getStatsByType({ start: si, end: ei, ...analysisParams }),
          getStatsByProject({ start: si, end: ei, ...analysisParams }),
          getStatsByInstrument({ start: si, end: ei, ...analysisParams }),
          getStatsByUser({ start: si, end: ei, ...analysisParams }),
          getStatsByDivision({ start: si, end: ei, ...analysisParams }),
        ]);
        if (seq !== breakdownSeq.current) return;
        if ([rt, rp, ri, ru, rd].every(response => response.code === 0)) breakdownLoadedKey.current = aggregateQueryKey;
        if (rt.code === 0) setByType(rt.data || []);
        if (rp.code === 0) setByProject(rp.data || []);
        if (ri.code === 0) setByInstrument(ri.data || []);
        if (ru.code === 0) setByUser(ru.data || []);
        if (rd.code === 0) setByDivision(rd.data || []);
      } catch {}
    })();
    return () => { breakdownSeq.current += 1; };
  }, [si, ei, validRange, typeSummaryActive, analysisParams, aggregateQueryKey]);
  const lastFocusRefresh = useRef(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      timer = setTimeout(() => {
        if (document.visibilityState === 'hidden' || Date.now() - lastFocusRefresh.current < 1000) return;
        lastFocusRefresh.current = Date.now();
        invalidateAggregates();
        void ld2();
      }, 150);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [ac, ld2, invalidateAggregates]);
  const hx = async (opts?: { start: string; end: string; sheetIds: string[] }) => {
    const startVal = opts?.start ?? si;
    const endVal = opts?.end ?? ei;
    const sheetIds = opts?.sheetIds ?? selectedExportSheets;
    if (!startVal || !endVal || startVal > endVal) { setEr('请选择有效日期范围，开始日期不能晚于结束日期'); return; }
    if (!canExportStats) {
      setEr("当前账号没有分析检测统计导出权限");
      return;
    }
    if (!sheetIds.length) {
      setEr("请至少选择一个导出报表");
      return;
    }
    setExportBusy(true);
    try {
      setSelectedExportSheets(sheetIds);
      await exportExcel({
        start: startVal,
        end: endVal,
        group_id: gf || undefined,
        ...analysisParams,
        sheet_ids: sheetIds.length === EXPORT_SHEETS.length ? undefined : sheetIds.join(','),
      });
      setExportDialogOpen(false);
    } catch (e: any) {
      setEr(e?.message || '导出失败');
    } finally {
      setExportBusy(false);
    }
  };
  const closeDetectionEdit = () => {
    if (editPending.current) return;
    editSession.current += 1;
    setEdo(false);
  };
  const oed = async (r: WorkRecord) => {
    const request = ++editSession.current;
    setEditContext(null);
    setEditMethods([]);
    setEe("");
    setEdo(true);
    try {
      const data = requireApiSuccess<{ revision: string; record: WorkRecord; notes: string; step_work: StepGroupView | null }>((await client.get(`/records/${r.id}/edit-options`)).data, '读取检测记录失败');
      if (!data || request !== editSession.current) return;
      const record = data.record;
      setEf({ id: record.id, user_name: record.user_name, quantity: record.quantity, recorded_at: dayjs(record.recorded_at).format('YYYY-MM-DDTHH:mm:ss'), method_id: record.method_id ?? 0, multiplier: String(record.multiplier ?? 1), notes: data.notes });
      setEditContext(data);
      if (!data.step_work) {
        const methods = requireApiSuccess<Method[]>(await getWorkloadMethodOptions(record.project_id, record.group_id, record.division_id), '加载可用计量方法失败');
        if (request === editSession.current) setEditMethods(methods ?? []);
      }
    } catch (error) {
      if (request === editSession.current) setEe(error instanceof Error ? error.message : '加载编辑选项失败');
    }
  };
  const hes = async () => {
    if (!editContext || editPending.current) return;
    if (!ef.user_name.trim()) {
      setEe("请输入检测人");
      return;
    }
    if (!Number.isInteger(ef.quantity) || ef.quantity < 1 || !dayjs(ef.recorded_at).isValid()) {
      setEe("请填写正整数数量和有效日期时间");
      return;
    }
    if (!editContext.step_work && (!ef.multiplier.trim() || !Number.isFinite(Number(ef.multiplier)) || Number(ef.multiplier) < 0)) {
      setEe("金额倍率必须为有限的非负数");
      return;
    }
    editPending.current = true;
    setEditSaving(true);
    setEe("");
    try {
      const original = editContext.record;
      const r = await updateRecord(ef.id, {
        user_name: ef.user_name === original.user_name ? undefined : ef.user_name,
        quantity: ef.quantity,
        recorded_at: dayjs(ef.recorded_at).format("YYYY-MM-DDTHH:mm:ss"),
        notes: ef.notes === editContext.notes ? undefined : ef.notes,
        method_id: !editContext.step_work && ef.method_id && ef.method_id !== original.method_id ? ef.method_id : undefined,
        multiplier: !editContext.step_work && Number(ef.multiplier) !== (original.multiplier ?? 1) ? Number(ef.multiplier) : undefined,
      }, undefined, editContext.revision);
      if (r.code === 0) {
        setEdo(false);
        invalidateAggregates();
        const savedDay = dayjs(ef.recorded_at).format("YYYY-MM-DD");
        if (savedDay < dayjs(s).format("YYYY-MM-DD") || savedDay > dayjs(e).format("YYYY-MM-DD")) {
          setS(savedDay);
          setE(savedDay);
          setUlp(1);
        } else {
          void lul(ulp);
        }
      } else setEe(r.message);
    } catch (error) {
      setEe(error instanceof Error ? error.message : "保存失败");
    } finally { editPending.current = false; setEditSaving(false); }
  };
  const odu = (n: string) => {
    setDun(n);
    setDuo(true);
  };
  const hdu = async (reason?: string) => {
    setDul(true);
    try {
      const r = await deleteRecordsByUser(dun, { start: si, end: ei, reason });
      if (r.code === 0) {
        setDuo(false);
        invalidateAggregates();
        lul(ulp);
      } else {
        setEr(r.message);
        setDuo(false);
      }
    } catch {
      setEr("删除失败");
      setDuo(false);
    } finally {
      setDul(false);
    }
  };
  const hsr = async (reason?: string) => {
    if (!sdr) return;
    try {
      const r = await deleteRecord(sdr.id, reason);
      if (r.code === 0) {
        setSdr(null);
        invalidateAggregates();
        lul(ulp);
      } else {
        setEr(r.message);
        setSdr(null);
      }
    } catch {
      setEr("单条删除失败");
      setSdr(null);
    }
  };

  const openAuxiliaryEdit = (row: PersonRecordRow) => {
    if (auxiliaryDeletePending.current || !canEditAuxiliaryRecord(row)) return;
    setAuxiliaryEditRecord({ maintenance_target: row.maintenance_target, item_name: row.method, user_name: row.user_name, coefficient: row.coefficient, quantity: row.quantity, recorded_at: row.recorded_at, notes: row.notes || "" });
  };
  const auxiliaryMetadataSaved = async (values: RecordMetadataWrite) => {
    invalidateAggregates();
    const savedDay = values.recorded_at.slice(0, 10);
    if (savedDay < dayjs(s).format("YYYY-MM-DD") || savedDay > dayjs(e).format("YYYY-MM-DD")) {
      setS(savedDay); setE(savedDay); setUlp(1);
    } else {
      await lul(ulp);
    }
  };
  const openAuxiliaryDelete = (row: PersonRecordRow) => {
    if (auxiliaryDeletePending.current || !canDeleteAuxiliaryRecord(row)) return;
    setAuxiliaryDeleteError("");
    setAuxiliaryDeleteRecord(row);
  };
  const deleteAuxiliaryRecord = async (reason?: string) => {
    if (auxiliaryDeletePending.current || !auxiliaryDeleteRecord) return;
    if (!canDeleteAuxiliaryRecord(auxiliaryDeleteRecord)) {
      setAuxiliaryDeleteError("该辅助记录不可删除，请刷新后重试");
      return;
    }
    if (!reason?.trim()) { setAuxiliaryDeleteError("请填写删除原因"); return; }
    auxiliaryDeletePending.current = true;
    setAuxiliaryDeleting(true);
    setAuxiliaryDeleteError("");
    try {
      await deleteRecordTarget(auxiliaryDeleteRecord.maintenance_target, reason.trim());
      setAuxiliaryDeleteRecord(null);
      invalidateAggregates();
      await lul(ulp);
    } catch (error) {
      setAuxiliaryDeleteError(error instanceof Error ? error.message : "辅助记录删除失败，请重试");
    } finally {
      auxiliaryDeletePending.current = false;
      setAuxiliaryDeleting(false);
    }
  };

  const renderHighItem = (r: WorkRecord) => {
    const canEdit = canMutateDetection(r);
    return <>{canEdit ? <TextField
                                    size="small"
                                    value={editHighItem[r.id] ?? ((r as any).high_item || '')}
                                    placeholder="高项"
                                    onChange={e => setEditHighItem(prev => ({ ...prev, [r.id]: e.target.value }))}
                                    onBlur={async (e) => {
                                      const val = e.target.value.trim();
                                      const old = (r as any).high_item || '';
                                      if (val !== old) {
                                        try {
                                          const result = await updateRecord(r.id, { high_item: val || null });
                                          if (result.code !== 0) throw new Error(result.message || '高项保存失败');
                                          setUl(prev => patchDetectionRecord(prev, r.id, { high_item: val || null }));
                                          invalidateAggregates();
                                        } catch (e: any) {
                                          console.error('高项保存失败:', e);
                                          // v2.3.19: 保存失败必须提示，不能只写控制台
                                          setEr(e?.message || '高项保存失败');
                                        }
                                      }
                                      setEditHighItem(prev => { const c = {...prev}; delete c[r.id]; return c; });
                                    }}
                                    sx={{ width: '100%', '& .MuiOutlinedInput-root': { borderRadius: R, fontSize: FONT.xs } }}
                                    inputProps={{ style: { padding: '2px 6px' } }}
                                  /> : r.high_item || "—"}</>;
  };

  const renderMultiplier = (r: WorkRecord) => {
    const canEdit = !r.step_name && canMutateDetection(r);
    return <>{canEdit ? <TextField key={`${r.id}:${r.multiplier}`}
                                    size="small"
                                    type="number"
                                    defaultValue={r.multiplier ?? 1.0}
                                    onBlur={async (event) => {
                                      const value = event.target.value === "" ? 1.0 : Number(event.target.value);
                                      const previous = r.multiplier ?? 1.0;
                                      if (!Number.isFinite(value) || value < 0 || value === previous) return;
                                      try {
                                        const result = await updateRecord(r.id, { multiplier: value });
                                        if (result.code === 0) {
                                          setUl(current => patchDetectionRecord(current, r.id, { multiplier: value }));
                                          invalidateAggregates();
                                        } else {
                                          setEr(result.message || "单价倍率保存失败");
                                          event.target.value = String(previous);
                                        }
                                      } catch (error: any) {
                                        setEr(error?.message || "单价倍率保存失败");
                                        event.target.value = String(previous);
                                      }
                                    }}
                                    sx={{ width: "100%", "& .MuiOutlinedInput-root": { borderRadius: R, fontSize: "0.72rem" } }}
                                    inputProps={{ min: 0, step: 0.1, style: { padding: "2px 4px", textAlign: "center" } }}
                                  /> : r.multiplier ?? 1}</>;
  };

  const renderDetectionActions = (r: WorkRecord) => {
    const canEdit = canMutateDetection(r);
    return <>{canEdit ? <><IconButton
                                    size="small"
                                    onClick={() => oed(r)}
                                    title="编辑"
                                    sx={{ color: "#1976d2" }}
                                  >
                                    <EditIcon fontSize="small" />
                                  </IconButton>
                                  <IconButton
                                    size="small"
                                    color="error"
                                    onClick={() => setSdr(r)}
                                    title="删除本条记录"
                                  >
                                    <DeleteIcon fontSize="small" />
                                  </IconButton></> : <Typography variant="caption" color="text.secondary">只读</Typography>}</>;
  };

  const renderAuxiliaryPersonRow = (row: PersonRecordRow, index: number) => <TableRow key={personRecordKey(row)} hover>
    <TableCell sx={{ ...userLogNowrapCellSx, textAlign: "center" }}>{(ulp - 1) * PS + index + 1}</TableCell>
    <TableCell sx={{ ...userLogWrapCellSx, ...adaptiveDateCellSx }}>{formatDateTimeDisplay(row.recorded_at)}</TableCell>
    <TableCell sx={userLogNowrapCellSx}>{row.user_name}</TableCell>
    <TableCell sx={userLogWrapCellSx}>—</TableCell><TableCell sx={userLogWrapCellSx}>—</TableCell><TableCell sx={userLogNowrapCellSx}>—</TableCell>
    <TableCell sx={userLogWrapCellSx}>{row.method || "—"}<Typography variant="caption" color="text.secondary" display="block">系数 {row.coefficient} · 工作量 {row.workload}</Typography></TableCell>
    <TableCell sx={userLogWrapCellSx}>辅助工作<Typography variant="caption" color="text.secondary" display="block">{row.auxiliary_area || "未分区"} · {row.auxiliary_category || "未分类"}</Typography></TableCell>
    <TableCell sx={userLogWrapCellSx}>—</TableCell><TableCell align="right" sx={userLogNowrapCellSx}><Chip label={row.quantity} size="small" sx={chipSx} /></TableCell>
    <TableCell align="center" sx={userLogNowrapCellSx}>—</TableCell>
    <TableCell sx={userLogWrapCellSx}><Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap" }}>
      {canEditAuxiliaryRecord(row) && <Button size="small" variant="outlined" disabled={auxiliaryDeleting} onClick={() => openAuxiliaryEdit(row)}>编辑</Button>}
      {canDeleteAuxiliaryRecord(row) && <Button size="small" variant="outlined" color="error" disabled={auxiliaryDeleting} onClick={() => openAuxiliaryDelete(row)}>删除</Button>}
      {!canEditAuxiliaryRecord(row) && !canDeleteAuxiliaryRecord(row) && <Typography variant="caption" color="text.secondary">无维护权限或记录不可维护</Typography>}
    </Box></TableCell>
  </TableRow>;

  const cg = () => (
    <Grid container spacing={1.5} data-testid="stats-report-grid">
      {visibleStatCards.map((c) => (
        <Grid item xs={12} sm={6} md={3} key={c.key}>
          <Paper
            component="button"
            type="button"
            data-report-key={c.key}
            onClick={() => {
              setAc(c.key);
              setEr("");
            }}
            sx={{
              ...cardSx,
              width: '100%',
              textAlign: 'left',
              font: 'inherit',
              color: 'inherit',
              minHeight: 112,
              height: '100%',
              position: "relative",
              overflow: "hidden",
              "&:hover": {
                ...cardSx["&:hover"],
                borderColor: `${c.color}50`,
              },
            }}
          >
            <Box
              sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.75 }}
            >
              <Box
                sx={{
                  width: 28,
                  height: 28,
                  flexShrink: 0,
                  '& svg': { fontSize: 19 },
                  borderRadius: R,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  bgcolor: `${c.color}16`,
                  color: c.color,
                }}
              >
                {c.icon}
              </Box>
              <Typography component="span" variant="subtitle1" fontWeight={600} sx={{ fontSize: 14, lineHeight: 1.5 }}>
                {c.label}
              </Typography>
            </Box>
            <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block', pr: 6.5, fontSize: 12, lineHeight: 1.6 }}>
              {c.desc}
            </Typography>
            <Box sx={{ position: "absolute", right: 16, bottom: 12, opacity: 0.9 }}>
              <StatsCardChartGlyph
                type={c.key === "week" || c.key === "month" || c.key === "sheet2" ? "line" : c.key === "sheet4" || c.key === "sheet7" || c.key === "sheet9" ? "pie" : c.key === "sheet1" ? "stack" : "bar"}
                color={c.color}
              />
            </Box>
          </Paper>
        </Grid>
      ))}
    </Grid>
  );

  const cct = () => {
    if (!ac) return null;
    return (
      <Box data-testid="stats-report-content" sx={{ minWidth: 0 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.5 }}>
          <IconButton className="labflow-back-button"
            aria-label="返回统计报表入口"
            onClick={() => {
              setAc(null);
              setEr("");
            }}
            size="small"
          >
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h6" fontWeight={600} sx={{ fontSize: 17, lineHeight: 1.5 }}>
            {STAT_CARDS.find((x) => x.key === ac)?.label ?? ""}
          </Typography>
        </Box>
        <Paper data-testid="stats-filters" variant="outlined" sx={{ p: 1.5, mb: 2, borderRadius: '10px', borderColor: '#dbe2ec', bgcolor: '#fff' }}>
          <DateRangePicker startDate={s} endDate={e} onStartChange={setS} onEndChange={setE} />
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', mt: 1.5, pt: 1.5, borderTop: '1px solid', borderColor: 'divider', '& .MuiFormControl-root': { flex: { xs: '1 1 135px', sm: '0 1 180px' }, minWidth: '0 !important' }, '& .MuiOutlinedInput-root': { height: 34, fontSize: 13, borderRadius: '8px' }, '& .MuiInputLabel-root': { fontSize: 12.5 } }}>
            <FormControl size="small" sx={{ minWidth: 180 }}>
              <InputLabel>检测部门</InputLabel>
              <Select multiple value={selectedDetectionDivisions} label="检测部门"
                onChange={event => setSelectedDetectionDivisions((event.target.value as number[]).filter(Boolean))}
                renderValue={selected => selected.length ? `${selected.length} 个检测部门` : '全部可见检测部门'}>
                {detectionDivisions.map(division => <MenuItem key={division.id} value={division.id}>
                  <Checkbox checked={selectedDetectionDivisions.includes(division.id)} size="small" />
                  <ListItemText primary={division.name} />
                </MenuItem>)}
              </Select>
            </FormControl>
            {ac !== "auxiliary-log" && <FormControl size="small" sx={{ minWidth: 180 }}>
              <InputLabel>送样部门</InputLabel>
              <Select multiple value={selectedSendingDivisions} label="送样部门"
                onChange={event => setSelectedSendingDivisions((event.target.value as number[]).filter(Boolean))}
                renderValue={selected => selected.length ? `${selected.length} 个送样部门` : '全部可见送样部门'}>
                {sendingDivisions.map(division => <MenuItem key={division.id} value={division.id}>
                  <Checkbox checked={selectedSendingDivisions.includes(division.id)} size="small" />
                  <ListItemText primary={division.name} />
                </MenuItem>)}
              </Select>
            </FormControl>}
            <FormControl size="small" sx={{ minWidth: 142 }}>
              <InputLabel>历史数据</InputLabel>
              <Select value={includePendingOwnership ? 'all' : 'confirmed'} label="历史数据" onChange={event => setIncludePendingOwnership(event.target.value === 'all')}>
                <MenuItem value="confirmed">仅规范数据</MenuItem>
                <MenuItem value="all">包含待确认历史</MenuItem>
              </Select>
            </FormControl>
            {renderToolbarFilters()}
          </Box>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', mt: 1.5, pt: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
            <Typography variant="caption" color="text.secondary" sx={{ flex: '1 1 200px' }}>
              {s} 至 {e} · {selectedPerson ? personOptions.find(person => person.user_id === selectedPerson)?.user_name || '所选人员' : canViewRoleStats ? '当前授权范围' : '本人'} · {includePendingOwnership ? '包含待确认历史' : '仅规范数据'}
            </Typography>
            <Button variant="contained" startIcon={<DownloadIcon />} onClick={() => setExportDialogOpen(true)} disabled={!canExportStats}
              size="small" sx={{ borderRadius: '8px', height: 34, minHeight: 34, px: 2, fontWeight: 600, boxShadow: 'none', '&:hover': { boxShadow: '0 2px 8px rgba(102,126,234,0.28)' } }}>
              导出报表
            </Button>
          </Box>
        </Paper>
        {!validRange && <Alert severity="error" sx={{ mb: 2 }}>请选择有效日期范围，开始日期不能晚于结束日期</Alert>}
        {ac === 'auxiliary-log' && auxiliarySummaryError && <Alert severity="error" sx={{ mb: 2 }} action={<Button size="small" onClick={() => setDataRevision(value => value + 1)}>重试</Button>}>{auxiliarySummaryError}</Alert>}
        {ac === 'auxiliary-log' && !auxiliaryChartSupported && <Alert severity="info" sx={{ mb: 2 }}>当前公用账号按录入来源查看下方辅助记录；完整辅助图表暂不支持此范围，请由具有授权范围统计权限的账号查看。</Alert>}
        {ac === 'sheet13' && <Tabs value={personSummaryView} onChange={(_, value) => setPersonSummaryView(value)} aria-label="人员工作量汇总视图" sx={{ mb: 1.5 }}>
          <Tab value="people" label="人员汇总" /><Tab value="types" label="类型汇总" />
        </Tabs>}
        {validRange && typeSummaryActive && <WorkloadTypeSummary key={typeSummaryResetKey} query={typeSummaryQuery} />}
        {validRange && !typeSummaryActive && (ac !== 'auxiliary-log' || auxiliaryChartSupported) && layout?.sections.charts?.visible !== false && <StatsChartPanel
          compact
          chartHeight={layout?.sections.charts?.chartHeight}
          variant="workload"
          active={ac}
          title={STAT_CARDS.find((x) => x.key === ac)?.label ?? "统计"}
          loading={ld || (ac === 'auxiliary-log' && auxiliarySummaryLoading)}
          auxiliarySummary={auxiliaryLoadedKey === auxiliaryQueryKey ? auxiliarySummary : []}
          details={dt}
          byUser={byUser}
          byProject={byProject}
          byType={byType}
          byInstrument={byInstrument}
          byDivision={byDivision}
          sheet1={s1d}
          sheet2={s2d}
          sheet3={s3d}
          sheet4={s4d}
          sheet5={s5d}
          sheet6={s6d}
          sheet7={s7d}
          sheet8={s8d}
          sheet9={s9d}
          sheet10={s10d}
          sheet11={s11d}
          sheet13={s13d}
          filters={{ user: "", lab: fLab, project: fProject, instrument: fInstrument, method: fMethod }}
        />}
        {!validRange ? null : ld ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}>
            <CircularProgress />
          </Box>
        ) : (
          <Box>
            {(ac === "week" || ac === "month") && (
              <TableContainer
                component={Paper}
                className="table-responsive"
                sx={tablePaperSx}
              >
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 600 }}>时间</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 600 }}>
                        总数量
                      </TableCell>
                      <TableCell align="right" sx={{ fontWeight: 600 }}>
                        记录数
                      </TableCell>
                      <TableCell align="right" sx={{ fontWeight: 600 }}>
                        管理分值
                      </TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {dt.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={4} align="center">
                          暂无数据
                        </TableCell>
                      </TableRow>
                    ) : (
                      dt.map((d, i) => (
                        <TableRow key={i} hover>
                          <TableCell>{d.period}</TableCell>
                          <TableCell align="right">
                            <Chip
                              label={d.total_quantity}
                              size="small"
                              sx={chipSx}
                            />
                          </TableCell>
                          <TableCell align="right">{d.record_count}</TableCell>
                          <TableCell align="right">
                            <Chip
                              label={(d.coefficient_score ?? 0).toFixed(1)}
                              size="small"
                              color="secondary"
                              variant="outlined"
                              sx={{ borderRadius: R }}
                            />
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
            {ac === "user-log" && (
              <Box>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>包含检测与辅助工作记录，共 {visiblePersonTotal} 条；统一按业务时间排序。辅助记录使用原系数快照，不计算实验室、项目或金额。</Typography>
                <Box
                  sx={{
                    mb: 2,
                    display: "none",
                    gap: 2,
                    alignItems: "center",
                    flexWrap: "wrap",
                  }}
                >
                  <FormControl size="small" sx={{ minWidth: 150 }}>
                    <InputLabel>筛选检测人</InputLabel>
                    <Select
                      value={uf}
                      label="筛选检测人"
                      onChange={(x) => {
                        const val = x.target.value;
                        setUf(val);
                        setUlp(1);
                      }}
                      sx={{ borderRadius: R }}
                    >
                      <MenuItem value="">全部检测人</MenuItem>
                      {personOptions.filter(person => person.user_id != null).map(person => <MenuItem key={person.user_id} value={String(person.user_id)}>{personOptionLabel(person)}</MenuItem>)}
                    </Select>
                  </FormControl>
                  <Typography variant="body2" color="text.secondary">
                    共 {visiblePersonTotal} 条
                  </Typography>
                </Box>
                {ull ? (
                  <Box
                    sx={{
                      display: "flex",
                      justifyContent: "center",
                      py: 4,
                    }}
                  >
                    <CircularProgress />
                  </Box>
                ) : (
                  <>
                    <Box data-testid="person-record-cards" sx={{ display: { xs: 'grid', sm: 'none' }, gap: 1 }}>
                      {visiblePersonRows.length === 0 && <Typography sx={{ p: 2, textAlign: 'center' }}>暂无数据</Typography>}
                      {visiblePersonRows.map((row, index) => {
                        const r = row.normal_record;
                        const auxiliary = row.kind === 'auxiliary';
                        return <Paper variant="outlined" key={personRecordKey(row)} sx={{ p: 1.25, minWidth: 0, borderRadius: '4px', overflowWrap: 'anywhere' }}>
                          <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1 }}>
                            <Typography variant="body2" fontWeight={600}>{row.method || '未指定方法'}</Typography>{r?.step_name && <Typography variant="caption" display="block">子步骤：{r.step_name}{r.step_rework ? '（返工）' : ''}</Typography>}
                            <Chip size="small" label={auxiliary ? '辅助工作' : '检测'} variant="outlined" sx={{ flexShrink: 0, fontSize: 11 }} />
                          </Box>
                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>#{(ulp - 1) * PS + index + 1} · {row.user_name} · {formatDateTimeDisplay(row.recorded_at)}</Typography>
                          <Typography variant="caption" sx={{ display: 'block', mt: 0.5 }}>{auxiliary ? `${row.auxiliary_area || '未分区'} · ${row.auxiliary_category || '未分类'}` : `${row.lab || '未归属实验室'} · ${row.project || '未指定项目'} · ${row.instrument || '未指定仪器'} · ${row.type || '未分类'}`}</Typography>
                          <Typography variant="body2" sx={{ my: 0.75, fontVariantNumeric: 'tabular-nums' }}>数量 {row.quantity} × 系数 {row.coefficient} = 工作量 <strong>{row.workload}</strong></Typography>
                          {auxiliary ? <>
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>{row.department || '未归属部门'} · {row.status || '—'} · 录入人：{row.created_by_name || '—'}{row.notes ? ` · 备注：${row.notes}` : ''}</Typography>
                            <Box sx={{ display: 'flex', gap: 1 }}>
                              {canEditAuxiliaryRecord(row) && <Button size="small" variant="outlined" disabled={auxiliaryDeleting} onClick={() => openAuxiliaryEdit(row)}>编辑</Button>}
                              {canDeleteAuxiliaryRecord(row) && <Button size="small" variant="outlined" color="error" disabled={auxiliaryDeleting} onClick={() => openAuxiliaryDelete(row)}>删除</Button>}
                              {!canEditAuxiliaryRecord(row) && !canDeleteAuxiliaryRecord(row) && <Typography variant="caption" color="text.secondary">无维护权限或记录不可维护</Typography>}
                            </Box>
                          </> : r && <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr) auto', gap: 1, alignItems: 'end' }}>
                            <Box><Typography variant="caption" color="text.secondary">高项</Typography>{renderHighItem(r)}</Box>
                            <Box><Typography variant="caption" color="text.secondary">单价倍率</Typography>{renderMultiplier(r)}</Box>
                            <Box sx={{ whiteSpace: 'nowrap' }}>{renderDetectionActions(r)}</Box>
                          </Box>}
                        </Paper>;
                      })}
                    </Box>
                    <TableContainer
                      component={Paper}
                      className="table-responsive"
                      sx={{ ...tablePaperSx, display: { xs: 'none', sm: 'block' }, overflowX: 'auto', '& table': { minWidth: 950 } }}
                    >
                      <Table size="small" sx={adaptiveTableSx}>
                        <TableHead>
                          <TableRow sx={{
                            "& th:nth-of-type(1)": adaptiveCellSx(userLogWidths.seq),
                            "& th:nth-of-type(2)": adaptiveCellSx(userLogWidths.recorded_at),
                            "& th:nth-of-type(3)": adaptiveCellSx(userLogWidths.user_name),
                            "& th:nth-of-type(4)": adaptiveCellSx(userLogWidths.group_name),
                            "& th:nth-of-type(5)": adaptiveCellSx(userLogWidths.project_name),
                            "& th:nth-of-type(6)": adaptiveCellSx(userLogWidths.high_item),
                            "& th:nth-of-type(7)": adaptiveCellSx(userLogWidths.method_name),
                            "& th:nth-of-type(8)": adaptiveCellSx(userLogWidths.method_type),
                            "& th:nth-of-type(9)": adaptiveCellSx(userLogWidths.instrument),
                            "& th:nth-of-type(10)": adaptiveCellSx(userLogWidths.quantity),
                            "& th:nth-of-type(11)": adaptiveCellSx(userLogWidths.multiplier),
                            "& th:nth-of-type(12)": adaptiveCellSx(userLogWidths.actions),
                          }}>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>序号</TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>
                              日期时间
                            </TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>
                              检测人
                            </TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>
                              实验室
                            </TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>项目</TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>高项</TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>方法</TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>类型</TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>仪器</TableCell>
                            <TableCell align="right" sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>
                              数量
                            </TableCell>
                            <TableCell align="center" sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>
                              单价倍率
                            </TableCell>
                            <TableCell sx={{ fontWeight: 600, fontSize: "0.78rem", whiteSpace: "normal", px: 0.75 }}>操作</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {visiblePersonRows.length === 0 ? (
                            <TableRow>
                              <TableCell colSpan={12} align="center">
                                暂无数据
                              </TableCell>
                            </TableRow>
                          ) : (
                            visiblePersonRows.map((row, i) => {
                              if (row.kind === "auxiliary") return renderAuxiliaryPersonRow(row, i);
                              const r = row.normal_record;
                              if (!r) return null;
                              const canEdit = canMutateDetection(r);
                              return (
                              <TableRow key={personRecordKey(row)} hover sx={{
                                "& td:nth-of-type(1)": adaptiveCellSx(userLogWidths.seq),
                                "& td:nth-of-type(2)": adaptiveCellSx(userLogWidths.recorded_at),
                                "& td:nth-of-type(3)": adaptiveCellSx(userLogWidths.user_name),
                                "& td:nth-of-type(4)": adaptiveCellSx(userLogWidths.group_name),
                                "& td:nth-of-type(5)": adaptiveCellSx(userLogWidths.project_name),
                                "& td:nth-of-type(6)": adaptiveCellSx(userLogWidths.high_item),
                                "& td:nth-of-type(7)": adaptiveCellSx(userLogWidths.method_name),
                                "& td:nth-of-type(8)": adaptiveCellSx(userLogWidths.method_type),
                                "& td:nth-of-type(9)": adaptiveCellSx(userLogWidths.instrument),
                                "& td:nth-of-type(10)": adaptiveCellSx(userLogWidths.quantity),
                                "& td:nth-of-type(11)": adaptiveCellSx(userLogWidths.multiplier),
                                "& td:nth-of-type(12)": adaptiveCellSx(userLogWidths.actions),
                              }}>
                                <TableCell sx={{ ...userLogNowrapCellSx, textAlign: "center" }}>{(ulp - 1) * PS + i + 1}</TableCell>
                                <TableCell sx={{ ...userLogWrapCellSx, ...adaptiveDateCellSx }}>
                                  {formatDateTimeDisplay(r.recorded_at)}
                                </TableCell>
                                <TableCell sx={userLogNowrapCellSx}>{r.user_name}</TableCell>
                                <TableCell sx={userLogWrapCellSx}>
                                  {(r.group_name || "").split(",")[0].trim() ||
                                    "-"}
                                </TableCell>
                                <TableCell sx={userLogWrapCellSx}>{r.project_name}</TableCell>
                                <TableCell sx={userLogNowrapCellSx}>
                                  {renderHighItem(r)}
                                </TableCell>
                                <TableCell sx={userLogWrapCellSx}>{r.method_name || "-"}{r.step_name && <Typography variant="caption" display="block">子步骤：{r.step_name}{r.step_rework ? "（返工）" : ""}</Typography>}</TableCell>
                                <TableCell sx={userLogNowrapCellSx}>{r.method_type || "-"}</TableCell>
                                <TableCell sx={userLogWrapCellSx}>
                                  {r.instrument_code || "-"}
                                </TableCell>
                                <TableCell align="right" sx={userLogNowrapCellSx}>
                                  <Chip
                                    label={r.quantity}
                                    size="small"
                                    sx={chipSx}
                                  />
                                </TableCell>
                                <TableCell align="center" sx={userLogNowrapCellSx}>
                                  {renderMultiplier(r)}
                                </TableCell>
                                <TableCell sx={userLogNowrapCellSx}>
                                  {renderDetectionActions(r)}
                                </TableCell>
                              </TableRow>
                            ); })
                          )}
                        </TableBody>
                      </Table>
                    </TableContainer>
                    {visiblePersonTotal > PS && (
                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "center",
                          mt: 2,
                          gap: 1,
                        }}
                      >
                        <Button
                          size="small"
                          disabled={ulp <= 1}
                          onClick={() => lul(ulp - 1)}
                        >
                          上一页
                        </Button>
                        <Typography
                          variant="body2"
                          sx={{ alignSelf: "center" }}
                        >
                          {ulp} / {Math.max(1, Math.ceil(visiblePersonTotal / PS))}
                        </Typography>
                        <Button
                          size="small"
                          disabled={ulp * PS >= visiblePersonTotal}
                          onClick={() => lul(ulp + 1)}
                        >
                          下一页
                        </Button>
                      </Box>
                    )}
                  </>
                )}
              </Box>
            )}
            {ac === "auxiliary-log" && <AuxiliaryStatsRecords rows={visiblePersonRows} loading={ull} total={visiblePersonTotal} page={ulp} pageSize={PS} onPageChange={page => { void lul(page); }} onPageSizeChange={size => { setAuxiliaryPageSize(size); setUlp(1); }} onEdit={openAuxiliaryEdit} onDelete={openAuxiliaryDelete} deleting={auxiliaryDeleting} />}
            {ac === "sheet1" &&
              (() => {
                const labs = [
                  ...new Set((s1d || []).map((r) => r[0]).filter(Boolean)),
                ] as string[];
                const projects = [
                  ...new Set((s1d || []).map((r) => r[1]).filter(Boolean)),
                ] as string[];
                const fd =
                  fLab || fProject
                    ? (s1d || []).filter(
                        (r) =>
                          (!fLab || r[0] === fLab) &&
                          (!fProject || r[1] === fProject),
                      )
                    : s1d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选实验室</InputLabel>
                        <Select
                          value={fLab}
                          label="筛选实验室"
                          onChange={(x) => setFLab(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部实验室</MenuItem>
                          {labs.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选项目</InputLabel>
                        <Select
                          value={fProject}
                          label="筛选项目"
                          onChange={(x) => setFProject(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部项目</MenuItem>
                          {projects.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable
                      title="各实验室项目方法对应表"
                      columns={[
                        { field: "lab", headerName: "使用实验室", width: 140 },
                        {
                          field: "project",
                          headerName: "项目代号",
                          width: 180,
                        },
                        { field: "high_item", headerName: "高项", width: 80 },
                        {
                          field: "instrument",
                          headerName: "仪器",
                          width: 180,
                        },
                        {
                          field: "method",
                          headerName: "检测方法",
                          width: 300,
                        },
                        {
                          field: "methodType",
                          headerName: "检测类型",
                          width: 140,
                        },
                        {
                          field: "quantity",
                          headerName: "检测数量",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "projectTotal",
                          headerName: "项目检测总量",
                          width: 150,
                          align: "right",
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        switch (field) {
                          case "lab":
                            return row[0] ?? "-";
                          case "project":
                            return row[1] ?? "-";
                          case "instrument":
                            return row[2] ?? "-";
                          case "method":
                            return row[3] ?? "-";
                          case "methodType":
                            return row[6] ?? "未分类";
                          case "quantity":
                            return row[5] ?? "-";
                          case "projectTotal": return projectTotals.get(JSON.stringify([row[0], row[1]])) || 0;
                          case "high_item":
                            return row[8] ?? "-";
                          default:
                            return "-";
                        }
                      }}
                    />
                  </Box>
                );
              })()}
            {ac === "sheet2" &&
              (() => {
                const instruments = [
                  ...new Set(
                    (s2d || []).map((r) => r.instrument).filter(Boolean),
                  ),
                ] as string[];
                const fd = fInstrument
                  ? (s2d || []).filter((r) => r.instrument === fInstrument)
                  : s2d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选仪器</InputLabel>
                        <Select
                          value={fInstrument}
                          label="筛选仪器"
                          onChange={(x) => setFInstrument(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部仪器</MenuItem>
                          {instruments.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<Sheet2Row>
                      title="仪器-汇总"
                      columns={[
                        { field: "date", headerName: "日期", width: 120 },
                        {
                          field: "instrument",
                          headerName: "仪器",
                          width: 140,
                        },
                        {
                          field: "lab",
                          headerName: "实验室",
                          width: 140,
                        },
                        {
                          field: "project",
                          headerName: "项目",
                          width: 200,
                        },
                        { field: "high_item", headerName: "高项", width: 80 },
                        {
                          field: "method",
                          headerName: "方法",
                          width: 300,
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 120,
                          align: "right",
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        return (row as any)[field] ?? "-";
                      }}
                    />
                    {renderInstrumentSaturationSection()}
                  </Box>
                );
              })()}
            {ac === "sheet3" &&
              (() => {
                const projects = [
                  ...new Set((s3d || []).map((r) => r.project).filter(Boolean)),
                ] as string[];
                const labs = [
                  ...new Set((s3d || []).map((r) => r.lab).filter(Boolean)),
                ] as string[];
                const fd =
                  fProject || fLab
                    ? (s3d || []).filter(
                        (r) =>
                          (!fProject || r.project === fProject) &&
                          (!fLab || r.lab === fLab),
                      )
                    : s3d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选项目</InputLabel>
                        <Select
                          value={fProject}
                          label="筛选项目"
                          onChange={(x) => setFProject(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部项目</MenuItem>
                          {projects.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选实验室</InputLabel>
                        <Select
                          value={fLab}
                          label="筛选实验室"
                          onChange={(x) => setFLab(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部实验室</MenuItem>
                          {labs.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<Sheet3Row>
                      title="项目-汇总（含金额）"
                      columns={[
                        {
                          field: "project",
                          headerName: "项目",
                          width: 200,
                        },
                        { field: "high_item", headerName: "高项", width: 80 },
                        {
                          field: "lab",
                          headerName: "实验室",
                          width: 140,
                        },
                        {
                          field: "instrument",
                          headerName: "仪器",
                          width: 140,
                        },
                        {
                          field: "method",
                          headerName: "方法",
                          width: 300,
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "unit_price",
                          headerName: "单价",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "total_amount",
                          headerName: "金额",
                          width: 120,
                          align: "right",
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        if (field === "total_amount") {
                          return (
                            (
                              (row.quantity || 0) * (row.unit_price || 0) * (row.multiplier ?? 1)
                            ).toFixed(2) ?? "-"
                          );
                        }
                        return (row as any)[field] ?? "-";
                      }}
                    />
                  </Box>
                );
              })()}
            {ac === "sheet4" &&
              (() => {
                const labs = [
                  ...new Set((s4d || []).map((r) => r.lab).filter(Boolean)),
                ] as string[];
                const projects = [
                  ...new Set((s4d || []).map((r) => r.project).filter(Boolean)),
                ] as string[];
                const fd =
                  fLab || fProject
                    ? (s4d || []).filter(
                        (r) =>
                          (!fLab || r.lab === fLab) &&
                          (!fProject || r.project === fProject),
                      )
                    : s4d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选实验室</InputLabel>
                        <Select
                          value={fLab}
                          label="筛选实验室"
                          onChange={(x) => setFLab(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部实验室</MenuItem>
                          {labs.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选项目</InputLabel>
                        <Select
                          value={fProject}
                          label="筛选项目"
                          onChange={(x) => setFProject(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部项目</MenuItem>
                          {projects.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<Sheet4Row>
                      title="实验室-汇总（含金额）"
                      columns={[
                        {
                          field: "lab",
                          headerName: "实验室",
                          width: 140,
                        },
                        {
                          field: "project",
                          headerName: "项目",
                          width: 200,
                        },
                        { field: "high_item", headerName: "高项", width: 80 },
                        {
                          field: "instrument",
                          headerName: "仪器",
                          width: 140,
                        },
                        {
                          field: "method",
                          headerName: "方法",
                          width: 300,
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "unit_price",
                          headerName: "单价",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "total_amount",
                          headerName: "金额",
                          width: 120,
                          align: "right",
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        if (field === "total_amount") {
                          return (
                            (
                              (row.quantity || 0) * (row.unit_price || 0) * (row.multiplier ?? 1)
                            ).toFixed(2) ?? "-"
                          );
                        }
                        return (row as any)[field] ?? "-";
                      }}
                    />
                  </Box>
                );
              })()}
            {ac === "sheet5" &&
              (() => {
                const fd = s5d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选检测人</InputLabel>
                        <Select
                          value={fUser}
                          label="筛选检测人"
                          onChange={(x) => setFUser(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部检测人</MenuItem>
                          {personOptions.filter(person => person.user_id != null).map(person => <MenuItem key={person.user_id} value={String(person.user_id)}>{personOptionLabel(person)}</MenuItem>)}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<AnalysisSheet5Row>
                      title="检测人-汇总（原始记录）"
                      columns={[
                        {
                          field: "recorded_at",
                          headerName: "日期时间",
                          width: 140,
                        },
                        { field: "detection_department", headerName: "检测部门", width: 120 },
                        { field: "sending_department", headerName: "送样部门", width: 120 },
                        {
                          field: "lab",
                          headerName: "实验室",
                          width: 140,
                        },
                        {
                          field: "project",
                          headerName: "项目",
                          width: 200,
                        },
                        { field: "high_item", headerName: "高项", width: 80 },
                        {
                          field: "method",
                          headerName: "方法",
                          width: 250,
                        },
                        {
                          field: "method_type",
                          headerName: "方法类型",
                          width: 100,
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 100,
                          align: "right",
                        },
                        {
                          field: "user_name",
                          headerName: "检测人",
                          width: 120,
                        },
                        { field: "instrument", headerName: "仪器", width: 120 },
                        { field: "multiplier", headerName: "单价倍率", width: 100 },
                        { field: "coefficient", headerName: "辅助系数", width: 100 },
                        { field: "workload", headerName: "辅助工作量", width: 100 },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        if (
                          field === "recorded_at" &&
                          (row as any).recorded_at
                        ) {
                          return dayjs((row as any).recorded_at).format(
                            "YYYY-MM-DD HH:mm:ss",
                          );
                        }
                        return (row as any)[field] ?? "-";
                      }}
                    />
                  </Box>
                );
              })()}
            {ac === "sheet6" &&
              (() => {
                const fd = s6d || [];
                const totals = new Map<string, number>();
                fd.forEach((row) => totals.set(row.user_name, (totals.get(row.user_name) || 0) + (row.workload || 0)));
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选检测人</InputLabel>
                        <Select
                          value={fUser}
                          label="筛选检测人"
                          onChange={(x) => setFUser(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部检测人</MenuItem>
                          {personOptions.filter(person => person.user_id != null).map(person => <MenuItem key={person.user_id} value={String(person.user_id)}>{personOptionLabel(person)}</MenuItem>)}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<Sheet6Row>
                      title="人员工作量汇总"
                      columns={[
                        {
                          field: "project",
                          headerName: "项目",
                          width: 150,
                        },
                        {
                          field: "instrument",
                          headerName: "仪器",
                          width: 130,
                        },
                        {
                          field: "method_type",
                          headerName: "类型",
                          width: 100,
                        },
                        {
                          field: "method",
                          headerName: "方法",
                          width: 180,
                        },
                        {
                          field: "coefficient",
                          headerName: "系数",
                          width: 80,
                          align: "right",
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 100,
                          align: "right",
                        },
                        {
                          field: "workload",
                          headerName: "工作量明细",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "user_name",
                          headerName: "人员工作量汇总",
                          width: 120,
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        if (field === "project") return row.user_name || "-";
                        if (field === "workload") return (row.workload ?? 0).toFixed(1);
                        if (field === "user_name") return (totals.get(row.user_name) || 0).toFixed(1);
                        return (row as any)[field] ?? "-";
                      }}
                    />
                  </Box>
                );
              })()}
            {ac === "sheet13" && !typeSummaryActive &&
              (() => {
                const fd = [...s13d].sort((left, right) => workloadPersonKey(left).localeCompare(workloadPersonKey(right)));
                const totals = new Map<string, number>();
                fd.forEach((row) => {
                  const workload = row.workload ?? 0;
                  const key = workloadPersonKey(row);
                  totals.set(key, (totals.get(key) || 0) + workload);
                });
                const spans = new Map<string, number>();
                fd.forEach((row) => { const key = workloadPersonKey(row); spans.set(key, (spans.get(key) || 0) + 1); });
                const seen = new Set<string>();
                return (
                  <TableContainer component={Paper} className="table-responsive" sx={tablePaperSx}>
                    <Table size="small" stickyHeader>
                      <TableHead>
                        <TableRow>
                          <TableCell sx={{ fontWeight: 600 }}>检测人</TableCell>
                          <TableCell sx={{ fontWeight: 600 }} align="right">总工作量</TableCell>
                          <TableCell sx={{ fontWeight: 600 }}>检测类型</TableCell>
                          <TableCell sx={{ fontWeight: 600 }} align="right">系数</TableCell>
                          <TableCell sx={{ fontWeight: 600 }} align="right">数量</TableCell>
                          <TableCell sx={{ fontWeight: 600 }} align="right">工作量</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {fd.length === 0 ? (
                          <TableRow><TableCell colSpan={6} align="center">暂无数据</TableCell></TableRow>
                        ) : fd.map((row, index) => {
                          const workload = row.workload ?? 0;
                          const key = workloadPersonKey(row);
                          const first = !seen.has(key);
                          if (first) seen.add(key);
                          return (
                            <TableRow key={`${key}-${row.method_type}-${row.coefficient}-${index}`} hover>
                              {first && <TableCell rowSpan={spans.get(key)}>{row.user_name}{row.user_id == null ? '（历史未绑定）' : ''}</TableCell>}
                              {first && <TableCell rowSpan={spans.get(key)} align="right">{(totals.get(key) || 0).toFixed(1)}</TableCell>}
                              <TableCell>{row.method_type || "未分类"}</TableCell>
                              <TableCell align="right">{(row.coefficient ?? 1).toFixed(2)}</TableCell>
                              <TableCell align="right">{row.quantity ?? 0}</TableCell>
                              <TableCell align="right">{workload.toFixed(1)}</TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </TableContainer>
                );
              })()}
            {ac === "sheet7" &&
              (() => {
                const labs = [
                  ...new Set((s7d || []).map((r) => r.lab).filter(Boolean)),
                ] as string[];
                const fd = fLab
                  ? (s7d || []).filter((r) => r.lab === fLab)
                  : s7d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选实验室</InputLabel>
                        <Select
                          value={fLab}
                          label="筛选实验室"
                          onChange={(x) => setFLab(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部实验室</MenuItem>
                          {labs.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<Sheet7Row>
                      title="实验室总表"
                      columns={[
                        {
                          field: "lab",
                          headerName: "实验室",
                          width: 140,
                        },
                        {
                          field: "project",
                          headerName: "项目",
                          width: 200,
                        },
                        {
                          field: "method_type",
                          headerName: "方法类型",
                          width: 100,
                        },
                        {
                          field: "unit_price",
                          headerName: "单价",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "total_amount",
                          headerName: "金额",
                          width: 120,
                          align: "right",
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        if (field === "total_amount") {
                          return (
                            (
                              (row.quantity || 0) * (row.unit_price || 0) * (row.multiplier ?? 1)
                            ).toFixed(2) ?? "-"
                          );
                        }
                        return (row as any)[field] ?? "-";
                      }}
                    />
                  </Box>
                );
              })()}
            {ac === "sheet8" &&
              (() => {
                const projects = [
                  ...new Set((s8d || []).map((r) => r.project).filter(Boolean)),
                ] as string[];
                const fd = fProject
                  ? (s8d || []).filter((r) => r.project === fProject)
                  : s8d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选项目</InputLabel>
                        <Select
                          value={fProject}
                          label="筛选项目"
                          onChange={(x) => setFProject(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部项目</MenuItem>
                          {projects.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<Sheet8Row>
                      title="项目总表"
                      columns={[
                        {
                          field: "project",
                          headerName: "项目",
                          width: 200,
                        },
                        {
                          field: "method_type",
                          headerName: "方法类型",
                          width: 100,
                        },
                        {
                          field: "unit_price",
                          headerName: "单价",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "total_amount",
                          headerName: "金额",
                          width: 120,
                          align: "right",
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        if (field === "total_amount") {
                          return (
                            (
                              (row.quantity || 0) * (row.unit_price || 0) * (row.multiplier ?? 1)
                            ).toFixed(2) ?? "-"
                          );
                        }
                        return (row as any)[field] ?? "-";
                      }}
                    />
                  </Box>
                );
              })()}
            {ac === "sheet9" &&
              (() => {
                const instruments = [
                  ...new Set(
                    (s9d || []).map((r) => r.instrument).filter(Boolean),
                  ),
                ] as string[];
                const fd = fInstrument
                  ? (s9d || []).filter((r) => r.instrument === fInstrument)
                  : s9d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选仪器</InputLabel>
                        <Select
                          value={fInstrument}
                          label="筛选仪器"
                          onChange={(x) => setFInstrument(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部仪器</MenuItem>
                          {instruments.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<Sheet9Row>
                      title="仪器类型汇总"
                      columns={[
                        {
                          field: "instrument",
                          headerName: "仪器",
                          width: 160,
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 120,
                          align: "right",
                        },
                        {
                          field: "instrument_type",
                          headerName: "仪器类型",
                          width: 100,
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        return (row as any)[field] ?? "-";
                      }}
                    />
                    {renderInstrumentSaturationSection()}
                  </Box>
                );
              })()}
            {ac === "sheet10" &&
              (() => {
                const methods = [
                  ...new Set((s10d || []).map((r) => r.method).filter(Boolean)),
                ] as string[];
                const fd = fMethod
                  ? (s10d || []).filter((r) => r.method === fMethod)
                  : s10d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                        display: "none",
                        gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <FormControl size="small" sx={{ minWidth: 150 }}>
                        <InputLabel>筛选方法</InputLabel>
                        <Select
                          value={fMethod}
                          label="筛选方法"
                          onChange={(x) => setFMethod(x.target.value)}
                          sx={{ borderRadius: R }}
                        >
                          <MenuItem value="">全部方法</MenuItem>
                          {methods.map((n) => (
                            <MenuItem key={n} value={n}>
                              {n}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="body2" color="text.secondary">
                        共 {fd.length} 条
                      </Typography>
                    </Box>
                    <PreviewTable<Sheet10Row>
                      title="理化汇总"
                      columns={[
                        {
                          field: "method",
                          headerName: "方法",
                          width: 300,
                        },
                        {
                          field: "quantity",
                          headerName: "数量",
                          width: 120,
                          align: "right",
                        },
                      ]}
                      data={fd}
                      loading={ld}
                      getRowKey={(_, i) => i}
                      renderCell={(row, field) => {
                        return (row as any)[field] ?? "-";
                      }}
                    />
                  </Box>
                );
              })()}
            {/* 检测部门-送样部门统计 / Sheet 11 */}
            {(ac === "division" || ac === "sheet11") &&
              (() => {
                const divisionRows = s11d || [];
                return (
                  <Box>
                    <Box
                      sx={{
                        mb: 2,
                    display: "none",
                    gap: 2,
                        alignItems: "center",
                        flexWrap: "wrap",
                      }}
                    >
                      <Typography variant="body2" color="text.secondary">
                        共 {divisionRows.length} 个检测部门-送样部门组合
                      </Typography>
                    </Box>
                    <PreviewTable<AnalysisSheet11Row>
                      title="检测部门-送样部门汇总"
                      columns={[
                        { field: "detection_department", headerName: "检测部门", width: 180 },
                        { field: "sending_department", headerName: "送样部门", width: 180 },
                        { field: "lab_count", headerName: "实验室数", width: 110, align: "right" },
                        { field: "total_quantity", headerName: "检测数量", width: 110, align: "right" },
                        { field: "record_count", headerName: "记录数", width: 110, align: "right" },
                        { field: "coefficient_score", headerName: "系数分", width: 120, align: "right" },
                      ]}
                      data={divisionRows}
                      loading={ld}
                      getRowKey={(r) => `${r.detection_department}::${r.sending_department}`}
                      renderCell={(row, field) => {
                        if (field === "coefficient_score") {
                          return (row.coefficient_score ?? 0).toFixed(1);
                        }
                        return (row as any)[field] ?? "-";
                      }}
                    />
                  </Box>
                );
              })()}
          </Box>
        )}
      </Box>
    );
  };

  return (
    
    <Box data-testid="analysis-stats" sx={{ minWidth: 0, '& .MuiTableCell-alignRight': { fontVariantNumeric: 'tabular-nums' } }}>
      {fromManage && <Button className="labflow-back-button" size="small" startIcon={<ArrowBackIcon />} onClick={() => navigate('/manage/stats')} sx={{ mb: 1, borderRadius: R }}>返回统计管理</Button>}
      {deniedRequestedSubject && <Alert severity="warning" sx={{ mb: 2 }}>当前账号只能查看本人工作量，所选人员统计需要授权范围权限</Alert>}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap', alignItems: 'center', mb: 1.5 }}>
        {layout?.sections['page-title']?.visible !== false && <Box>
          <Typography variant="h5" fontWeight={600} sx={{ fontSize: { xs: 19, sm: 22 }, color: layout?.sections['page-title']?.color || 'text.primary' }}>{layout?.sections['page-title']?.label || '分析检测统计'}</Typography>
          <Typography variant="caption" color="text.secondary">{s} 至 {e} · {canViewRoleStats ? '当前授权范围' : '本人工作量'}</Typography>
        </Box>}
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
          {canExportStats && !ac && (
            <Button size="small" variant="outlined" startIcon={<DownloadIcon />} onClick={() => setExportDialogOpen(true)} sx={{ borderRadius: '8px', minHeight: 32 }}>
              导出报表
            </Button>
          )}
          <Button size="small" variant="outlined" onClick={() => {
            const params = new URLSearchParams({ start: s, end: e });
            const subject = deniedRequestedSubject ? requestedSubject : selectedPerson;
            if (subject) params.set('subject_user_id', String(subject));
            if (ac) params.set('return_report', ac);
            navigate(`/stats/workload?${params}`);
          }} sx={{ borderRadius: '8px', minHeight: 32 }}>我的工作量 / 授权范围汇总</Button>
        </Box>
      </Box>
      {layoutError && <Alert severity="error" sx={{ mb: 2 }} action={<Button size="small" onClick={() => setLayoutRevision(value => value + 1)}>重试</Button>}>{layoutError}</Alert>}
      {validRange && sm && layout?.sections['stat-cards']?.visible !== false && (
        <StatsCards
          compact
          summary={sm}
          trendDetails={trendDetails}
          byType={byType}
          byProject={byProject}
          byInstrument={byInstrument}
          byUser={byUser}
          activeTab={ac}
          variant="workload"
          themeColor={BUSINESS_COLORS.analysis.main}
          canOpenTab={canOpenTab}
          onCardClick={(x) => {
            if (!canOpenTab(x)) return;
            setAc(x);
            setEr("");
          }}
        />
      )}
      
      
      {/* 全局错误提示 — 不在编辑模式或卡片视图也能看到 */}
      {er && (
        <Alert severity="error" sx={{ mb: 2, borderRadius: R }} onClose={() => setEr('')}>
          {er}
        </Alert>
      )}
      {ac ? (
        cct()
      ) : (
        <Box sx={{ mt: 2, position: 'relative', zIndex: 1 }}>
          <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 1 }}>统计报表</Typography>
          {cg()}
        </Box>
      )}
      <Dialog
        open={edo}
        onClose={closeDetectionEdit}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle sx={{ fontWeight: 700 }}>编辑记录</DialogTitle>
        <DialogContent>
          {ee && (
            <Alert severity="error" sx={{ mb: 2, borderRadius: R }}>
              {ee}
            </Alert>
          )}
          {!ee && !editContext && <CircularProgress size={20} />}
          {editContext && <>
          <TextField
            label="检测人"
            fullWidth
            value={ef.user_name}
            disabled={editSaving}
            onChange={(x) => setEf({ ...ef, user_name: x.target.value })}
            sx={{ mt: 1, "& .MuiOutlinedInput-root": { borderRadius: R } }}
          />
          <TextField
            label="数量"
            type="number"
            fullWidth
            value={ef.quantity}
            disabled={editSaving}
            onChange={(x) => setEf({ ...ef, quantity: Number(x.target.value) })}
            sx={{ mt: 2, "& .MuiOutlinedInput-root": { borderRadius: R } }}
            inputProps={{ min: 1 }}
          />
          <TextField
            label="日期时间"
            type="datetime-local"
            fullWidth
            value={ef.recorded_at}
            disabled={editSaving}
            onChange={(x) => setEf({ ...ef, recorded_at: x.target.value })}
            sx={{ mt: 2, "& .MuiOutlinedInput-root": { borderRadius: R } }}
            InputLabelProps={{ shrink: true }} inputProps={{ step: 1 }}
          />
          <TextField label="备注" fullWidth multiline value={ef.notes} disabled={editSaving} onChange={event => setEf({ ...ef, notes: event.target.value })} sx={{ mt: 2 }} />
          {editContext.step_work ? <>
            <Typography variant="body2" sx={{ mt: 2 }}>分步检测不能单独换方法；请撤销整批有效记录后，在录入页解除方法锁定并重新选择。</Typography>
            {editContext.step_work.groups.some(group => group.sample_start != null) && <Typography variant="caption" color="text.secondary">调整数量时按原记录所覆盖的子组顺序保留样品。需要改变范围时，先在原批次拆分并核对实际样品。</Typography>}
            {!editSaving && <StepGroupChange key={editContext.step_work.revision} view={editContext.step_work} correctionOnly onChanged={() => { invalidateAggregates(); void lul(ulp); setEdo(false); }} />}
          </> : <>
            <TextField select fullWidth label="计量方法 / 仪器" value={ef.method_id} disabled={editSaving || editMethods.length === 0} sx={{ mt: 2 }} onChange={event => {
              const next = editMethods.find(method => method.id === Number(event.target.value));
              if (next) setEf({ ...ef, method_id: next.id, multiplier: String(next.multiplier ?? 1) });
              else setEf({ ...ef, method_id: editContext.record.method_id ?? 0, multiplier: String(editContext.record.multiplier ?? 1) });
            }}>
              {!editMethods.some(method => method.id === (editContext.record.method_id ?? 0)) && <MenuItem value={editContext.record.method_id ?? 0}>{editContext.record.method_name ?? '原方法'}（原记录）</MenuItem>}
              {editMethods.map(method => <MenuItem key={method.id} value={method.id}>{method.name}{method.instrument_name ? ` · ${method.instrument_name}` : ''}</MenuItem>)}
            </TextField>
            <TextField label="金额倍率" fullWidth type="number" value={ef.multiplier} disabled={editSaving} onChange={event => setEf({ ...ef, multiplier: event.target.value })} inputProps={{ min: 0, step: 'any' }} sx={{ mt: 2 }} />
          </>}
          </>}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDetectionEdit} disabled={editSaving}>取消</Button>
          <Button onClick={hes} variant="contained" disabled={editSaving || !editContext}>
            保存
          </Button>
        </DialogActions>
      </Dialog>
      <ConfirmDialog
        open={duo}
        title="删除检测人记录"
        message={`确定要删除检测人「${dun}」在所选日期范围内的检测工作量记录吗？独立辅助工作请逐条删除。`}
        confirmText="移入回收站"
        cancelText="取消"
        collectReason
        onConfirm={hdu}
        onCancel={() => setDuo(false)}
      />
      <ConfirmDialog
        open={!!sdr}
        title="删除记录"
        message={`确定要删除「${sdr?.user_name ?? ""}」的这条记录吗？（数量: ${sdr?.quantity ?? 0}）`}
        confirmText="移入回收站"
        cancelText="取消"
        collectReason
        onConfirm={hsr}
        onCancel={() => setSdr(null)}
      />
      {auxiliaryEditRecord && <RecordMetadataEditor key={`${auxiliaryEditRecord.maintenance_target?.origin}:${auxiliaryEditRecord.maintenance_target?.id}:${auxiliaryEditRecord.maintenance_target?.revision}`} record={auxiliaryEditRecord} onClose={() => setAuxiliaryEditRecord(null)} onSaved={auxiliaryMetadataSaved} />}
      <ConfirmDialog
        open={!!auxiliaryDeleteRecord}
        title="删除辅助工作记录"
        message={auxiliaryDeleteError || `确定要删除「${auxiliaryDeleteRecord?.user_name ?? ""}」的「${auxiliaryDeleteRecord?.method ?? ""}」记录吗？（数量: ${auxiliaryDeleteRecord?.quantity ?? 0}）删除后会更新人员工作量统计。`}
        confirmText="确认删除"
        collectReason
        reasonLabel="删除原因（必填）"
        loading={auxiliaryDeleting}
        onConfirm={deleteAuxiliaryRecord}
        onCancel={() => setAuxiliaryDeleteRecord(null)}
      />
      <WorkloadExportDialog
        open={exportDialogOpen}
        onClose={() => setExportDialogOpen(false)}
        sheets={EXPORT_SHEETS}
        initialStart={si}
        initialEnd={ei}
        initialSelectedSheets={selectedExportSheets}
        scopeSummary={[
          selectedPerson ? `人员：${personOptions.find(person => person.user_id === selectedPerson)?.user_name || '所选人员'}` : canViewRoleStats ? '当前授权范围' : '本人',
          selectedDetectionDivisions.length ? `检测部门：${selectedDetectionDivisions.length} 个` : '',
          selectedSendingDivisions.length ? `送样部门：${selectedSendingDivisions.length} 个` : '',
          includePendingOwnership ? '包含待确认历史' : '仅规范数据',
        ].filter(Boolean).join(' · ')}
        busy={exportBusy}
        onConfirm={opts => hx(opts)}
      />
    
    </Box>
    
  );
};
export default StatsPage;
