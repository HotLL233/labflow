import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, IconButton, Tooltip } from '@mui/material';
import NotificationsNoneIcon from '@mui/icons-material/NotificationsNone';
import { getNotificationUnreadCount, INBOX_CHANGED } from '../api/client';
import { useUser } from '../UserContext';
import { useManagedNavigate } from './ManagementContext';

export default function NotificationButton({ compact = false }: { compact?: boolean }) {
  const navigate = useManagedNavigate();
  const { token } = useUser();
  const activeToken = useRef(token);
  activeToken.current = token;
  const loadedFor = useRef(token);
  const [count, setCount] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let request = 0;
    let lastRefreshAt = 0;
    setCount(null);
    setFailed(false);
    const refresh = async (force = false) => {
      if (document.hidden) return;
      const now = Date.now();
      if (!force && now - lastRefreshAt < 1000) return;
      lastRefreshAt = now;
      const current = ++request;
      try {
        const response = await getNotificationUnreadCount();
        if (response.code !== 0) throw new Error(response.message);
        if (active && current === request && activeToken.current === token) { loadedFor.current = token; setCount(response.data); setFailed(false); }
      } catch {
        if (active && current === request && activeToken.current === token) { loadedFor.current = token; setFailed(true); }
      }
    };
    const onFocusOrVisibility = () => { void refresh(false); };
    const onInboxChanged = () => { void refresh(true); };
    void refresh(true);
    const interval = window.setInterval(() => void refresh(true), 60_000);
    window.addEventListener(INBOX_CHANGED, onInboxChanged);
    window.addEventListener('focus', onFocusOrVisibility);
    document.addEventListener('visibilitychange', onFocusOrVisibility);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener(INBOX_CHANGED, onInboxChanged);
      window.removeEventListener('focus', onFocusOrVisibility);
      document.removeEventListener('visibilitychange', onFocusOrVisibility);
    };
  }, [token]);
  const visibleCount = loadedFor.current === token ? count : null;
  const visibleFailed = loadedFor.current === token && failed;
  const label = visibleFailed ? '我的通知，未读数量暂无法获取' : `我的通知${visibleCount === null ? '' : `，${visibleCount} 条未读`}`;
  const icon = <Badge badgeContent={visibleFailed ? '?' : visibleCount} color={visibleFailed ? 'warning' : 'error'} max={99}><NotificationsNoneIcon sx={compact ? undefined : { fontSize: 20 }} /></Badge>;
  return <Tooltip title={label}>{compact
    ? <IconButton aria-label={label} onClick={() => navigate('/notifications')} sx={{ color: '#475569', mr: 0.5 }}>{icon}</IconButton>
    : <Button aria-label={label} startIcon={icon} onClick={() => navigate('/notifications')} sx={{ color: '#475569', fontWeight: 500, '& .MuiButton-startIcon': { mr: '10px' } }}>通知</Button>
  }</Tooltip>;
}
