import { filterWorkloadInstruments, filterWorkloadOptions, findWorkloadTarget, initialWorkloadMethod, methodMultiplier, nextWorkloadSearchQuery, parseSampleWorkloadDraft, rankedWorkloadMethods, sampleWorkloadDraftKey, uncertainWorkloadResult, workloadCoefficient, workloadInstrumentLabel, workloadInstrumentOptions, workloadMethodLabel, workloadSearchPending, type SampleWorkloadDraft, type SampleWorkloadTarget } from '../utils/sampleWorkload';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Autocomplete, Box, Button, Checkbox, FormControlLabel, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField, Typography } from '@mui/material';
import { actionColorSx, type ActionColorPalette } from '../utils/recordTableStyle';
import { getServerTime } from '../api/system';
import { getAnalysisPublicAccountScope, type AnalysisPublicAccountCandidate } from '../api/workload';
import { formatBeijingDateTimeInput, normalizeWorkloadDateTime } from '../utils/sampleWorkloadDateTime';
import { FONT } from '../constants/designTokens';
import { client, requireApiSuccess } from '../api/http';
import StepGroupChange from './StepGroupChange';

type StepView = { started: boolean; detection_id?: number; revision?: number; quantity?: number; unit_price?: number; method_id: number; project_id?: number; group_id?: number; multiplier?: number; ordered: boolean; steps: { id: number; name: string; coefficient: number }[]; groups: { id: number; name: string; quantity: number; multiplier?: number | null; progress: { step_id: number; quantity: number }[] }[] };
type StepSelection = { template_id: number; template_ids: number[]; group_id?: number; groups?: { name: string; quantity: number }[]; group_index?: number; rework: boolean; extra_charge: boolean };

export type SampleWorkloadInstrument = {
  method_id: number; instrument_id: number; instrument: string; method_name?: string; multiplier: number; coefficient?: number;
  instrument_name?: string; instrument_code?: string; instrument_type?: string; method_types?: string[]; method_code?: string; method_short_name?: string;
  match_source?: 'mapping' | 'record' | 'type' | 'available';
  amount?: number; method_config_revision?: string;
};
export type SampleWorkloadPreview = {
  source_record_id: number; operator_username?: string; department: string; laboratory: string; project: string; quantity: number; recorded: boolean;
  recorded_quantity?: number; remaining_quantity?: number; coefficient?: number;
  method_id?: number | null; source_method_id?: number | null; source_method_name?: string | null; amount?: number; method_config_revision?: string;
  method?: string; instrument?: string; multiplier?: number; detection_type?: string; instruments?: SampleWorkloadInstrument[];
  reason?: string | null; allow_custom?: boolean;
  source_summary?: { business_no: string; department: string; laboratory: string; project: string; detection_type: string; type_key: string; quantity: number; project_id: number | null; group_id: number | null };
  targets?: SampleWorkloadTarget[];
  selected_project_id?: number | null; selected_group_id?: number | null;
};
export type SampleWorkloadSubmit = {
  quantity: number; multiplier: number; recorded_at: string; method_id?: number; subject_user_id?: number;
  project_id?: number; group_id?: number;
  custom_method_name?: string; custom_instrument_name?: string; notes?: string;
  method_config_revision?: string; multiplier_source?: 'method' | 'manual';
  step_work?: StepSelection;
};

const MATCH_LABEL = { mapping: '映射推荐', record: '登记信息匹配', type: '类型匹配', available: '全库可用方法' };
const GRID = { display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', sm: 'repeat(2,minmax(0,1fr))' }, gap: 1, mb: 1.5 };
const LISTBOX = { style: { maxHeight: 'min(224px, 40vh)', overflowX: 'hidden' as const } };
const EMPTY_SEARCH: Record<'department' | 'laboratory' | 'project' | 'instrument' | 'method', string | null> = { department: null, laboratory: null, project: null, instrument: null, method: null };

export default function SampleWorkloadDialog({ preview, onClose, onConfirm, onReload, onRefresh, draftOwnerId, isAnalysisPublicAccount = false, initialSubjectUserId, actionColors = {} }: {
  preview: SampleWorkloadPreview | null;
  onClose: () => void;
  onConfirm: (data: SampleWorkloadSubmit) => Promise<void>;
  onReload?: (target: { project_id: number; group_id: number }) => Promise<void>;
  onRefresh?: () => Promise<void>;
  draftOwnerId?: number;
  isAnalysisPublicAccount?: boolean;
  initialSubjectUserId?: number;
  actionColors?: ActionColorPalette;
}) {
  const sourceId = preview?.source_record_id;
  const [subjects, setSubjects] = useState<AnalysisPublicAccountCandidate[]>([]);
  const [subjectId, setSubjectId] = useState<number | null>(null);
  const [subjectLoading, setSubjectLoading] = useState(false);
  const [subjectError, setSubjectError] = useState('');
  useEffect(() => {
    if (!sourceId || !isAnalysisPublicAccount) { setSubjectId(null); setSubjects([]); setSubjectError(''); return; }
    let active = true;
    setSubjectId(null); setSubjects([]); setSubjectLoading(true); setSubjectError('');
    getAnalysisPublicAccountScope().then(result => {
      if (!active) return;
      if (result.code !== 0 || !result.data) throw new Error(result.message || '无法获取分析人员，请关闭后重试。');
      setSubjects(result.data.accounts);
      if (initialSubjectUserId && result.data.accounts.some(person => person.id === initialSubjectUserId)) setSubjectId(initialSubjectUserId);
      else if (initialSubjectUserId) setSubjectError('门户所选人员已不在可用范围内，请重新选择。');
    }).catch(reason => { if (active) setSubjectError(reason instanceof Error ? reason.message : '无法获取分析人员，请关闭后重试。'); })
      .finally(() => { if (active) setSubjectLoading(false); });
    return () => { active = false; };
  }, [sourceId, draftOwnerId, isAnalysisPublicAccount, initialSubjectUserId]);
  const subject = subjects.find(person => person.id === subjectId);
  const subjectReady = !isAnalysisPublicAccount || Boolean(subject);
  const independent = Boolean(preview?.source_summary);
  const instruments = useMemo(() => preview?.instruments ?? [], [preview?.instruments]);
  const targets = useMemo(() => preview?.targets ?? [], [preview?.targets]);
  const [departmentId, setDepartmentId] = useState<number | ''>('');
  const [groupId, setGroupId] = useState<number | ''>('');
  const [projectId, setProjectId] = useState<number | ''>('');
  const [instrumentId, setInstrumentId] = useState<number | ''>('');
  const [methodId, setMethodId] = useState<number | ''>('');
  const [stepView, setStepView] = useState<StepView | null>(null);
  const [stepBusy, setStepBusy] = useState(false);
  const [stepError, setStepError] = useState('');
  const [stepIds, setStepIds] = useState<number[]>([]);
  const [stepGroup, setStepGroup] = useState<number | ''>('');
  const [groups, setGroups] = useState<{ name: string; quantity: number }[]>([]);
  const [rework, setRework] = useState(false);
  const [extraCharge, setExtraCharge] = useState(false);
  const [initializedSourceId, setInitializedSourceId] = useState<number | undefined>();
  const [custom, setCustom] = useState(false);
  const [quantity, setQuantity] = useState(1);
  const [editableMultiplier, setMultiplier] = useState(1);
  const lockedMultiplier = stepView?.started ? stepView.groups.find(group => group.id === stepGroup)?.multiplier : undefined;
  const multiplier = lockedMultiplier ?? editableMultiplier;
  const [notes, setNotes] = useState('');
  const [customMethod, setCustomMethod] = useState('');
  const [customInstrument, setCustomInstrument] = useState('');
  const [recordedAt, setRecordedAt] = useState('');
  const dateEdited = useRef(false);
  const [multiplierEdited, setMultiplierEdited] = useState(false);
  const pendingMethod = useRef<number | undefined>();
  const desiredBinding = useRef<{ project_id: number; group_id: number } | null>(null);
  const session = useRef(0);
  const [serverTimeFallback, setServerTimeFallback] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bindingBusy, setBindingBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState('');
  const [draftNotice, setDraftNotice] = useState('');
  const [outcomeUncertain, setOutcomeUncertain] = useState(false);
  const [statusRefreshed, setStatusRefreshed] = useState(false);
  const [searchQueries, setSearchQueries] = useState(EMPTY_SEARCH);
  const trackSearch = (field: keyof typeof EMPTY_SEARCH, value: string, reason: string) => {
    setSearchQueries(current => {
      const query = nextWorkloadSearchQuery(current[field], value, reason);
      return query === current[field] ? current : { ...current, [field]: query };
    });
  };
  const selectedTarget = findWorkloadTarget(targets, projectId || undefined, groupId || undefined);
  const bindingCurrent = !independent || Boolean(selectedTarget && selectedTarget.project_id === preview?.selected_project_id && selectedTarget.group_id === preview?.selected_group_id);
  const filteredMethods = filterWorkloadInstruments(instruments, instrumentId);
  const selected = instruments.find(item => item.method_id === methodId);
  const departments = [...new Map(targets.map(target => [target.division_id ?? 0, target])).values()];
  const laboratories = [...new Map(targets.filter(target => (target.division_id ?? 0) === departmentId).map(target => [target.group_id, target])).values()];
  const projects = targets.filter(target => target.group_id === groupId && (target.division_id ?? 0) === departmentId);
  const instrumentOptions = useMemo(() => workloadInstrumentOptions(instruments), [instruments]);
  const selectedDepartment = departments.find(target => (target.division_id ?? 0) === departmentId) ?? null;
  const selectedLaboratory = laboratories.find(target => target.group_id === groupId) ?? null;
  const selectedProject = projects.find(target => target.project_id === projectId) ?? null;
  const selectedInstrument = instrumentId === '' ? null : instrumentOptions.find(item => item.instrument_id === instrumentId) ?? null;
  const selectedMethod = bindingCurrent ? filteredMethods.find(item => item.method_id === methodId) ?? null : null;
  const departmentLabel = selectedDepartment ? selectedDepartment.department || '未指定部门' : '';
  const laboratoryLabel = selectedLaboratory?.laboratory || '';
  const projectLabel = selectedProject?.project_name || '';
  const instrumentLabel = selectedInstrument ? workloadInstrumentLabel(selectedInstrument) : '';
  const selectedMethodLabel = selectedMethod ? workloadMethodLabel(selectedMethod) : '';
  const originalMethodId = preview?.source_method_id ?? preview?.method_id;
  const customMode = independent ? custom || targets.length === 0 : instruments.length === 0 && Boolean(preview?.allow_custom);
  useEffect(() => {
    if (!sourceId || !bindingCurrent || (independent && (!projectId || !groupId))) { setStepView(null); setStepBusy(false); setStepError(''); return; }
    let active = true;
    setStepBusy(true); setStepError(''); setStepView(null); setStepIds([]); setStepGroup(''); setGroups([]); setRework(false); setExtraCharge(false);
    const params = independent ? { project_id: projectId, group_id: groupId, method_id: customMode ? undefined : methodId || undefined } : { method_id: methodId || undefined };
    const path = independent ? `/sample-info/${sourceId}/sample-workload` : `/rd-records/${sourceId}/sample-workload`;
    client.get(path, { params }).then(response => {
      const value = requireApiSuccess<SampleWorkloadPreview & { step_work?: StepView | null }>(response.data, '加载检测步骤失败');
      if (!value) throw new Error('检测步骤响应为空');
      if (!active) return;
      const view = value.step_work ?? null;
      setStepView(view);
    }).catch(reason => { if (active) setStepError(reason instanceof Error ? reason.message : '加载检测步骤失败'); })
      .finally(() => { if (active) setStepBusy(false); });
    return () => { active = false; };
  }, [sourceId, independent, bindingCurrent, projectId, groupId, methodId, customMode]);
  const requiresMethodChoice = independent || instruments.length > 0 || preview?.source_method_id !== undefined;
  const libraryAvailable = independent ? instruments.length > 0 : instruments.length > 0 || Boolean(preview?.method);
  const coefficient = stepView ? stepIds.length ? stepView.steps.filter(step => stepIds.includes(step.id)).reduce((sum, step) => sum + step.coefficient, 0) : undefined : bindingCurrent ? workloadCoefficient(selectedMethod ?? undefined, independent ? selectedTarget?.coefficient : preview?.coefficient, requiresMethodChoice, customMode) : undefined;
  const amount = customMode || !bindingCurrent || (requiresMethodChoice && !selectedMethod) ? undefined : selectedMethod?.amount ?? preview?.amount;
  const stepPrice = stepView?.started ? stepView.unit_price : amount;
  const groupQuantity = stepView?.started ? stepView.groups.find(group => group.id === stepGroup)?.quantity : groups.length ? groups[Number(stepGroup)]?.quantity : preview?.quantity;
  const stepAmount = stepView && Number.isFinite(stepPrice) && Number.isFinite(multiplier) && multiplier >= 0
    ? rework ? (extraCharge ? quantity * Number(stepPrice) * multiplier : 0) : groupQuantity === undefined ? undefined : groupQuantity * Number(stepPrice) * multiplier
    : undefined;
  const stepDone = stepView?.started ? Math.max(0, ...stepIds.map(id => stepView.groups.find(group => group.id === stepGroup)?.progress.find(item => item.step_id === id)?.quantity ?? 0)) : 0;
  const quantityLimit = stepView ? rework ? 2147483647 : Math.max(0, (groupQuantity ?? 0) - stepDone) : preview?.remaining_quantity ?? preview?.quantity ?? 0;
  const quantityValid = Number.isInteger(quantity) && quantity > 0 && quantity <= quantityLimit;
  const groupsValid = !stepView || stepView.started || groups.length === 0 || (groups.every(group => group.name.trim() && Number.isInteger(group.quantity) && group.quantity > 0) && groups.reduce((sum, group) => sum + group.quantity, 0) === preview?.quantity);
  const multiplierValid = Number.isFinite(multiplier) && multiplier >= 0;
  const normalizedRecordedAt = normalizeWorkloadDateTime(recordedAt);
  const dateTimeError = !recordedAt ? '请选择工作量日期时间' : !normalizedRecordedAt ? '请输入有效的工作量日期时间' : '';
  const searchPending = workloadSearchPending(searchQueries.department, departmentLabel)
    || workloadSearchPending(searchQueries.laboratory, laboratoryLabel) || workloadSearchPending(searchQueries.project, projectLabel)
    || (!customMode && (workloadSearchPending(searchQueries.instrument, instrumentLabel) || workloadSearchPending(searchQueries.method, selectedMethodLabel)));
  const canSubmit = subjectReady && !subjectLoading && !outcomeUncertain && !bindingBusy && !stepBusy && !stepError && bindingCurrent && !searchPending && Number.isFinite(coefficient) && Boolean(normalizedRecordedAt) && quantityValid && multiplierValid && groupsValid && (!stepView || (stepIds.length > 0 && stepView.method_id === methodId && (!stepView.started || !independent || (stepView.project_id === projectId && stepView.group_id === groupId)) && (!stepView.started && groups.length === 0 || stepGroup !== '')))
    && (customMode ? Boolean(preview?.allow_custom) && customMethod.trim().length > 0 : libraryAvailable && (!requiresMethodChoice || Boolean(selected)));
  const draftKey = sourceId && subjectReady ? sampleWorkloadDraftKey(draftOwnerId, sourceId, independent ? 'sample_info' : 'rd', isAnalysisPublicAccount ? subjectId ?? undefined : undefined) : null;

  const refreshOptions = async () => {
    const target = selectedTarget;
    if (independent && target && onReload) { const loaded = await reloadBinding(target); if (loaded && outcomeUncertain) setStatusRefreshed(true); return; }
    if (!onRefresh) return;
    const requestSession = session.current;
    setBindingBusy(true);
    try { await onRefresh(); if (requestSession === session.current) { setError('已重新加载方法配置，数量、日期和手工倍率已保留；请核对系数、默认倍率及单价后再次确认。'); if (outcomeUncertain) setStatusRefreshed(true); } }
    catch (reason) { if (requestSession === session.current) setError(reason instanceof Error ? reason.message : '方法加载失败，请重试。'); }
    finally { if (requestSession === session.current) setBindingBusy(false); }
  };

  const reloadBinding = async (target: { project_id: number; group_id: number }) => {
    if (!onReload) return;
    desiredBinding.current = target;
    const requestSession = session.current;
    setBindingBusy(true); setError('');
    try { await onReload(target); return true; }
    catch (reason: unknown) {
      if (requestSession === session.current) setError(reason instanceof Error ? reason.message : '计量选项加载失败，请重新选择后重试。');
      return false;
    } finally { if (requestSession === session.current) setBindingBusy(false); }
  };

  // 只在打开另一条记录或切换用户时初始化，目标/候选刷新不覆盖日期、数量或备注。
  useEffect(() => {
    session.current += 1;
    if (!preview || !subjectReady) return;
    setInitializedSourceId(preview.source_record_id);
    let cancelled = false;
    let draft: SampleWorkloadDraft | null = null;
    let legacyDraft = false;
    try {
      draft = draftKey ? parseSampleWorkloadDraft(sessionStorage.getItem(draftKey)) : null;
      if (!draft && draftKey && independent) { draft = parseSampleWorkloadDraft(localStorage.getItem(draftKey)); legacyDraft = Boolean(draft); }
    } catch { /* 本机存储不可用不阻止录入。 */ }
    const draftTarget = draft && findWorkloadTarget(targets, draft.project_id, draft.group_id);
    const target = draftTarget || findWorkloadTarget(targets, preview.selected_project_id, preview.selected_group_id);
    desiredBinding.current = target || null;
    setDepartmentId(target?.division_id ?? (target ? 0 : ''));
    setGroupId(target?.group_id ?? ''); setProjectId(target?.project_id ?? ''); setInstrumentId('');
    pendingMethod.current = draft?.method_id;
    const initialMethod = !independent && !preview.method_id && !preview.source_method_id && !draft?.method_id
      ? undefined : initialWorkloadMethod(instruments, preview.method_id ?? preview.source_method_id, draft?.method_id);
    setMethodId(draft?.method_id ?? initialMethod?.method_id ?? '');
    setCustom(draft?.custom ?? (instruments.length === 0 && Boolean(preview.allow_custom)));
    setQuantity(draft?.quantity ?? preview.remaining_quantity ?? preview.quantity);
    setMultiplier(draft?.multiplier ?? initialMethod?.multiplier ?? preview.multiplier ?? 1);
    setMultiplierEdited(Boolean(draft && draft.multiplier_source !== 'method'));
    setNotes(draft?.notes ?? ''); setCustomMethod(draft?.custom_method_name ?? ''); setCustomInstrument(draft?.custom_instrument_name ?? '');
    const draftDate = draft && normalizeWorkloadDateTime(draft.recorded_at);
    dateEdited.current = Boolean(draftDate);
    setRecordedAt(draftDate || formatBeijingDateTimeInput()); setServerTimeFallback(false);
    setError(''); setBindingBusy(false); setOutcomeUncertain(false); setStatusRefreshed(false);
    setSearchQueries(EMPTY_SEARCH);
    setDraftNotice(draft ? `${legacyDraft ? '已恢复旧版本机草稿，保存后转为本次会话草稿；旧版倍率来源未知，保留原值供核对。' : '已恢复此账号本次会话保存的草稿。'}尚未计入工作量，请核对计量归属及剩余数量。` : '');
    if (draftTarget && (draftTarget.project_id !== preview.selected_project_id || draftTarget.group_id !== preview.selected_group_id)) void reloadBinding(draftTarget);
    void getServerTime().then(response => {
      if (cancelled || dateEdited.current) return;
      const value = response.code === 0 && response.data && Number.isFinite(response.data.unix_ms) ? formatBeijingDateTimeInput(response.data.unix_ms) : '';
      if (!normalizeWorkloadDateTime(value)) throw new Error('服务器时间不可用');
      setRecordedAt(value);
    }).catch(() => { if (!cancelled && !dateEdited.current) setServerTimeFallback(true); });
    return () => { cancelled = true; session.current += 1; };
  }, [sourceId, draftOwnerId, subjectId, subjectReady]);

  useEffect(() => {
    if (!preview || initializedSourceId !== sourceId || !bindingCurrent) return;
    // 恢复跨项目草稿时，初次渲染仍可能带上一条记录的绑定状态，不能用旧候选消费待恢复方法。
    if (independent && (!desiredBinding.current || desiredBinding.current.project_id !== preview.selected_project_id || desiredBinding.current.group_id !== preview.selected_group_id)) return;
    const candidate = instruments.find(item => item.method_id === (pendingMethod.current ?? methodId));
    pendingMethod.current = undefined;
    if (methodId !== (candidate?.method_id ?? '')) setMethodId(candidate?.method_id ?? '');
    if (!multiplierEdited && candidate) setMultiplier(candidate.multiplier);
    if (instrumentId !== '' && !instruments.some(item => item.instrument_id === instrumentId)) setInstrumentId('');
    if (independent && selectedTarget && departmentId !== (selectedTarget.division_id ?? 0)) setDepartmentId(selectedTarget.division_id ?? 0);
  }, [instruments, bindingCurrent, preview?.selected_project_id, preview?.selected_group_id, methodId, instrumentId, initializedSourceId, sourceId, multiplierEdited]);

  useEffect(() => {
    const binding = desiredBinding.current;
    if (!independent || !binding || findWorkloadTarget(targets, binding.project_id, binding.group_id)) return;
    desiredBinding.current = null; pendingMethod.current = undefined;
    setProjectId(''); setMethodId(''); setInstrumentId('');
    if (!targets.some(target => target.group_id === binding.group_id)) setGroupId('');
    if (!targets.some(target => (target.division_id ?? 0) === departmentId)) setDepartmentId('');
    setError('原计量归属已不可用，请重新选择；日期、数量及备注仍保留。');
  }, [targets, independent]);

  const saveDraft = () => {
    if (!draftKey) return;
    const draft: SampleWorkloadDraft = {
      version: 1, quantity, multiplier, recorded_at: recordedAt, notes, custom_method_name: customMethod, custom_instrument_name: customInstrument,
      custom: customMode, method_id: methodId || undefined, project_id: projectId || undefined, group_id: groupId || undefined,
      multiplier_source: multiplierEdited ? 'manual' : 'method',
    };
    if (!parseSampleWorkloadDraft(JSON.stringify(draft))) { setError('请先填写有效数量和倍率，再保存待关联草稿。'); return; }
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(draft));
      if (independent) localStorage.removeItem(draftKey);
      setDraftNotice('已保存本次会话草稿，仅当前账号可恢复；退出登录或关闭浏览器后不保留，尚未计入工作量。'); setError('');
    } catch { setError('本机存储不可用，草稿未保存；当前输入仍保留。'); }
  };

  const submit = async () => {
    if (!preview || !canSubmit || !normalizedRecordedAt || submitting.current) return;
    const requestSession = session.current;
    dateEdited.current = true;
    submitting.current = true; setSaving(true); setError('');
    try {
      await onConfirm({
        quantity, multiplier, recorded_at: normalizedRecordedAt, subject_user_id: isAnalysisPublicAccount ? subjectId ?? undefined : undefined,
        project_id: independent ? selectedTarget?.project_id : undefined, group_id: independent ? selectedTarget?.group_id : undefined,
        method_id: customMode ? undefined : (methodId || undefined),
        method_config_revision: customMode ? undefined : selected?.method_config_revision ?? preview.method_config_revision,
        multiplier_source: customMode || multiplierEdited || lockedMultiplier != null ? 'manual' : 'method',
        custom_method_name: customMode ? customMethod.trim() : undefined,
        custom_instrument_name: customMode ? (customInstrument.trim() || undefined) : undefined,
        notes: notes.trim() || undefined,
        step_work: stepView && stepIds.length ? { template_id: stepIds[0], template_ids: stepIds, ...(stepView.started ? { group_id: Number(stepGroup) } : groups.length ? { groups, group_index: Number(stepGroup) } : {}), rework, extra_charge: rework && extraCharge } : undefined,
      });
      try { if (draftKey) { sessionStorage.removeItem(draftKey); if (independent) localStorage.removeItem(draftKey); } } catch { /* 已入库成功不因本机清理失败报错。 */ }
    } catch (reason: unknown) {
      if (requestSession === session.current) {
        setError(reason instanceof Error ? reason.message : '录入失败，请检查后重试；输入已保留。');
        if (uncertainWorkloadResult(reason)) { setOutcomeUncertain(true); setStatusRefreshed(false); }
      }
    } finally { submitting.current = false; setSaving(false); }
  };

  const original = preview?.source_summary;
  const sourceSummary: Array<[string, string | number | undefined]> = [
    ...(original ? [['登记编号', original.business_no] as [string, string]] : []), ['项目', original?.project ?? preview?.project],
    ['部门', original?.department ?? preview?.department], ['实验室', original?.laboratory ?? preview?.laboratory],
  ];
  const methodSummary: Array<[string, string | number | undefined]> = [
    ['实际操作账号', preview?.operator_username], ...(isAnalysisPublicAccount ? [['工作量归属人', subject?.username]] as Array<[string, string | undefined]> : []), ['检测类型', original?.detection_type ?? preview?.detection_type ?? '未提供'],
    ...(!independent ? [['原提交方法', preview?.source_method_name ?? preview?.method], ['原仪器', preview?.instrument]] as Array<[string, string | undefined]> : []),
  ];
  const calculationReady = !bindingBusy && !searchPending && quantityValid && Number.isFinite(coefficient);

  return <Dialog open={!!preview} onClose={() => !saving && onClose()} fullWidth maxWidth="sm" PaperProps={{ sx: { m: { xs: 1.5, sm: 3 }, width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 48px)' }, maxHeight: { xs: 'calc(100dvh - 24px)', sm: 'calc(100dvh - 48px)' } } }}>
    <DialogTitle sx={{ px: { xs: 2, sm: 2.5 }, py: 1.5, borderBottom: '1px solid', borderColor: 'divider' }}>录入工作量</DialogTitle>
    <DialogContent sx={{ px: { xs: 2, sm: 2.5 }, py: 2, minHeight: 0, overscrollBehavior: 'contain' }}>
      {error && <Alert severity="error" sx={{ mb: 1.5 }} action={(onRefresh || (onReload && selectedTarget)) ? <Button color="inherit" size="small" disabled={saving || bindingBusy} onClick={() => void refreshOptions()}>{outcomeUncertain ? '重新加载进度' : '重新加载方法'}</Button> : undefined}>{error}</Alert>}
      {outcomeUncertain && <Alert severity="warning" sx={{ mb: 1.5 }}>提交结果尚不确定，已暂停再次提交。请先重新加载进度，核对已录入数量和来源明细，确认本次是否已保存。<Button size="small" color="inherit" disabled={!statusRefreshed || bindingBusy} onClick={() => { setOutcomeUncertain(false); setStatusRefreshed(false); setError(''); }}>已核对记录，继续录入</Button></Alert>}
      {draftNotice && <Alert severity="info" sx={{ mb: 1.5 }}>{draftNotice}</Alert>}
      {isAnalysisPublicAccount && <Box sx={{ pt: 1, mb: 1.5 }}>
        {subjectError && <Alert severity="warning" sx={{ mb: 1 }}>{subjectError}</Alert>}
        <Autocomplete size="small" options={subjects} value={subject ?? null} loading={subjectLoading} disabled={saving || subjectLoading || Boolean(subject)}
          isOptionEqualToValue={(option, value) => option.id === value.id}
          getOptionLabel={option => option.username} onChange={(_event, value) => setSubjectId(value?.id ?? null)}
          renderInput={params => <TextField {...params} required label="工作量归属人员" placeholder="选择实际分析人员" helperText={subject ? '如需更换人员，请关闭后重新打开。' : '请选择实际分析人员'} />}
          noOptionsText="没有可选人员，请联系管理员核对归属" />
      </Box>}
      <Box component="fieldset" disabled={saving || bindingBusy || !subjectReady} sx={{ border: 0, p: 0, m: 0, minWidth: 0, display: subjectReady ? undefined : 'none' }}>
        <Box aria-label="来源摘要" sx={{ pt: 1.5, pb: 1.25, mb: 1.5, minWidth: 0, borderBottom: '1px solid', borderColor: 'divider' }}>
          {[sourceSummary, methodSummary].map((items, index) => <Box key={index} sx={{ display: 'flex', flexWrap: 'wrap', gap: '3px 12px', minWidth: 0, mb: 0.5 }}>
            {items.map(([label, value]) => <Typography key={label} variant={index === 0 ? 'body2' : 'caption'} sx={{ minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', fontWeight: label === '项目' ? 600 : undefined }}><Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}>{label} </Box>{value || (value === 0 ? 0 : '—')}</Typography>)}
          </Box>)}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: '3px 16px', minWidth: 0 }}>
            {[['原始', original?.quantity ?? preview?.quantity], ['已录入', preview?.recorded_quantity ?? 0], ['剩余', preview?.remaining_quantity ?? preview?.quantity]].map(([label, value]) => <Typography key={String(label)} variant="caption" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{label} <Box component="strong" sx={{ fontSize: FONT.sm }}>{value ?? '—'}</Box></Typography>)}
          </Box>
        </Box>
      {stepError && <Alert severity="error">{stepError}，请关闭窗口重新打开。</Alert>}
      {stepBusy && <Alert severity="info">正在加载检测步骤…</Alert>}
      {preview?.recorded && !stepView && !stepBusy ? <Alert severity="info" sx={{ mb: 1.5 }}>本次取样已录入工作量。</Alert> : <>
        {independent && <>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>本次计量归属</Typography>
          {targets.length === 0 && <Alert severity="warning" sx={{ mb: 1.5 }}>{preview?.reason || '当前没有可录入的标准实验室与项目。请联系管理员维护授权及主数据，可先保存本机待关联草稿。'}</Alert>}
          <Box sx={{ ...GRID, gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'repeat(3,minmax(0,1fr))' } }}>
            <Autocomplete key={`${sourceId}:department`} size="small" autoHighlight clearOnBlur={false} options={departments} value={selectedDepartment} inputValue={searchQueries.department ?? departmentLabel} disabled={saving || bindingBusy}
              isOptionEqualToValue={(option, value) => option.division_id === value.division_id}
              getOptionLabel={option => option.department || '未指定部门'}
              filterOptions={(options, state) => filterWorkloadOptions(options, state.inputValue, option => option.department || '未指定部门')}
              onInputChange={(_event, value, reason) => trackSearch('department', value, reason)}
              onClose={(_event, reason) => { if (reason === 'selectOption') trackSearch('department', '', reason); }}
              onChange={(_event, option) => { desiredBinding.current = null; pendingMethod.current = undefined; setDepartmentId(option ? option.division_id ?? 0 : ''); setGroupId(''); setProjectId(''); setMethodId(''); setInstrumentId(''); setSearchQueries(EMPTY_SEARCH); }}
              renderInput={params => <TextField {...params} label="计量部门" placeholder="输入关键词搜索部门" />}
              ListboxProps={LISTBOX} noOptionsText="没有匹配的授权部门，请缩短或清空关键词" openText="展开部门" closeText="收起部门" clearText="清除部门及后续选择" />
            <Autocomplete key={`${sourceId}:${departmentId}:laboratory`} size="small" autoHighlight clearOnBlur={false} options={laboratories} value={selectedLaboratory} inputValue={searchQueries.laboratory ?? laboratoryLabel} disabled={saving || departmentId === '' || bindingBusy}
              isOptionEqualToValue={(option, value) => option.group_id === value.group_id} getOptionLabel={option => option.laboratory}
              filterOptions={(options, state) => filterWorkloadOptions(options, state.inputValue, option => `${option.laboratory} ${option.department}`)}
              onInputChange={(_event, value, reason) => trackSearch('laboratory', value, reason)}
              onClose={(_event, reason) => { if (reason === 'selectOption') trackSearch('laboratory', '', reason); }}
              onChange={(_event, option) => { desiredBinding.current = null; pendingMethod.current = undefined; setGroupId(option?.group_id ?? ''); setProjectId(''); setMethodId(''); setInstrumentId(''); setSearchQueries(current => ({ ...current, laboratory: null, project: null, instrument: null, method: null })); }}
              renderInput={params => <TextField {...params} label="计量实验室" placeholder="输入关键词搜索实验室" />}
              ListboxProps={LISTBOX} noOptionsText="该部门下没有匹配的授权实验室，请清空关键词" openText="展开实验室" closeText="收起实验室" clearText="清除实验室及后续选择" />
            <Autocomplete key={`${sourceId}:${departmentId}:${groupId}:project`} size="small" autoHighlight clearOnBlur={false} options={projects} value={selectedProject} inputValue={searchQueries.project ?? projectLabel} disabled={saving || !groupId || bindingBusy} sx={{ gridColumn: { xs: '1 / -1', sm: 'auto' } }}
              isOptionEqualToValue={(option, value) => option.project_id === value.project_id && option.group_id === value.group_id} getOptionLabel={option => option.project_name}
              filterOptions={(options, state) => filterWorkloadOptions(options, state.inputValue, option => `${option.project_name} ${option.laboratory} ${option.department}`)}
              onInputChange={(_event, value, reason) => trackSearch('project', value, reason)}
              onClose={(_event, reason) => { if (reason === 'selectOption') trackSearch('project', '', reason); }}
              onChange={(_event, option) => {
                setProjectId(option?.project_id ?? ''); setMethodId(''); setInstrumentId(''); pendingMethod.current = undefined; desiredBinding.current = null;
                setSearchQueries(current => ({ ...current, project: null, instrument: null, method: null }));
                if (option) void reloadBinding({ project_id: option.project_id, group_id: option.group_id });
              }}
              renderOption={(props, option) => <Box component="li" {...props} key={`${option.group_id}:${option.project_id}`} sx={{ display: 'block', overflowWrap: 'anywhere' }}><Typography variant="body2">{option.project_name}</Typography><Typography variant="caption" color="text.secondary">{option.laboratory} · 自定义方法备用系数 {option.coefficient}</Typography></Box>}
              renderInput={params => <TextField {...params} label="计量项目" placeholder="输入关键词搜索当前实验室项目" />}
              ListboxProps={LISTBOX} noOptionsText="当前实验室没有匹配的有效项目，请清空关键词或更换实验室" openText="展开项目" closeText="收起项目" clearText="清除项目及方法选择" />
          </Box>
          {bindingBusy && <Alert severity="info" sx={{ mb: 1.5 }}>正在加载计量归属及全库可用方法，其他输入会保留。</Alert>}
          {selectedTarget && !bindingBusy && !bindingCurrent && <Button size="small" onClick={() => void reloadBinding(selectedTarget)} disabled={saving} sx={{ mb: 1 }}>重新加载计量选项</Button>}
          {selectedTarget && original && (original.project_id !== selectedTarget.project_id || original.group_id !== selectedTarget.group_id) && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>按本次所选归属计量，原登记信息保留。</Typography>}
          {preview?.allow_custom && <TextField select fullWidth size="small" label="方法录入方式" value={customMode ? 'custom' : 'standard'} disabled={saving || bindingBusy || targets.length === 0} onChange={event => { setCustom(event.target.value === 'custom'); setSearchQueries(current => ({ ...current, instrument: null, method: null })); }} sx={{ mb: 1.5 }}>
            <MenuItem value="standard">全库标准方法 / 关联仪器</MenuItem><MenuItem value="custom">自定义方法 / 仪器（未绑定主数据）</MenuItem>
          </TextField>}
        </>}
        {customMode ? <>
          <Alert severity="info" sx={{ mb: 1.5 }}>{independent && targets.length === 0 ? '可先填写实际方法和仪器，保存本机待关联草稿；选好有效标准计量归属前不能录入工作量。' : '自定义方法和仪器不创建或绑定标准主数据；分类汇总将显示为未分类，工作量按所选项目系数计算。'}</Alert>
          <Box sx={GRID}>
            <TextField label="自定义方法名称" size="small" required value={customMethod} onChange={event => setCustomMethod(event.target.value)} />
            <TextField label="自定义仪器（选填）" size="small" value={customInstrument} onChange={event => setCustomInstrument(event.target.value)} />
          </Box>
        </> : <>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', sm: 'minmax(0,1fr) minmax(150px,0.6fr)' }, alignItems: 'start', gap: 1, mb: 1.5 }}>
          {(independent || instruments.length > 0) && <Autocomplete
            key={`${sourceId}:${groupId}:${projectId}:${instrumentId}:method`} fullWidth size="small" autoHighlight clearOnBlur={false} options={bindingCurrent ? filteredMethods : []}
            value={selectedMethod}
            inputValue={searchQueries.method ?? selectedMethodLabel}
            disabled={saving || bindingBusy || !bindingCurrent || filteredMethods.length === 0}
            isOptionEqualToValue={(option, value) => option.method_id === value.method_id}
            getOptionLabel={workloadMethodLabel}
            filterOptions={(options, state) => rankedWorkloadMethods(options, state.inputValue, originalMethodId)}
            onInputChange={(_event, value, reason) => trackSearch('method', value, reason)}
            onClose={(_event, reason) => { if (reason === 'selectOption') trackSearch('method', '', reason); }}
            onChange={(_event, item) => {
              setMethodId(item?.method_id ?? '');
              setSearchQueries(current => ({ ...current, method: null }));
              if (item) setMultiplier(current => methodMultiplier(current, multiplierEdited, item.multiplier));
            }}
            renderOption={(props, item) => <Box component="li" {...props} key={item.method_id} sx={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}><Typography variant="body2">{workloadMethodLabel(item)}</Typography><Typography variant="caption" color="text.secondary">{[item.instrument_type, ...(item.method_types ?? [])].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join(' · ') || '未提供类型'}{item.match_source ? ` · ${MATCH_LABEL[item.match_source]}` : ''}</Typography></Box>}
            renderInput={params => <TextField {...params} label="实际计量方法" placeholder="搜索方法、仪器或类型" />}
            ListboxProps={LISTBOX} noOptionsText={independent ? '全库及当前仪器筛选下没有匹配的方法，请清空关键词或仪器筛选' : '没有匹配的可用方法，请清空关键词'} openText="展开方法" closeText="收起方法" clearText="清除所选方法"
          />}
          {bindingCurrent && instruments.length > 0 && <Autocomplete key={`${sourceId}:${groupId}:${projectId}:instrument`} fullWidth size="small" autoHighlight clearOnBlur={false} options={instrumentOptions} value={selectedInstrument} inputValue={searchQueries.instrument ?? instrumentLabel} disabled={saving || bindingBusy}
            isOptionEqualToValue={(option, value) => option.instrument_id === value.instrument_id} getOptionLabel={workloadInstrumentLabel}
            filterOptions={(options, state) => filterWorkloadOptions(options, state.inputValue, option => `${workloadInstrumentLabel(option)} ${option.search_text}`)}
            onInputChange={(_event, value, reason) => trackSearch('instrument', value, reason)}
            onClose={(_event, reason) => { if (reason === 'selectOption') trackSearch('instrument', '', reason); }}
            onChange={(_event, option) => {
              const id = option?.instrument_id ?? ''; setInstrumentId(id);
              setSearchQueries(current => ({ ...current, instrument: null, method: null }));
              const filtered = filterWorkloadInstruments(instruments, id);
              if (!filtered.some(item => item.method_id === methodId)) setMethodId('');
            }}
            renderOption={(props, option) => <Box component="li" {...props} key={option.instrument_id} sx={{ display: 'block', overflowWrap: 'anywhere' }}><Typography variant="body2">{workloadInstrumentLabel(option)}</Typography><Typography variant="caption" color="text.secondary">{[option.instrument_type, ...option.method_types].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join(' · ') || '未提供类型'} · {option.method_count} 个关联方法</Typography></Box>}
            renderInput={params => <TextField {...params} label="仪器筛选" placeholder="全部仪器" />}
            ListboxProps={LISTBOX} noOptionsText="全库可用方法中没有匹配的关联仪器，请清空关键词或筛选" openText="展开仪器" closeText="收起仪器" clearText="清空仪器筛选，查看全库可用方法" />}
          </Box>
          {bindingCurrent && !libraryAvailable && <Alert severity="warning" sx={{ mb: 1.5 }}>{preview?.reason || (independent ? '全库暂无启用且未删除的标准方法，可选择自定义方法或联系管理员维护方法库。' : '该记录没有可用标准方法，请联系管理员维护。')}</Alert>}
          {!independent && selectedMethod && originalMethodId && selectedMethod.method_id !== originalMethodId && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>原提交：{preview?.source_method_name ?? preview?.method} → 本次计量：{selectedMethod.method_name}；原记录保留。</Typography>}
        </>}
        {stepView && <Box sx={{ mb: 2 }}>
          <Alert severity="info" sx={{ mb: 1 }}>整条送样全部步骤完成后统一计费。数量分组只表示处理进度，不追踪具体样品。</Alert>
          {stepView.method_id !== methodId && <Alert severity="warning">该检测已冻结计量方法，请选择原方法后继续。</Alert>}
          {stepView.started && independent && (stepView.project_id !== projectId || stepView.group_id !== groupId) && <Alert severity="warning">该检测已冻结计量项目和实验室，请选择原归属后继续。</Alert>}
          {stepView.started && <StepGroupChange view={stepView} onChanged={value => { setStepView(value.reset_method ? null : value as StepView); setStepGroup(''); setStepIds([]); if (value.reset_method) { setMethodId(''); setSearchQueries(EMPTY_SEARCH); } }} />}
          {!stepView.started && <><Button size="small" onClick={() => { setGroups([...groups, { name: `第 ${groups.length + 1} 组`, quantity: 0 }]); setStepGroup(''); }}>添加数量分组</Button><Typography variant="caption">不分组时默认处理全部样品；一旦开始不能直接修改分组。</Typography>
            {groups.map((group, index) => <Box key={index} sx={{ display: 'flex', gap: 1, mt: 1 }}><TextField size="small" label="分组名称" value={group.name} onChange={e => setGroups(groups.map((item, i) => i === index ? { ...item, name: e.target.value } : item))} /><TextField size="small" label="数量" type="number" value={group.quantity} onChange={e => setGroups(groups.map((item, i) => i === index ? { ...item, quantity: Number(e.target.value) } : item))} /><Button onClick={() => { setGroups(groups.filter((_, i) => i !== index)); setStepGroup(''); }}>移除</Button></Box>)}
            {!groupsValid && <Alert severity="warning">分组名称和数量须有效，数量合计须等于送样数量。</Alert>}</>}
          {(stepView.started || groups.length > 0) && <TextField select fullWidth size="small" label="处理分组" value={stepGroup} onChange={e => { setStepGroup(e.target.value === '' ? '' : Number(e.target.value)); setMultiplierEdited(false); setMultiplier(selectedMethod?.multiplier ?? preview?.multiplier ?? 1); }} sx={{ mt: 1 }}>
            {(stepView.started ? stepView.groups : groups).map((group, index) => <MenuItem key={stepView.started ? (group as StepView['groups'][number]).id : index} value={stepView.started ? (group as StepView['groups'][number]).id : index}>{group.name} · {group.quantity} 个</MenuItem>)}
          </TextField>}
          <Box role="group" aria-label="完成步骤" sx={{ mt: 1 }}><Typography variant="body2" fontWeight={600}>完成步骤</Typography>
            {!rework && <FormControlLabel control={<Checkbox checked={stepIds.length === stepView.steps.length && stepIds.length > 0} indeterminate={stepIds.length > 0 && stepIds.length < stepView.steps.length} onChange={e => setStepIds(e.target.checked ? stepView.steps.map(step => step.id) : [])} />} label="全选" />}
            {stepView.steps.map(step => <FormControlLabel key={step.id} control={<Checkbox checked={stepIds.includes(step.id)} onChange={e => setStepIds(e.target.checked ? rework ? [step.id] : [...stepIds, step.id] : stepIds.filter(id => id !== step.id))} />} label={`${step.name} · 系数 ${step.coefficient}${stepView.started && stepGroup !== '' ? ` · 已完成 ${stepView.groups.find(group => group.id === stepGroup)?.progress.find(item => item.step_id === step.id)?.quantity ?? 0}` : ''}`} />)}
          </Box>
          <Button onClick={() => { setRework(!rework); setStepIds([]); setExtraCharge(false); }}>{rework ? '切换为正常处理' : '记录返工'}</Button>
          {rework && <Button onClick={() => setExtraCharge(!extraCharge)}>{extraCharge ? '返工额外计费：是' : '返工额外计费：否'}</Button>}
        </Box>}
        <Box sx={{ ...GRID, gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'minmax(0,1.8fr) repeat(2,minmax(0,1fr))' }, alignItems: 'start', mb: 0 }}>
          <TextField label="工作量日期时间" type="datetime-local" size="small" required fullWidth value={recordedAt}
            onChange={event => { dateEdited.current = true; setRecordedAt(event.target.value); }}
            disabled={saving} error={Boolean(dateTimeError)} InputLabelProps={{ shrink: true }} inputProps={{ step: 1 }}
            helperText={dateTimeError || (serverTimeFallback ? '服务器时间未校准，请核对所选北京时间；统计按此时间归类，真实提交时间单独记录。' : undefined)}
            sx={{ gridColumn: { xs: '1 / -1', sm: 'auto' }, minWidth: 0, '& .MuiInputBase-root, & input': { minWidth: 0, width: '100%' } }} />
          <TextField label="本次录入数量" type="number" size="small" value={quantity} onChange={event => setQuantity(Number(event.target.value))} error={!quantityValid} inputProps={{ min: 1, step: 1, max: quantityLimit }} helperText={!quantityValid ? `填写 1 至 ${quantityLimit} 的整数` : undefined} />
          <TextField label="金额倍率" type="number" size="small" value={multiplier} disabled={lockedMultiplier != null} onChange={event => { setMultiplierEdited(true); setMultiplier(Number(event.target.value)); }} error={!multiplierValid} inputProps={{ min: 0, step: 0.1 }} helperText={!multiplierValid ? '倍率须为大于或等于 0 的数字' : lockedMultiplier != null ? '沿用此处理组倍率' : undefined} />
        </Box>
        {multiplierEdited && lockedMultiplier == null && <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, mt: 0.5, flexWrap: 'wrap' }}><Typography variant="caption" color="text.secondary">保留手动倍率 {multiplier}；方法默认 {selectedMethod?.multiplier ?? preview?.multiplier ?? 1}</Typography><Button size="small" disabled={saving || bindingBusy} onClick={() => { setMultiplierEdited(false); setMultiplier(selectedMethod?.multiplier ?? preview?.multiplier ?? 1); }}>恢复方法默认倍率</Button></Box>}
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1.5, pt: 1.5, pb: 1.25, mb: 1.5, borderBottom: '1px solid', borderColor: 'divider' }}>
          <Box sx={{ minWidth: 0 }}><Typography variant="caption" color="text.secondary">工作量</Typography><Typography component="output" aria-label="计算工作量" sx={{ display: 'block', fontSize: FONT.xl, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{calculationReady ? (quantity * Number(coefficient)).toFixed(2) : '—'}</Typography><Typography variant="caption" color="text.secondary">{calculationReady ? `${quantity} × ${customMode ? '项目' : '方法'}系数 ${coefficient}` : '待完成归属、方法和数量选择'}</Typography></Box>
          <Box sx={{ minWidth: 0 }}><Typography variant="caption" color="text.secondary">{stepView && !rework ? '预计本组金额（元）' : '金额（元）'}</Typography><Typography component="output" aria-label="本次金额" sx={{ display: 'block', fontSize: FONT.xl, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{stepView ? stepAmount?.toFixed(2) ?? '—' : calculationReady && multiplierValid && Number.isFinite(amount) ? (quantity * Number(amount) * multiplier).toFixed(2) : '—'}</Typography><Typography variant="caption" color="text.secondary">{stepView ? rework ? extraCharge ? '返工按冻结单价和倍率另行计费' : '本次返工不额外计费' : '整批全部必要步骤完成后计费' : !calculationReady ? '待完成选择' : !Number.isFinite(amount) ? customMode ? '自定义方法未绑定单价' : '当前方法未提供单价' : multiplierValid ? `${quantity} × 单价 ${amount} × 倍率 ${multiplier}` : '待填写有效倍率'}</Typography></Box>
        </Box>
        <TextField fullWidth label="备注（选填）" size="small" multiline minRows={1} maxRows={4} value={notes} onChange={event => setNotes(event.target.value)} sx={{ mb: 1 }} />
        {searchPending && <Typography variant="caption" color="warning.main">搜索文字尚未确认，请选择库中的条目或清空搜索后再录入。</Typography>}
      </>}
      </Box>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5, px: { xs: 2, sm: 2.5 }, py: 1.25, borderTop: '1px solid', borderColor: 'divider', flexShrink: 0 }}>
      {draftKey && !preview?.recorded && <Button onClick={saveDraft} disabled={saving || bindingBusy} size="small" sx={{ mr: 'auto' }}>保存草稿</Button>}
      <Button onClick={onClose} disabled={saving} sx={actionColorSx(actionColors, 'cancel', saving ? 'disabled' : 'idle')}>取消</Button>
      <Button variant="contained" onClick={submit} disabled={saving || (!!preview?.recorded && !stepView) || !canSubmit} sx={actionColorSx(actionColors, 'workload', saving ? 'loading' : !canSubmit ? 'disabled' : (preview?.recorded_quantity || 0) > 0 ? 'partial' : 'idle')}>{saving ? '录入中…' : '确认录入'}</Button>
    </DialogActions>
  </Dialog>;
}
