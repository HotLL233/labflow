import React, { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, Divider, Paper, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, Typography,
} from '@mui/material';
import HistoryIcon from '@mui/icons-material/History';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import { getRecordTraceChain } from '../api/workload';
import type { TraceChainResponse } from '../types';
import AuditDiffTable from './AuditDiffTable';

const EVENT_LABELS: Record<string, { label: string; color: string }> = {
  create: { label: '提交送样', color: '#1976d2' },
  update: { label: '编辑修改', color: '#0288d1' },
  sample: { label: '确认取样', color: '#2e7d32' },
  status_change: { label: '状态流转', color: '#2e7d32' },
  withdraw_sample: { label: '撤回取样', color: '#ed6c02' },
  complete: { label: '完成检测', color: '#2e7d32' },
  revert_status: { label: '回退状态', color: '#ed6c02' },
  return: { label: '退回记录', color: '#d32f2f' },
  return_confirm: { label: '确认退回', color: '#e65100' },
  return_resubmit_draft: { label: '复制待修改草稿', color: '#5c6bc0' },
  void: { label: '作废记录', color: '#546e7a' },
  delete: { label: '删除进回收站', color: '#c62828' },
  restore: { label: '从回收站恢复', color: '#00796b' },
  attachment_upload: { label: '上传附件', color: '#3949ab' },
  attachment_delete: { label: '删除附件', color: '#c62828' },
};

const formatTs = (raw?: string | null) => (raw ? raw.replace('T', ' ').slice(0, 19) : '-');

export interface RecordTraceDialogProps {
  open: boolean;
  module: 'rd' | 'sample-info';
  recordId: number | null;
  recordLabel?: string;
  onClose: () => void;
}

const RecordTraceDialog: React.FC<RecordTraceDialogProps> = ({
  open,
  module,
  recordId,
  recordLabel,
  onClose,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<TraceChainResponse | null>(null);

  useEffect(() => {
    if (!open || !recordId) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setData(null);
    getRecordTraceChain(module, recordId)
      .then(res => {
        if (cancelled) return;
        if (res.code === 0 && res.data) setData(res.data);
        else setError(res.message || '加载溯源记录失败');
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载溯源记录失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, module, recordId]);

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 700, fontSize: 16 }}>
        <HistoryIcon color="primary" fontSize="small" />
        <span>记录全链路溯源{recordLabel ? ` · ${recordLabel}` : ''}</span>
      </DialogTitle>
      <DialogContent dividers sx={{ minHeight: 180 }}>
        {loading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', py: 5, gap: 1 }}>
            <CircularProgress size={24} />
            <Typography variant="body2" color="text.secondary">正在加载溯源链路…</Typography>
          </Box>
        )}
        {!loading && error && <Alert severity="error" sx={{ borderRadius: '8px' }}>{error}</Alert>}
        {!loading && !error && data && (
          <Box sx={{ display: 'grid', gap: 2 }}>
            {/* 关联单据链路 */}
            <Box>
              <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 0.75 }}>
                单据流转链路（共 {data.chain.length} 条业务编号）
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75 }}>
                {data.chain.map((node, index) => (
                  <React.Fragment key={node.id}>
                    {index > 0 && <ArrowForwardIcon sx={{ fontSize: 14, color: 'text.disabled' }} />}
                    <Chip
                      size="small"
                      variant={node.is_current ? 'filled' : 'outlined'}
                      color={node.is_current ? 'primary' : 'default'}
                      label={`${node.business_no || `#${node.sequence_no}`} · ${node.status || '待取样'}${node.is_current ? '（当前）' : ''}`}
                      sx={{ borderRadius: '6px', fontFamily: 'monospace', fontSize: 11.5 }}
                    />
                  </React.Fragment>
                ))}
              </Box>
              {data.chain.length === 1 && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                  该记录所有常规操作（取样、修改、退回、作废等）均在同一业务编号内原地完成。
                </Typography>
              )}
            </Box>

            <Divider />

            {/* 操作时间线 */}
            <Box>
              <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 0.75 }}>
                操作时间线（{data.events.length} 条事件）
              </Typography>
              {data.events.length === 0 ? (
                <Typography variant="body2" color="text.secondary">暂无记录的轨迹事件（早期历史记录可能仅存在审计日志中）。</Typography>
              ) : (
                <Box sx={{ display: 'grid', gap: 1 }}>
                  {data.events.map(ev => {
                    const meta = EVENT_LABELS[ev.event_type] || { label: ev.event_type, color: '#455a64' };
                    return (
                      <Paper key={ev.id} variant="outlined" sx={{ p: 1.25, borderRadius: '8px', borderLeft: `3px solid ${meta.color}`, bgcolor: '#fafbfd' }}>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, mb: 0.35 }}>
                          <Chip
                            size="small"
                            label={meta.label}
                            sx={{ height: 20, fontSize: 11, fontWeight: 600, bgcolor: `${meta.color}18`, color: meta.color, borderRadius: '4px' }}
                          />
                          <Typography variant="caption" sx={{ fontFamily: 'monospace', color: 'text.secondary' }}>
                            {ev.business_no}
                          </Typography>
                          {(ev.from_status || ev.to_status) && (
                            <Typography variant="caption" color="text.secondary">
                              {ev.from_status || '无'} → <strong>{ev.to_status || '无'}</strong>
                            </Typography>
                          )}
                          <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>
                            {ev.operator || '-'} · {formatTs(ev.operated_at)}
                          </Typography>
                        </Box>
                        {ev.reason && (
                          <Typography variant="body2" sx={{ fontSize: 12.5, overflowWrap: 'anywhere' }}>
                            {ev.reason}
                          </Typography>
                        )}
                        {(ev.before_data || ev.after_data) && (
                          <Box component="details" sx={{ mt: 0.75, fontSize: 12 }}>
                            <summary style={{ cursor: 'pointer', color: '#475569' }}>查看字段变更对比</summary>
                            <Box sx={{ mt: 0.5 }}>
                              <AuditDiffTable compact before={ev.before_data} after={ev.after_data} />
                            </Box>
                          </Box>
                        )}
                      </Paper>
                    );
                  })}
                </Box>
              )}
            </Box>

            {/* 关联工作量 */}
            <Divider />
            <Box>
              <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 0.75 }}>
                关联工作量记录（{data.workloads.length} 条）
              </Typography>
              {data.workloads.length === 0 ? (
                <Typography variant="body2" color="text.secondary">尚未录入关联工作量。</Typography>
              ) : (
                <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: '8px' }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow sx={{ bgcolor: '#f5f7fa' }}>
                        <TableCell sx={{ fontWeight: 700, fontSize: 12 }}>工作量编号</TableCell>
                        <TableCell sx={{ fontWeight: 700, fontSize: 12 }}>检测人</TableCell>
                        <TableCell sx={{ fontWeight: 700, fontSize: 12 }}>方法</TableCell>
                        <TableCell sx={{ fontWeight: 700, fontSize: 12 }} align="center">数量</TableCell>
                        <TableCell sx={{ fontWeight: 700, fontSize: 12 }}>业务时间</TableCell>
                        <TableCell sx={{ fontWeight: 700, fontSize: 12 }} align="center">状态</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {data.workloads.map(w => (
                        <TableRow key={w.id} hover>
                          <TableCell sx={{ fontFamily: 'monospace', fontSize: 11.5 }}>{w.business_no}</TableCell>
                          <TableCell sx={{ fontSize: 12 }}>{w.user_name || '-'}</TableCell>
                          <TableCell sx={{ fontSize: 12 }}>{w.method_name || '-'}</TableCell>
                          <TableCell sx={{ fontSize: 12 }} align="center">{w.quantity}</TableCell>
                          <TableCell sx={{ fontSize: 12 }}>{formatTs(w.recorded_at)}</TableCell>
                          <TableCell sx={{ fontSize: 12 }} align="center">
                            <Chip size="small" label={w.deleted_at ? '已删除' : '有效'} color={w.deleted_at ? 'default' : 'success'} variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              )}
            </Box>
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 2, py: 1.25 }}>
        <Button onClick={onClose} sx={{ borderRadius: '6px' }}>关闭</Button>
      </DialogActions>
    </Dialog>
  );
};

export default RecordTraceDialog;
