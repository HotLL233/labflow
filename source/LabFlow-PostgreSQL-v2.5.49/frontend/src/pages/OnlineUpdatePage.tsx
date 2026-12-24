import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Paper, Stack, TextField, Typography } from '@mui/material';
import client, { ApiBusinessError, requireApiSuccess } from '../api/client';
import ManageWorkspace, { ManagePageHeader } from '../components/ManageWorkspace';
import type { ApiResponse } from '../types';
import { canInstallOnlineUpdate, updateIsRunning, type OnlineUpdateCandidate, type OnlineUpdateJob, type OnlineUpdateStatus } from '../utils/onlineUpdate';

const availabilityMessages: Record<OnlineUpdateStatus['availability'], string> = {
  unsupported: '此安装方式不支持网页更新，请使用对应的部署方式更新。',
  disabled: '在线更新尚未启用，请联系部署管理员。',
  invalid_source: '服务器的更新源配置无效，请联系部署管理员。',
  worker_unavailable: 'Windows 更新任务未就绪，暂不能安装。',
  restore_pending: '有待处理的数据恢复任务，暂不能安装。',
  ready: '',
};

const phases: Record<OnlineUpdateJob['phase'], string> = {
  queued: '已提交，等待 Windows 更新任务执行',
  preparing: '正在准备更新包，当前服务仍可用',
  verifying: '正在复核正式安装包',
  stopping: '正在停止网页服务',
  backing_up: '正在备份业务数据',
  installing: '正在安装',
  restarting: '正在启动并检查新版本',
  succeeded: '升级成功，新版本和数据库已经就绪',
  failed: '更新未安装',
  needs_attention: '更新结果需要人工确认，已禁止继续安装',
};

const reasons: Record<string, string> = {
  already_installed: '检测到目标版本已经安装，已清理旧的更新请求。',
  preflight_failed: '更新环境或请求已变化。',
  prepare_failed: '未取得通过校验的安装包，服务未停止。请核对预传包、GitHub 网络或更新源配置，再检查更新。',
  package_invalid: '本地包或 GitHub 正式发布校验失败。',
  stop_failed: '旧进程或端口未按预期释放。',
  backup_failed: '全量备份没有完成或未通过校验。',
  install_failed: '安装程序未报告成功。',
  readiness_failed: '未确认目标版本和数据库均已就绪。',
  old_server_restart_failed: '未确认原版本恢复运行。',
  worker_interrupted: 'Windows 更新任务曾被中断。',
};

const sourceLabels: Record<NonNullable<OnlineUpdateStatus['source']>, string> = {
  local_first: '本地预传优先，GitHub 兜底',
  local_only: '仅使用本地预传包',
  github_only: '仅从 GitHub 下载',
};

export default function OnlineUpdatePage() {
  const [status, setStatus] = useState<OnlineUpdateStatus | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [candidate, setCandidate] = useState<OnlineUpdateCandidate | null>();
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState<OnlineUpdateCandidate | null>(null);
  const [password, setPassword] = useState('');
  const [installing, setInstalling] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const latestAccepted = useRef<{ job: OnlineUpdateJob; acceptedAt: number } | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        const response = await client.get<ApiResponse<OnlineUpdateStatus>>('/online-update/status', { signal: abort.signal, timeout: 5000 });
        const next = requireApiSuccess(response.data);
        if (!next) throw new Error('更新状态缺失');
        if (abort.signal.aborted) return;
        const accepted = latestAccepted.current;
        const shouldClear = accepted && (
          next.job?.id === accepted.job.id
          || next.current_version === accepted.job.version
          || Date.now() - accepted.acceptedAt > 60_000
        );
        if (shouldClear) {
          latestAccepted.current = null;
          setStatus(next);
        } else if (accepted) {
          setStatus({ ...next, job: accepted.job });
        } else {
          setStatus(next);
        }
        setStatusError(false);
      } catch {
        if (!abort.signal.aborted) setStatusError(true);
      } finally {
        if (!abort.signal.aborted) timer = window.setTimeout(refresh, 5000);
      }
    };
    void refresh();
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, []);

  const check = async () => {
    setChecking(true);
    setError('');
    setCandidate(undefined);
    try {
      const response = await client.post<ApiResponse<OnlineUpdateCandidate>>('/online-update/check', undefined, { timeout: 20000 });
      const next = requireApiSuccess(response.data, '检查更新失败');
      setCandidate(next);
      setUncertain(false);
      if (next && canInstallOnlineUpdate(status, next)) setConfirming(next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '检查更新失败');
    } finally { setChecking(false); }
  };

  const close = () => { setConfirming(null); setPassword(''); };
  const install = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!confirming || !password || submitting.current || statusError || !canInstallOnlineUpdate(status, confirming)) return;
    submitting.current = true;
    setInstalling(true);
    setError('');
    try {
      const { version, sha256 } = confirming.package;
      const response = await client.post<ApiResponse<OnlineUpdateJob>>('/online-update/install', { version, sha256, password }, { timeout: 30000 });
      const accepted = requireApiSuccess(response.data, '提交安装失败');
      if (!accepted) throw new Error('服务端没有返回任务编号');
      latestAccepted.current = { job: accepted, acceptedAt: Date.now() };
      setStatus(current => current ? { ...current, job: accepted } : current);
    } catch (failure) {
      if (failure instanceof ApiBusinessError) {
        setError(failure.message);
      } else {
        setUncertain(true);
        setError('没有收到安装回执。请先查看任务状态，不要重复提交。');
      }
    } finally {
      setCandidate(undefined);
      close();
      submitting.current = false;
      setInstalling(false);
    }
  };

  const job = status?.job;
  const running = updateIsRunning(job);
  const availability = status?.availability;
  const source = status?.source;
  const canCheck = availability === 'ready' && !statusError && !running && !checking && !installing;
  const canInstall = !statusError && !uncertain && !checking && !installing && canInstallOnlineUpdate(status, candidate);
  return <ManageWorkspace activeKey="online-update">
    <ManagePageHeader title="在线更新" description="检查正式版本并确认安装，后台会自动准备更新包。" />
    <Stack spacing={2} sx={{ maxWidth: 760 }}>
      {statusError && <Alert severity="warning">暂时无法读取服务器状态，正在自动重试。如刚发起更新，请等待服务恢复。</Alert>}
      {error && <Alert severity="error">{error}</Alert>}
      {availability && !running && availabilityMessages[availability] && <Alert severity="info">{availabilityMessages[availability]}</Alert>}
      <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 } }}>
        <Stack spacing={1.5}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography component="h2" variant="h6">当前版本</Typography>
            <Chip size="small" label={status ? `v${status.current_version}` : '读取中'} />
          </Box>
          {source && availability !== 'unsupported' && availability !== 'disabled' && <Typography variant="body2" color="text.secondary">更新源：{sourceLabels[source]}</Typography>}
          {candidate ? <Box>
            <Typography fontWeight={600}>正式更新 v{candidate.package.version}</Typography>
            <Typography variant="body2" color="text.secondary">{candidate.local_verified ? '已找到通过校验的本地包。' : source === 'local_only' ? '确认后校验预传包，找不到有效包时不会安装。' : '确认后按更新源获取并校验安装包。'}</Typography>
          </Box> : <Typography variant="body2" color="text.secondary">{checking ? '正在检查正式版本…' : candidate === null ? '没有比当前版本更新的正式版。' : '开始后自动检查版本，确认才安装。'}</Typography>}
          <Box><Button variant="contained" disabled={!canCheck} onClick={() => void check()}>开始在线更新</Button></Box>
        </Stack>
      </Paper>
      {job && <Alert severity={job.phase === 'succeeded' ? 'success' : running ? 'info' : 'warning'}>
        <Typography fontWeight={600}>v{job.version}：{phases[job.phase]}</Typography>
        {running && <Typography variant="body2">更新期间网页可能暂时不可用。此页会自动查询，不会重复提交。</Typography>}
        {job.reason && <Typography variant="body2">{reasons[job.reason] || '请联系部署管理员查看任务日志。'}</Typography>}
        {job.phase === 'succeeded' && <Button size="small" onClick={() => window.location.reload()}>刷新到新版</Button>}
        <Typography variant="caption" sx={{ overflowWrap: 'anywhere' }}>任务 {job.id} · {new Date(job.updated_at * 1000).toLocaleString()}</Typography>
      </Alert>}
    </Stack>
    <Dialog open={!!confirming} onClose={installing ? undefined : close} fullWidth maxWidth="xs" aria-labelledby="online-update-confirm-title">
      <Box component="form" onSubmit={event => void install(event)}>
        <DialogTitle id="online-update-confirm-title">安装 v{confirming?.package.version}？</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>更新包校验通过后才会暂停网页服务，备份通过后才会安装。请先通知正在录入的人员。安装须使用未绑定统一登录的本地系统管理员账号。</Typography>
          <TextField label="当前管理员密码" autoFocus type="password" autoComplete="off" fullWidth required disabled={installing} value={password} onChange={event => setPassword(event.target.value)} />
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap' }}>
          <Button disabled={installing} onClick={close}>取消</Button>
          <Button type="submit" variant="contained" disabled={installing || !password || !canInstall}>{installing ? '正在提交…' : '确认安装'}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  </ManageWorkspace>;
}
