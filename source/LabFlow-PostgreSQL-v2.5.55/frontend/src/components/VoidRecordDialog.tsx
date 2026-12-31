import React, { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle,
  TextField, Typography,
} from '@mui/material';

export interface VoidRecordDialogProps {
  open: boolean;
  recordLabel: string;
  summary?: string;
  returnReason?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

const VoidRecordDialog: React.FC<VoidRecordDialogProps> = ({
  open,
  recordLabel,
  summary,
  returnReason,
  busy = false,
  onCancel,
  onConfirm,
}) => {
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (open) setReason('');
  }, [open]);

  return (
    <Dialog open={open} onClose={() => !busy && onCancel()} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontWeight: 700 }}>确认作废退回记录</DialogTitle>
      <DialogContent dividers>
        <Box sx={{ display: 'grid', gap: 1 }}>
          <Alert severity="warning" sx={{ borderRadius: '8px', py: 0.5 }}>
            作废后该记录将标记为「已作废」，不可再编辑、取样或录入工作量，且不计入统计。操作会完整写入审计日志与溯源轨迹。
          </Alert>
          <Box sx={{ fontSize: 13 }}>
            <strong>记录编号：</strong>{recordLabel}
          </Box>
          {summary && (
            <Typography variant="body2" color="text.secondary" sx={{ fontSize: 12.5, overflowWrap: 'anywhere' }}>
              {summary}
            </Typography>
          )}
          {returnReason && (
            <Box sx={{ p: 0.75, bgcolor: '#fff8e1', border: '1px solid #ffe082', borderRadius: '8px', fontSize: 12.5, overflowWrap: 'anywhere' }}>
              <strong>原退回原因：</strong>{returnReason}
            </Box>
          )}
          <TextField
            size="small"
            label="作废原因（选填）"
            placeholder={returnReason ? '留空默认沿用原退回原因' : '选填，例如：样品已拿回不再检测'}
            value={reason}
            onChange={e => setReason(e.target.value)}
            multiline
            minRows={2}
            fullWidth
            inputProps={{ maxLength: 500 }}
            sx={{ mt: 0.5 }}
          />
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 2, py: 1.25 }}>
        <Button onClick={onCancel} disabled={busy} sx={{ borderRadius: '6px' }}>取消</Button>
        <Button
          variant="contained"
          color="error"
          disabled={busy}
          onClick={() => onConfirm(reason.trim())}
          sx={{ borderRadius: '6px' }}
        >
          {busy ? '作废中…' : '确认作废'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default VoidRecordDialog;
