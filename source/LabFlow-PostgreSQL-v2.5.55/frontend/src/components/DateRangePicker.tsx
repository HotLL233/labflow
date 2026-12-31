import React, { useEffect, useState, type ReactNode } from 'react';
import {
  Box,
  Alert,
  Button,
  TextField,
  Chip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek';
import { beijingRecordToday, recordDatePreset, shiftRecordWeek, validRecordDate, validateRecordDateRange, type RecordDatePreset, type RecordDateRange } from '../utils/recordDateRange';

dayjs.extend(isoWeek);

interface DateRangePickerProps {
  startDate: string;
  endDate: string;
  onStartChange: (date: string) => void;
  onEndChange: (date: string) => void;
  children?: ReactNode;
  recordMode?: boolean;
}

const RecordDateRangePicker: React.FC<DateRangePickerProps> = ({ startDate, endDate, onStartChange, onEndChange, children }) => {
  const [preset, setPreset] = useState<RecordDatePreset | 'custom' | 'week'>(startDate || endDate ? 'custom' : 'all');
  const [draftStart, setDraftStart] = useState(startDate || dayjs().startOf('month').format('YYYY-MM-DD'));
  const [draftEnd, setDraftEnd] = useState(endDate || dayjs().format('YYYY-MM-DD'));
  const [error, setError] = useState('');
  useEffect(() => {
    const today = beijingRecordToday();
    setPreset(previous => {
      if (previous === 'week' && validRecordDate(startDate) && shiftRecordWeek(startDate, 0).end === endDate) return previous;
      const current = previous === 'week' || previous === 'custom' ? null : recordDatePreset(previous, today);
      if (current?.start === startDate && current?.end === endDate) return previous;
      return (['recent-30', 'all', 'this-week', 'last-week', 'recent'] as const).find(value => {
        const range = recordDatePreset(value, today);
        return range.start === startDate && range.end === endDate;
      }) ?? 'custom';
    });
    setDraftStart(startDate || today);
    setDraftEnd(endDate || today);
  }, [startDate, endDate]);
  const apply = (range: RecordDateRange) => { onStartChange(range.start); onEndChange(range.end); setError(''); };
  const quick = (value: RecordDatePreset) => { setPreset(value); apply(recordDatePreset(value, beijingRecordToday())); };
  const moveWeek = (weeks: number) => { setPreset('week'); apply(shiftRecordWeek(startDate, weeks)); };
  const applyDraft = () => {
    const message = validateRecordDateRange(draftStart, draftEnd);
    if (message) { setError(message); return; }
    setPreset('custom'); apply({ start: draftStart, end: draftEnd });
  };
  return <Box sx={{ minWidth: 0 }}>
    <Box role="group" aria-label="送样时间快捷筛选" sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', alignItems: 'center' }}>
      {([['recent-30', '近30天'], ['all', '全部历史'], ['this-week', '本周'], ['last-week', '上周'], ['recent', '近7天']] as const).map(([value, label]) => <Chip key={value} component="button" type="button" label={label} size="small" color={preset === value ? 'primary' : 'default'} variant={preset === value ? 'filled' : 'outlined'} aria-pressed={preset === value} onClick={() => quick(value)} sx={{ cursor: 'pointer', borderRadius: '6px' }} />)}
      <Chip component="button" type="button" label="自定义日期区间" size="small" color={preset === 'custom' ? 'primary' : 'default'} variant={preset === 'custom' ? 'filled' : 'outlined'} aria-pressed={preset === 'custom'} onClick={() => { setPreset('custom'); setError(''); }} sx={{ cursor: 'pointer', borderRadius: '6px' }} />
    </Box>
    {preset === 'custom' && <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', mt: 1.5 }}>
      <TextField type="date" size="small" label="开始日期" value={draftStart} onChange={event => setDraftStart(event.target.value)} InputLabelProps={{ shrink: true }} sx={{ width: 160, flex: { xs: '1 1 130px', sm: '0 0 160px' } }} />
      <TextField type="date" size="small" label="结束日期" value={draftEnd} onChange={event => setDraftEnd(event.target.value)} InputLabelProps={{ shrink: true }} sx={{ width: 160, flex: { xs: '1 1 130px', sm: '0 0 160px' } }} />
      <Button size="small" variant="contained" onClick={applyDraft}>应用日期区间</Button><Button size="small" onClick={() => quick('all')}>重置时间</Button>
    </Box>}
    {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mt: 1 }}>
      <Typography variant="caption" color="text.secondary">{startDate && endDate ? `送样时间：${startDate} 至 ${endDate}（结束日含全天）` : '送样时间：全部时间'}</Typography>
      {['this-week', 'last-week', 'week'].includes(preset) && startDate && <><Button size="small" aria-label="查看前一周" onClick={() => moveWeek(-1)}>← 前一周</Button><Button size="small" aria-label="查看后一周" onClick={() => moveWeek(1)}>后一周 →</Button></>}
      {preset === 'custom' && <Typography variant="caption" color="text.secondary">修改日期后点击“应用”。</Typography>}
      {children}
    </Box>
  </Box>;
};

const QUICK_OPTIONS = [
  {
    label: '今天',
    getRange: () => ({
      start: dayjs().format('YYYY-MM-DD'),
      end: dayjs().format('YYYY-MM-DD'),
    }),
  },
  {
    label: '本周',
    getRange: () => ({
      start: dayjs().startOf('isoWeek').format('YYYY-MM-DD'),
      end: dayjs().endOf('isoWeek').format('YYYY-MM-DD'),
    }),
  },
  {
    label: '本月',
    getRange: () => ({
      start: dayjs().startOf('month').format('YYYY-MM-DD'),
      end: dayjs().endOf('month').format('YYYY-MM-DD'),
    }),
  },
  {
    label: '上月',
    getRange: () => ({
      start: dayjs()
        .subtract(1, 'month')
        .startOf('month')
        .format('YYYY-MM-DD'),
      end: dayjs()
        .subtract(1, 'month')
        .endOf('month')
        .format('YYYY-MM-DD'),
    }),
  },
  {
    label: '近7天',
    getRange: () => ({
      start: dayjs().subtract(6, 'day').format('YYYY-MM-DD'),
      end: dayjs().format('YYYY-MM-DD'),
    }),
  },
];

const DateRangePicker: React.FC<DateRangePickerProps> = ({
  startDate,
  endDate,
  onStartChange,
  onEndChange,
  children,
  recordMode,
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));

  if (recordMode) return <RecordDateRangePicker startDate={startDate} endDate={endDate} onStartChange={onStartChange} onEndChange={onEndChange}>{children}</RecordDateRangePicker>;

  const handleQuick = (range: { start: string; end: string }) => {
    onStartChange(range.start);
    onEndChange(range.end);
  };

  return (
    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
      <Box
        role="group"
        aria-label="快捷日期范围"
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          bgcolor: '#eef1f6',
          p: '2px',
          borderRadius: '8px',
          gap: '2px',
        }}
      >
        {QUICK_OPTIONS.map((opt) => {
          const range = opt.getRange();
          const isActive = startDate === range.start && endDate === range.end;
          return (
            <Button
              key={opt.label}
              size="small"
              aria-pressed={isActive}
              onClick={() => handleQuick(range)}
              sx={{
                height: 28,
                minHeight: 28,
                minWidth: 0,
                px: 1.15,
                fontSize: 12.5,
                fontWeight: isActive ? 600 : 500,
                borderRadius: '6px',
                bgcolor: isActive ? 'primary.main' : 'transparent',
                color: isActive ? '#fff' : '#475569',
                boxShadow: isActive ? '0 1px 2px rgba(15,23,42,0.14)' : 'none',
                '&:hover': { bgcolor: isActive ? 'primary.dark' : 'rgba(255,255,255,0.75)' },
              }}
            >
              {opt.label}
            </Button>
          );
        })}
      </Box>
      <TextField
        type="date"
        size="small"
        value={startDate}
        onChange={(e) => onStartChange(e.target.value)}
        label="开始日期"
        InputLabelProps={{ shrink: true }}
        sx={{
          flex: isMobile ? '1 1 132px' : 'none',
          width: 142,
          bgcolor: '#fff',
          '& .MuiOutlinedInput-root': { height: 32, borderRadius: '8px', fontSize: 12.5 },
          '& .MuiInputLabel-root': { fontSize: 12 },
          '& input': { py: 0.5 },
        }}
      />
      <Typography variant="body2" color="text.secondary" sx={{ fontSize: 12.5 }}>
        至
      </Typography>
      <TextField
        type="date"
        size="small"
        value={endDate}
        onChange={(e) => onEndChange(e.target.value)}
        label="结束日期"
        InputLabelProps={{ shrink: true }}
        sx={{
          flex: isMobile ? '1 1 132px' : 'none',
          width: 142,
          bgcolor: '#fff',
          '& .MuiOutlinedInput-root': { height: 32, borderRadius: '8px', fontSize: 12.5 },
          '& .MuiInputLabel-root': { fontSize: 12 },
          '& input': { py: 0.5 },
        }}
      />
      {children}
    </Box>
  );
};

export default DateRangePicker;
