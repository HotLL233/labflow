import { useEffect, useState } from 'react';
import { Box, Button, Checkbox, FormControlLabel, MenuItem, TextField, Typography } from '@mui/material';
import type { StepGroupView } from './StepGroupChange';
import { createSubmissionId } from '../utils/sampleSubmission';
import { getRecords } from '../api/workload';
import type { WorkRecord } from '../types';

export type Treatment = { name: string; step_ids: number[] };
export type StepView = Omit<StepGroupView, 'steps'> & {
  started: boolean; quantity?: number; unit_price?: number; method_id: number; project_id?: number; group_id?: number;
  ordered: boolean; quick: boolean; config_revision?: number; treatments: Treatment[];
  completed_quantity?: number; unallocated_quantity?: number; steps: { id: number; name: string; coefficient: number }[];
};
export type StepSelection = {
  template_id: number; template_ids: number[]; group_id?: number; detection_id?: number; detection_quantity?: number;
  rework: boolean; extra_charge: boolean; submission_id: string;
  quick?: { revision?: number; config_revision?: number; treatment_index?: number; same_samples: boolean };
};
type Group = StepGroupView['groups'][number];
type GroupChoice = number | 'new' | '';

export function stepGroupLabel(group: Group) {
  return `${group.name}${group.sample_start == null ? '' : ` · 组号 ${group.sample_start + 1}`}`;
}

export function useStepEntry(view: StepView | null, capacity: number, quantity: number, setQuantity: (quantity: number) => void) {
  const [chosenGroup, setChosenGroup] = useState<GroupChoice>('');
  const [treatment, setTreatment] = useState<number | 'all' | ''>('');
  const [checkedSteps, setCheckedSteps] = useState<number[] | null>(null);
  const [rework, setRework] = useState(false);
  const [extraCharge, setExtraCharge] = useState(false);
  const [sameSamples, setSameSamples] = useState(false);
  const resetSteps = () => { setCheckedSteps(null); setSameSamples(false); };
  useEffect(() => {
    setChosenGroup(''); setTreatment(''); resetSteps(); setRework(false); setExtraCharge(false);
  }, [view]);

  const pendingGroups = view?.groups.filter(group => rework || group.progress.some(step => step.quantity < group.quantity)) ?? [];
  const unallocated = view ? view.started ? view.unallocated_quantity ?? 0 : capacity : 0;
  const allowsNew = Boolean(view && !rework && (!view.started || (view.quick && unallocated > 0)));
  const choices: GroupChoice[] = [...pendingGroups.map(group => group.id), ...(allowsNew ? ['new' as const] : [])];
  const choice = choices.includes(chosenGroup) ? chosenGroup : choices.length === 1 ? choices[0] : '';
  const group = pendingGroups.find(item => item.id === choice);
  const treatments = view?.treatments ?? [];
  const ready = Boolean(group || (allowsNew && choice === 'new' && (!treatments.length || treatment !== '')));
  const allowedIds = group ? group.progress.map(step => step.step_id) : typeof treatment === 'number' ? treatments[treatment]?.step_ids ?? [] : undefined;
  const applicable = ready ? view?.steps.filter(step => !allowedIds || allowedIds.includes(step.id)) ?? [] : [];
  const done = (id: number) => group?.progress.find(item => item.step_id === id)?.quantity ?? 0;
  const limit = group?.quantity ?? unallocated;
  const steps = applicable.filter(step => rework || done(step.id) < limit);
  const ids = checkedSteps === null ? (steps.length === 1 ? [steps[0].id] : []) : checkedSteps.filter(id => steps.some(step => step.id === id));
  let quantityLimit = rework ? 2147483647 : limit;
  if (!rework) for (const [index, step] of applicable.entries()) {
    if (!ids.includes(step.id)) continue;
    quantityLimit = Math.min(quantityLimit, limit - done(step.id));
    const predecessor = applicable[index - 1];
    if (view?.ordered && predecessor && !ids.includes(predecessor.id)) {
      quantityLimit = Math.min(quantityLimit, done(predecessor.id) - done(step.id));
    }
  }
  const confirmSame = Boolean(view?.quick && !rework && ids.length && (ids.length > 1 || (group && quantity > 0 && quantity < group.quantity)));
  useEffect(() => {
    if (view?.started && choice !== '') setQuantity(rework ? group?.quantity ?? 1 : Math.max(1, quantityLimit || group?.quantity || unallocated));
  }, [view, choice, group?.quantity, unallocated, rework]);

  const selectGroup = (value: GroupChoice) => { setChosenGroup(value); setTreatment(''); resetSteps(); };
  const selectTreatment = (value: typeof treatment) => { setTreatment(value); resetSteps(); };
  const selectSteps = (value: number[]) => { setCheckedSteps(value); setSameSamples(false); };
  const toggleRework = () => { setRework(!rework); setExtraCharge(false); selectGroup(''); };
  const selection = (manual = false): StepSelection | undefined => view && ids.length ? {
    template_id: ids[0], template_ids: ids, group_id: group?.id,
    ...(manual ? { detection_id: view.detection_id, detection_quantity: view.started ? undefined : capacity } : {}),
    rework, extra_charge: rework && extraCharge, submission_id: createSubmissionId(),
    quick: view.quick ? { revision: view.revision, config_revision: view.config_revision, treatment_index: group || typeof treatment !== 'number' ? undefined : treatment, same_samples: sameSamples } : undefined,
  } : undefined;
  return { pendingGroups, unallocated, allowsNew, choices, choice, group, treatments, treatment, steps, ids, quantityLimit, ready, confirmSame, sameSamples, rework, extraCharge, done,
    setSameSamples, selectGroup, selectTreatment, selectSteps, toggleRework, setExtraCharge, selection };
}

type Entry = ReturnType<typeof useStepEntry>;

export function StepEntryFields({ entry, started }: { entry: Entry; started: boolean }) {
  return <Box sx={{ display: 'grid', gap: 1, mb: 1.5 }}>
    {entry.choices.length > 1 && <TextField select size="small" label="处理分组" value={entry.choice} onChange={event => entry.selectGroup(event.target.value === 'new' ? 'new' : Number(event.target.value))}>
      {entry.pendingGroups.map(group => <MenuItem key={group.id} value={group.id}>{stepGroupLabel(group)} · {group.quantity} 个</MenuItem>)}
      {entry.allowsNew && <MenuItem value="new">剩余未分配样品 · {entry.unallocated} 个</MenuItem>}
    </TextField>}
    {entry.choices.length === 1 && entry.group && <Typography variant="body2">{stepGroupLabel(entry.group)} · {entry.group.quantity} 个</Typography>}
    {started && entry.choices.length === 0 && <Typography variant="body2">本批次必要步骤已完成。</Typography>}
    {entry.choice === 'new' && entry.treatments.length > 0 && <TextField select size="small" label="处理方式" value={entry.treatment} onChange={event => entry.selectTreatment(event.target.value === 'all' ? 'all' : Number(event.target.value))}>
      {entry.treatments.map((item, index) => <MenuItem key={item.name} value={index}>{item.name}</MenuItem>)}
      <MenuItem value="all">全部启用步骤</MenuItem>
    </TextField>}
    {entry.steps.length > 0 && <Box role="group" aria-label={entry.rework ? '返工步骤' : '完成步骤'}>
      <Typography variant="body2" fontWeight={600}>{entry.rework ? '返工步骤' : '完成步骤'}</Typography>
      {entry.steps.map(step => <FormControlLabel key={step.id} control={<Checkbox checked={entry.ids.includes(step.id)} onChange={event => entry.selectSteps(event.target.checked ? entry.rework ? [step.id] : [...entry.ids, step.id] : entry.ids.filter(id => id !== step.id))} />} label={step.name} />)}
      {!entry.rework && entry.steps.length > 1 && entry.ids.length !== entry.steps.length && <Button size="small" onClick={() => entry.selectSteps(entry.steps.map(step => step.id))}>本次全部完成</Button>}
      {entry.ids.length > 0 && entry.quantityLimit <= 0 && <Typography variant="caption" color="warning.main" display="block">请先录入前序适用步骤，或同时选择本次确已完成的前序步骤。</Typography>}
    </Box>}
  </Box>;
}

export function StepSampleConfirmation({ entry }: { entry: Entry }) {
  return entry.confirmSame && <FormControlLabel control={<Checkbox checked={entry.sameSamples} onChange={event => entry.setSameSamples(event.target.checked)} />} label="已核对本次实际处理的同一组样品，后续按子组续录" />;
}

export function StepBatchProgress({ view }: { view: StepView }) {
  const pending = view.groups.filter(group => group.progress.some(item => item.quantity < group.quantity));
  const remaining = view.unallocated_quantity ?? 0;
  const only = pending.length === 1 ? pending[0] : undefined;
  const missing = only && view.steps.filter(step => only.progress.some(item => item.step_id === step.id && item.quantity < only.quantity));
  return <Typography variant="caption" color="text.secondary" component="div">已完成 {view.completed_quantity ?? 0}/{view.quantity}{only && missing ? ` · ${stepGroupLabel(only)}待录 ${missing.map(step => step.name).join('、')}` : pending.length > 1 ? ` · ${pending.length} 组待续录` : ''}{remaining > 0 ? ` · ${remaining} 个待分配` : ''}</Typography>;
}

export function StepBatchDetails({ view }: { view: StepView }) {
  const [history, setHistory] = useState<WorkRecord[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    if (loading || !view.detection_id) return;
    setLoading(true); setError('');
    try {
      const result = await getRecords({ step_detection_id: view.detection_id, page: Math.floor((history?.length ?? 0) / 20) + 1, page_size: 20 });
      if (result.code !== 0 || !result.data) throw new Error(result.message || '读取记录失败');
      setHistory([...history ?? [], ...result.data.items]); setTotal(result.data.total);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '读取记录失败'); }
    finally { setLoading(false); }
  };
  return <Box component="details" sx={{ mb: 1 }}>
    <Typography component="summary" variant="body2" color="primary" sx={{ cursor: 'pointer' }}>批次详情</Typography>
    {view.groups.map(group => <Box key={group.id} sx={{ mt: 0.75 }}>
      <Typography variant="body2">{stepGroupLabel(group)} · {group.quantity} 个{group.multiplier == null ? '' : ` · 金额倍率 ${group.multiplier}`}</Typography>
      <Typography variant="caption" color="text.secondary">{view.steps.map(step => {
        const progress = group.progress.find(item => item.step_id === step.id);
        return `${step.name} ${progress ? `${progress.quantity}/${group.quantity}（系数 ${step.coefficient}）` : '不适用'}`;
      }).join(' · ')}</Typography>
    </Box>)}
    {view.started && <Typography variant="caption" color="text.secondary" display="block">正常费用按各组数量、冻结单价及倍率，在整批完成时入账。</Typography>}
    {history?.map(item => <Typography key={item.id} variant="body2">{item.business_no || `#${item.id}`} · {item.recorded_at} · {item.step_name}{item.step_rework ? '（返工）' : ''} · {item.quantity} 个</Typography>)}
    {history?.length === 0 && <Typography variant="body2">当前权限下没有可读的录入记录。</Typography>}
    {error && <Typography role="alert" variant="body2" color="error">{error}</Typography>}
    {(!history || history.length < total) && <Button size="small" disabled={loading} onClick={() => void load()}>{loading ? '正在读取…' : history ? '更多记录' : '查看历次录入'}</Button>}
  </Box>;
}
