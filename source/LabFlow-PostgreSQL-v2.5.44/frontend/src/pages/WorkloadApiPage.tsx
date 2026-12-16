import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Alert, Autocomplete, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, InputAdornment, LinearProgress, MenuItem, Paper, Snackbar, Stack, Switch, TextField, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import ConfirmDialog from '../components/ConfirmDialog';
import ManageWorkspace, { ManagePageHeader } from '../components/ManageWorkspace';
import { useUnsavedManagement } from '../components/ManagementContext';
import { getDivisions, requireApiSuccess } from '../api/client';
import {
  createWorkloadApiLink, deleteWorkloadApiLink, getWorkloadApiLinks, rotateWorkloadApiToken, updateWorkloadApiLink,
  type DatasetAccess, type IntegrationEndpoints, type IssuedWorkloadApiLink, type WorkloadApiConfig, type WorkloadApiLink,
} from '../api/workloadIntegration';
import { formatBeijingDateTimeInput } from '../utils/sampleWorkloadDateTime';

type Department = { id: number; name: string };
type Editor = { link?: WorkloadApiLink; config: WorkloadApiConfig; initial: WorkloadApiConfig };
type Confirmation = { action: 'rotate' | 'disable' | 'delete'; link: WorkloadApiLink };

const kinds = { detection: '检测工作', auxiliary: '辅助工作', both: '检测与辅助工作' };
const defaultAccess: DatasetAccess = { employee_workload: true, testing_receivables: false, analysis_statistics: false, sample_info: false };
const datasets = [
  ['employee_workload', '人员工作量'], ['testing_receivables', '检测应收（金额）'], ['analysis_statistics', '分析检测统计报表'], ['sample_info', '样品信息登记记录及附件'],
] as const;
const departmentLabel = (id: number) => `未在当前列表中的部门（${id}）`;
const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

function CopyField({ label, value, onMessage }: { label: string; value: string; onMessage: (message: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error();
      await navigator.clipboard.writeText(value);
      onMessage(`已复制${label}`);
    } catch {
      input.current?.focus();
      input.current?.select();
      onMessage('无法自动复制，已选中文字，请手动复制。');
    }
  };
  return <TextField
    fullWidth size="small" label={label} value={value} inputRef={input} autoComplete="off"
    InputProps={{ readOnly: true, endAdornment: <InputAdornment position="end">
      <Button size="small" aria-label={`复制${label}`} onClick={() => void copy()}><ContentCopyIcon fontSize="small" /></Button>
    </InputAdornment> }}
    inputProps={{ style: { fontFamily: 'monospace' }, spellCheck: false }}
  />;
}

export default function WorkloadApiPage() {
  const [links, setLinks] = useState<WorkloadApiLink[]>([]);
  const [endpoints, setEndpoints] = useState<IntegrationEndpoints | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [issued, setIssued] = useState<IssuedWorkloadApiLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [operationError, setOperationError] = useState('');
  const [message, setMessage] = useState('');
  const inFlight = useRef(false);
  const url = (endpoint: string) => window.location.origin + endpoint;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [data, response] = await Promise.all([getWorkloadApiLinks(), getDivisions()]);
      const divisions = requireApiSuccess(response, '检测部门读取失败');
      if (!Array.isArray(divisions)) throw new Error('检测部门列表无效');
      setLinks(data.links);
      setEndpoints(data);
      setDepartments(divisions.map(({ id, name }) => ({ id, name })));
    } catch (error) {
      setLoadError(errorText(error, '接入配置读取失败'));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const openEditor = (link?: WorkloadApiLink) => {
    const config: WorkloadApiConfig = link?.config ?? {
      name: '公司运营', kind: 'detection', departments: { mode: 'selected', ids: [] },
      from_month: formatBeijingDateTimeInput().slice(0, 7), through_month: null, expires_on: null, enabled: true, access: defaultAccess,
    };
    setOperationError('');
    setEditor({ link, config, initial: config });
  };
  const closeEditor = () => { setEditor(null); setOperationError(''); };
  useUnsavedManagement('workload-api', {
    label: '统计 API 接入配置',
    dirty: Boolean(editor && editor.config !== editor.initial),
    discard: closeEditor,
  });
  const patchConfig = (patch: Partial<WorkloadApiConfig>) =>
    setEditor(current => current && { ...current, config: { ...current.config, ...patch } });
  const upsert = (link: WorkloadApiLink) =>
    setLinks(current => [link, ...current.filter(item => item.id !== link.id)].sort((first, second) => second.id - first.id));

  const mutate = async (action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setOperationError('');
    try {
      await action();
    } catch (error) {
      setOperationError(errorText(error, '未能确认操作结果，请刷新配置后核对。'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!editor) return;
    const { link, config } = editor;
    if (!config.name.trim() || !config.from_month || (config.departments.mode === 'selected' && !config.departments.ids.length)) {
      setOperationError('请填写名称、起始月份，并明确选择检测部门范围。');
      return;
    }
    if (!datasets.some(([key]) => (config.access ?? defaultAccess)[key])) {
      setOperationError('请至少选择一项开放数据。');
      return;
    }
    void mutate(async () => {
      if (link) {
        upsert(await updateWorkloadApiLink(link, config));
        setMessage('接入范围已保存，旧分页快照已失效。');
      } else {
        const result = await createWorkloadApiLink(config);
        upsert(result.link);
        setIssued(result);
      }
      closeEditor();
    });
  };
  const confirm = ({ action, link }: Confirmation) => void mutate(async () => {
    if (action === 'delete') {
      await deleteWorkloadApiLink(link);
      setLinks(current => current.filter(item => item.id !== link.id));
      setMessage('接入已删除，原令牌已失效。');
    } else if (action === 'rotate') {
      const result = await rotateWorkloadApiToken(link);
      upsert(result.link);
      setIssued(result);
    } else {
      upsert(await updateWorkloadApiLink(link, { ...link.config, enabled: false }));
      setMessage('此接口已停用。');
    }
    setConfirmation(null);
  });
  const confirmationCopy = confirmation?.action === 'delete' ? {
    title: '永久删除接入', confirmText: '永久删除',
    message: `确定删除「${confirmation.link.config.name}」？原令牌将立即失效，此操作不可撤销。不会删除 LabFlow 的业务记录或公司运营已同步的数据。`,
  } : confirmation?.action === 'rotate' ? {
    title: '轮换接入令牌', message: '请在运营软件中重新填写本页的标准接口地址和新令牌。旧令牌不能继续读取。',
  } : {
    title: '停用此接入', message: '公司运营将暂时无法读取此接入的数据，不会删除已同步的数据。',
  };
  const config = editor?.config;
  const access = config?.access ?? defaultAccess;
  const issuedAccess = issued?.link.config.access ?? defaultAccess;
  const issuedEndpoint = !endpoints ? null : issuedAccess.employee_workload && issuedAccess.testing_receivables
    ? endpoints.manifest_endpoint : issuedAccess.testing_receivables ? endpoints.receivables_endpoint
    : issuedAccess.employee_workload ? endpoints.endpoint : null;
  const selected = config?.departments.mode === 'selected'
    ? config.departments.ids.map(id => departments.find(item => item.id === id) ?? { id, name: departmentLabel(id) }) : [];
  const options = [...departments, ...selected.filter(item => !departments.some(department => department.id === item.id))];

  return <ManageWorkspace activeKey="workload-api">
    <ManagePageHeader title="统计 API 接入" description="按授权月份、检测部门和工作类别，开放人员工作量、检测应收和分析检测报表。"
      actions={<Button variant="contained" startIcon={<AddIcon />} disabled={loading || Boolean(loadError) || busy} onClick={() => openEditor()}>生成接入</Button>} />
    <Stack spacing={2} sx={{ maxWidth: 1000 }}>
      <Alert severity="info">运营软件可同步人员工作量和检测应收。应收不代表实际收款。分析检测报表供其他程序直接查询，不作为 HengXi 自动同步的数据集。</Alert>
      {loading && <LinearProgress aria-label="正在读取接入配置" />}
      {loadError && <Alert severity="error" action={<Button onClick={() => void load()}>重试</Button>}>{loadError}</Alert>}
      {!loading && !loadError && endpoints && <>
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Stack spacing={1.5}>
            <CopyField label="运营端接口地址（发现数据集）" value={url(endpoints.manifest_endpoint)} onMessage={setMessage} />
            <CopyField label="检测应收接口地址" value={url(endpoints.receivables_endpoint)} onMessage={setMessage} />
            <CopyField label="分析检测统计示例（按日汇总）" value={url(`${endpoints.statistics_endpoint}/summary`)} onMessage={setMessage} />
            <Typography variant="caption" color="text.secondary">跨电脑请使用运营端白名单中的 HTTPS 域名。人员工作量的原地址仍可使用；旧令牌不会自动获得应收和报表授权。</Typography>
          </Stack>
        </Paper>
        {links.length === 0 && <Paper variant="outlined" sx={{ p: 3 }}>
          <Typography variant="h6">还没有接入配置</Typography>
          <Typography variant="body2" color="text.secondary">点击「生成接入」，先选定允许读取的数据范围。</Typography>
        </Paper>}
        {links.map(link => <Paper key={link.id} variant="outlined" sx={{ p: 2 }}>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} justifyContent="space-between" alignItems={{ md: 'flex-start' }}>
            <Stack spacing={0.5} sx={{ minWidth: 0 }}>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap', rowGap: 0.5 }}>
                <Typography component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>{link.config.name}</Typography>
                <Chip size="small" label={!link.config.enabled ? '已停用' : link.expired ? '已到期' : link.needs_rotation ? '旧令牌需轮换' : '已启用'}
                  color={link.config.enabled ? link.expired || link.needs_rotation ? 'warning' : 'success' : 'default'} />
              </Stack>
              <Typography variant="body2">开放：{datasets.filter(([key]) => (link.config.access ?? defaultAccess)[key]).map(([, label]) => label).join('、')}</Typography>
              <Typography variant="body2">{kinds[link.config.kind]} · {link.config.from_month} 起{link.config.through_month ? `，至 ${link.config.through_month}` : '，无结束月份'}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {link.config.departments.mode === 'all' ? '全部检测部门（含未归属历史）' : link.config.departments.ids.map(id => departments.find(item => item.id === id)?.name ?? departmentLabel(id)).join('、')}
              </Typography>
              <Typography variant="caption" color="text.secondary">{link.config.expires_on ? `令牌有效至 ${link.config.expires_on}（含当天）` : '令牌未设置到期日'}</Typography>
            </Stack>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
              <Button disabled={busy} onClick={() => openEditor(link)}>编辑范围</Button>
              <Button disabled={busy} onClick={() => { setOperationError(''); setConfirmation({ action: 'rotate', link }); }}>轮换令牌</Button>
              {link.config.enabled && <Button color="error" disabled={busy} onClick={() => { setOperationError(''); setConfirmation({ action: 'disable', link }); }}>停用</Button>}
              <Button color="error" disabled={busy} onClick={() => { setOperationError(''); setConfirmation({ action: 'delete', link }); }}>删除</Button>
            </Box>
          </Stack>
        </Paper>)}
      </>}
    </Stack>
    {config && <Dialog open onClose={busy ? undefined : closeEditor} fullWidth maxWidth="sm" aria-labelledby="workload-api-form-title">
      <Box component="form" onSubmit={save}>
        <DialogTitle id="workload-api-form-title">{editor.link ? '编辑接入范围' : '生成统计 API 接入'}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            {operationError && <Alert severity="error">{operationError}</Alert>}
            <TextField required autoFocus label="接入名称" value={config.name} inputProps={{ maxLength: 80 }} disabled={busy}
              onChange={event => patchConfig({ name: event.target.value })} />
            <TextField select label="工作类别" value={config.kind} disabled={busy}
              onChange={event => {
                const kind = event.target.value as WorkloadApiConfig['kind'];
                patchConfig({ kind, ...(kind === 'auxiliary' && { access: { ...access, testing_receivables: false } }) });
              }}>
              <MenuItem value="detection">检测工作</MenuItem><MenuItem value="auxiliary">辅助工作</MenuItem><MenuItem value="both">检测与辅助工作</MenuItem>
            </TextField>
            <Box>
              <Typography variant="subtitle2">开放数据</Typography>
              {datasets.map(([key, label]) => <FormControlLabel key={key} label={label} control={<Checkbox size="small"
                checked={Boolean(access[key])} disabled={busy || (key === 'testing_receivables' && config.kind === 'auxiliary')}
                onChange={event => patchConfig({ access: { ...access, [key]: event.target.checked } })} />} />)}
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                组内含金额的报表需要同时授权检测应收。开启新权限后，持有此令牌的程序即可读取对应数据。
              </Typography>
            </Box>
            <TextField select label="部门范围" value={config.departments.mode} disabled={busy}
              onChange={event => patchConfig({ departments: event.target.value === 'all' ? { mode: 'all' } : { mode: 'selected', ids: [] } })}>
              <MenuItem value="selected">仅指定检测部门</MenuItem><MenuItem value="all">全部检测部门（含未归属历史）</MenuItem>
            </TextField>
            {config.departments.mode === 'selected' && <Autocomplete multiple disableCloseOnSelect options={options} value={selected} disabled={busy}
              isOptionEqualToValue={(option, value) => option.id === value.id} getOptionLabel={option => option.name}
              onChange={(_, items) => patchConfig({ departments: { mode: 'selected', ids: items.map(item => item.id) } })}
              renderInput={params => <TextField {...params} label="允许读取的检测部门" helperText="按记录的检测部门快照筛选，不包含未归属部门的历史记录。" />} />}
            {config.departments.mode === 'all' && <Alert severity="warning">此范围会授权读取全部检测部门，包括以后新增的部门。</Alert>}
            {((access.employee_workload || access.testing_receivables) && (config.departments.mode !== 'all' || (access.employee_workload && config.kind !== 'both'))) && <Alert severity="warning">运营端每个数据集同一月份只认一个正式来源。全公司统计请授权完整的部门和所需工作类别，不会自动合并未授权范围。</Alert>}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField fullWidth required type="month" label="起始月份" InputLabelProps={{ shrink: true }} value={config.from_month} disabled={busy}
                onChange={event => patchConfig({ from_month: event.target.value })} />
              <TextField fullWidth type="month" label="结束月份（可选）" InputLabelProps={{ shrink: true }} value={config.through_month ?? ''} disabled={busy}
                inputProps={{ min: config.from_month }} onChange={event => patchConfig({ through_month: event.target.value || null })} />
            </Stack>
            <TextField type="date" label="令牌到期日（可选）" InputLabelProps={{ shrink: true }} value={config.expires_on ?? ''} disabled={busy}
              onChange={event => patchConfig({ expires_on: event.target.value || null })} helperText="留空则不自动到期；随时可停用或轮换。" />
            <FormControlLabel control={<Switch checked={config.enabled} disabled={busy} onChange={event => patchConfig({ enabled: event.target.checked })} />} label="启用此接入" />
          </Stack>
        </DialogContent>
        <DialogActions><Button disabled={busy} onClick={closeEditor}>取消</Button>
          <Button type="submit" variant="contained" disabled={busy}>{busy ? '保存中…' : editor.link ? '保存范围' : '生成链接和令牌'}</Button></DialogActions>
      </Box>
    </Dialog>}
    {confirmation && <ConfirmDialog open loading={busy} {...confirmationCopy}
      dependencySummary={operationError} onCancel={() => { setConfirmation(null); setOperationError(''); }} onConfirm={() => confirm(confirmation)} />}
    {issued && <Dialog open maxWidth="sm" fullWidth aria-labelledby="workload-api-issued-title">
      <DialogTitle id="workload-api-issued-title">接入凭证已生成</DialogTitle>
      <DialogContent dividers><Stack spacing={2}>
        <Alert severity="warning">令牌只显示这一次。请妥善保存，不要拼接到网址或发到公开群聊。遗失后请轮换令牌。</Alert>
        {issuedEndpoint && <CopyField label="运营端接口地址" value={url(issuedEndpoint)} onMessage={setMessage} />}
        {issuedAccess.analysis_statistics && endpoints && <CopyField label="分析检测统计示例（按日汇总）" value={url(`${endpoints.statistics_endpoint}/summary`)} onMessage={setMessage} />}
        {issuedAccess.sample_info && <CopyField label="样品信息登记读取接口" value={url(endpoints?.sample_info_endpoint || '/api/lab/integration/v1/sample-info-records')} onMessage={setMessage} />}
        <CopyField label="接入令牌" value={issued.token} onMessage={setMessage} />
      </Stack></DialogContent>
      <DialogActions><Button variant="contained" onClick={() => setIssued(null)}>已保存，关闭</Button></DialogActions>
    </Dialog>}
    <Snackbar open={Boolean(message)} autoHideDuration={4000} message={message} onClose={() => setMessage('')} />
  </ManageWorkspace>;
}
