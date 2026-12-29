import { useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material';
import { requireApiSuccess, reviewEmployeeNo, updateUser } from '../api/client';
import type { User } from '../types';

export default function EmployeeNoDialog({ user, onClose, onSaved }: {
  user: User;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [number, setNumber] = useState(user.employee_no || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const normalized = number.trim() || null;

  const save = async (action: 'save' | 'approve' | 'reject') => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'save') {
        requireApiSuccess(await updateUser(user.id, { employee_no: normalized }), '工号保存失败');
        onSaved('工号已保存');
      } else if (user.pending_employee_no) {
        const approved = action === 'approve';
        requireApiSuccess(await reviewEmployeeNo(user.id, user.pending_employee_no, approved), '工号审核失败');
        onSaved(approved ? '工号已绑定' : '工号申请已驳回');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '工号操作失败');
    } finally {
      setBusy(false);
    }
  };

  return <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
    <DialogTitle>维护工号 · {user.username}</DialogTitle>
    <DialogContent>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>用户 ID：{user.id}</Typography>
      {user.pending_employee_no && <Alert severity="info" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
        待审核工号：{user.pending_employee_no}。请先与人员名册核对。
        <Box sx={{ mt: .5, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          <Button size="small" disabled={busy || !user.is_active || Boolean(user.employee_no || user.is_rd_public_account || user.is_analysis_public_account)} onClick={() => void save('approve')}>确认绑定</Button>
          <Button size="small" color="inherit" disabled={busy} onClick={() => void save('reject')}>驳回申请</Button>
        </Box>
      </Alert>}
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <TextField fullWidth size="small" label="工号" value={number} disabled={busy} inputProps={{ maxLength: 64 }} onChange={event => setNumber(event.target.value)}
        helperText={user.pending_employee_no ? '手动保存工号会结束当前申请。' : '字母、数字、短横线或下划线；置空后原工号仍归该账号。'} />
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose} disabled={busy}>关闭</Button>
      <Button variant="contained" onClick={() => void save('save')} disabled={busy || normalized === (user.employee_no || null)}>保存工号</Button>
    </DialogActions>
  </Dialog>;
}
