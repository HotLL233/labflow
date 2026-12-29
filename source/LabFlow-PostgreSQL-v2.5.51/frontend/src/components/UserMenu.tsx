import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box, Typography, Button, Menu, MenuItem, Divider, Dialog, DialogTitle,
  DialogContent, DialogActions, TextField, Alert, IconButton, Avatar,
} from '@mui/material';
import AccountCircleIcon from '@mui/icons-material/AccountCircle';
import PersonIcon from '@mui/icons-material/Person';
import LockResetIcon from '@mui/icons-material/LockReset';
import LogoutIcon from '@mui/icons-material/Logout';
import SettingsIcon from '@mui/icons-material/Settings';
import PlayCircleOutlineIcon from '@mui/icons-material/PlayCircleOutline';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import { useUser } from '../UserContext';
import { changePassword, requestEmployeeNo, requireApiSuccess, userLogout, userMe } from '../api/client';
import type { User } from '../types';
import { FONT } from '../constants/designTokens';
import { useManagement } from './ManagementContext';
import { useTour } from './tour/TourProvider';

const R = '8px';

function ProfileEmployeeNo() {
  const [profile, setProfile] = useState<User | null>(null);
  const [number, setNumber] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    userMe().then(response => {
      const current = requireApiSuccess(response);
      if (!current) throw new Error('未返回个人信息');
      if (active) setProfile(current);
    }).catch(reason => { if (active) setError(reason.message || '工号读取失败'); });
    return () => { active = false; };
  }, [reload]);

  const refresh = () => {
    setProfile(null);
    setError('');
    setReload(value => value + 1);
  };

  const submit = async (value: string | null) => {
    setBusy(true);
    setError('');
    try {
      const current = requireApiSuccess(await requestEmployeeNo(value), '工号申请保存失败');
      if (!current) throw new Error('未返回申请状态，请刷新核对');
      setProfile(current);
      setNumber('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '工号申请保存失败');
    } finally {
      setBusy(false);
    }
  };

  const isPublic = profile?.is_public_account || profile?.is_rd_public_account || profile?.is_analysis_public_account;
  return <Box sx={{ overflowWrap: 'anywhere' }}>
    <Typography variant="caption" color="text.secondary">工号</Typography>
    <Typography variant="body2">{profile ? profile.employee_no || (isPublic ? '公共账号无需绑定' : '未绑定') : error ? '读取失败' : '读取中…'}</Typography>
    {error && <Alert severity="error" sx={{ mt: 1 }} action={<Button size="small" color="inherit" onClick={refresh}>刷新状态</Button>}>{error}</Alert>}
    {profile && !profile.employee_no && !isPublic && <Box component="form" onSubmit={event => { event.preventDefault(); if (!busy && number.trim()) void submit(number.trim()); }} sx={{ display: 'grid', gap: 1, mt: 1 }}>
      {profile.pending_employee_no && <Alert severity="info" action={<Button size="small" color="inherit" disabled={busy} onClick={refresh}>刷新状态</Button>}>待审核：{profile.pending_employee_no}</Alert>}
      <TextField label="申请绑定工号" size="small" value={number} onChange={event => setNumber(event.target.value)} inputProps={{ maxLength: 64 }} disabled={busy}
        helperText="请填写本人工号。系统管理员核对后生效，已绑定的工号需联系管理员更正。" />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <Button type="submit" size="small" variant="outlined" disabled={busy || !number.trim()}>{profile.pending_employee_no ? '更新申请' : '提交绑定申请'}</Button>
        {profile.pending_employee_no && <Button size="small" disabled={busy} onClick={() => void submit(null)}>撤回申请</Button>}
      </Box>
    </Box>}
  </Box>;
}

const UserMenu: React.FC = () => {
  const navigate = useNavigate();
  const { user, logout } = useUser();
  const management = useManagement();
  const tour = useTour();

  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const open = Boolean(anchorEl);

  // 个人信息弹窗
  const [profileOpen, setProfileOpen] = useState(false);

  // 修改密码弹窗
  const [pwdOpen, setPwdOpen] = useState(false);
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdErr, setPwdErr] = useState('');
  const [pwdLoading, setPwdLoading] = useState(false);

  const handleOpenMenu = (e: React.MouseEvent<HTMLElement>) => setAnchorEl(e.currentTarget);
  const handleCloseMenu = () => setAnchorEl(null);

  const handleProfile = () => {
    handleCloseMenu();
    setProfileOpen(true);
  };

  const handleChangePwd = () => {
    handleCloseMenu();
    setOldPwd('');
    setNewPwd('');
    setConfirmPwd('');
    setPwdErr('');
    setPwdOpen(true);
  };

  const handleSubmitChangePwd = async () => {
    setPwdErr('');
    if (!oldPwd.trim()) { setPwdErr('请输入旧密码'); return; }
    if (!newPwd.trim()) { setPwdErr('请输入新密码'); return; }
    if (newPwd.length < 4) { setPwdErr('新密码至少4位'); return; }
    if (newPwd !== confirmPwd) { setPwdErr('两次输入的新密码不一致'); return; }

    setPwdLoading(true);
    try {
      const r = await changePassword({ old_password: oldPwd, new_password: newPwd });
      if (r.code === 0) {
        setPwdOpen(false);
        // 服务端已撤销全部会话，无需再用失效令牌请求注销。
        sessionStorage.setItem('workload_session_notice', '密码已修改，请使用新密码重新登录');
        sessionStorage.setItem('workload_session_notice_severity', 'success');
        logout();
        navigate('/login');
      } else {
        setPwdErr(r.message || '修改失败');
      }
    } catch (e: any) {
      setPwdErr(e.message || '修改失败');
    } finally {
      setPwdLoading(false);
    }
  };

  const handleLogout = async () => {
    handleCloseMenu();
    try { await userLogout(); } catch {}
    logout();
    navigate('/login');
  };

  if (!user) return null;

  return (
    <>
      <Button
        data-tour="user-menu"
        onClick={handleOpenMenu}
        aria-label={`账号菜单：${user.username}`}
        sx={{
          color: '#333', textTransform: 'none', ml: { xs: 0, md: 1 }, minWidth: { xs: 36, md: 64 },
          borderRadius: R, px: { xs: .5, md: 1.5 }, '& .MuiButton-startIcon': { mr: { xs: 0, md: 1 }, ml: 0 },
          '&:hover': { bgcolor: 'rgba(0,0,0,0.04)' },
        }}
        startIcon={
          <Avatar sx={{ width: 28, height: 28, bgcolor: '#2e7d32', fontSize: FONT.base }}>
            {user.username.charAt(0).toUpperCase()}
          </Avatar>
        }
      >
        <Typography variant="body2" fontWeight={600} sx={{ display: { xs: 'none', md: 'block' }, maxWidth: 80, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {user.username}
        </Typography>
      </Button>

      <Menu
        anchorEl={anchorEl}
        open={open}
        onClose={handleCloseMenu}
        transformOrigin={{ horizontal: 'right', vertical: 'top' }}
        anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
        PaperProps={{ sx: { borderRadius: R, minWidth: 180, mt: 0.5 } }}
      >
        <MenuItem onClick={handleProfile} sx={{ gap: 1.5 }}>
          <PersonIcon fontSize="small" sx={{ color: '#1976d2' }} />
          <Typography variant="body2">个人信息</Typography>
        </MenuItem>
        <MenuItem onClick={handleChangePwd} sx={{ gap: 1.5 }}>
          <LockResetIcon fontSize="small" sx={{ color: '#f57c00' }} />
          <Typography variant="body2">修改密码</Typography>
        </MenuItem>
        {tour.tourEnabled && (
          <MenuItem onClick={() => { handleCloseMenu(); tour.openCenter(); }} sx={{ gap: 1.5 }}>
            <PlayCircleOutlineIcon fontSize="small" sx={{ color: '#2e7d32' }} />
            <Typography variant="body2">操作向导</Typography>
          </MenuItem>
        )}
        {tour.isTourAdmin && (
          <MenuItem onClick={() => { handleCloseMenu(); navigate('/manage/tours'); }} sx={{ gap: 1.5 }}>
            <SettingsIcon fontSize="small" sx={{ color: '#1976d2', fontSize: 18 }} />
            <Typography variant="body2">操作向导管理</Typography>
          </MenuItem>
        )}
        {tour.isTourAdmin && (
          <MenuItem onClick={() => { handleCloseMenu(); tour.startRecording(); }} sx={{ gap: 1.5 }}>
            <FiberManualRecordIcon fontSize="small" sx={{ color: '#d32f2f', fontSize: 16 }} />
            <Typography variant="body2">录制新向导</Typography>
          </MenuItem>
        )}
        <Divider />
        <MenuItem onClick={() => { handleCloseMenu(); if (management) management.guard(() => void handleLogout()); else void handleLogout(); }} sx={{ gap: 1.5 }}>
          <LogoutIcon fontSize="small" sx={{ color: '#d32f2f' }} />
          <Typography variant="body2" color="error">退出登录</Typography>
        </MenuItem>
      </Menu>

      <Dialog open={profileOpen} onClose={() => setProfileOpen(false)} maxWidth="xs" fullWidth PaperProps={{ sx: { borderRadius: R } }}>
        <DialogTitle sx={{ fontWeight: 700, textAlign: 'center' }}>个人信息</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
              <Avatar sx={{ width: 56, height: 56, bgcolor: '#2e7d32', fontSize: FONT.xl }}>
                {user.username.charAt(0).toUpperCase()}
              </Avatar>
              <Box>
                <Typography variant="h6" fontWeight={700}>{user.username}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {(user.is_system_admin ?? user.is_admin) ? '管理员' : '普通用户'}
                </Typography>
              </Box>
            </Box>
            <Divider />
            <Box>
              <Typography variant="caption" color="text.secondary">用户 ID</Typography>
              <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{user.id}</Typography>
            </Box>
            {profileOpen && <ProfileEmployeeNo key={user.id} />}
            <Box>
              <Typography variant="caption" color="text.secondary">所属事业部</Typography>
              <Typography variant="body2">{user.division_name || '未分配'}</Typography>
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">所属实验室</Typography>
              <Typography variant="body2">{user.group_name || '未分配'}</Typography>
            </Box>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setProfileOpen(false)} sx={{ borderRadius: R }}>关闭</Button>
        </DialogActions>
      </Dialog>

      {/* 修改密码弹窗 */}
      <Dialog open={pwdOpen} onClose={() => setPwdOpen(false)} maxWidth="xs" fullWidth PaperProps={{ sx: { borderRadius: R } }}>
        <DialogTitle sx={{ fontWeight: 700, textAlign: 'center' }}>修改密码</DialogTitle>
        <DialogContent>
          {pwdErr && <Alert severity="error" sx={{ mb: 2, borderRadius: R }}>{pwdErr}</Alert>}
          <TextField
            label="旧密码"
            type="password"
            fullWidth
            size="small"
            value={oldPwd}
            onChange={e => setOldPwd(e.target.value)}
            sx={{ mt: 1, '& .MuiOutlinedInput-root': { borderRadius: R } }}
          />
          <TextField
            label="新密码"
            type="password"
            fullWidth
            size="small"
            value={newPwd}
            onChange={e => setNewPwd(e.target.value)}
            sx={{ mt: 2, '& .MuiOutlinedInput-root': { borderRadius: R } }}
          />
          <TextField
            label="确认新密码"
            type="password"
            fullWidth
            size="small"
            value={confirmPwd}
            onChange={e => setConfirmPwd(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleSubmitChangePwd()}
            sx={{ mt: 2, '& .MuiOutlinedInput-root': { borderRadius: R } }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPwdOpen(false)} sx={{ borderRadius: R }}>取消</Button>
          <Button onClick={handleSubmitChangePwd} variant="contained" disabled={pwdLoading}
            sx={{ borderRadius: R, bgcolor: '#2e7d32', '&:hover': { bgcolor: '#1b5e20' } }}>
            {pwdLoading ? '提交中...' : '确认修改'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default UserMenu;
