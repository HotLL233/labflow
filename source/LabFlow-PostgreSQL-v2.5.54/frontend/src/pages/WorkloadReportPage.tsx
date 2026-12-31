import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Chip, CircularProgress, FormControlLabel, Checkbox, MenuItem, Paper, Table, TableBody, TableCell, TableHead, TableRow, TablePagination, Tabs, Tab, TextField, Typography, useMediaQuery, useTheme } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import DownloadIcon from '@mui/icons-material/Download';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import dayjs from 'dayjs';
import { useUser } from '../UserContext';
import { hasPermission } from '../constants/permissions';
import DateRangePicker from '../components/DateRangePicker';
import WorkloadTypeSummary from '../components/WorkloadTypeSummary';
import { exportWorkloadReport, getWorkloadReport, type WorkloadBreakdown, type WorkloadDetail, type WorkloadPerson, type WorkloadReport, type WorkloadReportQuery } from '../api/workloadReport';
import { buildWorkloadMatrix, workloadPersonKey } from '../utils/workloadMatrix';
import { workloadPeopleQuery } from '../utils/workloadTypeDrill';
import { validRecordDate } from '../utils/recordDateRange';

const dimensions = [['type', '检测类型'], ['department', '部门'], ['lab', '实验室'], ['project', '项目'], ['method', '方法'], ['instrument', '仪器'], ['source', '来源'], ['auxiliary_area', '辅助区域'], ['auxiliary_category', '辅助类别'], ['auxiliary_method', '辅助事项']] as const;
const sourceNames: Record<string, string> = { analysis: '分析检测', rd_sample: '研发送样取样录入', sample_info_sample: '样品信息登记取样录入', auxiliary_work: '辅助工作' };
const dimensionParams: Record<string, keyof WorkloadReportQuery> = { department: 'division_id', lab: 'group_id', project: 'project_id', method: 'method_id', instrument: 'instrument_id', type: 'type', source: 'source', auxiliary_area: 'auxiliary_area', auxiliary_category: 'auxiliary_category', auxiliary_method: 'auxiliary_key' };
const stringDimensions = new Set(['type', 'source', 'auxiliary_area', 'auxiliary_category', 'auxiliary_method']);
const number = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const coefficientNumber = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 12 });
const tableSx = {
  width: '100%', tableLayout: 'fixed',
  '& th, & td': { p: 1, verticalAlign: 'middle', overflowWrap: 'anywhere', border: '1px solid', borderColor: 'divider' },
  '& th': { bgcolor: 'action.hover', fontSize: 12, fontWeight: 600 },
  '& td': { fontSize: 13 },
  '& .MuiTableCell-alignRight': { fontVariantNumeric: 'tabular-nums' },
  '& tbody tr:nth-of-type(even)': { bgcolor: '#fafbfd' },
} as const;
const cell = (value: React.ReactNode) => <Box sx={{ maxHeight: 120, overflowX: 'hidden', overflowY: 'auto', minWidth: 0, overflowWrap: 'anywhere' }}>{value}</Box>;

const WorkloadReportPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useUser();
  const mobile = useMediaQuery(useTheme().breakpoints.down('sm'));
  const canScope = !!(user?.is_admin || ['records:work:view-scope', 'records:work:view-all', 'stats:workload:view-all'].some(key => hasPermission(user?.permissions ?? [], key)));
  const canExport = !!(user?.is_admin || hasPermission(user?.permissions ?? [], 'stats:workload:export'));
  const requestedSubject = Number(searchParams.get('subject_user_id'));
  const initialSubject = canScope && requestedSubject > 0 ? requestedSubject : undefined;
  const requestedStart = searchParams.get('start') || '';
  const requestedEnd = searchParams.get('end') || '';
  const hasRequestedRange = validRecordDate(requestedStart) && validRecordDate(requestedEnd) && requestedStart <= requestedEnd;
  const [view, setView] = useState<'mine' | 'scope'>(initialSubject ? 'scope' : 'mine');
  const [subject, setSubject] = useState<number | undefined>(initialSubject);
  const [start, setStart] = useState(() => hasRequestedRange ? requestedStart : dayjs().startOf('month').format('YYYY-MM-DD'));
  const [end, setEnd] = useState(() => hasRequestedRange ? requestedEnd : dayjs().format('YYYY-MM-DD'));
  const [period, setPeriod] = useState<'day' | 'week' | 'month'>('day');
  const [pending, setPending] = useState(false);
  const [zero, setZero] = useState(false);
  const [dimension, setDimension] = useState('type');
  const [summaryView, setSummaryView] = useState<'overview' | 'types'>('overview');
  const [typeSummaryResetKey, setTypeSummaryResetKey] = useState(0);
  const [filters, setFilters] = useState<Record<string, { value: string | number; label: string }>>({});
  const [page, setPage] = useState(0);
  const [report, setReport] = useState<WorkloadReport | null>(null);
  const [peopleOptions, setPeopleOptions] = useState<WorkloadPerson[]>([]);
  const [peopleOptionsLoading, setPeopleOptionsLoading] = useState(false);
  const [peopleOptionsError, setPeopleOptionsError] = useState('');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const query = useMemo<WorkloadReportQuery>(() => ({ start, end, view, subject_user_id: view === 'scope' ? subject : undefined, group_by: period, include_pending_ownership: pending, include_zero_users: zero, page: page + 1, page_size: 25, ...Object.fromEntries(Object.entries(filters).map(([key, value]) => [key, value.value])) }), [start, end, view, subject, period, pending, zero, page, filters]);
  useEffect(() => {
    const seq = ++sequence.current;
    let active = true;
    if (summaryView === 'types') { setLoading(false); return; }
    setLoading(true); setError(''); setReport(null);
    if (!start || !end || start > end) { setError('请选择有效日期范围，开始日期不能晚于结束日期'); setLoading(false); return; }
    getWorkloadReport(query).then(response => {
      if (!active || seq !== sequence.current) return;
      if (response.code !== 0 || !response.data) throw new Error(response.message || '统计加载失败');
      setReport(response.data);
      setPeopleOptions(current => {
        const options = new Map(current.map(person => [workloadPersonKey(person), person]));
        response.data!.people.forEach(person => options.set(workloadPersonKey(person), person));
        return [...options.values()];
      });
    }).catch(reason => { if (active && seq === sequence.current) setError(reason?.message || '统计加载失败'); })
      .finally(() => { if (active && seq === sequence.current) setLoading(false); });
    return () => { active = false; };
  }, [query, summaryView]);
  useEffect(() => { setPeopleOptions([]); }, [view, start, end]);
  useEffect(() => {
    let active = true;
    setPeopleOptionsError('');
    if (summaryView !== 'types' || view !== 'scope' || !canScope) { setPeopleOptionsLoading(false); return; }
    setPeopleOptionsLoading(true); setPeopleOptions([]);
    if (!start || !end || start > end) { setPeopleOptionsLoading(false); return; }
    getWorkloadReport(workloadPeopleQuery({ start, end, view, include_pending_ownership: pending, include_zero_users: zero })).then(response => {
      if (!active) return;
      if (response.code !== 0 || !response.data) throw new Error(response.message || '人员候选加载失败');
      setPeopleOptions(response.data.people);
    }).catch(reason => { if (active) setPeopleOptionsError(reason?.message || '人员候选加载失败'); })
      .finally(() => { if (active) setPeopleOptionsLoading(false); });
    return () => { active = false; };
  }, [start, end, view, summaryView, pending, zero, canScope, user?.id]);
  const matrix = useMemo(() => buildWorkloadMatrix(report?.people ?? [], report?.matrix ?? []), [report]);
  const duplicateIdsByName = useMemo(() => {
    const map = new Map<string, Set<number>>();
    for (const item of peopleOptions) {
      if (item.user_id !== null) {
        let set = map.get(item.user_name);
        if (!set) { set = new Set(); map.set(item.user_name, set); }
        set.add(item.user_id);
      }
    }
    for (const item of report?.people ?? []) {
      if (item.user_id !== null) {
        let set = map.get(item.user_name);
        if (!set) { set = new Set(); map.set(item.user_name, set); }
        set.add(item.user_id);
      }
    }
    const sorted = new Map<string, number[]>();
    for (const [name, set] of map) {
      if (set.size > 1) sorted.set(name, [...set].sort((a, b) => a - b));
    }
    return sorted;
  }, [peopleOptions, report?.people]);
  const personLabel = (person: { user_id: number | null; user_name: string }) => {
    if (person.user_id === null) return `${person.user_name}（历史未绑定）`;
    const ids = duplicateIdsByName.get(person.user_name);
    return ids ? `${person.user_name}（同名账号 ${ids.indexOf(person.user_id) + 1}）` : person.user_name;
  };
  const drill = (key: string, row: WorkloadBreakdown) => {
    const parameter = dimensionParams[key];
    const numeric = !stringDimensions.has(key);
    if (numeric && !/^\d+$/.test(row.key)) return;
    setFilters(current => ({ ...current, [parameter]: { value: numeric ? Number(row.key) : row.key, label: `${dimensions.find(item => item[0] === key)?.[1]}：${sourceNames[row.name] ?? row.name}` } }));
    setPage(0);
  };
  const drillPerson = (person: WorkloadPerson) => { if (canScope && view === 'scope' && person.user_id !== null) { setSubject(person.user_id); setPage(0); } };
  const exportCurrent = async () => {
    setExporting(true); setError('');
    try { await exportWorkloadReport(query); } catch (reason: any) { setError(reason?.message || '导出失败'); } finally { setExporting(false); }
  };
  const reset = () => { setFilters({}); setSubject(undefined); setPage(0); setTypeSummaryResetKey(value => value + 1); };
  const returnToStats = () => {
    const params = new URLSearchParams({ start, end });
    const returnReport = searchParams.get('return_report');
    if (returnReport) params.set('report', returnReport);
    if (view === 'scope' && subject) params.set('subject_user_id', String(subject));
    navigate(`/stats?${params}`);
  };
  const sectionTitle = (title: string, extra?: React.ReactNode) => <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1 }}><Typography variant="h6" sx={{ fontSize: 16, fontWeight: 600 }}>{title}</Typography>{extra}</Box>;
  const detailFields = (row: WorkloadDetail) => [['人员', personLabel(row)], ['日期', dayjs(row.recorded_at).format('YYYY-MM-DD HH:mm:ss')], ['类型', row.type], ...(row.kind === 'auxiliary' ? [['辅助区域', row.auxiliary_area || '未分区'], ['辅助类别', row.auxiliary_category || '未分类']] : []), ['部门', row.department], ...(row.kind === 'auxiliary' ? [['辅助事项', row.method || '—']] : [['实验室', row.lab || '公共工作'], ['项目', row.project || '—'], ['方法 / 辅助项', row.method || '—'], ['仪器', row.instrument || '—']]), ['来源', sourceNames[row.source] ?? row.source], ['数量 × 系数', `${row.quantity} × ${coefficientNumber(row.coefficient)}`], ['工作量', number(row.workload)], ['归属', row.ownership_status === 'pending_confirmation' ? '待确认' : '已确认']];

  return <Box data-testid="workload-report" data-tour="workload-report-main" sx={{ minWidth: 0, width: '100%' }}>
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 1.25 }}>
      <Button className="labflow-back-button" size="small" startIcon={<ArrowBackIcon />} onClick={returnToStats}>返回专业报表</Button>
      <Typography variant="h5" fontWeight={700} sx={{ flex: { xs: '0 0 100%', sm: 1 }, order: { xs: -1, sm: 0 }, fontSize: { xs: 19, sm: 21 } }}>工作量汇总</Typography>
      {canExport && summaryView === 'overview' && <Button variant="outlined" size="small" startIcon={<DownloadIcon />} disabled={loading || exporting || !report} onClick={exportCurrent} sx={{ height: 32, minHeight: 32, borderRadius: '8px', bgcolor: '#fff', borderColor: '#cbd5e1', color: '#334155', fontWeight: 600, '&:hover': { bgcolor: '#f8fafc', borderColor: '#94a3b8' } }}>{exporting ? '正在导出' : '导出当前筛选'}</Button>}
    </Box>
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1 }}>
      <Tabs
        value={view}
        onChange={(_, value) => { setView(value); reset(); }}
        aria-label="工作量查看范围"
        TabIndicatorProps={{ sx: { display: 'none' } }}
        sx={{
          display: 'inline-flex',
          minHeight: 34,
          bgcolor: '#eef1f6',
          p: '3px',
          borderRadius: '10px',
          '& .MuiTab-root': {
            minHeight: 28,
            minWidth: 0,
            px: 1.75,
            py: 0.4,
            fontSize: 13,
            fontWeight: 500,
            borderRadius: '7px',
            color: '#475569',
            transition: 'background-color 150ms ease, color 150ms ease, box-shadow 150ms ease',
            '&.Mui-selected': {
              bgcolor: '#fff',
              color: '#0f172a',
              fontWeight: 700,
              boxShadow: '0 1px 2px rgba(15,23,42,0.1)',
            },
          },
        }}
      >
        <Tab value="mine" label="我的工作量" />{canScope && <Tab value="scope" label="授权范围汇总" />}
      </Tabs>
      <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.25, flexWrap: 'wrap', color: 'text.secondary' }}>
        <Typography variant="caption">{view === 'mine' ? `当前查看本人（${user?.username ?? ''}）的工作量` : user?.is_admin ? '当前查看全局授权范围内的人员工作量' : '当前查看角色授权部门内的人员工作量'}，同时遵循账号部门权限。</Typography>
        <Typography variant="caption" sx={{ fontVariantNumeric: 'tabular-nums', px: 0.85, py: 0.25, borderRadius: '6px', bgcolor: '#f1f5f9', color: '#475569' }}>统计范围：{start || '未选择'} 至 {end || '未选择'}</Typography>
      </Box>
    </Box>
    {!canScope && requestedSubject > 0 && requestedSubject !== user?.id && <Alert severity="warning" sx={{ mb: 1.5, borderRadius: '10px' }}>当前账号只能查看本人工作量，所选人员统计需要授权范围权限</Alert>}
    <Accordion elevation={0} sx={{ mb: 1, borderRadius: '8px !important', border: '1px solid #e5e9f0', bgcolor: '#fafbfd', overflow: 'hidden', '&:before': { display: 'none' }, '&.Mui-expanded': { mt: 0, mb: 1 } }}><AccordionSummary expandIcon={<ExpandMoreIcon fontSize="small" />} sx={{ px: 1.25, minHeight: 30, '&.Mui-expanded': { minHeight: 30 }, '& .MuiAccordionSummary-content, & .MuiAccordionSummary-content.Mui-expanded': { my: 0.5 } }}><Typography variant="caption" color="text.secondary">统计口径与历史记录说明</Typography></AccordionSummary><AccordionDetails sx={{ pt: 0, px: 1.25, pb: 1 }}><Typography variant="body2" color="text.secondary" sx={{ fontSize: 12.5 }}>工作量 = 数量 × 系数快照。辅助工作为人员公共工作量，不参与金额计算，不分摊检测实验室、项目、方法和仪器；这些分类筛选仍保留已授权的公共辅助量。辅助区域使用录入时的名称快照，历史空区域显示“未分区”，不会计入液相、气相等检测类型。辅助方法、事项及分类在“类型汇总”中独立展示。历史未归属部门的辅助记录仅本人或管理员可见。历史未绑定人员仅展示，不按同名账号自动归属。</Typography></AccordionDetails></Accordion>
    <Paper variant="outlined" sx={{ p: { xs: 1, sm: 1.25 }, mb: 1.5, borderRadius: '10px', bgcolor: '#fafbfd', borderColor: '#e5e9f0' }}>
      <DateRangePicker startDate={start} endDate={end} onStartChange={value => { setStart(value); setPage(0); }} onEndChange={value => { setEnd(value); setPage(0); }} />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', mt: 1.25, pt: 1.1, borderTop: '1px solid #e5e9f0' }}>
        {view === 'scope' && <TextField select size="small" label={peopleOptionsLoading ? '正在加载汇总人员' : '汇总人员'} disabled={peopleOptionsLoading} value={subject ?? ''} sx={{ minWidth: 150, maxWidth: '100%', flex: { xs: '1 1 150px', sm: '0 1 200px' }, bgcolor: '#fff', '& .MuiOutlinedInput-root': { height: 32, borderRadius: '8px', fontSize: 12.5 }, '& .MuiInputLabel-root': { fontSize: 12 } }} onChange={event => { setSubject(event.target.value ? Number(event.target.value) : undefined); setPage(0); }}>
          <MenuItem value="">全部授权人员</MenuItem>
          {subject && !peopleOptions.some(person => person.user_id === subject) && <MenuItem value={subject}>所选人员</MenuItem>}
          {peopleOptions.filter(person => person.user_id !== null).map(person => <MenuItem key={person.user_id} value={person.user_id!}>{personLabel(person)}</MenuItem>)}
        </TextField>}
        {summaryView === 'overview' && <TextField select size="small" label="趋势周期" value={period} onChange={event => setPeriod(event.target.value as typeof period)} sx={{ minWidth: 108, bgcolor: '#fff', '& .MuiOutlinedInput-root': { height: 32, borderRadius: '8px', fontSize: 12.5 }, '& .MuiInputLabel-root': { fontSize: 12 } }}><MenuItem value="day">按日</MenuItem><MenuItem value="week">按周</MenuItem><MenuItem value="month">按月</MenuItem></TextField>}
        <FormControlLabel sx={{ m: 0, '& .MuiFormControlLabel-label': { fontSize: 12.5 } }} control={<Checkbox size="small" checked={pending} onChange={event => { setPending(event.target.checked); setPage(0); }} />} label="包括待确认归属" />
        {view === 'scope' && summaryView === 'overview' && <FormControlLabel sx={{ m: 0, '& .MuiFormControlLabel-label': { fontSize: 12.5 } }} control={<Checkbox size="small" checked={zero} onChange={event => setZero(event.target.checked)} />} label="显示零工作量人员" />}
        <Button variant="outlined" size="small" onClick={reset} sx={{ ml: { sm: 'auto' }, height: 30, minHeight: 30, px: 1.25, fontSize: 12, borderRadius: '8px', borderColor: '#d0d7e2', bgcolor: '#fff', color: '#475569', '&:hover': { bgcolor: '#f1f5f9', borderColor: '#94a3b8' } }}>清除分类与人员筛选</Button>
      </Box>
      {Object.keys(filters).length > 0 && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 1 }}>{Object.entries(filters).map(([key, value]) => <Chip key={key} size="small" label={value.label} sx={{ borderRadius: '6px' }} onDelete={() => { setFilters(current => { const next = { ...current }; delete next[key]; return next; }); setPage(0); }} />)}</Box>}
    </Paper>
    {summaryView === 'types' && peopleOptionsError && <Alert severity="warning" sx={{ mb: 1, borderRadius: '10px' }}>{peopleOptionsError}。重新进入类型汇总可重试，当前人员筛选保持不变。</Alert>}
    <Tabs value={summaryView} onChange={(_, value) => setSummaryView(value)} aria-label="工作量汇总视图" sx={{ mb: 1.5, minHeight: 34, borderBottom: '1px solid #e2e8f0', '& .MuiTab-root': { minHeight: 34, py: 0.5, px: 1.5, fontSize: 13, fontWeight: 600 } }}><Tab value="overview" label="人员汇总与明细" /><Tab value="types" label="类型汇总" /></Tabs>
    {summaryView === 'types' && <WorkloadTypeSummary key={typeSummaryResetKey} query={query} />}
    {summaryView === 'overview' && error && <Alert severity="error" sx={{ mb: 2, borderRadius: '10px' }}>{error}</Alert>}
    {summaryView === 'overview' && loading && <Box sx={{ p: 4, textAlign: 'center' }}><CircularProgress size={30} /><Typography>正在加载工作量汇总</Typography></Box>}
    {summaryView === 'overview' && report && <>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', md: 'repeat(4,minmax(0,1fr))' }, gap: 1.25, mb: 1.75 }}>
        {([
          ['检测数量', report.summary.detection_quantity, '#2563eb', '#fff'],
          ['检测工作量', report.summary.detection_workload, '#0284c7', '#fff'],
          ['辅助工作量', report.summary.auxiliary_workload, '#d97706', '#fff'],
          ['总工作量', report.summary.total_workload, '#1d4ed8', '#f5f8ff'],
        ] as const).map(([label, value, accent, bg]) => <Paper key={label} variant="outlined" sx={{ px: 1.5, py: 1.1, minWidth: 0, borderRadius: '10px', borderColor: '#e2e8f0', borderTop: `2.5px solid ${accent}`, bgcolor: bg }}><Typography variant="caption" color="text.secondary" sx={{ fontSize: 12, fontWeight: 500 }}>{label}</Typography><Typography variant="h5" fontWeight={700} sx={{ mt: 0.25, fontSize: { xs: 20, sm: 22 }, lineHeight: 1.2, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums', color: '#0f172a' }}>{number(value)}</Typography></Paper>)}
      </Box>
      <Paper data-testid="workload-breakdown" variant="outlined" sx={{ p: { xs: 1.25, sm: 1.75 }, mb: 1.75, minWidth: 0, borderRadius: '10px', borderColor: '#e2e8f0' }}>
        {sectionTitle('分类汇总', <TextField select label="分类维度" size="small" value={dimension} onChange={event => setDimension(event.target.value)} sx={{ minWidth: 120, '& .MuiOutlinedInput-root': { height: 32, borderRadius: '8px', fontSize: 12.5 } }}>{dimensions.map(([key, name]) => <MenuItem key={key} value={key}>{name}</MenuItem>)}</TextField>)}
        <Typography variant="caption" color="text.secondary">点击分类可筛选汇总及来源明细。部门、实验室、项目、方法、仪器分类仅包含检测工作量；辅助区域、类别、事项仅汇总辅助工作量。</Typography>
        <Table size="small" sx={{ ...tableSx, mt: 1 }} aria-label="分类工作量汇总"><TableHead><TableRow><TableCell sx={{ width: '45%' }}>分类</TableCell><TableCell align="right">数量</TableCell><TableCell align="right">工作量</TableCell></TableRow></TableHead><TableBody>
          {(report.breakdowns[dimension] ?? []).map(row => <TableRow key={row.key} hover><TableCell>{stringDimensions.has(dimension) || /^\d+$/.test(row.key) ? <Button size="small" onClick={() => drill(dimension, row)} sx={{ justifyContent: 'flex-start', textAlign: 'left', p: 0, minWidth: 0, overflowWrap: 'anywhere' }}>{sourceNames[row.name] ?? row.name}</Button> : cell(`${row.name}（历史未绑定）`)}</TableCell><TableCell align="right">{number(row.detection_quantity + row.auxiliary_quantity)}</TableCell><TableCell align="right">{number(row.total_workload)}</TableCell></TableRow>)}
          {!(report.breakdowns[dimension]?.length) && <TableRow><TableCell colSpan={3}>当前范围无此类工作量</TableCell></TableRow>}
        </TableBody></Table>
      </Paper>
      <Paper variant="outlined" sx={{ p: { xs: 1.25, sm: 1.75 }, mb: 1.75, minWidth: 0, borderRadius: '10px', borderColor: '#e2e8f0' }}>
        {sectionTitle('人员工作量汇总')}
        {mobile ? report.people.map(person => <Accordion key={workloadPersonKey(person)} disableGutters elevation={0} sx={{ borderBottom: '1px solid', borderColor: 'divider', '&:before': { display: 'none' } }}><AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0, minHeight: 48, '& .MuiAccordionSummary-content': { gap: 1, alignItems: 'center', minWidth: 0 } }}><Typography sx={{ flex: 1, overflowWrap: 'anywhere' }}>{personLabel(person)}</Typography><Typography fontWeight={700}>{number(person.total_workload)}</Typography></AccordionSummary><AccordionDetails sx={{ p: 1, pt: 0 }}><Typography variant="body2">检测 {number(person.detection_workload)} · 辅助 {number(person.auxiliary_workload)} · 检测数量 {number(person.detection_quantity)}</Typography>{canScope && view === 'scope' && person.user_id !== null && <Button size="small" onClick={() => drillPerson(person)}>查看此人分类与明细</Button>}</AccordionDetails></Accordion>) : <Table size="small" sx={tableSx} aria-label="人员工作量汇总"><TableHead><TableRow>{['人员', '检测数量', '检测工作量', '辅助工作量', '总工作量'].map((title, index) => <TableCell key={title} align={index ? 'right' : 'left'} sx={index ? undefined : { width: '28%' }}>{title}</TableCell>)}</TableRow></TableHead><TableBody>{report.people.map(person => <TableRow key={workloadPersonKey(person)}><TableCell>{person.user_id !== null && view === 'scope' ? <Button size="small" onClick={() => drillPerson(person)} sx={{ p: 0, textAlign: 'left', minWidth: 0 }}>{cell(personLabel(person))}</Button> : cell(personLabel(person))}</TableCell>{[person.detection_quantity, person.detection_workload, person.auxiliary_workload, person.total_workload].map((value, index) => <TableCell align="right" key={index}>{number(value)}</TableCell>)}</TableRow>)}<TableRow><TableCell>合计</TableCell>{[report.summary.detection_quantity, report.summary.detection_workload, report.summary.auxiliary_workload, report.summary.total_workload].map((value, index) => <TableCell align="right" key={index}>{number(value)}</TableCell>)}</TableRow></TableBody></Table>}
        {!report.people.length && <Typography color="text.secondary">当前范围无人员工作量</Typography>}
      </Paper>
      <Paper variant="outlined" sx={{ p: { xs: 1.25, sm: 1.75 }, mb: 1.75, minWidth: 0, borderRadius: '10px', borderColor: '#e2e8f0' }}>
        {sectionTitle('人员 × 检测类型矩阵')}
        {mobile ? <><Typography variant="caption" color="text.secondary">展开人员查看各类型工作量，辅助工作单独列出。</Typography>{matrix.rows.map(person => <Accordion key={person.key} disableGutters elevation={0} sx={{ borderBottom: '1px solid', borderColor: 'divider', '&:before': { display: 'none' } }}><AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0, '& .MuiAccordionSummary-content': { justifyContent: 'space-between', gap: 1 } }}><Typography sx={{ overflowWrap: 'anywhere' }}>{personLabel(person)}</Typography><Typography fontWeight={700}>{number(person.total_workload)}</Typography></AccordionSummary><AccordionDetails sx={{ p: 1, pt: 0 }}>{matrix.types.map(type => <Box key={type} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, py: 0.5, borderBottom: '1px solid', borderColor: 'divider' }}><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{type}</Typography><Typography variant="body2">{number(person.cells.get(type) ?? 0)}</Typography></Box>)}</AccordionDetails></Accordion>)}<Box sx={{ mt: 1 }}><Typography fontWeight={700}>列合计 · {number(matrix.total)}</Typography>{matrix.types.map(type => <Typography variant="body2" key={type}>{type}：{number(matrix.columns.get(type) ?? 0)}</Typography>)}</Box></> : <Box sx={{ width: '100%', overflowX: 'auto' }}><Table size="small" sx={{ ...tableSx, minWidth: Math.max(580, (matrix.types.length + 2) * 104) }} aria-label="人员类型矩阵"><TableHead><TableRow><TableCell>人员</TableCell>{matrix.types.map(type => <TableCell align="right" key={type}>{cell(type)}</TableCell>)}<TableCell align="right">行合计</TableCell></TableRow></TableHead><TableBody>{matrix.rows.map(person => <TableRow key={person.key}><TableCell>{cell(personLabel(person))}</TableCell>{matrix.types.map(type => <TableCell align="right" key={type}>{cell(number(person.cells.get(type) ?? 0))}</TableCell>)}<TableCell align="right">{cell(number(person.total_workload))}</TableCell></TableRow>)}<TableRow><TableCell>列合计</TableCell>{matrix.types.map(type => <TableCell align="right" key={type}>{cell(number(matrix.columns.get(type) ?? 0))}</TableCell>)}<TableCell align="right">{cell(number(matrix.total))}</TableCell></TableRow></TableBody></Table></Box>}
      </Paper>
      <Paper data-testid="workload-trend" variant="outlined" sx={{ p: { xs: 1.25, sm: 1.75 }, mb: 1.75, minWidth: 0, borderRadius: '10px', borderColor: '#e2e8f0' }}>
        {sectionTitle('工作量趋势')}
        {report.trend.length ? <Box sx={{ width: '100%', height: mobile ? 230 : 280, minWidth: 0 }}><ResponsiveContainer width="100%" height="100%"><LineChart data={report.trend} margin={{ top: 10, right: 10, bottom: 0, left: 0 }}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="period" fontSize={11} minTickGap={35} /><YAxis width={44} fontSize={11} /><Tooltip /><Legend /><Line isAnimationActive={false} dataKey="detection_workload" name="检测工作量" stroke="#1976d2" dot={false} /><Line isAnimationActive={false} dataKey="auxiliary_workload" name="辅助工作量" stroke="#ed6c02" dot={false} /><Line isAnimationActive={false} dataKey="total_workload" name="总工作量" stroke="#2e7d32" dot={false} /></LineChart></ResponsiveContainer></Box> : <Typography color="text.secondary">当前范围暂无趋势数据</Typography>}
      </Paper>
      <Paper variant="outlined" sx={{ p: { xs: 1.25, sm: 1.75 }, minWidth: 0, borderRadius: '10px', borderColor: '#e2e8f0' }}>
        {sectionTitle(`来源明细 · ${report.details.total} 条`)}
        {mobile ? report.details.items.map(row => <Accordion key={`${row.origin}:${row.id}`} disableGutters elevation={0} sx={{ borderBottom: '1px solid', borderColor: 'divider', '&:before': { display: 'none' } }}><AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0, '& .MuiAccordionSummary-content': { minWidth: 0, display: 'block' } }}><Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}><Typography fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>{personLabel(row)} · {row.type}</Typography><Typography fontWeight={700}>{number(row.workload)}</Typography></Box><Typography variant="caption" color="text.secondary">{dayjs(row.recorded_at).format('MM-DD HH:mm')} · {row.kind === 'auxiliary' ? row.method : row.project} · 数量 {row.quantity}</Typography></AccordionSummary><AccordionDetails sx={{ px: 0, py: 1 }}><Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 0.75 }}>{detailFields(row).map(([label, value]) => <Box key={label} sx={{ p: 0.75, border: '1px solid', borderColor: 'divider', minWidth: 0 }}><Typography variant="caption" color="text.secondary">{label}</Typography><Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{value}</Typography></Box>)}</Box></AccordionDetails></Accordion>) : <Box sx={{ width: '100%', overflowX: 'auto' }}><Table size="small" sx={{ ...tableSx, minWidth: 880 }} aria-label="工作量来源明细"><colgroup>{[16, 12, 14, 28, 8, 10, 12].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup><TableHead><TableRow>{['人员 / 日期', '类型 / 来源', '部门 / 实验室', '项目 / 方法 / 仪器', '数量', '系数', '工作量'].map((title, index) => <TableCell key={title} align={index >= 4 ? 'right' : 'left'}>{title}</TableCell>)}</TableRow></TableHead><TableBody>{report.details.items.map(row => <TableRow key={`${row.origin}:${row.id}`}><TableCell>{cell(<>{personLabel(row)}<br />{dayjs(row.recorded_at).format('YYYY-MM-DD HH:mm')}{row.ownership_status === 'pending_confirmation' && <Chip label="待确认" size="small" color="warning" />}</>)}</TableCell><TableCell>{cell(<>{row.type}<br />{sourceNames[row.source] ?? row.source}</>)}</TableCell><TableCell>{cell(row.kind === 'auxiliary' ? row.department || '—' : <>{row.department}<br />{row.lab || '公共工作'}</>)}</TableCell><TableCell>{cell(row.kind === 'auxiliary' ? row.method || '—' : <>{row.project}<br />{row.method}<br />{row.instrument}</>)}</TableCell><TableCell align="right">{row.quantity}</TableCell><TableCell align="right">{coefficientNumber(row.coefficient)}</TableCell><TableCell align="right">{number(row.workload)}</TableCell></TableRow>)}</TableBody></Table></Box>}
        {!report.details.total && <Typography color="text.secondary">当前筛选没有工作量记录</Typography>}
        <TablePagination component="div" count={report.details.total} page={page} rowsPerPage={25} rowsPerPageOptions={[]} onPageChange={(_, value) => setPage(value)} labelDisplayedRows={({ from, to, count }) => `${from}–${to} / ${count}`} getItemAriaLabel={type => type === 'next' ? '下一页明细' : '上一页明细'} sx={{ '& .MuiTablePagination-toolbar': { px: 0, minHeight: 48 }, '& .MuiTablePagination-spacer': { flex: '1 1 0' }, '& .MuiTablePagination-displayedRows': { mx: 1 } }} />
      </Paper>
    </>}
  </Box>;
};
export default WorkloadReportPage;
