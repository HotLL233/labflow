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
  FormControlLabel,
  TextField,
  Typography,
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek';

dayjs.extend(isoWeek);

const R = '8px';

const DATE_PRESETS: { key: string; label: string; range: () => [string, string] }[] = [
  { key: 'today', label: '今天', range: () => [dayjs().format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')] },
  { key: 'this-week', label: '本周', range: () => [dayjs().startOf('isoWeek').format('YYYY-MM-DD'), dayjs().endOf('isoWeek').format('YYYY-MM-DD')] },
  { key: 'this-month', label: '本月', range: () => [dayjs().startOf('month').format('YYYY-MM-DD'), dayjs().endOf('month').format('YYYY-MM-DD')] },
  { key: 'last-month', label: '上月', range: () => [dayjs().subtract(1, 'month').startOf('month').format('YYYY-MM-DD'), dayjs().subtract(1, 'month').endOf('month').format('YYYY-MM-DD')] },
  { key: '7d', label: '近7天', range: () => [dayjs().subtract(6, 'day').format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')] },
  { key: '30d', label: '近30天', range: () => [dayjs().subtract(29, 'day').format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')] },
];

export interface WorkloadExportDialogProps {
  open: boolean;
  onClose: () => void;
  sheets: readonly (readonly [string, string])[];
  initialStart: string;
  initialEnd: string;
  initialSelectedSheets?: string[];
  scopeSummary?: string;
  busy?: boolean;
  onConfirm: (options: { start: string; end: string; sheetIds: string[] }) => void | Promise<void>;
}

export default function WorkloadExportDialog({
  open,
  onClose,
  sheets,
  initialStart,
  initialEnd,
  initialSelectedSheets,
  scopeSummary,
  busy = false,
  onConfirm,
}: WorkloadExportDialogProps) {
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [selected, setSelected] = useState<string[]>(() => initialSelectedSheets?.length ? initialSelectedSheets : sheets.map(([k]) => k));

  useEffect(() => {
    if (!open) return;
    setStart(initialStart);
    setEnd(initialEnd);
    setSelected(initialSelectedSheets?.length ? [...initialSelectedSheets] : sheets.map(([k]) => k));
  }, [open, initialStart, initialEnd, initialSelectedSheets, sheets]);

  const invalidRange = !start || !end || start > end;
  const allSelected = selected.length === sheets.length;

  const toggleAll = () => {
    setSelected(allSelected ? [] : sheets.map(([k]) => k));
  };
  const toggleSheet = (key: string) => {
    setSelected(prev => (prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key]));
  };

  return (
    <Dialog open={open} onClose={() => { if (!busy) onClose(); }} fullWidth maxWidth="sm">
      <DialogTitle sx={{ fontWeight: 700, pb: 1 }}>导出分析检测报表</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {scopeSummary && (
          <Box className="lf-squircle" sx={{ '--lf-r': '8px', px: 1.25, py: 0.9, bgcolor: '#f6f8fa', border: '1px solid #e2e8f0', fontSize: 12, color: 'text.secondary', overflowWrap: 'anywhere' }}>
            当前筛选范围：{scopeSummary}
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
          {invalidRange && <Alert severity="error" sx={{ mt: 0.75, py: 0.25 }}>请选择有效日期范围，开始日期不能晚于结束日期</Alert>}
        </Box>

        <Box>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 0.4 }}>
            <Typography variant="caption" fontWeight={700} color="text.secondary">
              选择导出工作表（{selected.length}/{sheets.length}）
            </Typography>
            <Button size="small" onClick={toggleAll} sx={{ minHeight: 24, py: 0, fontSize: 12 }}>
              {allSelected ? '取消全选' : `全选全部 ${sheets.length} 张`}
            </Button>
          </Box>
          <Box className="lf-squircle" sx={{ '--lf-r': '8px', p: 1, border: '1px solid #e2e8f0', display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 0.25 }}>
            {sheets.map(([key, label]) => (
              <FormControlLabel
                key={key}
                sx={{ m: 0, '& .MuiFormControlLabel-label': { fontSize: 12.5 } }}
                control={<Checkbox size="small" checked={selected.includes(key)} onChange={() => toggleSheet(key)} sx={{ py: 0.4 }} />}
                label={label}
              />
            ))}
          </Box>
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 2, py: 1.25 }}>
        <Button onClick={onClose} disabled={busy}>取消</Button>
        <Button
          variant="contained"
          startIcon={busy ? <CircularProgress size={14} color="inherit" /> : <DownloadIcon />}
          disabled={busy || invalidRange || selected.length === 0}
          onClick={() => void onConfirm({ start, end, sheetIds: selected })}
        >
          {busy ? '导出中…' : allSelected ? `导出全部报表（${sheets.length} 张）` : `导出所选 ${selected.length} 张报表`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
