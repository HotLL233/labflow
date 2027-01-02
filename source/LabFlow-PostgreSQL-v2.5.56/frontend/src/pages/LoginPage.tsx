import React, { useState, useEffect, useRef } from 'react';
import {
  Box, Typography, TextField, Button, CircularProgress, Snackbar, Alert,
  Checkbox, FormControlLabel,
} from '@mui/material';
import { userLogin } from '../api/client';
import { useUser } from '../UserContext';
import { useThemeSettings } from '../ThemeSettingsContext';
import { FONT } from '../constants/designTokens';
import type { ApiResponse, LoginResponse } from '../types';
import SvgSquircleCard from '../components/SvgSquircleCard';
import { NEUTRAL_CARD_BORDER_ACCENT } from '../utils/squirclePath';

const DEFAULT_LOGIN_BG = 'linear-gradient(135deg, #f0f4f8, #e8f5e9)';
const DEFAULT_LOGIN_BUTTON = '#C2410C';
const DEVICE_KEY = 'workload_device_id';
const LAST_USERNAME_KEY = 'workload_login_username';
const REMEMBER_PASSWORD_KEY = 'workload_remember_password';
const KEEP_SIGNED_IN_KEY = 'workload_keep_signed_in';

const oidcMessages: Record<string, string> = {
  pending: '中心身份已验证，等待系统管理员核对绑定。确认后请重新统一登录。',
  no_access: '此中心账号未获 LabFlow 准入，请联系管理员。',
  invite_failed: '邀请码已过期、已使用或身份冲突，请联系管理员核对。',
  failed: '统一登录未完成，请从此页重新发起。',
};

async function oidcPost<Data>(action: 'start' | 'redeem', body: unknown): Promise<Data> {
  const response = await fetch(`/api/auth/oidc/${action}`, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result: ApiResponse<Data> = await response.json();
  if (!response.ok || result.code !== 0 || result.data == null) {
    throw new Error(result.message || '统一登录未完成');
  }
  return result.data;
}

const currentDevice = () => {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(DEVICE_KEY, id);
  }
  const browser = /Edg\//.test(navigator.userAgent) ? 'Edge'
    : /Chrome\//.test(navigator.userAgent) ? 'Chrome'
      : /Firefox\//.test(navigator.userAgent) ? 'Firefox'
        : /Safari\//.test(navigator.userAgent) ? 'Safari' : '浏览器';
  return { device_id: id, device_name: `${navigator.platform || '设备'} · ${browser}` };
};

const LoginPage: React.FC = () => {
  const { login } = useUser();
  const { themeSettings } = useThemeSettings();
  const logoText = themeSettings?.logoText || '知微';
  const loginBg = themeSettings?.loginBg || DEFAULT_LOGIN_BG;
  const loginButtonColor = themeSettings?.loginButtonColor || DEFAULT_LOGIN_BUTTON;
  const [username, setUsername] = useState(() => localStorage.getItem(LAST_USERNAME_KEY) || '');
  const [password, setPassword] = useState('');
  const [rememberPassword, setRememberPassword] = useState(() => localStorage.getItem(REMEMBER_PASSWORD_KEY) === 'true');
  const [keepSignedIn, setKeepSignedIn] = useState(() => localStorage.getItem(KEEP_SIGNED_IN_KEY) === 'true');
  const [loading, setLoading] = useState(false);
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [oidcBusy, setOidcBusy] = useState(false);
  const [oidcNotice, setOidcNotice] = useState<{ message: string; info?: boolean }>();
  const [showInvitation, setShowInvitation] = useState(false);
  const [invitation, setInvitation] = useState('');
  const callbackHandled = useRef(false);
  const [snack, setSnack] = useState(() => {
    const sessionNotice = sessionStorage.getItem('workload_session_notice');
    const severity = sessionStorage.getItem('workload_session_notice_severity');
    sessionStorage.removeItem('workload_session_notice');
    sessionStorage.removeItem('workload_session_notice_severity');
    return {
      open: !!sessionNotice,
      msg: sessionNotice || '',
      sev: (severity === 'success' ? 'success' : 'error') as 'success' | 'error',
    };
  });

  useEffect(() => {
    fetch('/api/auth/oidc/status', { cache: 'no-store' })
      .then(response => response.json())
      .then(result => setOidcEnabled(result.code === 0 && result.data === true))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const stage = new URLSearchParams(window.location.search).get('oidc');
    if (!stage || callbackHandled.current) return;
    callbackHandled.current = true;
    window.history.replaceState(window.history.state, '', '/login');
    if (stage !== 'complete') {
      setOidcNotice({ message: Object.prototype.hasOwnProperty.call(oidcMessages, stage) ? oidcMessages[stage] : oidcMessages.failed, info: stage === 'pending' });
      return;
    }
    setOidcBusy(true);
    oidcPost<LoginResponse>('redeem', null).then(result => {
      login(result.user, result.token, false);
      window.location.replace('/');
    }).catch(error => {
      setOidcNotice({ message: error instanceof Error ? error.message : oidcMessages.failed });
      setOidcBusy(false);
    });
  }, [login]);

  const handleLogin = async () => {
    if (!username.trim() || !password.trim()) {
      setSnack({ open: true, msg: '请输入用户名和密码', sev: 'error' });
      return;
    }
    setLoading(true);
    try {
      const r = await userLogin({
        username: username.trim(),
        password,
        keep_signed_in: keepSignedIn,
        ...currentDevice(),
      });
      if (r.code === 0 && r.data) {
        if (rememberPassword) {
          localStorage.setItem(LAST_USERNAME_KEY, username.trim());
          localStorage.setItem(REMEMBER_PASSWORD_KEY, 'true');
        } else {
          localStorage.removeItem(LAST_USERNAME_KEY);
          localStorage.removeItem(REMEMBER_PASSWORD_KEY);
        }
        login(r.data.user, r.data.token, keepSignedIn);
        // Re-enter the application from persisted credentials so Axios and all
        // protected views share the same freshly established login session.
        window.location.replace('/');
      } else {
        setSnack({ open: true, msg: r.message || '登录失败', sev: 'error' });
      }
    } catch (e: any) {
      setSnack({ open: true, msg: e.message || '登录失败', sev: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleLogin();
  };

  const handleOidc = async () => {
    setOidcBusy(true);
    setOidcNotice(undefined);
    try {
      const url = await oidcPost<string>('start', { ...currentDevice(), invitation: invitation.trim() || undefined });
      window.location.assign(url);
    } catch (error) {
      setOidcNotice({ message: error instanceof Error ? error.message : oidcMessages.failed });
      setOidcBusy(false);
    }
  };

  return (
    <Box sx={{
      display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100dvh',
      background: loginBg,
      p: { xs: 2, sm: 3 },
      boxSizing: 'border-box',
      overflowY: 'auto',
    }}>
      <Box sx={{
        display: 'flex', flexDirection: { xs: 'column', md: 'row' }, alignItems: 'center',
        gap: { xs: 3, md: 8 },
      }}>
        {/* 左侧品牌区 */}
        <Box sx={{ textAlign: { xs: 'center', md: 'left' }, flexShrink: 0 }}>
          <Typography variant="h2" fontWeight={800} sx={{
            fontFamily: '"ZhiWeiBrand", "方正舒体", "FZShuTi", "FZSJ-KAFJT", "KaiTi", "STKaiti", cursive, serif',
            color: '#2e7d32', fontSize: '42px', letterSpacing: 2, mb: 1,
          }}>
            {logoText}
          </Typography>
          <Box sx={{
            width: 40, height: 2, bgcolor: '#2e7d32', mb: 1.5,
            mx: { xs: 'auto', md: 0 },
          }} />
          <Typography variant="body1" sx={{
            color: '#555', fontWeight: 400, mb: 1,
          }}>
            样品管理系统
          </Typography>
          <Typography variant="body2" sx={{
            color: '#757575', fontWeight: 300, letterSpacing: 1,
          }}>
            精准 / 高效 / 可追溯
          </Typography>
        </Box>

        {/* 右侧白色卡片（统一 SVG 单路径 squircle，名义半径 16px） */}
        <Box sx={{ maxWidth: 320, width: '100%' }}>
        <SvgSquircleCard
          radius={16}
          lift={false}
          focusableRing={false}
          background="#ffffff"
          accentColor={NEUTRAL_CARD_BORDER_ACCENT}
          contentPadding={32}
          contentAlign="left"
          shadowRest="drop-shadow(0 4px 24px rgba(0, 0, 0, 0.08))"
          style={{ width: '100%' }}
        >
          <Box component="form" onSubmit={handleSubmit} autoComplete="on">
          <TextField
            label="用户名"
            name="username"
            autoComplete={rememberPassword ? 'username' : 'off'}
            fullWidth
            size="medium"
            value={username}
            onChange={e => setUsername(e.target.value)}
            sx={{
              mb: 2,
              '& .MuiOutlinedInput-root': {
                '& fieldset': { borderColor: '#d0d0d0' },
                '&:hover fieldset': { borderColor: '#2e7d32' },
                '&.Mui-focused fieldset': { borderColor: '#2e7d32' },
                '&.Mui-focused': { boxShadow: '0 0 0 3px rgba(46,125,50,0.2)' },
              },
              '& .MuiInputLabel-root': { color: '#757575' },
              '& .MuiInputLabel-root.Mui-focused': { color: '#2e7d32' },
            }}
          />
          <TextField
            label="密码"
            name="password"
            autoComplete={rememberPassword ? 'current-password' : 'off'}
            type="password"
            fullWidth
            size="medium"
            value={password}
            onChange={e => setPassword(e.target.value)}
            sx={{
              mb: 1.5,
              '& .MuiOutlinedInput-root': {
                '& fieldset': { borderColor: '#d0d0d0' },
                '&:hover fieldset': { borderColor: '#2e7d32' },
                '&.Mui-focused fieldset': { borderColor: '#2e7d32' },
                '&.Mui-focused': { boxShadow: '0 0 0 3px rgba(46,125,50,0.2)' },
              },
              '& .MuiInputLabel-root': { color: '#757575' },
              '& .MuiInputLabel-root.Mui-focused': { color: '#2e7d32' },
            }}
          />

          <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.5, rowGap: 0, mb: 0.5 }}>
            <FormControlLabel
              control={<Checkbox size="small" checked={rememberPassword} onChange={e => setRememberPassword(e.target.checked)} sx={{ color: '#d0d0d0', '&.Mui-checked': { color: '#2e7d32' } }} />}
              label={<Typography variant="body2" sx={{ color: '#757575' }}>记住账号</Typography>}
              sx={{ ml: 0, mr: 0 }}
            />
            <FormControlLabel
              control={<Checkbox size="small" checked={keepSignedIn} onChange={e => setKeepSignedIn(e.target.checked)} sx={{ color: '#d0d0d0', '&.Mui-checked': { color: '#2e7d32' } }} />}
              label={<Typography variant="body2" sx={{ color: '#757575' }}>保持登录</Typography>}
              sx={{ ml: 0, mr: 0 }}
            />
          </Box>
          <Typography variant="caption" sx={{ display: 'block', color: '#757575', mb: 1.5 }}>
            保持登录仅建议在本人设备上使用
          </Typography>

          <Button
            variant="contained"
            fullWidth
            type="submit"
            disabled={loading || oidcBusy}
            sx={{
              py: 1.2, mb: 1, textTransform: 'none', fontWeight: 600, fontSize: FONT.md,
              bgcolor: loginButtonColor, '&:hover': { filter: 'brightness(0.9)', transform: 'translateY(-1px)', boxShadow: '0 6px 20px rgba(0,0,0,0.18)' },
              transition: 'all 0.2s',
            }}
          >
            {loading ? <CircularProgress size={22} sx={{ color: '#fff' }} /> : '登录'}
          </Button>
          </Box>
          {oidcEnabled && (
            <Box sx={{ mt: 1, display: 'grid', gap: 1 }}>
              {showInvitation && (
                <TextField label="一次性绑定邀请码" type="password" autoComplete="off" size="small"
                  value={invitation} onChange={event => setInvitation(event.target.value)} inputProps={{ maxLength: 64 }} />
              )}
              <Button variant="outlined" fullWidth disabled={loading || oidcBusy || (showInvitation && !invitation.trim())}
                sx={{ py: 1.2 }} onClick={() => void handleOidc()}>
                {oidcBusy ? '正在处理统一登录…' : '统一登录（试点）'}
              </Button>
              <Button size="small" disabled={loading || oidcBusy} aria-expanded={showInvitation} onClick={() => {
                setShowInvitation(!showInvitation);
                setInvitation('');
              }}>{showInvitation ? '返回普通统一登录' : '首次绑定？使用邀请码'}</Button>
            </Box>
          )}
          {oidcNotice && <Alert sx={{ mt: 1 }} severity={oidcNotice.info ? 'info' : 'error'}>{oidcNotice.message}</Alert>}

        </SvgSquircleCard>
        </Box>
      </Box>

      <Snackbar open={snack.open} autoHideDuration={3000} onClose={() => setSnack(p => ({ ...p, open: false }))} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={snack.sev} onClose={() => setSnack(p => ({ ...p, open: false }))}>{snack.msg}</Alert>
      </Snackbar>
    </Box>
  );
};

export default LoginPage;
