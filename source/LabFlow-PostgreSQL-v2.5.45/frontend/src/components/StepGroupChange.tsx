import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, MenuItem, TextField, Typography } from '@mui/material';
import { client, requireApiSuccess } from '../api/http';

export type StepGroupView = { detection_id?: number; revision?: number; reset_method?: boolean; steps: { id: number; name: string }[]; groups: { id: number; name: string; quantity: number; sample_start?: number | null; multiplier?: number | null; progress: { step_id: number; quantity: number }[] }[] };
type View = StepGroupView;
type Preview = { before: View & { moved_work_record_ids?: number[]; affected_group_ids?: number[] }; after: View; charge_before: number; charge_after: number; preview_token: string };

const label = (group: View['groups'][number]) => `${group.name}${group.sample_start == null ? '' : ` · 组号 ${group.sample_start + 1}`} · ${group.quantity} 个`;

export default function StepGroupChange({ view, onChanged, correctionOnly = false }: { view: View; onChanged: (view: View) => void; correctionOnly?: boolean }) {
  const [operation, setOperation] = useState<'split' | 'merge' | 'multiplier' | 'reset_method'>(correctionOnly ? 'multiplier' : 'split');
  const [group, setGroup] = useState<number | ''>(correctionOnly ? view.groups[0]?.id ?? '' : '');
  const [other, setOther] = useState<number | ''>('');
  const [quantity, setQuantity] = useState<number | ''>('');
  const [name, setName] = useState('');
  const [multiplier, setMultiplier] = useState('');
  const [result, setResult] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [open, setOpen] = useState(false);
  const clear = () => { setResult(null); setError(''); };
  useEffect(() => {
    setOperation(correctionOnly ? 'multiplier' : 'split');
    setGroup(correctionOnly ? view.groups[0]?.id ?? '' : '');
    setOther(''); setQuantity(''); setName(''); setMultiplier('');
    setResult(null); setError(''); setOpen(false);
  }, [view.detection_id, view.revision, correctionOnly]);
  const canReset = !correctionOnly && view.groups.every(item => item.multiplier === null);
  const body = { revision: view.revision, operation, group_id: operation === 'reset_method' ? view.groups[0]?.id : group, other_group_id: operation === 'merge' ? other : null, quantity: operation === 'split' ? quantity : null, name: operation === 'split' ? name : null, ...(operation === 'multiplier' ? { multiplier: Number(multiplier) } : {}) };
  const run = async (apply: boolean) => {
    if (pending.current || !view.detection_id || view.revision == null || (apply && !result)) return;
    pending.current = true;
    setBusy(true); setError('');
    try {
      const data = requireApiSuccess<Preview>((await client.post(`/records/step-detections/${view.detection_id}/groups/${apply ? 'apply' : 'preview'}`, { ...body, preview_token: apply ? result?.preview_token : null })).data, '分组调整失败');
      if (!data) throw new Error('服务器未返回调整结果');
      if (apply) { setResult(null); setOpen(false); onChanged(data.after); }
      else setResult(data);
    } catch (e) { setResult(null); setError(e instanceof Error ? e.message : '调整失败，请刷新后重试'); }
    finally { pending.current = false; setBusy(false); }
  };
  if (!view.detection_id || view.revision == null) return null;
  return <Box sx={{ mt: 1 }}>
    <Button size="small" disabled={busy} onClick={() => { setOpen(!open); clear(); }}>{correctionOnly ? '更正处理组金额倍率' : '调整处理分组或计费'}</Button>
    {open && <Box sx={{ display: 'grid', gap: 1, mt: 1 }}>
      {!correctionOnly && <><Alert severity="info">新处理组拆分后沿用已录步骤。合并需核对处理方式、倍率和录入历史。</Alert>
      <TextField select size="small" label="调整方式" value={operation} disabled={busy} onChange={e => { setOperation(e.target.value as typeof operation); clear(); }}><MenuItem value="split">拆分</MenuItem><MenuItem value="merge">合并</MenuItem><MenuItem value="multiplier">更正金额倍率</MenuItem>{canReset && <MenuItem value="reset_method">解除方法锁定</MenuItem>}</TextField></>}
      {operation !== 'reset_method' && <TextField select size="small" label={operation === 'split' ? '原分组' : '目标分组'} value={group} disabled={busy || correctionOnly} onChange={e => { setGroup(Number(e.target.value)); clear(); }}>{view.groups.map(g => <MenuItem key={g.id} value={g.id}>{label(g)} · {g.multiplier == null ? '倍率未锁定' : `倍率 ${g.multiplier}`}</MenuItem>)}</TextField>}
      {operation === 'split' && <><TextField size="small" label="新分组名称" value={name} disabled={busy} onChange={e => { setName(e.target.value); clear(); }} /><TextField size="small" type="number" label="拆出数量" value={quantity} disabled={busy} onChange={e => { setQuantity(e.target.value === '' ? '' : Number(e.target.value)); clear(); }} /></>}
      {operation === 'merge' && <TextField select size="small" label="来源分组" value={other} disabled={busy} onChange={e => { setOther(Number(e.target.value)); clear(); }}>{view.groups.filter(g => g.id !== group).map(g => <MenuItem key={g.id} value={g.id}>{label(g)}</MenuItem>)}</TextField>}
      {operation === 'multiplier' && <TextField size="small" type="number" label="新金额倍率" value={multiplier} disabled={busy} onChange={e => { setMultiplier(e.target.value); clear(); }} helperText="更正本组正常计费，已确认的返工费用不变。" inputProps={{ min: 0, step: 'any' }} />}
      {operation === 'reset_method' && <Alert severity="warning">解除后可重新选择方法及分组。旧记录保留在回收站，但不能恢复到新检测。</Alert>}
      <Button disabled={busy || (!group && operation !== 'reset_method') || (operation === 'split' && (!name.trim() || !quantity)) || (operation === 'merge' && (!other || other === group)) || (operation === 'multiplier' && (!multiplier.trim() || !Number.isFinite(Number(multiplier)) || Number(multiplier) < 0))} onClick={() => void run(false)}>预览调整</Button>
      {error && <Alert severity="error">{error}；请重新加载检测进度后重试。</Alert>}
      {result && <Box><Typography>调整后</Typography>{result.after.groups.map(g => <Typography key={g.id} variant="body2">{label(g)} · {view.steps.map(s => `${s.name} ${g.progress.find(p => p.step_id === s.id)?.quantity ?? '不适用'}`).join('、')}</Typography>)}
        {(result.before.affected_group_ids?.length ?? 0) > 1 && <Alert severity="warning">以下子组有共用的原始步骤记录，倍率将一并更正。{result.before.groups.filter(item => result.before.affected_group_ids?.includes(item.id)).map(label).join('、')}</Alert>}
        <Typography variant="body2">迁移工作记录 {result.before.moved_work_record_ids?.length ?? 0} 条 · 正常金额 {result.charge_before.toFixed(2)} → {result.charge_after.toFixed(2)} 元</Typography><Button disabled={busy} onClick={() => void run(true)}>确认调整</Button></Box>}
    </Box>}
  </Box>;
}
