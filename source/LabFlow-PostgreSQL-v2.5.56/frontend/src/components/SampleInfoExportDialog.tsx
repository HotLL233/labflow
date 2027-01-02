import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Radio,
  RadioGroup,
  Select,
  TextField,
  Typography,
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import dayjs from 'dayjs';

export type SampleInfoExportMode = 'full' | 'evaluation_only';

export interface SampleInfoExportOptions {
  mode: SampleInfoExportMode;
  includeAttachments: boolean;
  start: string;
  end: string;
  typeKeys: string[];
  evalStatus: string;
}

export interface SampleInfoExportDialogProps {
  open: boolean;
  onClose: () => void;
  types?: { type_key: string; label: string; evaluation_enabled?: boolean }[];
  initialStart?: string;
  initialEnd?: string;
  initialTypeKeys?: string[];
  initialEvalStatus?: string;
  filterSummary?: string;
  matchedCount?: number;
  busy?: boolean;
  onConfirm: (options: SampleInfoExportOptions) => void | Promise<void>;
}

const R = '8px';

const DATE_PRESETS: { key: string; label: string; range: () => [string, string] }[] = [
  { key: '7d', label: '近7天', range: () => [dayjs().subtract(6, 'day').format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')] },
  { key: '30d', label: '近30天', range: () => [dayjs().subtract(29, 'day').format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')] },
  { key: 'this-month', label: '本月', range: () => [dayjs().startOf('month').format('YYYY-MM-DD'), dayjs().endOf('month').format('YYYY-MM-DD')] },
  { key: 'last-month', label: '上月', range: () => [dayjs().subtract(1, 'month').startOf('month').format('YYYY-MM-DD'), dayjs().subtract(1, 'month').endOf('month').format('YYYY-MM-DD')] },
  { key: 'all', label: '全部历史', range: () => ['', ''] },
];

export default function SampleInfoExportDialog({
  open,
  onClose,
  types = [],
  initialStart = '',
  initialEnd = '',
  initialTypeKeys = [],
  initialEvalStatus = '',
  filterSummary,
  matchedCount,
  busy = false,
  onConfirm,
}: SampleInfoExportDialogProps) {
  const [mode, setMode] = useState<SampleInfoExportMode>('full');
  const [includeAttachments, setIncludeAttachments] = useState(false);
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [typeKeys, setTypeKeys] = useState<string[]>(initialTypeKeys);
  const [evalStatus, setEvalStatus] = useState(initialEvalStatus);

  useEffect(() => {
    if (!open) return;
    setMode('full');
    setIncludeAttachments(false);
    setStart(initialStart || '');
    setEnd(initialEnd || '');
    setTypeKeys(initialTypeKeys ? [...initialTypeKeys] : []);
    setEvalStatus(initialEvalStatus || '');
  }, [open, initialStart, initialEnd, initialEvalStatus, initialTypeKeys]);

  const invalidRange = Boolean(start && end && start > end);

  const toggleType = (key: string) => {
    setTypeKeys(prev => (prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key]));
  };

  return (
    <Dialog open={open} onClose={() => { if (!busy) onClose(); }} fullWidth maxWidth="sm">
      <DialogTitle sx={{ fontWeight: 700, pb: 1 }}>导出样品信息登记</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {(filterSummary || typeof matchedCount === 'number') && (
          <Box className="lf-squircle" sx={{ '--lf-r': '8px', px: 1.25, py: 0.9, bgcolor: '#f6f8fa', border: '1px solid #e2e8f0', fontSize: 12, color: 'text.secondary' }}>
            {filterSummary && <Box sx={{ overflowWrap: 'anywhere' }}>当前页面条件：{filterSummary}</Box>}
            {typeof matchedCount === 'number' && <Box sx={{ mt: filterSummary ? 0.25 : 0 }}>当前页筛选匹配：<strong>{matchedCount}</strong> 条记录（可在下方调整导出范围）</Box>}
          </Box>
        )}

        <Box>
          <Typography variant="caption" fontWeight={700} color="text.secondary" display="block" sx={{ mb: 0.6 }}>
            时间范围
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 0.9 }}>
            {DATE_PRESETS.map(preset => {
              const [pStart, pEnd] = preset.range();
              const active = start === pStart && end === pEnd;
              return (
                <Chip
                  key={preset.key}
                  size="small"
                  label={preset.label}
                  color={active ? 'primary' : 'default'}
                  variant={active ? 'filled' : 'outlined'}
                  onClick={() => { setStart(pStart); setEnd(pEnd); }}
                  sx={{ borderRadius: '6px', cursor: 'pointer', height: 24, fontSize: 12 }}
                />
              );
            })}
          </Box>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <TextField
              size="small" type="date" label="开始日期" value={start}
              onChange={e => setStart(e.target.value)}
              InputLabelProps={{ shrink: true }}
              sx={{ flex: '1 1 160px' }}
            />
            <Typography variant="caption" color="text.secondary">至</Typography>
            <TextField
              size="small" type="date" label="结束日期" value={end}
              onChange={e => setEnd(e.target.value)}
              InputLabelProps={{ shrink: true }}
              sx={{ flex: '1 1 160px' }}
            />
          </Box>
          {invalidRange && <Alert severity="error" sx={{ mt: 0.75, py: 0.25 }}>开始日期不能晚于结束日期</Alert>}
        </Box>

        {types.length > 0 && (
          <Box>
            <Typography variant="caption" fontWeight={700} color="text.secondary" display="block" sx={{ mb: 0.6 }}>
              检测类型（可多选，不选默认全部）
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.6 }}>
              <Chip
                size="small"
                label="全部类型"
                color={typeKeys.length === 0 ? 'primary' : 'default'}
                variant={typeKeys.length === 0 ? 'filled' : 'outlined'}
                onClick={() => setTypeKeys([])}
                sx={{ borderRadius: '6px', cursor: 'pointer', height: 26, fontSize: 12 }}
              />
              {types.map(t => {
                const active = typeKeys.includes(t.type_key);
                return (
                  <Chip
                    key={t.type_key}
                    size="small"
                    label={t.label}
                    color={active ? 'primary' : 'default'}
                    variant={active ? 'filled' : 'outlined'}
                    onClick={() => toggleType(t.type_key)}
                    sx={{ borderRadius: '6px', cursor: 'pointer', height: 26, fontSize: 12 }}
                  />
                );
              })}
            </Box>
          </Box>
        )}

        <FormControl size="small" sx={{ maxWidth: 220 }}>
          <InputLabel>评价状态筛选</InputLabel>
          <Select value={evalStatus || '全部'} label="评价状态筛选" onChange={e => setEvalStatus(e.target.value === '全部' ? '' : e.target.value)}>
            <MenuItem value="全部">全部评价</MenuItem>
            <MenuItem value="待评价">待评价</MenuItem>
            <MenuItem value="有效">有效</MenuItem>
            <MenuItem value="无效">无效</MenuItem>
          </Select>
        </FormControl>

        <Box>
          <Typography variant="caption" fontWeight={700} color="text.secondary" display="block" sx={{ mb: 0.5 }}>
            导出内容
          </Typography>
          <RadioGroup value={mode} onChange={e => setMode(e.target.value as SampleInfoExportMode)}>
            <FormControlLabel
              value="full"
              control={<Radio size="small" />}
              label={
                <Box>
                  <Typography variant="body2" fontWeight={600}>全量明细（含评价与原因分析）</Typography>
                  <Typography variant="caption" color="text.secondary">导出全部业务字段、动态列、退回/作废信息、检测评价与回复明细、评价汇总表</Typography>
                </Box>
              }
              sx={{ alignItems: 'flex-start', mb: 0.5 }}
            />
            <FormControlLabel
              value="evaluation_only"
              control={<Radio size="small" />}
              label={
                <Box>
                  <Typography variant="body2" fontWeight={600}>仅检测评价与原因分析表</Typography>
                  <Typography variant="caption" color="text.secondary">自动过滤开启评价的检测类型，生成评价汇总、逐条评价回复明细与总表</Typography>
                </Box>
              }
              sx={{ alignItems: 'flex-start' }}
            />
          </RadioGroup>
        </Box>

        <Box className="lf-squircle" sx={{ '--lf-r': '8px', p: 1, border: '1px solid #e2e8f0', bgcolor: includeAttachments ? '#f0f7ff' : '#fff' }}>
          <FormControlLabel
            control={
              <Checkbox
                size="small"
                checked={includeAttachments}
                onChange={e => setIncludeAttachments(e.target.checked)}
              />
            }
            label={
              <Box>
                <Typography variant="body2" fontWeight={600}>同时打包导出原始附件（ZIP）</Typography>
                <Typography variant="caption" color="text.secondary">
                  {includeAttachments
                    ? '将下载 ZIP 压缩包：内含 Excel + 原始送样附件与评价附件（上限 2000 条 / 500 MB）'
                    : '不勾选时直接下载 Excel（速度更快，可直接打开查看）'}
                </Typography>
              </Box>
            }
            sx={{ alignItems: 'flex-start', m: 0 }}
          />
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 2, py: 1.25 }}>
        <Button onClick={onClose} disabled={busy}>取消</Button>
        <Button
          variant="contained"
          startIcon={busy ? <CircularProgress size={14} color="inherit" /> : <DownloadIcon />}
          disabled={busy || invalidRange}
          onClick={() => void onConfirm({ mode, includeAttachments, start, end, typeKeys, evalStatus })}
          sx={{ bgcolor: includeAttachments ? '#1565c0' : '#2e7d32', '&:hover': { bgcolor: includeAttachments ? '#0d47a1' : '#1b5e20' } }}
        >
          {busy ? (includeAttachments ? '打包导出中…' : '导出中…') : (includeAttachments ? '导出 ZIP 压缩包' : '导出 Excel')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
